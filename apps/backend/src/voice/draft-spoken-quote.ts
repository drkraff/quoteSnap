import { customerUnitLabel } from "../catalog/units.js";
import { formatMoneyCents, type CurrencyCode } from "../money/currency.js";
import { formatApprovalLineMoney } from "../quotes/approval-page.js";
import { capitalizeItemName } from "../quotes/customer-fields.js";
import type { VoiceExtractResult } from "../types/voice.js";
import { parseSpokenHours } from "../workers/voice-price-attach.js";
import {
  validateAndBuildLineItems,
  type CatalogItemRow,
  type ValidatedLineItem,
} from "../workers/voice-validation.js";
import { supplementSpokenExtract } from "./spoken-extract.js";
import { completeVoiceExtract, type VoiceFetch } from "./voice-client.js";
import { chatCompletionsUrl } from "./voice-provider.js";

export type SpokenDraftCatalogItem = {
  id: string;
  name: string;
  unit: string;
  unitPriceCents: number | null;
};

export type SpokenDraftInput = {
  transcript: string;
  model: VoiceExtractResult;
  currencyCode: CurrencyCode;
  hourlyRateCents: number | null;
  catalog: SpokenDraftCatalogItem[];
};

export type SpokenDraftLine = {
  catalogItemId: string | null;
  name: string;
  quantity: number;
  unit: string | null;
  unitPriceCents: number | null;
  priceSource: ValidatedLineItem["priceSource"];
  confidence: number;
};

export type SpokenDraft = {
  text: string;
  totalCents: number;
  lineItems: SpokenDraftLine[];
};

function trimTrailingZeros(quantity: number): string {
  const text = String(quantity);
  if (!text.includes(".")) return text;
  return text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function quantityLabel(quantity: number, unit: string | null): string {
  const text = trimTrailingZeros(quantity);
  const label = customerUnitLabel(unit);
  if (label === "") return text;
  return `${text} ${label}`;
}

function amountCents(unitPriceCents: number | null, quantity: number): number | null {
  if (
    typeof unitPriceCents !== "number" ||
    !Number.isFinite(unitPriceCents) ||
    unitPriceCents <= 0
  ) {
    return null;
  }
  if (!Number.isFinite(quantity)) return null;
  return Math.round(unitPriceCents * quantity);
}

function printedQuote(
  lineItems: ValidatedLineItem[],
  totalCents: number,
  currency: CurrencyCode,
): string {
  const lines = lineItems.map((line) =>
    [
      capitalizeItemName(line.name),
      quantityLabel(line.quantity, line.unit),
      formatApprovalLineMoney(line.unitPriceCents, currency),
      formatApprovalLineMoney(amountCents(line.unitPriceCents, line.quantity), currency),
    ].join(" | "),
  );
  lines.push(`Subtotal | ${formatMoneyCents(totalCents, currency)}`);
  return `${lines.join("\n")}\n`;
}

function catalogRows(catalog: SpokenDraftCatalogItem[]): CatalogItemRow[] {
  return catalog.map((item) => ({
    id: item.id,
    name: item.name,
    unit: item.unit,
    unit_price_cents: item.unitPriceCents ?? 0,
  }));
}

function toolCompletion(args: unknown): unknown {
  return {
    id: "chatcmpl-voice-sample",
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_voice_sample",
              type: "function",
              function: { name: "create_quote_items", arguments: args },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
  };
}

function requestUrl(input: Parameters<VoiceFetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export async function draftSpokenQuote(input: SpokenDraftInput): Promise<SpokenDraft> {
  const fetchImpl: VoiceFetch = async (request) => {
    const url = requestUrl(request);
    if (url !== chatCompletionsUrl("xai")) {
      throw new Error(`fixture fetch refused ${url}`);
    }
    return new Response(JSON.stringify(toolCompletion(input.model)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const listings = input.catalog.map((item) => ({
    id: item.id,
    name: item.name,
    unit: item.unit,
  }));
  const completion = await completeVoiceExtract({
    provider: "xai",
    apiKey: "fixture",
    model: "grok-4.3",
    transcript: input.transcript,
    catalogItems: listings,
    unitSystem: input.currencyCode === "USD" ? "imperial" : "metric",
    fetchImpl,
  });
  const supplemented = supplementSpokenExtract(
    input.transcript,
    completion.parsed.items,
    parseSpokenHours(completion.parsed.spokenHours),
    listings,
  );
  const priced = validateAndBuildLineItems(supplemented.items, catalogRows(input.catalog), {
    lookupRateCard: () => null,
    hourlyRateCents: input.hourlyRateCents,
    markupPercent: null,
    spokenHours: supplemented.spokenHours,
    transcript: input.transcript,
  });
  return {
    text: printedQuote(priced.lineItems, priced.totalCents, input.currencyCode),
    totalCents: priced.totalCents,
    lineItems: priced.lineItems.map((line) => ({
      catalogItemId: line.catalogItemId,
      name: line.name,
      quantity: line.quantity,
      unit: line.unit,
      unitPriceCents: line.unitPriceCents,
      priceSource: line.priceSource,
      confidence: line.confidence,
    })),
  };
}
