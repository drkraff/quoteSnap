import type { CurrencyCode } from "../money/currency.js";
import type { VoiceExtractResult } from "../types/voice.js";
import { draftSpokenQuote, type SpokenDraftCatalogItem } from "./draft-spoken-quote.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readCurrency(value: unknown): CurrencyCode {
  if (value === "ILS" || value === "USD") return value;
  throw new Error("currencyCode must be ILS or USD");
}

function readHourly(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("hourlyRateCents must be a number or null");
  }
  return value;
}

function readCatalog(value: unknown): SpokenDraftCatalogItem[] {
  if (!Array.isArray(value)) throw new Error("catalog must be an array");
  return value.map((item, index) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.unit !== "string" ||
      (item.unitPriceCents != null && typeof item.unitPriceCents !== "number")
    ) {
      throw new Error(`catalog[${index}] needs id, name, and unit`);
    }
    return {
      id: item.id,
      name: item.name,
      unit: item.unit,
      unitPriceCents: typeof item.unitPriceCents === "number" ? item.unitPriceCents : null,
    };
  });
}

function readModel(value: unknown): VoiceExtractResult {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new Error("model.items must be an array");
  }
  return value as unknown as VoiceExtractResult;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function runDraftSpokenQuoteCli(stdin: string): Promise<string> {
  const parsed: unknown = JSON.parse(stdin);
  if (!isRecord(parsed) || typeof parsed.transcript !== "string") {
    throw new Error("transcript must be a string");
  }
  const draft = await draftSpokenQuote({
    transcript: parsed.transcript,
    model: readModel(parsed.model),
    currencyCode: readCurrency(parsed.currencyCode),
    hourlyRateCents: readHourly(parsed.hourlyRateCents),
    catalog: readCatalog(parsed.catalog),
  });
  return `${JSON.stringify(draft)}\n`;
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  (entry.endsWith("draft-spoken-quote-main.ts") || entry.endsWith("draft-spoken-quote-main.js"))
) {
  readStdin()
    .then((stdin) => runDraftSpokenQuoteCli(stdin))
    .then((json) => {
      process.stdout.write(json);
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
