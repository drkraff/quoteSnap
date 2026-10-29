import type { CatalogUnit } from "../catalog/units.js";
import { normalizeRoomName } from "../quotes/rooms.js";
import { parseSpokenUnitPriceCents } from "../workers/voice-validation.js";

declare const spokenCentsBrand: unique symbol;

export type SpokenCents = number & { readonly [spokenCentsBrand]: true };

export type ScoreLanguage = "en" | "he";

export type RoomCheck =
  | { readonly scored: false }
  | { readonly scored: true; readonly name: string | null };

export type ExpectedLine = {
  readonly keywords: readonly [string, ...string[]];
  readonly quantity: number;
  readonly priceCents: SpokenCents | null;
  readonly unit: CatalogUnit;
  readonly room: RoomCheck;
};

export type SpokenLine = {
  readonly name: string;
  readonly quantity: number;
  readonly priceCents: SpokenCents | null;
  readonly unit: CatalogUnit | null;
  readonly room: string | null;
};

export type LineEdit = "quantity" | "price" | "unit" | "room";

export type LineAlignment =
  | { readonly kind: "clean"; readonly expected: ExpectedLine; readonly observed: SpokenLine }
  | {
      readonly kind: "edited";
      readonly expected: ExpectedLine;
      readonly observed: SpokenLine;
      readonly edits: readonly [LineEdit, ...LineEdit[]];
    }
  | { readonly kind: "missing"; readonly expected: ExpectedLine }
  | { readonly kind: "extra"; readonly observed: SpokenLine };

type KeywordMatch = {
  readonly keywordTokens: number;
  readonly slack: number;
};

type PairRank = KeywordMatch & {
  readonly index: number;
  readonly edits: number;
};

export function spokenCents(value: number): SpokenCents {
  const parsed = parseSpokenUnitPriceCents(value);
  if (parsed === null) {
    throw new Error("spoken cents must be a positive integer");
  }
  return parsed as SpokenCents;
}

export function linesCorrectPercent(cleanLines: number, expectedLines: number): number | null {
  if (expectedLines === 0) return null;
  return Math.round((cleanLines / expectedLines) * 1000) / 10;
}

export function scoreSpokenLines(
  expected: readonly ExpectedLine[],
  observed: readonly SpokenLine[],
): readonly LineAlignment[] {
  const used = new Set<number>();
  const alignments: LineAlignment[] = [];
  for (const line of expected) {
    const best = bestUnused(line, observed, used);
    if (best === null) {
      alignments.push({ kind: "missing", expected: line });
      continue;
    }
    const match = observed[best.index];
    if (match === undefined) {
      alignments.push({ kind: "missing", expected: line });
      continue;
    }
    used.add(best.index);
    alignments.push(classifyPair(line, match));
  }
  for (let index = 0; index < observed.length; index += 1) {
    if (used.has(index)) continue;
    const line = observed[index];
    if (line === undefined) continue;
    alignments.push({ kind: "extra", observed: line });
  }
  return alignments;
}

function bestUnused(
  expected: ExpectedLine,
  observed: readonly SpokenLine[],
  used: ReadonlySet<number>,
): PairRank | null {
  let best: PairRank | null = null;
  for (let index = 0; index < observed.length; index += 1) {
    if (used.has(index)) continue;
    const line = observed[index];
    if (line === undefined) continue;
    const rank = rankPair(expected, line, index);
    if (rank === null) continue;
    if (best === null || beats(rank, best)) best = rank;
  }
  return best;
}

function beats(candidate: PairRank, incumbent: PairRank): boolean {
  if (candidate.edits !== incumbent.edits) return candidate.edits < incumbent.edits;
  if (candidate.keywordTokens !== incumbent.keywordTokens) {
    return candidate.keywordTokens > incumbent.keywordTokens;
  }
  if (candidate.slack !== incumbent.slack) return candidate.slack < incumbent.slack;
  return candidate.index < incumbent.index;
}

function rankPair(expected: ExpectedLine, observed: SpokenLine, index: number): PairRank | null {
  const match = keywordsMatch(expected.keywords, observed.name);
  if (match === null) return null;
  const alignment = classifyPair(expected, observed);
  return {
    index,
    edits: alignment.kind === "edited" ? alignment.edits.length : 0,
    keywordTokens: match.keywordTokens,
    slack: match.slack,
  };
}

function classifyPair(expected: ExpectedLine, observed: SpokenLine): LineAlignment {
  const edits: LineEdit[] = [];
  if (expected.quantity !== observed.quantity) edits.push("quantity");
  if (expected.priceCents !== observed.priceCents) edits.push("price");
  if (expected.unit !== observed.unit) edits.push("unit");
  if (!roomsMatch(expected.room, observed.room)) edits.push("room");
  const [first, ...rest] = edits;
  if (first === undefined) return { kind: "clean", expected, observed };
  return { kind: "edited", expected, observed, edits: [first, ...rest] };
}

function roomsMatch(expected: RoomCheck, observed: string | null): boolean {
  if (!expected.scored) return true;
  return foldRoom(expected.name) === foldRoom(observed);
}

function foldRoom(value: string | null): string | null {
  if (value === null) return null;
  const name = normalizeRoomName(value);
  if (name === null) return null;
  return name.toLowerCase();
}

function keywordsMatch(
  keywords: readonly [string, ...string[]],
  name: string,
): KeywordMatch | null {
  const nameTokens = tokens(name);
  const covered = new Set<number>();
  let keywordTokens = 0;
  for (const keyword of keywords) {
    const parts = tokens(keyword);
    if (parts.length === 0) return null;
    const start = findSpan(nameTokens, parts);
    if (start === null) return null;
    keywordTokens += parts.length;
    for (let offset = 0; offset < parts.length; offset += 1) covered.add(start + offset);
  }
  return { keywordTokens, slack: nameTokens.length - covered.size };
}

function findSpan(nameTokens: readonly string[], parts: readonly string[]): number | null {
  const width = parts.length;
  if (width === 0 || width > nameTokens.length) return null;
  for (let start = 0; start <= nameTokens.length - width; start += 1) {
    let same = true;
    for (let offset = 0; offset < width; offset += 1) {
      if (nameTokens[start + offset] !== parts[offset]) {
        same = false;
        break;
      }
    }
    if (same) return start;
  }
  return null;
}

function tokens(value: string): string[] {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
}
