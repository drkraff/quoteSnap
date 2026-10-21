import { PgBoss } from 'pg-boss';
import type { Job } from 'pg-boss';
import OpenAI, { toFile } from 'openai';
import type { ChatCompletionMessageFunctionToolCall } from 'openai/resources/chat/completions/completions.js';
import { query, withTransaction } from '../db/connection.js';
import { getFromR2, deleteFromR2 } from '../services/r2.js';
import type { VoiceJobData, AILineItem, VoiceExtractResult } from '../types/voice.js';
import {
  lookupExactRateCardCents,
  parseSignupMarkupPercent,
  parseSpokenHours,
} from './voice-price-attach.js';
import { filterUuidCatalogIds, validateAndBuildLineItemsAsync } from './voice-validation.js';
import type { CatalogItemRow, ValidatedLineItem } from './voice-validation.js';
import { resolveWhisperLanguage, whisperTranscriptionHint } from './whisper-language.js';
import { startAiProcessingReaper } from './ai-processing-reaper.js';
import { startQuoteApprovalExpiry } from '../quotes/approval-expiry.js';
import {
  flagPartialMappingLines,
  markQuoteAiFailed,
  type AiFailureStage,
} from '../voice/ai-failure.js';
import { replaceVoiceQuoteLines } from '../voice/commit-voice-result.js';
import { readVoiceJobGate, reopenCurrentVoiceAttempt } from '../voice/voice-job-guard.js';
import { splitVoiceCustomerCopy } from '../voice/assumptions.js';
import { supplementSpokenExtract } from '../voice/spoken-extract.js';
import { attachVoiceRooms } from '../quotes/rooms.js';
import { randomUUID } from 'node:crypto';
import { parseUnitSystem, voiceUnitRule } from '../money/currency.js';
import { errorSummary, log } from '../log/logger.js';
import {
  MAPPING_MODEL,
  WHISPER_MODEL,
  buildVoiceCostLog,
  readAudioDurationSeconds,
  readMappingUsage,
  readTranscriptionUsage,
} from '../voice/voice-cost.js';

export const boss = new PgBoss(process.env['DATABASE_URL']!);

export async function initBoss(): Promise<void> {
  boss.on('error', (err: Error) => {
    log('error', { msg: 'pg_boss_error', error: errorSummary(err) });
  });

  await boss.start();

  await boss.createQueue('voice-process');

  await boss.work<VoiceJobData>('voice-process', { localConcurrency: 2 }, processVoiceJobs);

  await startAiProcessingReaper(boss, query);
  await startQuoteApprovalExpiry(boss, query);
}

async function processVoiceJobs(jobs: Job<VoiceJobData>[]): Promise<void> {
  await Promise.all(jobs.map(processVoiceJob));
}

async function commitVoiceQuote(args: {
  quoteId: string;
  jobId: string;
  lineItems: Array<ValidatedLineItem & { roomId?: string | null }>;
  status: 'draft_local' | 'ai_failed';
  totalCents: number;
  failureStage: AiFailureStage | null;
  clientSentence?: string | null;
  exclusions?: string | null;
  roomsJson?: string | null;
}): Promise<boolean> {
  return withTransaction(async (tx) => {
    return replaceVoiceQuoteLines({ query: tx }, args);
  });
}

async function deleteVoiceAudio(r2Key: string, quoteId: string, jobId: string): Promise<void> {
  try {
    await deleteFromR2(r2Key);
  } catch (deleteErr) {
    log('error', {
      msg: 'voice_audio_delete_failed',
      quoteId,
      jobId,
      error: errorSummary(deleteErr),
    });
  }
}

async function processVoiceJob(job: Job<VoiceJobData>): Promise<void> {
  const { quoteId, contractorId, r2Key } = job.data;
  let stage: AiFailureStage = 'asr';
  let builtLineItems: (ValidatedLineItem & { roomId?: string | null })[] | null = null;
  let builtTotalCents = 0;
  let clientSentence: string | null = null;
  let exclusions: string | null = null;
  let builtRoomsJson: string | null = null;
  let transcriptionResponse: unknown = null;
  let mappingResponse: unknown = null;

  try {
    // Drop a re-record's previous job, or a job whose quote already left the
    // voice pipeline, before spending a Whisper call. voice_job_id is the
    // request generation. Unassigned means the id is not stored yet.
    const gate = await readVoiceJobGate(query, quoteId, job.id);
    if (gate === 'stale') {
      log('info', { msg: 'voice_result_discarded', quoteId, jobId: job.id });
      await deleteVoiceAudio(r2Key, quoteId, job.id);
      return;
    }
    await reopenCurrentVoiceAttempt(query, quoteId, job.id);

    // a) Fetch audio from R2
    const audioBuffer = await getFromR2(r2Key);
    // Use the OpenAI SDK's toFile() rather than the global File constructor:
    // File is only a global on Node >= 20, and the Railway build may run on
    // Node 18, where `new File(...)` throws "File is not defined".
    const audioFile = await toFile(audioBuffer, 'audio.m4a', { type: 'audio/m4a' });

    // Catalog names and the contractor's rate are independent reads.
    // Country is needed before Whisper so an Israeli account is not
    // transcribed as English.
    const [catalogResult, tradeResult] = await Promise.all([
      query(
        `SELECT id, name, unit FROM catalog_items WHERE contractor_id = $1 AND is_archived = false`,
        [contractorId]
      ),
      query(
        `SELECT trade, hourly_rate_cents, markup_percent, unit_system, country_code, currency_code FROM contractors WHERE id = $1`,
        [contractorId]
      ),
    ]);
    const catalogItems = catalogResult.rows as Array<{ id: string; name: string; unit: string }>;
    const contractorRow = tradeResult.rows[0] as
      | {
          trade?: string | null;
          hourly_rate_cents?: number | null;
          markup_percent?: number | null;
          unit_system?: string | null;
          country_code?: string | null;
          currency_code?: string | null;
        }
      | undefined;

    // b) Whisper transcription.
    // WHISPER_LANGUAGE overrides. Unset follows the account (IL → he).
    // Empty string opts into auto-detect.
    const openai = new OpenAI({ apiKey: process.env['OPENAI_API_KEY'] });
    const whisperLanguage = resolveWhisperLanguage(process.env['WHISPER_LANGUAGE'], {
      countryCode: typeof contractorRow?.country_code === 'string' ? contractorRow.country_code : null,
      currencyCode: typeof contractorRow?.currency_code === 'string' ? contractorRow.currency_code : null,
    });
    const transcription = await openai.audio.transcriptions.create({
      model: WHISPER_MODEL,
      file: audioFile,
      ...whisperTranscriptionHint(whisperLanguage),
    });
    transcriptionResponse = transcription;
    const transcript = transcription.text;
    // PII: do not log transcript text (CONTEXT invariant 11). Length only.
    log('info', {
      msg: 'voice_transcript',
      quoteId,
      jobId: job.id,
      transcriptChars: transcript.length,
    });

    stage = 'mapping';

    // Audio stays in R2 until GPT + DB write succeed so pg-boss retries can
    // re-fetch it. Deleted after commit (see below).

    const contractorTrade =
      typeof contractorRow?.trade === 'string' ? contractorRow.trade : null;
    const hourlyRateCents =
      typeof contractorRow?.hourly_rate_cents === 'number' &&
      Number.isInteger(contractorRow.hourly_rate_cents) &&
      contractorRow.hourly_rate_cents > 0
        ? contractorRow.hourly_rate_cents
        : null;
    const markupPercent = parseSignupMarkupPercent(contractorRow?.markup_percent);
    const unitSystem = parseUnitSystem(contractorRow?.unit_system);

    // e) GPT-4o function calling — extract lines; never ask the model for a guessed price
    const completion = await openai.chat.completions.create({
      model: MAPPING_MODEL,
      messages: [
        {
          role: 'system',
          content: `You extract quote line items from a trade contractor's spoken job description. Catalog (map to these IDs only when the spoken work clearly matches): ${JSON.stringify(catalogItems.map(c => ({ id: c.id, name: c.name, unit: c.unit })))}.
Rules:
- Return every distinct work item mentioned, even if it is not in the catalog.
- When it matches a catalog item, set catalogItemId to that exact UUID.
- When it does not match, omit catalogItemId. Still return name, quantity, and unit from speech.
- quantity is a number > 0. "14 linear feet" → quantity 14, unit foot. "half an hour" of labor → quantity 0.5, unit hour. Do not round a half hour up to 1. Do not use 0.5 unless they said half an hour or 30 minutes.
- ${voiceUnitRule(unitSystem)}
- A spoken lump such as "plus 150 for cable and materials" is its own line: name from the words after the amount, quantity 1, unit job, spokenUnitPriceCents 15000. Do not drop it and do not fold it into another line. Never name a line "Lump Sum". Use the words they said. A Hebrew name stays in Hebrew unless it matches a catalog row (שקעים may map to a catalog item named Socket).
- Hebrew quantity and price are separate numbers, including when the transcript uses digits. "שלושה שקעים, מאה עשרים שקל כל אחד" and "3 שקעים, 120 שקל" → quantity 3, unit each, spokenUnitPriceCents 12000. Not 3.20 and not 320 cents. "מאה עשרים" is 120. "אלף חמש מאות" is 1500. "מאתיים" is 200. "החלפת לוח חשמל, אלף חמש מאות שקל" is its own line: name those words, quantity 1, unit job, spokenUnitPriceCents 150000. החלפה means replacement. It is a line, not an exclusion and not "not included".
- Labour with a spoken amount and no hours is a lump sell price, not a duration and not the saved hourly rate. "labour 100" or "labour one hundred" → name Labor, quantity 1, unit job, spokenUnitPriceCents 10000, spokenHours null. Do NOT set quantity to 0.5. Do NOT omit the price. "labour 2 hours at 100" → quantity 2, unit hour, spokenUnitPriceCents 10000, spokenHours 2. "labour 100 per hour, 3 hours" → quantity 3, unit hour, spokenUnitPriceCents 10000, spokenHours 3. "half an hour of labour" with no price → quantity 0.5, unit hour, spokenUnitPriceCents null, spokenHours 0.5. "שעתיים עבודה, מאתיים שקל לשעה" → name Labor, quantity 2, unit hour, spokenUnitPriceCents 20000, spokenHours 2. שעתיים means two hours. A spoken labour price always goes in spokenUnitPriceCents (never spokenMaterialCostCents) and beats the saved hourly rate.
- spokenUnitPriceCents is integer cents ONLY if the contractor stated a sell/charge price (example: "eight fifty a foot" → 850, "I'll charge 250 each" → 25000, "80 shekels each" → 8000, "labour 100" → 10000, "2 hours at 100" → 10000, "100 per hour" → 10000, "מאה עשרים שקל" → 12000, "120 שקל" → 12000, "מאתיים שקל לשעה" → 20000). A spoken price overrides any saved rate, including the saved hourly labour rate and a saved socket rate. If they did not say a sell price, omit it or null. Do not put a supplier cost here.
- spokenMaterialCostCents is integer cents ONLY if the contractor stated (or typed in notes) a supplier/material cost, not the sell price (example: "pipe cost me forty bucks" → 4000, "fittings were 85 at the supplier" → 8500). Omit or null if they did not name a cost. NEVER guess. NEVER copy catalog. NEVER treat a sell/charge price or a labour amount as cost.
- spokenHours is the labor time they stated, and it may be fractional (example: "call it two hours" → 2, "half an hour" → 0.5). Omit or null if they did not say hours. "labour 100" and "labour one hundred" are prices, not hours. Do not guess duration. Never return 0.5 unless they said half an hour or 30 minutes. Do not round 0.5 up to 1.
- assumptions: client-facing scope sentences they said (what is not included). Example: "permit not included" or "לא כולל היתר". Empty array if they said none. These are the Not included section, kept separate from clientSentence. Do not invent exclusions, private notes, or prices. Never put the transcript or a price in assumptions. A replaced item (החלפת לוח חשמל) is a line, not "not included".
- clientSentence: one short customer-facing description of the job, with no prices, currency, or quote of their speech. Null if you cannot say it without copying the transcript or a price. Empty is better than a fragment. Do not invent a note such as "Lump sum work with a total cost estimate provided."
- room: the room or zone they named for that line (kitchen, bath, living room). Omit or null if they did not name a room. Never invent a room.
- NEVER invent a price, SKU, catalog ID, typical trade rate, or room. Never copy a price from the catalog; prices are attached later.
- Do not add catalog items they did not mention.`,
        },
        {
          role: 'user',
          content: transcript,
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'create_quote_items',
            description: 'Return extracted quote line items (catalog match optional). Do not invent prices.',
            parameters: {
              type: 'object',
              properties: {
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      catalogItemId: {
                        type: 'string',
                        description: 'Exact catalog UUID when mapped. Omit or empty if the line is adhoc.',
                      },
                      name: {
                        type: 'string',
                        description: 'Spoken line name. Required when catalogItemId is omitted.',
                      },
                      quantity: {
                        type: 'number',
                        exclusiveMinimum: 0,
                        description:
                          'Spoken quantity, separate from the price. Labor hours may be fractional (half an hour is 0.5). Do not round 0.5 up to 1. Do not invent 0.5. A labour amount with no hours is quantity 1, not 0.5. Hebrew שלושה שקעים / "3 שקעים" is quantity 3, not 3.20.',
                      },
                      unit: {
                        type: 'string',
                        enum: ['each', 'hour', 'meter', 'sqm', 'foot', 'sqft', 'job'],
                        description:
                          'Spoken unit. Imperial contractors: foot for cable, hour for labor when they said hours. Metric contractors: meter unless they said feet. A labour amount with no hours is job, not hour. Half an hour of labour with no price is hour.',
                      },
                      spokenUnitPriceCents: {
                        type: ['integer', 'null'],
                        minimum: 1,
                        description:
                          'Integer cents the contractor said as a sell/charge price, including labour ("labour 100" or "labour one hundred" → 10000, "2 hours at 100" → 10000, "100 per hour" → 10000, "מאה עשרים שקל" → 12000, "מאתיים שקל לשעה" → 20000). Null/omit if they did not say a sell price. NEVER guess. NEVER put supplier cost here. NEVER merge quantity and price into one decimal (3 and 120 are not 3.20). A spoken labour price beats the saved hourly rate.',
                      },
                      spokenMaterialCostCents: {
                        type: ['integer', 'null'],
                        minimum: 1,
                        description:
                          'Integer cents the contractor said or typed as a supplier/material cost, not the sell price. Null/omit if they did not name a cost. NEVER guess.',
                      },
                      confidence: {
                        type: 'number',
                        minimum: 0,
                        maximum: 1,
                        description: 'How well the transcript supports this line',
                      },
                      room: {
                        type: ['string', 'null'],
                        description:
                          'Room or zone the contractor named for this line. Null/omit if they did not name a room. NEVER invent.',
                      },
                    },
                    required: ['name', 'quantity', 'unit', 'confidence'],
                  },
                },
                spokenHours: {
                  type: ['number', 'null'],
                  exclusiveMinimum: 0,
                  description:
                    'Hours the contractor said for the job. Half an hour is 0.5. Null/omit if they did not say hours. "labour 100" is NOT hours. NEVER guess and NEVER use 0.5 unless they said half an hour or 30 minutes. Do not round 0.5 up to 1.',
                },
                assumptions: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Client-facing exclusions or assumptions the contractor said (not included / לא כולל). Empty if none. Never invent. A replacement (החלפה) is not an exclusion. Never private notes, prices, or the raw transcript.',
                },
                clientSentence: {
                  type: ['string', 'null'],
                  description:
                    'One short customer-facing job description. No prices, no currency, no transcript quote. Null if they did not say one. Never invent a lump-sum note.',
                },
              },
              required: ['items'],
            },
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: 'create_quote_items' } },
    });
    mappingResponse = completion;

    // f) Parse response — narrow type to function tool call
    const rawToolCall = completion.choices[0]?.message.tool_calls?.[0];
    if (!rawToolCall) {
      throw new Error('GPT-4o returned no tool call');
    }
    // ChatCompletionMessageToolCall is ChatCompletionMessageFunctionToolCall | ChatCompletionMessageCustomToolCall
    // We always use function tool_choice so this will be a function tool call
    const toolCall = rawToolCall as ChatCompletionMessageFunctionToolCall;
    const parsed = JSON.parse(toolCall.function.arguments) as VoiceExtractResult;
    const extractedItems: AILineItem[] = Array.isArray(parsed.items) ? parsed.items : [];
    const parsedHours = parseSpokenHours(parsed.spokenHours);
    const supplemented = supplementSpokenExtract(transcript, extractedItems, parsedHours, catalogItems);
    const aiItems = supplemented.items;
    const spokenHours = supplemented.spokenHours;
    const customerCopy = splitVoiceCustomerCopy(
      { clientSentence: parsed.clientSentence, assumptions: parsed.assumptions },
      transcript,
    );
    clientSentence = customerCopy.clientSentence;
    exclusions = customerCopy.exclusions;

    // g) Validate catalog IDs — only UUID-shaped values may hit the uuid column.
    const aiItemIds = filterUuidCatalogIds(
      aiItems
        .map((i) => i.catalogItemId)
        .filter((id): id is string => typeof id === 'string'),
    );
    let validCatalogItems: CatalogItemRow[] = [];
    if (aiItemIds.length > 0) {
      const validationResult = await query(
        `SELECT id, name, unit, unit_price_cents FROM catalog_items WHERE contractor_id = $1 AND id = ANY($2::uuid[]) AND is_archived = false`,
        [contractorId, aiItemIds]
      );
      validCatalogItems = validationResult.rows as CatalogItemRow[];
    }

    // h-i) Build catalog + adhoc lines, then attach prices
    // (spoken sell → catalog SKU → exact rate-card → computed labor →
    //  computed material cost×markup → blank)
    const { lineItems, totalCents } = await validateAndBuildLineItemsAsync(
      aiItems,
      validCatalogItems,
      {
        trade: contractorTrade,
        hourlyRateCents,
        markupPercent,
        spokenHours,
        transcript,
        lookupRateCard: ({ name, unit, trade }) =>
          lookupExactRateCardCents(query, {
            contractorId,
            name,
            unit,
            trade,
          }),
      },
    );

    const attached = attachVoiceRooms(lineItems, () => randomUUID());
    builtLineItems = attached.lines;
    builtTotalCents = totalCents;
    builtRoomsJson =
      attached.rooms.length > 0 ? JSON.stringify(attached.rooms) : null;

    const committed = await commitVoiceQuote({
      quoteId,
      jobId: job.id,
      lineItems: attached.lines,
      status: 'draft_local',
      totalCents,
      failureStage: null,
      clientSentence,
      exclusions,
      roomsJson: builtRoomsJson,
    });
    if (!committed) {
      log('info', { msg: 'voice_result_discarded', quoteId, jobId: job.id });
      await deleteVoiceAudio(r2Key, quoteId, job.id);
      return;
    }

    // PII: delete audio only after a durable success so retries still have the object.
    await deleteVoiceAudio(r2Key, quoteId, job.id);
  } catch (err) {
    log('error', {
      msg: 'voice_process_failed',
      quoteId,
      jobId: job.id,
      error: errorSummary(err),
    });

    // AI failure is not an SMS send failure (failed_send).
    // A stale job must not mark the newer draft failed, and must not be retried.
    let stale = false;
    try {
      if (stage === 'mapping' && builtLineItems && builtLineItems.length > 0) {
        const flagged = flagPartialMappingLines(builtLineItems);
        try {
          const partial = await commitVoiceQuote({
            quoteId,
            jobId: job.id,
            lineItems: flagged,
            status: 'ai_failed',
            totalCents: builtTotalCents,
            failureStage: 'mapping',
            clientSentence,
            exclusions,
            roomsJson: builtRoomsJson,
          });
          if (!partial) stale = true;
        } catch (partialErr) {
          log('error', {
            msg: 'voice_partial_draft_failed',
            quoteId,
            jobId: job.id,
            error: errorSummary(partialErr),
          });
          const marked = await markQuoteAiFailed(query, quoteId, 'mapping', job.id);
          if (!marked) stale = true;
        }
      } else {
        const marked = await markQuoteAiFailed(query, quoteId, stage, job.id);
        if (!marked) stale = true;
      }
    } catch (updateErr) {
      log('error', {
        msg: 'voice_ai_failed_status_update_failed',
        quoteId,
        jobId: job.id,
        error: errorSummary(updateErr),
      });
    }

    if (stale) {
      log('info', { msg: 'voice_result_discarded', quoteId, jobId: job.id });
      return;
    }
    throw err;
  } finally {
    log('info', buildVoiceCostLog({
      quoteId,
      jobId: job.id,
      audioDurationSeconds: readAudioDurationSeconds(transcriptionResponse),
      transcriptionUsage: readTranscriptionUsage(transcriptionResponse),
      mappingUsage: readMappingUsage(mappingResponse),
    }));
  }
}
