/**
 * Fill gaps the model drops from a contractor's own words.
 * Spoken sell prices, lump sums, labour amounts, and half hours come only
 * from the transcript. Nothing is invented when the words are not there.
 * A labour amount with no hours is a lump sell price, not a guessed 0.5h,
 * and it is not replaced by the saved hourly rate.
 */

import { parseCatalogUnit } from "../catalog/units.js";
import { POSTGRES_INTEGER_MAX } from "../quotes/integer-money.js";
import type { AILineItem } from "../types/voice.js";
import { applyHebrewSpokenExtract, type VoiceCatalogHint } from "./hebrew-spoken.js";
import { SYNTHESIZED_LABOR_NAME, parseSpokenHours } from "../workers/voice-price-attach.js";

const CURRENCY =
  "(?:shekels?|shekel|nis|dollars?|bucks|₪|\\$)";

type Span = { start: number; end: number };

function overlaps(spans: Span[], start: number, end: number): boolean {
  return spans.some((span) => start < span.end && end > span.start);
}

function centsFromAmount(raw: string): number | null {
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  const cents = Math.round(amount * 100);
  if (!Number.isInteger(cents) || cents <= 0 || cents > POSTGRES_INTEGER_MAX) {
    return null;
  }
  return cents;
}

function stem(token: string): string {
  return token.length > 3 && token.endsWith("s") ? token.slice(0, -1) : token;
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map(stem)
    .filter((token) => token.length >= 4);
}

function isHourLine(item: AILineItem): boolean {
  return parseCatalogUnit(item.unit) === "hour";
}

function namesMatch(lineName: string, phrase: string): boolean {
  const phraseTokens = tokens(phrase);
  if (phraseTokens.length === 0) {
    return false;
  }
  const lineTokens = new Set(tokens(lineName));
  return phraseTokens.some((token) => lineTokens.has(token));
}

function cleanLumpName(raw: string): string {
  let name = raw.split(/[.,;]/)[0] ?? raw;
  name = name.replace(/\b(and\s+)?(labou?r|hours?|hrs?)\b.*$/i, "");
  name = name.replace(/^(for|the|a|an)\s+/i, "");
  name = name.replace(/\s+/g, " ").trim();
  if (name.length > 80) {
    name = name.slice(0, 80).trim();
  }
  return name;
}

function setSpokenPrice(item: AILineItem, cents: number): void {
  if (item.spokenUnitPriceCents === cents) {
    return;
  }
  item.spokenUnitPriceCents = cents;
}

const HOUR_WORD =
  "\\d+(?:\\.\\d+)?|twelve|eleven|ten|nine|eight|seven|six|five|four|three|two|one|an|a";

const HOUR_WORD_VALUES: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

function hoursFromToken(token: string): number | null {
  const word = HOUR_WORD_VALUES[token];
  if (word != null) {
    return word;
  }
  const amount = Number(token);
  return Number.isFinite(amount) ? amount : null;
}

/**
 * Explicit hour phrases only. "half an hour" is 0.5. "N and a half hours"
 * and "an hour and a half" are N+0.5 and are read before the bare half-hour
 * rule, so they are not collapsed to 0.5. A digit hour ("3h", "3 hours")
 * wins when no "and a half" phrase is present. No phrase → null (do not guess).
 */
export function spokenHoursFromTranscript(transcript: string): number | null {
  const lower = transcript.toLowerCase();
  const andHalf = new RegExp(
    String.raw`\b(${HOUR_WORD})\s+and\s+a\s+half\s+hours?\b|\b(${HOUR_WORD})\s+hours?\s+and\s+a\s+half\b`,
    "i",
  ).exec(lower);
  if (andHalf) {
    const base = hoursFromToken(andHalf[1] ?? andHalf[2] ?? "");
    if (base != null) {
      const hours = parseSpokenHours(base + 0.5);
      if (hours != null) {
        return hours;
      }
    }
  }
  const explicit = [...lower.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/g)];
  if (explicit.length > 0) {
    const hours = parseSpokenHours(Number(explicit[0]![1]));
    if (hours != null) {
      return hours;
    }
  }
  const half = /\b(?:a\s+)?half(?:\s+an)?\s+hours?\b|\bhalf\s+an\s+hr\b|\b30\s+minutes?\b/.test(
    lower,
  );
  if (half) {
    return 0.5;
  }
  // Word hours ("two hours", "an hour") after the half-hour rule, so
  // "half an hour" is not read as "an hour". "100 per hour" does not match:
  // "per" is not an hour-word, so a rate is not a duration.
  const worded = new RegExp(String.raw`\b(${HOUR_WORD})\s+hours?\b`, "i").exec(lower);
  if (worded?.[1]) {
    const hours = parseSpokenHours(hoursFromToken(worded[1]));
    if (hours != null) {
      return hours;
    }
  }
  return null;
}

/**
 * "per hour" is a rate, not a duration. Hour language still counts when the
 * contractor said how long ("3 hours", "half an hour", "3h", "30 minutes").
 */
function transcriptHasHourLanguage(transcript: string): boolean {
  if (spokenHoursFromTranscript(transcript) != null) {
    return true;
  }
  const stripped = transcript
    .toLowerCase()
    .replace(/\b(?:per|an|a)\s+(?:hours?|hrs?)\b/g, " ");
  return /\b(?:hours?|hrs?|minutes?)\b/.test(stripped) || /\b\d+(?:\.\d+)?\s*h\b/.test(stripped);
}

const AMOUNT_ONES: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const AMOUNT_TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SMALL_AMOUNT =
  "twenty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|thirty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|forty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|fifty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|sixty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|seventy(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|eighty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|ninety(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|one|two|three|four|five|six|seven|eight|nine";

function wordNumber(raw: string): number | null {
  const cleaned = raw.toLowerCase().replace(/-/g, " ").replace(/\s+/g, " ").trim();
  if (AMOUNT_ONES[cleaned] != null) {
    return AMOUNT_ONES[cleaned];
  }
  if (AMOUNT_TENS[cleaned] != null) {
    return AMOUNT_TENS[cleaned];
  }
  const parts = cleaned.split(" ");
  const tens = parts[0] != null ? AMOUNT_TENS[parts[0]] : undefined;
  const ones = parts[1] != null ? AMOUNT_ONES[parts[1]] : undefined;
  if (parts.length === 2 && tens != null && ones != null && ones < 10) {
    return tens + ones;
  }
  return null;
}

function hundredMultiplier(word: string | undefined): number | null {
  if (word == null || word === "a" || word === "an") {
    return 1;
  }
  const value = AMOUNT_ONES[word];
  if (value == null || value > 9) {
    return null;
  }
  return value;
}

/** Major units (shekels/dollars), not cents. Digits or "one hundred". */
function parseLeadingAmount(source: string): { amount: number; start: number; end: number } | null {
  const start = source.length - source.trimStart().length;
  const text = source.slice(start);
  const digit = /^(\d+(?:\.\d+)?)\b/.exec(text);
  if (digit?.[1]) {
    const amount = Number(digit[1]);
    if (!Number.isFinite(amount) || amount <= 0) {
      return null;
    }
    return { amount, start, end: start + digit[0].length };
  }
  const hundred = new RegExp(
    String.raw`^(?:(a|an|one|two|three|four|five|six|seven|eight|nine)\s+)?hundred\b(?:(?:\s+and)?\s+(${SMALL_AMOUNT}))?`,
    "i",
  ).exec(text);
  if (hundred && (hundred[1] != null || /^hundred\b/i.test(text))) {
    const mult = hundredMultiplier(hundred[1]?.toLowerCase());
    if (mult == null) {
      return null;
    }
    let amount = mult * 100;
    if (hundred[2]) {
      const extra = wordNumber(hundred[2]);
      if (extra == null) {
        return null;
      }
      amount += extra;
    }
    return { amount, start, end: start + hundred[0].length };
  }
  const small = new RegExp(String.raw`^(${SMALL_AMOUNT})\b`, "i").exec(text);
  if (small?.[1]) {
    const amount = wordNumber(small[1]);
    if (amount == null || amount <= 0) {
      return null;
    }
    return { amount, start, end: start + small[0].length };
  }
  return null;
}

function isBarePriceRest(rest: string): boolean {
  const stripped = rest.replace(new RegExp(String.raw`^\s*${CURRENCY}`), "");
  const filler = stripped.replace(/^\s+(?:exactly|flat|only|total)\b/i, "");
  return /^\s*(?:$|[,.;]|and\b|for\b)/i.test(filler);
}

const PER_HOUR_REST = new RegExp(
  String.raw`^\s*${CURRENCY}?\s*(?:per|an|a)\s+(?:hours?|hrs?)\b`,
  "i",
);

type LabourCharge = {
  cents: number;
  /** True when they named an hourly rate ("at 100", "100 per hour"). */
  hourly: boolean;
  start: number;
  end: number;
};

function chargeFromAmount(
  text: string,
  base: number,
  parsed: { amount: number; start: number; end: number },
): LabourCharge | null {
  const rest = text.slice(base + parsed.end);
  const perHour = PER_HOUR_REST.exec(rest);
  if (perHour) {
    const cents = centsFromAmount(String(parsed.amount));
    if (cents == null) {
      return null;
    }
    return {
      cents,
      hourly: true,
      start: base + parsed.start,
      end: base + parsed.end + perHour[0].length,
    };
  }
  if (/^\s*(?:hours?|hrs?|h)\b/i.test(rest)) {
    const at = priceAfterAt(rest);
    if (!at) {
      return null;
    }
    return {
      cents: at.cents,
      hourly: true,
      start: base + parsed.end + at.start,
      end: base + parsed.end + at.end,
    };
  }
  if (!isBarePriceRest(rest)) {
    return null;
  }
  const cents = centsFromAmount(String(parsed.amount));
  if (cents == null) {
    return null;
  }
  return {
    cents,
    hourly: false,
    start: base + parsed.start,
    end: base + parsed.end,
  };
}

function priceAfterAt(text: string): { cents: number; start: number; end: number } | null {
  const at = /\bat\s+/i.exec(text);
  if (at?.index == null) {
    return null;
  }
  const slice = text.slice(at.index + at[0].length);
  const parsed = parseLeadingAmount(slice);
  if (!parsed) {
    return null;
  }
  const rest = slice.slice(parsed.end);
  if (!isBarePriceRest(rest)) {
    return null;
  }
  const cents = centsFromAmount(String(parsed.amount));
  if (cents == null) {
    return null;
  }
  return {
    cents,
    start: at.index + at[0].length + parsed.start,
    end: at.index + at[0].length + parsed.end,
  };
}

/**
 * A labour sell price tied to the word labour/labor.
 * "labour 100" / "labour one hundred" is a lump (not hourly) when no hours
 * were spoken. "2 hours at 100" and "100 per hour" are hourly rates.
 * Returns null when they said labour but no price ("half an hour of labour").
 */
function readLabourCharge(text: string): LabourCharge | null {
  for (const mention of text.matchAll(/\blabou?rs?\b/gi)) {
    const at = mention.index ?? 0;
    const after = chargeAfterLabour(text, at + mention[0].length);
    if (after) {
      return after;
    }
    const before = chargeBeforeLabour(text.slice(0, at));
    if (before) {
      return before;
    }
  }
  return null;
}

function chargeAfterLabour(text: string, from: number): LabourCharge | null {
  const tail = text.slice(from);
  const filler = /^\s*(?:(?:of|for|is|was|about|around|exactly|the)\s+)*/i.exec(tail);
  const fillerEnd = filler?.[0].length ?? 0;
  const body = tail.slice(fillerEnd);
  const atLead = /^\s*at\s+/i.exec(body);
  if (atLead) {
    const priced = parseLeadingAmount(body.slice(atLead[0].length));
    if (!priced) {
      return null;
    }
    const rest = body.slice(atLead[0].length + priced.end);
    const cents = centsFromAmount(String(priced.amount));
    if (cents == null) {
      return null;
    }
    const start = from + fillerEnd + atLead[0].length + priced.start;
    const end = from + fillerEnd + atLead[0].length + priced.end;
    const perHour = PER_HOUR_REST.exec(rest);
    if (perHour) {
      return { cents, hourly: true, start, end: end + perHour[0].length };
    }
    if (!isBarePriceRest(rest)) {
      return null;
    }
    return { cents, hourly: false, start, end };
  }
  const parsed = parseLeadingAmount(body);
  if (!parsed) {
    return null;
  }
  return chargeFromAmount(text, from + fillerEnd, {
    amount: parsed.amount,
    start: parsed.start,
    end: parsed.end,
  });
}

function parseTrailingAmount(source: string): { amount: number; start: number; end: number } | null {
  const trimmed = source.trimEnd();
  for (let i = 0; i < trimmed.length; i++) {
    if (i > 0 && !/\s/.test(trimmed[i - 1] ?? "")) {
      continue;
    }
    const parsed = parseLeadingAmount(trimmed.slice(i));
    if (parsed && i + parsed.end === trimmed.length) {
      return { amount: parsed.amount, start: i + parsed.start, end: i + parsed.end };
    }
  }
  return null;
}

function chargeBeforeLabour(before: string): LabourCharge | null {
  const per = /(?:per|an|a)\s+(?:hours?|hrs?)\s+(?:of\s+)?$/i.exec(before);
  if (per?.index != null) {
    const amount = parseTrailingAmount(before.slice(0, per.index));
    const cents = amount ? centsFromAmount(String(amount.amount)) : null;
    if (amount && cents != null) {
      return { cents, hourly: true, start: amount.start, end: per.index + per[0].length };
    }
  }
  const forLabour = /\bfor\s+$/i.exec(before);
  if (forLabour?.index != null) {
    const amount = parseTrailingAmount(before.slice(0, forLabour.index));
    const cents = amount ? centsFromAmount(String(amount.amount)) : null;
    if (amount && cents != null) {
      return {
        cents,
        hourly: false,
        start: amount.start,
        end: forLabour.index + forLabour[0].length,
      };
    }
  }
  return null;
}

function isLabourName(name: string): boolean {
  return /^(labou?rs?)$/i.test(name.trim());
}

function findLabourLine(items: AILineItem[]): AILineItem | null {
  const named = items.filter((item) => isLabourName(item.name ?? ""));
  if (named.length >= 1) {
    return named[0] ?? null;
  }
  const hours = items.filter(isHourLine);
  if (hours.length === 1) {
    return hours[0] ?? null;
  }
  return null;
}

function upsertLabourLine(
  items: AILineItem[],
  fields: { quantity: number; unit: "job" | "hour"; cents: number; quantitySpoken: boolean },
): void {
  const line = findLabourLine(items);
  if (!line) {
    items.push({
      name: SYNTHESIZED_LABOR_NAME,
      quantity: fields.quantity,
      quantitySpoken: fields.quantitySpoken,
      unit: fields.unit,
      spokenUnitPriceCents: fields.cents,
      spokenMaterialCostCents: null,
      confidence: 0.9,
      catalogItemId: null,
    });
    return;
  }
  line.quantity = fields.quantity;
  line.quantitySpoken = fields.quantitySpoken;
  line.unit = fields.unit;
  line.spokenMaterialCostCents = null;
  setSpokenPrice(line, fields.cents);
}

function applyTranscriptHours(items: AILineItem[], hours: number): void {
  const labor = items.filter(isHourLine);
  if (labor.length !== 1) {
    return;
  }
  const line = labor[0]!;
  if (line.quantity !== hours) {
    line.quantity = hours;
  }
  line.quantitySpoken = true;
  if (!Number.isInteger(hours)) {
    line.confidence = Math.max(line.confidence ?? 0, 0.9);
  }
}

function materialLines(items: AILineItem[]): AILineItem[] {
  return items.filter((item) => !isHourLine(item) && typeof item.name === "string" && item.name.trim() !== "");
}

function lineForPhrase(items: AILineItem[], phrase: string): AILineItem | null {
  const materials = materialLines(items);
  const named = materials.filter((item) => namesMatch(item.name ?? "", phrase));
  if (named.length === 1) {
    return named[0]!;
  }
  if (phrase.trim() === "" && materials.length === 1) {
    return materials[0]!;
  }
  if (named.length === 0 && materials.length === 1) {
    return materials[0]!;
  }
  return null;
}

function unitHintFromTail(tail: string): "foot" | null {
  if (/^\s*(?:a|per)\s+(?:linear\s+)?(?:foot|feet|ft)\b/i.test(tail)) {
    return "foot";
  }
  return null;
}

/** "$4.50 a foot" belongs on the one length line, even if the model said sqft. */
function lineForSpokenPrice(
  items: AILineItem[],
  phrase: string,
  unitHint: "foot" | null,
): AILineItem | null {
  if (unitHint === "foot") {
    const lengthLines = materialLines(items).filter((item) => {
      const unit = parseCatalogUnit(item.unit);
      return unit === "foot" || unit === "sqft";
    });
    if (lengthLines.length === 1) {
      return lengthLines[0]!;
    }
  }
  return lineForPhrase(items, phrase);
}

function phraseAroundAmount(text: string, start: number, end: number): string {
  const after = text.slice(end, Math.min(text.length, end + 48));
  const named = after.match(/^\s*(?:for|on)\s+([^,]+)/i);
  if (named?.[1]) {
    return (named[1].split(/\band\b/i)[0] ?? named[1]).trim();
  }
  return text.slice(Math.max(0, start - 48), start);
}

function attachSpokenAmount(
  items: AILineItem[],
  text: string,
  start: number,
  end: number,
  cents: number,
): void {
  const tail = text.slice(end, Math.min(text.length, end + 24));
  const line = lineForSpokenPrice(items, phraseAroundAmount(text, start, end), unitHintFromTail(tail));
  if (line && line.spokenUnitPriceCents == null) {
    setSpokenPrice(line, cents);
  }
}

function alreadyHasLump(items: AILineItem[], name: string, cents: number): boolean {
  return items.some((item) => {
    if (!namesMatch(item.name ?? "", name) && !namesMatch(name, item.name ?? "")) {
      return false;
    }
    return item.spokenUnitPriceCents === cents || item.quantity === 1;
  });
}

/**
 * Apply spoken each-prices, bare prices, and "plus N for …" lump sums
 * from the transcript onto the extracted lines. Does not add a price
 * the contractor did not say.
 */
export function supplementSpokenExtract(
  transcript: string,
  items: AILineItem[],
  spokenHours: number | null,
  catalog?: VoiceCatalogHint[] | null,
): { items: AILineItem[]; spokenHours: number | null } {
  const hebrew = applyHebrewSpokenExtract(transcript, items, catalog);
  if (hebrew) return hebrew;
  const next = items.map((item) => ({ ...item }));
  const text = transcript.toLowerCase();
  const consumed: Span[] = [];

  const eachRe = new RegExp(
    String.raw`([a-z][a-z0-9\s]{0,40}?)?\s*\$?\s*(\d+(?:\.\d+)?)\s*${CURRENCY}?\s*each\b`,
    "gi",
  );
  for (const match of text.matchAll(eachRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const cents = centsFromAmount(match[2] ?? "");
    if (cents == null) {
      continue;
    }
    consumed.push({ start, end });
    const phrase = (match[1] ?? "").replace(/\b(are|is|at|for|the|a|an)\b/g, " ");
    const line = lineForPhrase(next, phrase);
    if (line) {
      setSpokenPrice(line, cents);
    }
  }

  const lumpRe = new RegExp(
    String.raw`\bplus\s+(\d+(?:\.\d+)?)\s*${CURRENCY}?\s*(?:for\s+)?([a-z][a-z0-9\s/&-]{1,80})`,
    "gi",
  );
  for (const match of text.matchAll(lumpRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(consumed, start, end)) {
      continue;
    }
    const cents = centsFromAmount(match[1] ?? "");
    const name = cleanLumpName(match[2] ?? "");
    if (cents == null || name.length === 0) {
      continue;
    }
    consumed.push({ start, end });
    if (alreadyHasLump(next, name, cents)) {
      const existing = lineForPhrase(next, name);
      if (existing) {
        setSpokenPrice(existing, cents);
      }
      continue;
    }
    next.push({
      name,
      quantity: 1,
      quantitySpoken: false,
      unit: "job",
      spokenUnitPriceCents: cents,
      confidence: 0.9,
      catalogItemId: null,
    });
  }

  // A labour amount is consumed here so "$100" / "100 shekels" on that
  // phrase is not also glued onto a socket or materials line.
  const labourCharge = readLabourCharge(text);
  if (labourCharge) {
    consumed.push({ start: labourCharge.start, end: labourCharge.end });
  }

  // "$80" and "$4.50 a foot" put the dollar sign before the amount.
  const dollarRe = /\$\s*(\d+(?:\.\d+)?)(?!\d)/gi;
  for (const match of text.matchAll(dollarRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(consumed, start, end)) {
      continue;
    }
    const cents = centsFromAmount(match[1] ?? "");
    if (cents == null) {
      continue;
    }
    consumed.push({ start, end });
    attachSpokenAmount(next, text, start, end, cents);
  }

  const bareRe = new RegExp(String.raw`\b(\d+(?:\.\d+)?)\s*${CURRENCY}\b`, "gi");
  for (const match of text.matchAll(bareRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(consumed, start, end)) {
      continue;
    }
    const cents = centsFromAmount(match[1] ?? "");
    if (cents == null) {
      continue;
    }
    consumed.push({ start, end });
    attachSpokenAmount(next, text, start, end, cents);
  }

  const fromTranscript = spokenHoursFromTranscript(transcript);
  // Model hours count only when the words actually mention a duration.
  // "labour 100" plus a guessed spokenHours of 0.5 is not half an hour.
  const modelHours = transcriptHasHourLanguage(transcript) ? parseSpokenHours(spokenHours) : null;
  const hours = fromTranscript ?? modelHours;

  // No hours spoken: the labour figure is the whole amount (1 job at that
  // price). Do not keep an invented 0.5h line, and do not leave the price
  // off so the saved hourly rate can replace it.
  if (labourCharge && !labourCharge.hourly && fromTranscript == null) {
    upsertLabourLine(next, { quantity: 1, unit: "job", cents: labourCharge.cents, quantitySpoken: false });
    return { items: next, spokenHours: null };
  }
  if (labourCharge) {
    const quantity = hours ?? 1;
    upsertLabourLine(next, {
      quantity,
      unit: "hour",
      cents: labourCharge.cents,
      quantitySpoken: hours != null,
    });
    return { items: next, spokenHours: quantity };
  }
  if (fromTranscript != null) {
    applyTranscriptHours(next, fromTranscript);
  }
  return { items: next, spokenHours: hours };
}
