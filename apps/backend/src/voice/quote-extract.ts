/**
 * Shared quote-extraction prompt and function schema.
 *
 * Both providers send this tool. Request fields that grok-4.3 rejects
 * (temperature, penalties, logprobs, stop) are not included. grok-4.3
 * reasons by default; `reasoning_effort: "none"` is sent only for that
 * model so the forced function call is the completion. Other xAI models
 * do not accept the field.
 */

import { voiceUnitRule, type UnitSystem } from "../money/currency.js";
import type { VoiceExtractResult } from "../types/voice.js";
import {
  usesGrok43ReasoningSwitch,
  type VoiceProvider,
} from "./voice-provider.js";

export const QUOTE_EXTRACT_TOOL_NAME = "create_quote_items";

export type VoiceCatalogListing = { id: string; name: string; unit: string };

const QUOTE_EXTRACT_TOOL = {
  type: "function",
  function: {
    name: QUOTE_EXTRACT_TOOL_NAME,
    description: "Return extracted quote line items (catalog match optional). Do not invent prices.",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              catalogItemId: {
                type: "string",
                description: "Exact catalog UUID when mapped. Omit or empty if the line is adhoc.",
              },
              name: {
                type: "string",
                description: "Spoken line name. Required when catalogItemId is omitted.",
              },
              quantity: {
                type: "number",
                exclusiveMinimum: 0,
                description:
                  'Spoken quantity, separate from the price. Labor hours may be fractional (half an hour is 0.5). Do not round 0.5 up to 1. Do not invent 0.5. A labour amount with no hours is quantity 1, not 0.5. Hebrew שלושה שקעים / "3 שקעים" is quantity 3, not 3.20.',
              },
              unit: {
                type: "string",
                enum: ["each", "hour", "meter", "sqm", "foot", "sqft", "job"],
                description:
                  "Spoken unit. Imperial contractors: foot for cable, hour for labor when they said hours. Metric contractors: meter unless they said feet. A labour amount with no hours is job, not hour. Half an hour of labour with no price is hour.",
              },
              spokenUnitPriceCents: {
                type: ["integer", "null"],
                minimum: 1,
                description:
                  'Integer cents the contractor said as a sell/charge price, including labour ("labour 100" or "labour one hundred" → 10000, "2 hours at 100" → 10000, "100 per hour" → 10000, "מאה עשרים שקל" → 12000, "מאתיים שקל לשעה" → 20000). Null/omit if they did not say a sell price. NEVER guess. NEVER put supplier cost here. NEVER merge quantity and price into one decimal (3 and 120 are not 3.20). A spoken labour price beats the saved hourly rate.',
              },
              spokenMaterialCostCents: {
                type: ["integer", "null"],
                minimum: 1,
                description:
                  "Integer cents the contractor said or typed as a supplier/material cost, not the sell price. Null/omit if they did not name a cost. NEVER guess.",
              },
              confidence: {
                type: "number",
                minimum: 0,
                maximum: 1,
                description: "How well the transcript supports this line",
              },
              room: {
                type: ["string", "null"],
                description:
                  "Room or zone the contractor named for this line. Null/omit if they did not name a room. NEVER invent.",
              },
            },
            required: ["name", "quantity", "unit", "confidence"],
          },
        },
        spokenHours: {
          type: ["number", "null"],
          exclusiveMinimum: 0,
          description:
            'Hours the contractor said for the job. Half an hour is 0.5. Null/omit if they did not say hours. "labour 100" is NOT hours. NEVER guess and NEVER use 0.5 unless they said half an hour or 30 minutes. Do not round 0.5 up to 1.',
        },
        assumptions: {
          type: "array",
          items: { type: "string" },
          description:
            "Client-facing exclusions or assumptions the contractor said (not included / לא כולל). Empty if none. Never invent. A replacement (החלפה) is not an exclusion. Never private notes, prices, or the raw transcript.",
        },
        clientSentence: {
          type: ["string", "null"],
          description:
            "One short customer-facing job description. No prices, no currency, no transcript quote. Null if they did not say one. Never invent a lump-sum note.",
        },
      },
      required: ["items"],
    },
  },
} as const;

export type QuoteChatBody = {
  model: string;
  messages: Array<{ role: "system" | "user"; content: string }>;
  tools: [typeof QUOTE_EXTRACT_TOOL];
  tool_choice: { type: "function"; function: { name: typeof QUOTE_EXTRACT_TOOL_NAME } };
  parallel_tool_calls: false;
  reasoning_effort?: "none";
};

export function quoteExtractSystemPrompt(
  catalogItems: VoiceCatalogListing[],
  unitSystem: UnitSystem | null,
): string {
  return `You extract quote line items from a trade contractor's spoken job description. Catalog (map to these IDs only when the spoken work clearly matches): ${JSON.stringify(catalogItems.map((item) => ({ id: item.id, name: item.name, unit: item.unit })))}.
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
- Do not add catalog items they did not mention.`;
}

export function buildQuoteChatBody(input: {
  provider: VoiceProvider;
  model: string;
  transcript: string;
  catalogItems: VoiceCatalogListing[];
  unitSystem: UnitSystem | null;
}): QuoteChatBody {
  const body: QuoteChatBody = {
    model: input.model,
    messages: [
      {
        role: "system",
        content: quoteExtractSystemPrompt(input.catalogItems, input.unitSystem),
      },
      { role: "user", content: input.transcript },
    ],
    tools: [QUOTE_EXTRACT_TOOL],
    tool_choice: { type: "function", function: { name: QUOTE_EXTRACT_TOOL_NAME } },
    parallel_tool_calls: false,
  };
  if (input.provider === "xai" && usesGrok43ReasoningSwitch(input.model)) {
    body.reasoning_effort = "none";
  }
  return body;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function toolName(call: Record<string, unknown>): string | undefined {
  const fn = call["function"];
  if (isRecord(fn) && typeof fn["name"] === "string") return fn["name"];
  if (typeof call["name"] === "string") return call["name"];
  return undefined;
}

function toolArguments(call: Record<string, unknown>): unknown {
  const fn = call["function"];
  if (isRecord(fn) && "arguments" in fn) return fn["arguments"];
  if ("arguments" in call) return call["arguments"];
  return undefined;
}

/** Chat-completions tool call. Arguments may be a JSON string or an object. */
export function readVoiceExtractResult(completion: unknown): VoiceExtractResult {
  if (!isRecord(completion) || !Array.isArray(completion["choices"])) {
    throw new Error("Voice model returned no tool call");
  }
  const choice = completion["choices"][0];
  const message = isRecord(choice) ? choice["message"] : undefined;
  const toolCalls = isRecord(message) ? message["tool_calls"] : undefined;
  if (!Array.isArray(toolCalls)) {
    throw new Error("Voice model returned no tool call");
  }
  const calls = toolCalls.filter(isRecord);
  const match =
    calls.find((call) => toolName(call) === QUOTE_EXTRACT_TOOL_NAME) ??
    calls.find((call) => toolName(call) !== undefined);
  if (!match) throw new Error("Voice model returned no tool call");
  const args = toolArguments(match);
  let parsed: unknown;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args) as unknown;
    } catch {
      throw new Error("Voice model returned a tool call that is not JSON");
    }
  } else if (isRecord(args)) {
    parsed = args;
  } else {
    throw new Error("Voice model returned a tool call that is not JSON");
  }
  if (!isRecord(parsed)) {
    throw new Error("Voice model returned a tool call that is not JSON");
  }
  return parsed as unknown as VoiceExtractResult;
}
