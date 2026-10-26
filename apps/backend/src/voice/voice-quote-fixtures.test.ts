import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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

type FixtureCatalogItem = {
  id: string;
  name: string;
  unit: string;
  unitPriceCents: number | null;
};

type VoiceFixtureSettings = {
  currencyCode: CurrencyCode;
  hourlyRateCents: number | null;
  catalog: FixtureCatalogItem[];
};

type VoiceFixture = {
  id: string;
  transcript: string;
  model: VoiceExtractResult;
  settings: VoiceFixtureSettings;
  quotePath: string;
};

function quoteTextSerializer(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("quote snapshot expects printed text");
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readJson(path: string, id: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (err) {
    const message = err instanceof Error ? err.message : "invalid JSON";
    throw new Error(`${id} ${message}`);
  }
}

function fileIn(folder: URL, name: string): string {
  return fileURLToPath(new URL(name, folder));
}

function readTranscript(path: string): string {
  const text = readFileSync(path, "utf8");
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function readCurrency(value: unknown, id: string): CurrencyCode {
  if (value == null) return "ILS";
  if (value === "ILS" || value === "USD") return value;
  throw new Error(`${id} currencyCode must be ILS or USD`);
}

function readHourlyRateCents(value: unknown, id: string): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${id} hourlyRateCents must be a number or null`);
  }
  return value;
}

function readOptionalCents(value: unknown, id: string, index: number): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${id} catalog[${index}] unitPriceCents must be a number or null`);
  }
  return value;
}

function readCatalog(value: unknown, id: string): FixtureCatalogItem[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`${id} catalog must be an array`);
  }
  return value.map((item, index) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.unit !== "string"
    ) {
      throw new Error(`${id} catalog[${index}] needs id, name, and unit strings`);
    }
    return {
      id: item.id,
      name: item.name,
      unit: item.unit,
      unitPriceCents: readOptionalCents(item.unitPriceCents, id, index),
    };
  });
}

function readSettings(folder: URL, id: string): VoiceFixtureSettings {
  const path = fileIn(folder, "settings.json");
  if (!existsSync(path)) {
    return { currencyCode: "ILS", hourlyRateCents: null, catalog: [] };
  }
  const parsed = readJson(path, id);
  if (!isRecord(parsed)) {
    throw new Error(`${id} settings.json must be an object`);
  }
  return {
    currencyCode: readCurrency(parsed.currencyCode, id),
    hourlyRateCents: readHourlyRateCents(parsed.hourlyRateCents, id),
    catalog: readCatalog(parsed.catalog, id),
  };
}

function isVoiceExtractResult(value: unknown): value is VoiceExtractResult {
  return isRecord(value) && Array.isArray(value.items) && value.items.every(isRecord);
}

function readModel(path: string, id: string): VoiceExtractResult {
  const parsed = readJson(path, id);
  if (!isVoiceExtractResult(parsed)) {
    throw new Error(`${id} model.json items must be an array`);
  }
  return parsed;
}

function loadFixture(folder: URL, id: string): VoiceFixture {
  const transcriptPath = fileIn(folder, "transcript.txt");
  const modelPath = fileIn(folder, "model.json");
  if (!existsSync(transcriptPath) || !existsSync(modelPath)) {
    throw new Error(`${id} needs transcript.txt and model.json`);
  }
  return {
    id,
    transcript: readTranscript(transcriptPath),
    model: readModel(modelPath, id),
    settings: readSettings(folder, id),
    quotePath: fileIn(folder, "quote.txt"),
  };
}

function loadVoiceQuoteFixtures(dir: URL): VoiceFixture[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((id) => loadFixture(new URL(`${id}/`, dir), id));
}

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

function catalogRows(catalog: FixtureCatalogItem[]): CatalogItemRow[] {
  return catalog.map((item) => ({
    id: item.id,
    name: item.name,
    unit: item.unit,
    unit_price_cents: item.unitPriceCents ?? 0,
  }));
}

function toolCompletion(args: unknown): unknown {
  return {
    id: "chatcmpl-test",
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_test",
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function requestUrl(input: Parameters<VoiceFetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

async function printVoiceQuote(fixture: VoiceFixture): Promise<string> {
  const fetchImpl: VoiceFetch = async (input) => {
    const url = requestUrl(input);
    if (url !== chatCompletionsUrl("xai")) {
      throw new Error(`fixture fetch refused ${url}`);
    }
    return jsonResponse(toolCompletion(fixture.model));
  };
  const listings = fixture.settings.catalog.map((item) => ({
    id: item.id,
    name: item.name,
    unit: item.unit,
  }));
  const completion = await completeVoiceExtract({
    provider: "xai",
    apiKey: "fixture",
    model: "grok-4.3",
    transcript: fixture.transcript,
    catalogItems: listings,
    unitSystem: null,
    fetchImpl,
  });
  const supplemented = supplementSpokenExtract(
    fixture.transcript,
    completion.parsed.items,
    parseSpokenHours(completion.parsed.spokenHours),
    listings,
  );
  const priced = validateAndBuildLineItems(supplemented.items, catalogRows(fixture.settings.catalog), {
    lookupRateCard: () => null,
    hourlyRateCents: fixture.settings.hourlyRateCents,
    markupPercent: null,
    spokenHours: supplemented.spokenHours,
    transcript: fixture.transcript,
  });
  return printedQuote(priced.lineItems, priced.totalCents, fixture.settings.currencyCode);
}

const fixturesDir = new URL("./fixtures/", import.meta.url);

for (const fixture of loadVoiceQuoteFixtures(fixturesDir)) {
  test(fixture.id, async (t) => {
    const printed = await printVoiceQuote(fixture);
    t.assert.fileSnapshot(printed, fixture.quotePath, {
      serializers: [quoteTextSerializer],
    });
  });
}
