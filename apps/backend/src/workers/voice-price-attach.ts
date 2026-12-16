import {
  isStorableHours,
  isStorableNonNegativeCents,
  isStorableQuantity,
} from "../quotes/integer-money.js";
import { lookupRateCardEntry, type RateCardQueryFn } from "../rate-card/upsert.js";
import { canonicalVoiceUnit, rateCardNameLookupKeys } from "../rate-card/voice-match.js";
import type { BuiltVoiceLine, PriceSource, ValidatedLineItem } from "./voice-validation.js";

export type RateCardCentsLookup = (args: {
  name: string;
  unit: string;
  trade: string | null;
}) => number | null | Promise<number | null>;

export const SYNTHESIZED_LABOR_NAME = "Labor";

function isPositiveCents(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Signup markup is 0–100 inclusive. Null/invalid means do not compute a material sell price. */
export function parseSignupMarkupPercent(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
    return null;
  }
  return value;
}

/**
 * Sell cents from a known material cost and signup markup %. Integer cents,
 * rounded. Markup 0 is a real rate (sell = cost). Does not invent a cost.
 */
export function computeMaterialSellCents(
  costCents: number,
  markupPercent: number,
): number | null {
  if (!isPositiveCents(costCents)) {
    return null;
  }
  if (!Number.isInteger(markupPercent) || markupPercent < 0 || markupPercent > 100) {
    return null;
  }
  // Half-up integer cents. Float Math.round(cost * (1 + markup/100)) under-rounds
  // 50 × 15% to 57; floor((cost * (100 + markup) + 50) / 100) is 58.
  const numerator = costCents * (100 + markupPercent) + 50;
  if (!Number.isSafeInteger(numerator)) {
    return null;
  }
  const sell = Math.floor(numerator / 100);
  if (!isStorableNonNegativeCents(sell) || sell <= 0) {
    return null;
  }
  return sell;
}

export function parseSpokenHours(value: unknown): number | null {
  if (isStorableQuantity(value) || isStorableHours(value)) {
    return value;
  }
  return null;
}

/** Labor is an hour-unit line. Material cost × markup is never applied to hour lines. */
export function isLaborVoiceLine(line: { unit: string | null }): boolean {
  return canonicalVoiceUnit(line.unit) === "hour";
}

/**
 * If the contractor spoke job hours and no hour-unit line exists, add a Labor
 * line so attach can fill hours × hourly. Does not invent a price.
 */
export function ensureLaborLineFromSpokenHours(
  lines: BuiltVoiceLine[],
  spokenHours: number | null,
): BuiltVoiceLine[] {
  const hours = parseSpokenHours(spokenHours);
  if (hours == null) {
    return lines;
  }
  if (lines.some(isLaborVoiceLine)) {
    return lines;
  }
  return [
    ...lines,
    {
      catalogItemId: null,
      name: SYNTHESIZED_LABOR_NAME,
      quantity: hours,
      quantitySource: "heard",
      unit: "hour",
      spokenUnitPriceCents: null,
      spokenMaterialCostCents: null,
      catalogUnitPriceCents: null,
      confidence: Number.isInteger(hours) ? 0.8 : 0.9,
      roomName: null,
    },
  ];
}

/**
 * Spoken sell wins; mapped SKU uses catalog cents; otherwise exact rate-card;
 * otherwise labor hours × signup hourly, and only when no labour sell price
 * was spoken; otherwise material = spoken/typed cost × (1 + signup markup/100);
 * otherwise blank. Never uses trade defaults or an LLM price field.
 * Markup without a cost does not invent a SKU price. Cost without markup
 * is not treated as a sell price.
 */
export function attachOneVoicePrice(
  line: BuiltVoiceLine,
  rateCardCents: number | null,
  hourlyRateCents: number | null = null,
  markupPercent: number | null = null,
): { unitPriceCents: number | null; priceSource: PriceSource } {
  if (isPositiveCents(line.spokenUnitPriceCents)) {
    return { unitPriceCents: line.spokenUnitPriceCents, priceSource: "spoken" };
  }
  if (line.catalogItemId && isPositiveCents(line.catalogUnitPriceCents)) {
    return { unitPriceCents: line.catalogUnitPriceCents, priceSource: "catalog" };
  }
  if (isPositiveCents(rateCardCents)) {
    return { unitPriceCents: rateCardCents, priceSource: "learned" };
  }
  // Signup hourly fills an hour line only after a spoken sell price, catalog
  // price, and exact rate-card miss. "labour 100" is a spoken sell price
  // (see supplementSpokenExtract) and must not land here.
  if (isLaborVoiceLine(line) && isPositiveCents(hourlyRateCents)) {
    return { unitPriceCents: hourlyRateCents, priceSource: "computed" };
  }
  if (!isLaborVoiceLine(line)) {
    const markup = parseSignupMarkupPercent(markupPercent);
    if (markup != null && isPositiveCents(line.spokenMaterialCostCents)) {
      const sell = computeMaterialSellCents(line.spokenMaterialCostCents, markup);
      if (sell != null) {
        return { unitPriceCents: sell, priceSource: "computed" };
      }
    }
  }
  return { unitPriceCents: null, priceSource: "unknown" };
}

export function voiceLineNeedsRateCard(line: BuiltVoiceLine): boolean {
  if (isPositiveCents(line.spokenUnitPriceCents)) {
    return false;
  }
  if (line.catalogItemId && isPositiveCents(line.catalogUnitPriceCents)) {
    return false;
  }
  return canonicalVoiceUnit(line.unit) !== null;
}

/**
 * Learned cents for a spoken line. The stored rate-card key stays exact.
 * The spoken unit is folded to the catalog unit (Foot, feet, ft, ').
 * The spoken name is tried as said, then as the other singular/plural
 * ("socket" / "sockets"), trade first and then the blank trade key.
 */
export async function lookupExactRateCardCents(
  queryFn: RateCardQueryFn,
  args: { contractorId: string; name: string; unit: string; trade: string | null },
): Promise<number | null> {
  const unit = canonicalVoiceUnit(args.unit);
  if (!unit) {
    return null;
  }
  const names = rateCardNameLookupKeys(args.name);
  if (names.length === 0) {
    return null;
  }

  const tryLookup = async (name: string, trade: string | null): Promise<number | null> => {
    const outcome = await lookupRateCardEntry(queryFn, {
      contractorId: args.contractorId,
      query: trade ? { name, unit, trade } : { name, unit },
    });
    if (outcome.status !== 200 || outcome.json.entry == null) {
      return null;
    }
    const cents = outcome.json.entry.unitPriceCents;
    return isPositiveCents(cents) ? cents : null;
  };

  for (const name of names) {
    const hit = await tryLookup(name, args.trade);
    if (hit != null) return hit;
  }
  if (args.trade) {
    for (const name of names) {
      const hit = await tryLookup(name, null);
      if (hit != null) return hit;
    }
  }
  return null;
}

export async function attachVoiceLinePrices(
  lines: BuiltVoiceLine[],
  lookupRateCard: RateCardCentsLookup,
  trade: string | null = null,
  hourlyRateCents: number | null = null,
  markupPercent: number | null = null,
): Promise<ValidatedLineItem[]> {
  // Exact lookups are independent. Line order stays the input order even
  // when a later line's query returns first. The trade-then-blank fallback
  // inside one lookup stays sequential.
  const rateCardCents = await Promise.all(
    lines.map(async (line) => {
      if (!voiceLineNeedsRateCard(line) || !line.unit) return null;
      return (
        (await lookupRateCard({
          name: line.name,
          unit: line.unit,
          trade,
        })) ?? null
      );
    }),
  );
  return lines.map((line, index) => {
    const attached = attachOneVoicePrice(
      line,
      rateCardCents[index] ?? null,
      hourlyRateCents,
      markupPercent,
    );
    return {
      catalogItemId: line.catalogItemId,
      name: line.name,
      quantity: line.quantity,
      quantitySource: line.quantitySource,
      unit: line.unit,
      unitPriceCents: attached.unitPriceCents,
      priceSource: attached.priceSource,
      confidence: line.confidence,
      roomName: line.roomName,
    };
  });
}

export function snapshotUnitPriceCents(unitPriceCents: number | null): number {
  return unitPriceCents == null ? 0 : unitPriceCents;
}

export function totalCentsFromPricedLines(
  lines: Array<{ quantity: number; unitPriceCents: number | null }>,
): number {
  return lines.reduce(
    (sum, item) =>
      sum + Math.round(item.quantity * snapshotUnitPriceCents(item.unitPriceCents)),
    0,
  );
}
