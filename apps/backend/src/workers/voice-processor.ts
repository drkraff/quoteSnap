import { PgBoss } from 'pg-boss';
import type { Job } from 'pg-boss';
import { query, withTransaction } from '../db/connection.js';
import { getFromR2, deleteFromR2 } from '../services/r2.js';
import type { VoiceJobData, AILineItem } from '../types/voice.js';
import {
  lookupExactRateCardCents,
  parseSignupMarkupPercent,
  parseSpokenHours,
} from './voice-price-attach.js';
import { filterUuidCatalogIds, validateAndBuildLineItemsAsync } from './voice-validation.js';
import type { CatalogItemRow, ValidatedLineItem } from './voice-validation.js';
import { resolveWhisperLanguage } from './whisper-language.js';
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
import { parseUnitSystem } from '../money/currency.js';
import { errorSummary, log } from '../log/logger.js';
import {
  buildVoiceCostLog,
  readAudioDurationSeconds,
  readMappingUsage,
  readTranscriptionUsage,
} from '../voice/voice-cost.js';
import { completeVoiceExtract, transcribeVoiceAudio } from '../voice/voice-client.js';
import {
  resolveVoiceProvider,
  voiceApiKey,
  voiceApiKeyName,
  voiceModelsForProvider,
} from '../voice/voice-provider.js';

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
  let transcriptionModel = 'unconfigured';
  let mappingModel = 'unconfigured';

  try {
    const provider = resolveVoiceProvider(process.env);
    if (provider) {
      const models = voiceModelsForProvider(provider, process.env);
      transcriptionModel = models.transcription;
      mappingModel = models.mapping;
    }

    // Drop a re-record's previous job, or a job whose quote already left the
    // voice pipeline, before spending a transcription call. voice_job_id is the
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

    // Catalog names and the contractor's rate are independent reads.
    // Country is needed before transcription so an Israeli account is not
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

    // b) Transcribe.
    // WHISPER_LANGUAGE overrides. Unset follows the account (IL → he).
    // Empty string opts into auto-detect. xAI omits format for Hebrew.
    // If xAI rejects Hebrew and OPENAI_API_KEY is set, this transcription
    // uses Whisper. Extraction stays on the selected provider.
    if (!provider) {
      throw new Error('VOICE_PROVIDER must be xai or openai');
    }
    const apiKey = voiceApiKey(process.env, provider);
    if (!apiKey) {
      throw new Error(`Voice provider ${provider} is missing ${voiceApiKeyName(provider)}`);
    }
    const whisperLanguage = resolveWhisperLanguage(process.env['WHISPER_LANGUAGE'], {
      countryCode: typeof contractorRow?.country_code === 'string' ? contractorRow.country_code : null,
      currencyCode: typeof contractorRow?.currency_code === 'string' ? contractorRow.currency_code : null,
    });
    const transcription = await transcribeVoiceAudio({
      provider,
      apiKey,
      audio: audioBuffer,
      language: whisperLanguage,
      openaiApiKey: provider === 'xai' ? voiceApiKey(process.env, 'openai') : null,
    });
    if (transcription.model !== transcriptionModel) {
      log('info', {
        msg: 'voice_transcription_fallback',
        quoteId,
        jobId: job.id,
        transcriptionModel: transcription.model,
      });
    }
    transcriptionModel = transcription.model;
    transcriptionResponse = transcription.raw;
    const transcript = transcription.text;
    // PII: do not log transcript text (CONTEXT invariant 11). Length only.
    log('info', {
      msg: 'voice_transcript',
      quoteId,
      jobId: job.id,
      transcriptChars: transcript.length,
    });

    stage = 'mapping';

    // Audio stays in R2 until extraction and the DB write succeed so retries can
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

    // e) Tool call — extract lines; never ask the model for a guessed price.
    const completion = await completeVoiceExtract({
      provider,
      apiKey,
      model: mappingModel,
      transcript,
      catalogItems,
      unitSystem,
    });
    mappingResponse = completion.raw;
    const parsed = completion.parsed;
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
      transcriptionModel,
      mappingModel,
    }));
  }
}
