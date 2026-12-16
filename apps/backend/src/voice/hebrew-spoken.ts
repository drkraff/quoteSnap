import { isStorableQuantity, POSTGRES_INTEGER_MAX } from "../quotes/integer-money.js";
import type { AILineItem } from "../types/voice.js";
import { SYNTHESIZED_LABOR_NAME, parseSpokenHours } from "../workers/voice-price-attach.js";

export type VoiceCatalogHint = {
  id: string;
  name: string;
  unit?: string | null;
};

export type HebrewSpokenLine = {
  name: string;
  quantity: number;
  unit: "each" | "hour" | "job";
  spokenUnitPriceCents: number | null;
  labour: boolean;
  quantitySpoken: boolean;
};

const ONES: Record<string, number> = {
  אחד: 1,
  אחת: 1,
  שניים: 2,
  שנים: 2,
  שתיים: 2,
  שתים: 2,
  שני: 2,
  שתי: 2,
  שלושה: 3,
  שלוש: 3,
  שלושת: 3,
  ארבעה: 4,
  ארבע: 4,
  ארבעת: 4,
  חמישה: 5,
  חמש: 5,
  חמשת: 5,
  שישה: 6,
  שש: 6,
  ששת: 6,
  שבעה: 7,
  שבע: 7,
  שבעת: 7,
  שמונה: 8,
  שמונת: 8,
  תשעה: 9,
  תשע: 9,
  תשעת: 9,
  עשרה: 10,
  עשר: 10,
  עשרת: 10,
};

const TENS: Record<string, number> = {
  עשרים: 20,
  שלושים: 30,
  ארבעים: 40,
  חמישים: 50,
  שישים: 60,
  שבעים: 70,
  שמונים: 80,
  תשעים: 90,
};

const FILLER = new Set(["בדיוק", "בערך", "בלבד", "רק", "סהכ", "כ"]);

type Clause = {
  hours: number | null;
  nums: number[];
  words: string[];
  price: number | null;
  conjunctionPrice: boolean;
  each: boolean;
  perHour: boolean;
  source: string;
};

export function transcriptHasHebrew(text: string): boolean {
  return /[\u0590-\u05FF]/.test(text);
}

/** Currency alone (שקל) must not steal an English extract. */
function hasHebrewBeyondCurrency(text: string): boolean {
  const stripped = text.replace(/שקלים/g, " ").replace(/שקל/g, " ").replace(/שח/g, " ");
  return /[\u0590-\u05FF]/.test(stripped);
}

function isVavNumber(word: string): boolean {
  return (
    ONES[word] != null ||
    TENS[word] != null ||
    word === "מאה" ||
    word === "מאת" ||
    word === "מאתיים" ||
    word === "מאתים" ||
    word === "אלף" ||
    word === "אלפיים" ||
    word === "מאות" ||
    word === "אלפים"
  );
}

function isCurrency(word: string): boolean {
  return (
    word === "שקל" ||
    word === "שקלים" ||
    word === "שח" ||
    word === "₪" ||
    word === "nis" ||
    word === "shekel" ||
    word === "shekels" ||
    word === "dollar" ||
    word === "dollars" ||
    word === "buck" ||
    word === "bucks"
  );
}

function isPerHourWord(word: string): boolean {
  return word === "לשעה" || word === "לשעת" || word === "בשעה";
}

function isLabourWord(word: string): boolean {
  return word === "עבודה" || word === "עבודות" || /^labou?rs?$/.test(word);
}

function centsFromMajor(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const cents = Number.isInteger(amount) ? amount * 100 : Math.round(amount * 100);
  if (!Number.isInteger(cents) || cents <= 0 || cents > POSTGRES_INTEGER_MAX) return null;
  return cents;
}

function asQuantity(value: number, unit: "each" | "hour" | "job"): number {
  if (unit === "hour") return parseSpokenHours(value) ?? 1;
  return isStorableQuantity(value) ? value : 1;
}

function addOnesAfterTens(
  words: string[],
  index: number,
  base: number,
): { value: number; next: number } {
  let cursor = index;
  if (words[cursor] === "ו") cursor += 1;
  const ones = ONES[words[cursor] ?? ""];
  if (ones != null && ones < 10) return { value: base + ones, next: cursor + 1 };
  return { value: base, next: index };
}

function addBelowHundreds(
  words: string[],
  index: number,
  base: number,
): { value: number; next: number } {
  let cursor = index;
  if (words[cursor] === "ו") cursor += 1;
  const word = words[cursor];
  if (word != null && TENS[word] != null) {
    return addOnesAfterTens(words, cursor + 1, base + TENS[word]);
  }
  const ones = word != null ? ONES[word] : undefined;
  if (ones != null && ones < 10 && (words[cursor + 1] === "עשר" || words[cursor + 1] === "עשרה")) {
    return { value: base + 10 + ones, next: cursor + 2 };
  }
  if (
    ones != null &&
    ones < 10 &&
    base > 0 &&
    words[cursor + 1] !== "מאות" &&
    words[cursor + 1] !== "אלפים" &&
    words[cursor + 1] !== "אלף"
  ) {
    return { value: base + ones, next: cursor + 1 };
  }
  return { value: base, next: index };
}

function addBelowThousands(
  words: string[],
  index: number,
  base: number,
): { value: number; next: number } {
  let cursor = index;
  if (words[cursor] === "ו") cursor += 1;
  const word = words[cursor];
  if (word === "מאתיים" || word === "מאתים") {
    return addBelowHundreds(words, cursor + 1, base + 200);
  }
  const ones = word != null ? ONES[word] : undefined;
  if (ones != null && ones < 10 && words[cursor + 1] === "מאות") {
    return addBelowHundreds(words, cursor + 2, base + ones * 100);
  }
  if (word === "מאה" || word === "מאת") {
    return addBelowHundreds(words, cursor + 1, base + 100);
  }
  return addBelowHundreds(words, cursor, base);
}

/** One cardinal, starting at `index`. Digits are never joined to a neighbour. */
function readNumber(words: string[], index: number): { value: number; next: number } | null {
  const word = words[index];
  if (word == null) return null;
  if (/^\d+(?:\.\d+)?$/.test(word)) {
    const amount = Number(word);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return { value: amount, next: index + 1 };
  }
  if (word === "אלפיים") return addBelowThousands(words, index + 1, 2000);
  const ones = ONES[word];
  if (ones != null && (words[index + 1] === "אלפים" || words[index + 1] === "אלף")) {
    return addBelowThousands(words, index + 2, ones * 1000);
  }
  if (word === "אלף") return addBelowThousands(words, index + 1, 1000);
  if (word === "מאתיים" || word === "מאתים") return addBelowHundreds(words, index + 1, 200);
  if (ones != null && ones < 10 && words[index + 1] === "מאות") {
    return addBelowHundreds(words, index + 2, ones * 100);
  }
  if (word === "מאה" || word === "מאת") return addBelowHundreds(words, index + 1, 100);
  if (ones != null && ones < 10 && (words[index + 1] === "עשר" || words[index + 1] === "עשרה")) {
    return { value: 10 + ones, next: index + 2 };
  }
  if (TENS[word] != null) return addOnesAfterTens(words, index + 1, TENS[word]);
  if (ones != null) return { value: ones, next: index + 1 };
  return readEnglishNumber(words, index);
}

const EN_ONES: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};

const EN_TEENS: Record<string, number> = {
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

const EN_TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function readEnglishSmall(words: string[], index: number): { value: number; next: number } | null {
  const word = words[index];
  if (word == null) return null;
  const teen = EN_TEENS[word];
  if (teen != null) return { value: teen, next: index + 1 };
  const tens = EN_TENS[word];
  if (tens != null) {
    const ones = EN_ONES[words[index + 1] ?? ""];
    if (ones != null) return { value: tens + ones, next: index + 2 };
    return { value: tens, next: index + 1 };
  }
  const ones = EN_ONES[word];
  if (ones != null) return { value: ones, next: index + 1 };
  return null;
}

function readEnglishNumber(words: string[], index: number): { value: number; next: number } | null {
  const word = words[index];
  if (word == null) return null;
  const hundredLead =
    word === "hundred" ||
    ((word === "a" || word === "an" || EN_ONES[word] != null) && words[index + 1] === "hundred");
  if (!hundredLead) return readEnglishSmall(words, index);
  let mult = 1;
  let cursor = index;
  if (word !== "hundred") {
    const mapped = word === "a" || word === "an" ? 1 : EN_ONES[word];
    if (mapped == null) return null;
    mult = mapped;
    cursor = index + 1;
  }
  cursor += 1;
  const amount = mult * 100;
  if (words[cursor] === "and") {
    const small = readEnglishSmall(words, cursor + 1);
    if (small) return { value: amount + small.value, next: small.next };
    return { value: amount, next: cursor };
  }
  const small = readEnglishSmall(words, cursor);
  if (small) return { value: amount + small.value, next: small.next };
  return { value: amount, next: cursor };
}

function readHour(words: string[], index: number): { hours: number; next: number } | null {
  const word = words[index];
  if (word === "חצי" && words[index + 1] === "שעה") return { hours: 0.5, next: index + 2 };
  if (word === "שעתיים" || word === "שעתים") {
    if (words[index + 1] === "וחצי") return { hours: 2.5, next: index + 2 };
    return { hours: 2, next: index + 1 };
  }
  if (word === "שעה") {
    if (words[index + 1] === "וחצי") return { hours: 1.5, next: index + 2 };
    return { hours: 1, next: index + 1 };
  }
  const num = readNumber(words, index);
  if (num && (words[num.next] === "שעות" || words[num.next] === "שעה")) {
    return { hours: num.value, next: num.next + 1 };
  }
  return null;
}

function normalizeToken(raw: string): string {
  let word = raw.trim().toLowerCase();
  word = word.replace(/^[^\p{L}\p{N}₪]+|[^\p{L}\p{N}₪]+$/gu, "");
  if (word === "ש״ח") return "שח";
  return word;
}

function prepare(text: string): string {
  const cleaned = text
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[“”„״"]/g, "")
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
    .replace(/(\d),(\d{1,2})(?!\d)/g, "$1.$2")
    .replace(/[־–—]/g, " ")
    .replace(/ו-(?=\d)/g, "ו ")
    .replace(/ו(?=\d)/g, "ו ")
    .replace(/₪/g, " ₪ ");
  return cleaned
    .replace(/[,;]/g, " \u0001 ")
    .replace(/[.!?؟]/g, " \u0002 ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function tokenizeWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const word = normalizeToken(raw);
    if (word.length === 0) continue;
    if (word.startsWith("ו") && word.length > 2) {
      const rest = word.slice(1);
      if (isVavNumber(rest) || /^\d+(?:\.\d+)?$/.test(rest)) {
        out.push("ו", rest);
        continue;
      }
    }
    out.push(word);
  }
  return out;
}

function parseClause(words: string[], source: string): Clause {
  let hours: number | null = null;
  const nums: number[] = [];
  const kept: string[] = [];
  let price: number | null = null;
  let conjunctionPrice = false;
  let each = false;
  let perHour = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (isCurrency(word)) {
      if (price == null && nums.length > 0) price = nums.pop() ?? null;
      continue;
    }
    if (isPerHourWord(word)) {
      perHour = true;
      continue;
    }
    if ((word === "per" || word === "a" || word === "an") && /^hours?$/.test(words[i + 1] ?? "")) {
      perHour = true;
      i += 1;
      continue;
    }
    if (word === "כל" && (words[i + 1] === "אחד" || words[i + 1] === "אחת")) {
      each = true;
      i += 1;
      continue;
    }
    if (word === "ליחידה") {
      each = true;
      continue;
    }
    if (FILLER.has(word)) continue;
    if (word === "ו" || word === "and") {
      const joined = readNumber(words, i + 1);
      if (joined && nums.length > 0 && price == null) {
        const after = words[joined.next];
        const tail =
          after == null ||
          isCurrency(after) ||
          isPerHourWord(after) ||
          after === "כל" ||
          after === "ליחידה" ||
          after === "each";
        if (tail) {
          price = joined.value;
          conjunctionPrice = true;
          i = joined.next - 1;
          continue;
        }
      }
    }
    const hour = readHour(words, i);
    if (hour) {
      hours = hours ?? hour.hours;
      i = hour.next - 1;
      continue;
    }
    const num = readNumber(words, i);
    if (num) {
      if (isCurrency(words[num.next] ?? "")) {
        price = num.value;
        i = num.next;
        continue;
      }
      nums.push(num.value);
      i = num.next - 1;
      continue;
    }
    kept.push(word);
  }
  return { hours, nums, words: kept, price, conjunctionPrice, each, perHour, source };
}

function lineFromClauses(clauses: Clause[]): HebrewSpokenLine | null {
  const hours = clauses.find((clause) => clause.hours != null)?.hours ?? null;
  let price: number | null = null;
  for (const clause of clauses) {
    if (clause.price != null) price = clause.price;
  }
  const each = clauses.some((clause) => clause.each);
  const perHour = clauses.some((clause) => clause.perHour);
  const words = clauses.flatMap((clause) => clause.words);
  const nums = clauses.flatMap((clause) => clause.nums);
  const labour = words.some(isLabourWord) || (hours != null && perHour);
  const cents = price == null ? null : centsFromMajor(price);
  if (labour) {
    const unit = hours != null || perHour ? "hour" : "job";
    if (cents == null && hours == null) return null;
    return {
      name: SYNTHESIZED_LABOR_NAME,
      quantity: asQuantity(hours ?? 1, unit),
      unit,
      spokenUnitPriceCents: cents,
      labour: true,
      quantitySpoken: hours != null,
    };
  }
  const spoken = clauses
    .map((clause) => clause.source)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const name = words.join(" ").trim() || spoken;
  if (name.length === 0) return null;
  const unit = perHour || hours != null ? "hour" : each || nums.length > 0 ? "each" : "job";
  return {
    name,
    quantity: asQuantity(nums[0] ?? 1, unit),
    unit,
    spokenUnitPriceCents: cents,
    labour: false,
    quantitySpoken: nums.length > 0,
  };
}

function linesFromClauses(clauses: Clause[]): HebrewSpokenLine[] {
  const lines: HebrewSpokenLine[] = [];
  let buffer: Clause[] = [];
  const flush = () => {
    if (buffer.length === 0) return;
    const line = lineFromClauses(buffer);
    buffer = [];
    if (line) lines.push(line);
  };
  for (const clause of clauses) {
    const bufferHasPrice = buffer.some((item) => item.price != null);
    const startsItem = clause.words.length > 0 || clause.hours != null;
    if (bufferHasPrice && startsItem && clause.price == null) flush();
    buffer.push(clause);
    const hasPrice = buffer.some((item) => item.price != null);
    const hasName = buffer.some((item) => item.words.length > 0 || item.hours != null);
    if (hasPrice && hasName && clause.price != null) flush();
  }
  flush();
  return lines;
}

function sentencesOf(transcript: string): Clause[][] {
  const prepared = prepare(transcript);
  if (prepared.length === 0) return [];
  const sentences: Clause[][] = [];
  for (const sentence of prepared.split("\u0002")) {
    const clauses = sentence
      .split("\u0001")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .map((part) => parseClause(tokenizeWords(part), part));
    if (clauses.length > 0) sentences.push(clauses);
  }
  return sentences;
}

export function parseHebrewSpokenLines(transcript: string): HebrewSpokenLine[] {
  if (!transcriptHasHebrew(transcript)) return [];
  return sentencesOf(transcript).flatMap((clauses) => linesFromClauses(clauses));
}

function aliasKeys(name: string): string[] {
  if (/שקע/.test(name)) return ["socket", "outlet"];
  if (/לוח/.test(name) && /חשמל/.test(name)) return ["panel", "board"];
  if (/מפסק/.test(name)) return ["switch"];
  return [];
}

function matchCatalog(name: string, catalog: VoiceCatalogHint[]): VoiceCatalogHint | null {
  const keys = aliasKeys(name);
  if (keys.length === 0 || catalog.length === 0) return null;
  const hits = catalog.filter((item) => {
    const label = item.name.trim().toLowerCase();
    return keys.some((key) => label === key || label.includes(key));
  });
  if (hits.length === 1) return hits[0] ?? null;
  return hits.find((item) => keys.includes(item.name.trim().toLowerCase())) ?? null;
}

function resultFromLines(
  parsed: HebrewSpokenLine[],
  catalog?: VoiceCatalogHint[] | null,
): { items: AILineItem[]; spokenHours: number | null } {
  const items: AILineItem[] = parsed.map((line) => {
    const hit = line.labour ? null : matchCatalog(line.name, catalog ?? []);
    return {
      name: hit?.name ?? line.name,
      catalogItemId: hit?.id ?? null,
      quantity: line.quantity,
      quantitySpoken: line.quantitySpoken,
      unit: line.unit,
      spokenUnitPriceCents: line.spokenUnitPriceCents,
      spokenMaterialCostCents: null,
      confidence: 0.92,
    };
  });
  const hourLabour = parsed.find((line) => line.labour && line.unit === "hour");
  const lumpLabour = parsed.some((line) => line.labour && line.unit === "job");
  return {
    items,
    spokenHours: lumpLabour ? null : (hourLabour?.quantity ?? null),
  };
}

function linesWhenEveryPriceIsConjunction(
  transcript: string,
  catalog?: VoiceCatalogHint[] | null,
): { items: AILineItem[]; spokenHours: number | null } | null {
  const sentences = sentencesOf(transcript);
  const clauses = sentences.flat();
  if (!clauses.some((clause) => clause.conjunctionPrice)) return null;
  const mixed = clauses.some(
    (clause) =>
      !clause.conjunctionPrice &&
      (clause.nums.length > 0 || clause.price != null || clause.hours != null),
  );
  if (mixed) return null;
  const parsed = sentences.flatMap((sentence) => linesFromClauses(sentence));
  if (parsed.length === 0 || parsed.some((line) => line.spokenUnitPriceCents == null)) return null;
  return resultFromLines(parsed, catalog);
}

/**
 * Spoken clauses replace model lines for Hebrew, and for an English
 * "N and P" quantity and price. Other English transcripts return null
 * so the regex path keeps dollar amounts and lump sums.
 */
export function applyHebrewSpokenExtract(
  transcript: string,
  _modelItems: AILineItem[],
  catalog?: VoiceCatalogHint[] | null,
): { items: AILineItem[]; spokenHours: number | null } | null {
  if (!hasHebrewBeyondCurrency(transcript)) return linesWhenEveryPriceIsConjunction(transcript, catalog);
  const parsed = parseHebrewSpokenLines(transcript);
  if (parsed.length === 0) return null;
  return resultFromLines(parsed, catalog);
}
