import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { CatalogUnit } from "../catalog/units.js";
import { COUNTRY_PRESETS, type UnitSystem } from "../money/currency.js";
import { isStorableHours, isStorableQuantity } from "../quotes/integer-money.js";
import { normalizeRoomName } from "../quotes/rooms.js";
import { canonicalVoiceUnit } from "../rate-card/voice-match.js";
import type { AILineItem } from "../types/voice.js";
import {
  ensureLaborLineFromSpokenHours,
  parseSpokenHours,
} from "../workers/voice-price-attach.js";
import {
  buildVoiceLineItems,
  parseSpokenUnitPriceCents,
  type BuiltVoiceLine,
} from "../workers/voice-validation.js";
import {
  resolveWhisperLanguage,
  type WhisperAccountLanguage,
} from "../workers/whisper-language.js";
import { supplementSpokenExtract } from "./spoken-extract.js";
import {
  completeVoiceExtract,
  transcribeVoiceAudio,
  type VoiceFetch,
} from "./voice-client.js";
import {
  estimateVoiceCost,
  readAudioDurationSeconds,
  readMappingUsage,
  readTranscriptionUsage,
} from "./voice-cost.js";
import {
  resolveVoiceProvider,
  voiceApiKey,
  voiceApiKeyName,
  voiceModelsForProvider,
  type VoiceProvider,
} from "./voice-provider.js";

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

export const VOICE_SCORE_MARKDOWN = "voice-score.md";
export const VOICE_SCORE_JSON = "voice-score.json";

const SCORE_LANGUAGES = ["en", "he"] as const;
const AUDIO_EXTENSIONS = new Set([".m4a", ".mp3", ".wav", ".webm"]);
const REPORT_NAMES = new Set([
  VOICE_SCORE_MARKDOWN,
  VOICE_SCORE_JSON,
  `${VOICE_SCORE_MARKDOWN}.tmp`,
  `${VOICE_SCORE_JSON}.tmp`,
]);
const CASE_KEYS = new Set(["language", "lines"]);
const LINE_KEYS = new Set(["keywords", "quantity", "unitPrice", "unit", "room"]);
const WORST_CASE_LIMIT = 5;

export type CaseInputKind = "audio" | "transcript";

export type AlignmentCounts = {
  readonly cleanLines: number;
  readonly expectedLines: number;
  readonly matchedLines: number;
  readonly missingLines: number;
  readonly extraLines: number;
  readonly quantityCorrect: number;
  readonly priceCorrect: number;
  readonly linesCorrectPercent: number | null;
};

export type CaseCost = {
  readonly audioDurationSeconds: number | null;
  readonly transcriptionUsd: number | null;
  readonly mappingUsd: number | null;
  readonly estimatedCostUsd: number | null;
};

export type ScoredCase = {
  readonly id: string;
  readonly language: ScoreLanguage;
  readonly input: CaseInputKind;
  readonly transcript: string;
  readonly elapsedMs: number;
  readonly cost: CaseCost;
  readonly counts: AlignmentCounts;
  readonly alignments: readonly LineAlignment[];
};

export type FailedCase = {
  readonly id: string;
  readonly language: ScoreLanguage;
  readonly input: CaseInputKind;
  readonly transcript: string | null;
  readonly elapsedMs: number;
  readonly cost: CaseCost;
  readonly error: string;
};

export type LanguageRollup = {
  readonly language: ScoreLanguage;
  readonly cleanLines: number;
  readonly expectedLines: number;
  readonly linesCorrectPercent: number | null;
};

export type WorstCase = {
  readonly id: string;
  readonly language: ScoreLanguage;
  readonly linesCorrectPercent: number | null;
  readonly cleanLines: number;
  readonly expectedLines: number;
  readonly extraLines: number;
};

export type VoiceScoreSummary = {
  readonly linesCorrectPercent: number | null;
  readonly cleanLines: number;
  readonly expectedLines: number;
  readonly matchedLines: number;
  readonly missingLines: number;
  readonly extraLines: number;
  readonly quantityCorrect: number;
  readonly priceCorrect: number;
  readonly byLanguage: Readonly<Record<ScoreLanguage, LanguageRollup>>;
  readonly worstCases: readonly WorstCase[];
  readonly cases: readonly ScoredCase[];
  readonly failed: readonly FailedCase[];
};

export type VoiceScoreRun = {
  readonly summary: VoiceScoreSummary;
  readonly markdown: string;
  readonly json: string;
};

export type ScoreDirectoryOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl: VoiceFetch;
};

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

type ExpectedDocument =
  | { readonly ok: true; readonly language: ScoreLanguage; readonly lines: readonly ExpectedLine[] }
  | { readonly ok: false; readonly message: string };

type CaseInputFile =
  | { readonly kind: "audio"; readonly path: string }
  | { readonly kind: "transcript"; readonly path: string };

type CaseBucket = {
  inputs: CaseInputFile[];
  json: string[];
};

type LoadedCase = {
  readonly id: string;
  readonly language: ScoreLanguage;
  readonly expected: readonly ExpectedLine[];
  readonly source:
    | { readonly kind: "audio"; readonly bytes: Buffer }
    | { readonly kind: "transcript"; readonly transcript: string };
};

type Discovery =
  | { readonly ok: true; readonly cases: readonly LoadedCase[] }
  | { readonly ok: false; readonly messages: readonly string[] };

type VoiceSession = {
  readonly provider: VoiceProvider;
  readonly apiKey: string;
  readonly openaiApiKey: string | null;
  readonly transcriptionModel: string;
  readonly mappingModel: string;
};

type CaseOutcome =
  | { readonly ok: true; readonly case: ScoredCase }
  | { readonly ok: false; readonly case: FailedCase };

type CountTotals = {
  readonly linesCorrectPercent: number | null;
  readonly cleanLines: number;
  readonly expectedLines: number;
  readonly matchedLines: number;
  readonly missingLines: number;
  readonly extraLines: number;
  readonly quantityCorrect: number;
  readonly priceCorrect: number;
};

export async function scoreVoiceDirectory(
  dir: string,
  options: ScoreDirectoryOptions,
): Promise<VoiceScoreRun> {
  const fetchImpl = options?.fetchImpl;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetchImpl is required");
  }
  const env = options.env ?? process.env;
  const discovery = await discoverCases(dir);
  if (!discovery.ok) throw new Error(discovery.messages.join("\n"));
  const session = loadSession(env);
  const outcomes: CaseOutcome[] = [];
  for (const loaded of discovery.cases) {
    outcomes.push(await runCase(loaded, session, fetchImpl));
  }
  return finishRun(summarize(outcomes));
}

async function discoverCases(dir: string): Promise<Discovery> {
  await unlink(path.join(dir, `${VOICE_SCORE_MARKDOWN}.tmp`)).catch(() => undefined);
  await unlink(path.join(dir, `${VOICE_SCORE_JSON}.tmp`)).catch(() => undefined);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    return { ok: false, messages: [errorText(error)] };
  }
  names.sort(compareId);
  const messages: string[] = [];
  const buckets = new Map<string, CaseBucket>();
  for (const name of names) {
    if (name.startsWith(".") || REPORT_NAMES.has(name)) continue;
    const full = path.join(dir, name);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(full);
    } catch (error) {
      messages.push(`${name}: ${errorText(error)}`);
      continue;
    }
    if (info.isDirectory()) {
      messages.push(`${name} is a directory`);
      continue;
    }
    const { stem, extension } = splitName(name);
    if (extension === ".json") {
      bucketFor(buckets, stem).json.push(full);
      continue;
    }
    if (extension === ".txt") {
      bucketFor(buckets, stem).inputs.push({ kind: "transcript", path: full });
      continue;
    }
    if (AUDIO_EXTENSIONS.has(extension)) {
      bucketFor(buckets, stem).inputs.push({ kind: "audio", path: full });
      continue;
    }
    messages.push(`${name} is an unknown file`);
  }
  const cases: LoadedCase[] = [];
  for (const stem of [...buckets.keys()].sort(compareId)) {
    const bucket = buckets.get(stem);
    if (bucket === undefined) continue;
    if (bucket.inputs.length === 0) messages.push(`${stem} is missing audio or a transcript`);
    if (bucket.inputs.length > 1) messages.push(`${stem} has two inputs`);
    if (bucket.json.length === 0) messages.push(`${stem} is missing a json file`);
    if (bucket.json.length > 1) messages.push(`${stem} has two json files`);
    if (bucket.inputs.length !== 1 || bucket.json.length !== 1) continue;
    const loaded = await loadCase(stem, bucket);
    if (!loaded.ok) {
      messages.push(loaded.message);
      continue;
    }
    cases.push(loaded.case);
  }
  if (cases.length === 0 && messages.length === 0) messages.push("directory has no cases");
  if (messages.length > 0) return { ok: false, messages };
  cases.sort((left, right) => compareId(left.id, right.id));
  return { ok: true, cases };
}

async function loadCase(
  id: string,
  bucket: CaseBucket,
): Promise<{ ok: true; case: LoadedCase } | { ok: false; message: string }> {
  const input = bucket.inputs[0];
  const jsonPath = bucket.json[0];
  if (input === undefined || jsonPath === undefined) {
    return { ok: false, message: `${id} is missing audio or a transcript` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(stripBom(await readFile(jsonPath, "utf8"))) as unknown;
  } catch {
    return { ok: false, message: `${id}: invalid JSON` };
  }
  const expected = parseExpectedFile(id, raw);
  if (!expected.ok) return expected;
  try {
    if (input.kind === "transcript") {
      return {
        ok: true,
        case: {
          id,
          language: expected.language,
          expected: expected.lines,
          source: {
            kind: "transcript",
            transcript: stripBom(await readFile(input.path, "utf8")).trim(),
          },
        },
      };
    }
    return {
      ok: true,
      case: {
        id,
        language: expected.language,
        expected: expected.lines,
        source: { kind: "audio", bytes: await readFile(input.path) },
      },
    };
  } catch (error) {
    return { ok: false, message: `${id}: ${errorText(error)}` };
  }
}

function parseExpectedFile(id: string, raw: unknown): ExpectedDocument {
  if (!isRecord(raw)) return { ok: false, message: `${id}: expected an object` };
  const unknown = unexpectedKey(raw, CASE_KEYS);
  if (unknown !== null) return { ok: false, message: `${id}: unknown key ${unknown}` };
  const language = parseLanguage(raw["language"]);
  if (language === null) return { ok: false, message: `${id}: language must be en or he` };
  if (!Array.isArray(raw["lines"])) return { ok: false, message: `${id}: lines must be an array` };
  const lines: ExpectedLine[] = [];
  for (let index = 0; index < raw["lines"].length; index += 1) {
    const parsed = parseExpectedLine(raw["lines"][index]);
    if (!parsed.ok) return { ok: false, message: `${id}: line ${index + 1}: ${parsed.reason}` };
    lines.push(parsed.line);
  }
  return { ok: true, language, lines };
}

function parseExpectedLine(
  value: unknown,
): { ok: true; line: ExpectedLine } | { ok: false; reason: string } {
  if (!isRecord(value)) return { ok: false, reason: "must be an object" };
  const unknown = unexpectedKey(value, LINE_KEYS);
  if (unknown !== null) return { ok: false, reason: `unknown key ${unknown}` };
  const keywords = parseKeywords(value["keywords"]);
  if (keywords === null) {
    return { ok: false, reason: "keywords must be a non-empty list of words" };
  }
  const unit = canonicalVoiceUnit(value["unit"]);
  if (unit === null) return { ok: false, reason: "unit is not a voice unit" };
  if (typeof value["quantity"] !== "number" || !storableQuantity(unit, value["quantity"])) {
    return { ok: false, reason: "quantity is not storable" };
  }
  if (!Object.prototype.hasOwnProperty.call(value, "unitPrice")) {
    return { ok: false, reason: "unitPrice is required" };
  }
  const priceCents = parseUnitPrice(value["unitPrice"]);
  if (priceCents === undefined) {
    return {
      ok: false,
      reason: "unitPrice must be null or a positive amount with at most two decimal places",
    };
  }
  const room = parseRoom(value);
  if (room === null) return { ok: false, reason: "room must be a string or null" };
  return {
    ok: true,
    line: {
      keywords,
      quantity: value["quantity"],
      priceCents,
      unit,
      room,
    },
  };
}

function parseKeywords(value: unknown): readonly [string, ...string[]] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const keywords: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const keyword = entry.trim();
    if (keyword.length === 0 || tokens(keyword).length === 0) return null;
    keywords.push(keyword);
  }
  const [first, ...rest] = keywords;
  if (first === undefined) return null;
  return [first, ...rest];
}

function parseUnitPrice(value: unknown): SpokenCents | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6) return undefined;
  const parsed = parseSpokenUnitPriceCents(rounded);
  if (parsed === null) return undefined;
  return spokenCents(parsed);
}

function parseRoom(raw: Record<string, unknown>): RoomCheck | null {
  if (!Object.prototype.hasOwnProperty.call(raw, "room")) return { scored: false };
  const value = raw["room"];
  if (value === null) return { scored: true, name: null };
  if (typeof value !== "string") return null;
  const name = normalizeRoomName(value);
  if (name === null) return null;
  return { scored: true, name };
}

function parseLanguage(value: unknown): ScoreLanguage | null {
  if (typeof value !== "string") return null;
  const language = value.trim().toLowerCase();
  if (language === "en" || language === "he") return language;
  return null;
}

function storableQuantity(unit: CatalogUnit, value: number): boolean {
  if (unit === "hour") return isStorableHours(value);
  return isStorableQuantity(value);
}

function loadSession(env: NodeJS.ProcessEnv): VoiceSession {
  const provider = resolveVoiceProvider(env);
  if (provider === null) throw new Error("VOICE_PROVIDER must be xai or openai");
  const apiKey = voiceApiKey(env, provider);
  if (apiKey === null) {
    throw new Error(`Voice provider ${provider} is missing ${voiceApiKeyName(provider)}`);
  }
  const models = voiceModelsForProvider(provider, env);
  return {
    provider,
    apiKey,
    openaiApiKey: provider === "xai" ? voiceApiKey(env, "openai") : null,
    transcriptionModel: models.transcription,
    mappingModel: models.mapping,
  };
}

function accountFor(language: ScoreLanguage): WhisperAccountLanguage {
  const preset = language === "he" ? COUNTRY_PRESETS.IL : COUNTRY_PRESETS.US;
  return { countryCode: preset.countryCode, currencyCode: preset.currencyCode };
}

function unitSystemFor(language: ScoreLanguage): UnitSystem {
  return language === "he" ? COUNTRY_PRESETS.IL.unitSystem : COUNTRY_PRESETS.US.unitSystem;
}

async function runCase(
  loaded: LoadedCase,
  session: VoiceSession,
  fetchImpl: VoiceFetch,
): Promise<CaseOutcome> {
  const started = performance.now();
  let text: string | null = null;
  let transcriptionRaw: unknown = null;
  let transcriptionModel = session.transcriptionModel;
  try {
    if (loaded.source.kind === "audio") {
      const transcription = await transcribeVoiceAudio({
        provider: session.provider,
        apiKey: session.apiKey,
        audio: loaded.source.bytes,
        language: resolveWhisperLanguage(undefined, accountFor(loaded.language)),
        openaiApiKey: session.openaiApiKey,
        fetchImpl,
      });
      text = transcription.text;
      transcriptionRaw = transcription.raw;
      transcriptionModel = transcription.model;
    } else {
      text = loaded.source.transcript;
    }
    const completion = await completeVoiceExtract({
      provider: session.provider,
      apiKey: session.apiKey,
      model: session.mappingModel,
      transcript: text,
      catalogItems: [],
      unitSystem: unitSystemFor(loaded.language),
      fetchImpl,
    });
    const items = Array.isArray(completion.parsed.items) ? completion.parsed.items : [];
    const lines = draftSpokenLines(text, items, parseSpokenHours(completion.parsed.spokenHours));
    const alignments = scoreSpokenLines(loaded.expected, lines);
    return {
      ok: true,
      case: {
        id: loaded.id,
        language: loaded.language,
        input: loaded.source.kind,
        transcript: text,
        elapsedMs: Math.round(performance.now() - started),
        cost: caseCost({
          transcriptionModel,
          transcriptionRaw,
          mappingModel: session.mappingModel,
          mappingRaw: completion.raw,
        }),
        counts: alignmentCounts(alignments),
        alignments,
      },
    };
  } catch (error) {
    return {
      ok: false,
      case: {
        id: loaded.id,
        language: loaded.language,
        input: loaded.source.kind,
        transcript: text,
        elapsedMs: Math.round(performance.now() - started),
        cost: caseCost({
          transcriptionModel,
          transcriptionRaw,
          mappingModel: session.mappingModel,
          mappingRaw: null,
        }),
        error: errorText(error),
      },
    };
  }
}

function draftSpokenLines(
  transcript: string,
  items: readonly AILineItem[],
  spokenHours: number | null,
): readonly SpokenLine[] {
  const supplemented = supplementSpokenExtract(transcript, [...items], spokenHours, []);
  const drafted = ensureLaborLineFromSpokenHours(
    buildVoiceLineItems(supplemented.items, [], transcript),
    supplemented.spokenHours,
  );
  return drafted.map(spokenLineFromDraft);
}

function spokenLineFromDraft(line: BuiltVoiceLine): SpokenLine {
  return {
    name: line.name,
    quantity: line.quantity,
    unit: canonicalVoiceUnit(line.unit),
    priceCents: line.spokenUnitPriceCents === null ? null : spokenCents(line.spokenUnitPriceCents),
    room: line.roomName,
  };
}

function caseCost(input: {
  readonly transcriptionModel: string;
  readonly transcriptionRaw: unknown;
  readonly mappingModel: string;
  readonly mappingRaw: unknown;
}): CaseCost {
  const audioDurationSeconds = readAudioDurationSeconds(input.transcriptionRaw);
  const estimate = estimateVoiceCost({
    transcriptionModel: input.transcriptionModel,
    mappingModel: input.mappingModel,
    audioDurationSeconds,
    transcriptionUsage: readTranscriptionUsage(input.transcriptionRaw),
    mappingUsage: readMappingUsage(input.mappingRaw),
  });
  return {
    audioDurationSeconds,
    transcriptionUsd: estimate.transcriptionUsd,
    mappingUsd: estimate.mappingUsd,
    estimatedCostUsd: estimate.estimatedCostUsd,
  };
}

function alignmentCounts(alignments: readonly LineAlignment[]): AlignmentCounts {
  let cleanLines = 0;
  let matchedLines = 0;
  let missingLines = 0;
  let extraLines = 0;
  let quantityCorrect = 0;
  let priceCorrect = 0;
  for (const alignment of alignments) {
    if (alignment.kind === "clean") {
      cleanLines += 1;
      matchedLines += 1;
      quantityCorrect += 1;
      priceCorrect += 1;
    } else if (alignment.kind === "edited") {
      matchedLines += 1;
      if (!alignment.edits.includes("quantity")) quantityCorrect += 1;
      if (!alignment.edits.includes("price")) priceCorrect += 1;
    } else if (alignment.kind === "missing") {
      missingLines += 1;
    } else {
      extraLines += 1;
    }
  }
  const expectedLines = matchedLines + missingLines;
  return {
    cleanLines,
    expectedLines,
    matchedLines,
    missingLines,
    extraLines,
    quantityCorrect,
    priceCorrect,
    linesCorrectPercent: linesCorrectPercent(cleanLines, expectedLines),
  };
}

function summarize(outcomes: readonly CaseOutcome[]): VoiceScoreSummary {
  const scored: ScoredCase[] = [];
  const failed: FailedCase[] = [];
  for (const outcome of outcomes) {
    if (outcome.ok) scored.push(outcome.case);
    else failed.push(outcome.case);
  }
  scored.sort((left, right) => compareId(left.id, right.id));
  failed.sort((left, right) => compareId(left.id, right.id));
  const totals = sumCounts(scored);
  return {
    ...totals,
    byLanguage: {
      en: rollup("en", scored),
      he: rollup("he", scored),
    },
    worstCases: rankWorst(scored),
    cases: scored,
    failed,
  };
}

function sumCounts(cases: readonly ScoredCase[]): CountTotals {
  let cleanLines = 0;
  let expectedLines = 0;
  let matchedLines = 0;
  let missingLines = 0;
  let extraLines = 0;
  let quantityCorrect = 0;
  let priceCorrect = 0;
  for (const item of cases) {
    cleanLines += item.counts.cleanLines;
    expectedLines += item.counts.expectedLines;
    matchedLines += item.counts.matchedLines;
    missingLines += item.counts.missingLines;
    extraLines += item.counts.extraLines;
    quantityCorrect += item.counts.quantityCorrect;
    priceCorrect += item.counts.priceCorrect;
  }
  return {
    linesCorrectPercent: linesCorrectPercent(cleanLines, expectedLines),
    cleanLines,
    expectedLines,
    matchedLines,
    missingLines,
    extraLines,
    quantityCorrect,
    priceCorrect,
  };
}

function rollup(language: ScoreLanguage, cases: readonly ScoredCase[]): LanguageRollup {
  const totals = sumCounts(cases.filter((item) => item.language === language));
  return {
    language,
    cleanLines: totals.cleanLines,
    expectedLines: totals.expectedLines,
    linesCorrectPercent: totals.linesCorrectPercent,
  };
}

function rankWorst(cases: readonly ScoredCase[]): readonly WorstCase[] {
  return [...cases].sort(compareWorst).slice(0, WORST_CASE_LIMIT).map((item) => ({
    id: item.id,
    language: item.language,
    linesCorrectPercent: item.counts.linesCorrectPercent,
    cleanLines: item.counts.cleanLines,
    expectedLines: item.counts.expectedLines,
    extraLines: item.counts.extraLines,
  }));
}

function compareWorst(left: ScoredCase, right: ScoredCase): number {
  const leftRatio = rawRatio(left);
  const rightRatio = rawRatio(right);
  if (leftRatio === null && rightRatio !== null) return 1;
  if (leftRatio !== null && rightRatio === null) return -1;
  if (leftRatio !== null && rightRatio !== null && leftRatio !== rightRatio) {
    return leftRatio - rightRatio;
  }
  if (left.counts.extraLines !== right.counts.extraLines) {
    return right.counts.extraLines - left.counts.extraLines;
  }
  if (left.counts.missingLines !== right.counts.missingLines) {
    return right.counts.missingLines - left.counts.missingLines;
  }
  return compareId(left.id, right.id);
}

function rawRatio(item: ScoredCase): number | null {
  if (item.counts.expectedLines === 0) return null;
  return item.counts.cleanLines / item.counts.expectedLines;
}

function finishRun(summary: VoiceScoreSummary): VoiceScoreRun {
  return {
    summary,
    markdown: renderVoiceScoreMarkdown(summary),
    json: `${JSON.stringify(summary, null, 2)}\n`,
  };
}

function renderVoiceScoreMarkdown(summary: VoiceScoreSummary): string {
  const lines = ["# Voice score", "", summaryHeader(summary)];
  if (summary.failed.length > 0) {
    lines.push("", "## Failed", "");
    for (const failed of summary.failed) lines.push(`${failed.id}: ${failed.error}`);
  }
  for (const language of SCORE_LANGUAGES) {
    const rollupLine = summary.byLanguage[language];
    lines.push("", `## ${language === "en" ? "English" : "Hebrew"}`, "");
    lines.push(percentSentence(rollupLine.linesCorrectPercent, rollupLine.cleanLines, rollupLine.expectedLines));
  }
  lines.push("", "## Worst cases", "");
  if (summary.worstCases.length === 0) {
    lines.push("No scored cases.");
  } else {
    for (const worst of summary.worstCases) {
      const percent = worst.linesCorrectPercent === null ? "missing" : `${worst.linesCorrectPercent}%`;
      lines.push(
        `${worst.id} is ${percent} (${worst.cleanLines} of ${worst.expectedLines}) with ${worst.extraLines} extra lines.`,
      );
    }
  }
  for (const scored of summary.cases) {
    lines.push(
      "",
      `## ${scored.id}`,
      "",
      `Language ${scored.language}. Input ${scored.input}.`,
      "",
      scored.transcript,
      "",
      `Elapsed ${scored.elapsedMs} ms.`,
      `Audio duration ${scored.cost.audioDurationSeconds === null ? "missing" : String(scored.cost.audioDurationSeconds)}.`,
      `transcriptionUsd ${money(scored.cost.transcriptionUsd)}.`,
      `mappingUsd ${money(scored.cost.mappingUsd)}.`,
      `estimatedCostUsd ${money(scored.cost.estimatedCostUsd)}.`,
      "",
      countSentence(scored.counts),
      "",
    );
    for (const alignment of scored.alignments) lines.push(alignmentSentence(alignment));
  }
  lines.push("");
  return lines.join("\n");
}

function summaryHeader(summary: VoiceScoreSummary): string {
  const percent = percentSentence(
    summary.linesCorrectPercent,
    summary.cleanLines,
    summary.expectedLines,
  );
  if (summary.linesCorrectPercent === null) return percent;
  return [
    percent,
    `Matched ${summary.matchedLines}.`,
    `Missing ${summary.missingLines}.`,
    `Extra ${summary.extraLines}.`,
    `Quantity correct ${summary.quantityCorrect} of ${summary.matchedLines}.`,
    `Price correct ${summary.priceCorrect} of ${summary.matchedLines}.`,
  ].join(" ");
}

function percentSentence(percent: number | null, clean: number, expected: number): string {
  if (percent === null) return "No scored lines.";
  return `${percent}% of expected lines are clean (${clean} of ${expected}).`;
}

function countSentence(counts: AlignmentCounts): string {
  return [
    `Clean ${counts.cleanLines}.`,
    `Expected ${counts.expectedLines}.`,
    `Matched ${counts.matchedLines}.`,
    `Missing ${counts.missingLines}.`,
    `Extra ${counts.extraLines}.`,
    `Quantity correct ${counts.quantityCorrect}.`,
    `Price correct ${counts.priceCorrect}.`,
  ].join(" ");
}

function alignmentSentence(alignment: LineAlignment): string {
  if (alignment.kind === "clean") {
    return `clean ${alignment.observed.name}. Keywords ${alignment.expected.keywords.join(", ")}.`;
  }
  if (alignment.kind === "edited") {
    return `edited ${alignment.observed.name}. Keywords ${alignment.expected.keywords.join(", ")}. Edits ${alignment.edits.join(", ")}.`;
  }
  if (alignment.kind === "missing") {
    return `missing. Keywords ${alignment.expected.keywords.join(", ")}.`;
  }
  return `extra ${alignment.observed.name}.`;
}

function money(value: number | null): string {
  return value === null ? "missing" : String(value);
}

function bucketFor(buckets: Map<string, CaseBucket>, stem: string): CaseBucket {
  const existing = buckets.get(stem);
  if (existing !== undefined) return existing;
  const created: CaseBucket = { inputs: [], json: [] };
  buckets.set(stem, created);
  return created;
}

function splitName(name: string): { stem: string; extension: string } {
  const index = name.lastIndexOf(".");
  if (index <= 0) return { stem: name, extension: "" };
  return { stem: name.slice(0, index), extension: name.slice(index).toLowerCase() };
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function compareId(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unexpectedKey(value: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
