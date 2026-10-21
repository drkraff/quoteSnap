import { CLIENT_SENTENCE_MAX_LENGTH } from "../quotes/client-sentence.js";
import { EXCLUSIONS_MAX_LENGTH } from "../quotes/customer-fields.js";

const PRICE_OR_TRANSCRIPT_RE =
  /\b\d+(?:\.\d+)?\s*(?:shekels?|shekel|nis|dollars?|bucks|₪|\$)\b|\b(?:shekels?|shekel|nis|dollars?|bucks|₪|\$)\s*\d+|\bplus\s+\d+|\d+(?:\.\d+)?\s*(?:shekels?|shekel|nis|dollars?|bucks|₪|\$)?\s*each\b/i;

/**
 * A customer sentence names the job. A raw transcript fragment or a price
 * is not one — empty is better than quoting the recording.
 */
export function isClientFacingSentence(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return !PRICE_OR_TRANSCRIPT_RE.test(trimmed);
}

export function sanitizeClientFacingSentence(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!isClientFacingSentence(trimmed)) {
    return null;
  }
  return trimmed.length > CLIENT_SENTENCE_MAX_LENGTH
    ? trimmed.slice(0, CLIENT_SENTENCE_MAX_LENGTH)
    : trimmed;
}

/**
 * Join GPT `assumptions[]` (design extract JSON) into the durable
 * quotes.client_sentence text. Drops price fragments and raw transcript
 * quotes. Empty / missing extract → null so COALESCE can keep an existing sentence.
 * Does not invent copy.
 */
export function joinAssumptionsToClientSentence(value: unknown): string | null {
  const parts: string[] = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (isClientFacingSentence(trimmed)) {
        parts.push(trimmed);
      }
    }
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (isClientFacingSentence(trimmed)) {
      parts.push(trimmed);
    }
  }
  if (parts.length === 0) {
    return null;
  }
  const joined = parts.join("\n");
  return joined.length > CLIENT_SENTENCE_MAX_LENGTH
    ? joined.slice(0, CLIENT_SENTENCE_MAX_LENGTH)
    : joined;
}

const SPOKEN_EXCLUSION_RE = /\b([a-z0-9]+(?:\s+[a-z0-9]+){0,6})\s+not included\b/gi;

const HEBREW_EXCLUSION_RE =
  /לא\s+(?:כולל|כלול|נכלל|כלולה)\s+(?:את\s+)?([^\s,.]{2,}(?:\s+[^\s,.]{2,}){0,3})/g;

const EXCLUSION_CUE_RE = /\bnot included\b|לא\s+כולל|לא\s+כלול|לא\s+נכלל|אינ(?:ו|ה)\s+כלול/;

const GROUND_STOP = new Set([
  "the",
  "a",
  "an",
  "and",
  "with",
  "for",
  "to",
  "of",
  "is",
  "are",
  "was",
  "were",
  "on",
  "in",
  "at",
  "by",
  "from",
  "that",
  "this",
  "it",
  "be",
  "or",
  "as",
  "not",
  "no",
  "but",
  "so",
  "then",
]);

const EXCLUSION_STOP = new Set([
  "the",
  "a",
  "an",
  "and",
  "but",
  "so",
  "then",
  "that",
  "this",
  "with",
  "for",
  "to",
  "of",
  "is",
  "are",
  "was",
  "were",
  "be",
  "plus",
  "also",
]);

function looseText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u0590-\u05FF\s]/g, " ").replace(/\s+/g, " ").trim();
}

function contentTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !GROUND_STOP.has(word));
}

/** Every content word was actually spoken. A translated guess does not count. */
export function sentenceGroundedInTranscript(sentence: string, transcript: string): boolean {
  const words = contentTokens(sentence);
  if (words.length === 0) return false;
  const haystack = transcript.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

function transcriptHasExclusionCue(transcript: string): boolean {
  return EXCLUSION_CUE_RE.test(transcript.toLowerCase());
}

/**
 * "permit not included" said out loud. Keeps a short subject and drops a
 * price fragment. Does not invent an exclusion the contractor did not say.
 */
export function spokenExclusionPhrases(transcript: string): string[] {
  const phrases: string[] = [];
  const seen = new Set<string>();
  for (const match of transcript.toLowerCase().matchAll(SPOKEN_EXCLUSION_RE)) {
    let words = (match[1] ?? "").split(/\s+/).filter(Boolean);
    while (words.length > 1 && EXCLUSION_STOP.has(words[0] ?? "")) {
      words = words.slice(1);
    }
    if (words.length > 4) {
      words = words.slice(-4);
    }
    while (words.length > 1 && EXCLUSION_STOP.has(words[0] ?? "")) {
      words = words.slice(1);
    }
    if (words.length === 0) {
      continue;
    }
    const phrase = `${words.join(" ")} not included`;
    if (!isClientFacingSentence(phrase) || seen.has(phrase)) {
      continue;
    }
    seen.add(phrase);
    phrases.push(phrase);
  }
  HEBREW_EXCLUSION_RE.lastIndex = 0;
  for (const match of transcript.matchAll(HEBREW_EXCLUSION_RE)) {
    const subject = (match[1] ?? "").replace(/\s+/g, " ").trim();
    if (subject.length === 0) continue;
    const phrase = `לא כולל ${subject}`;
    if (!isClientFacingSentence(phrase) || seen.has(phrase)) continue;
    seen.add(phrase);
    phrases.push(phrase);
  }
  return phrases;
}

/**
 * The job sentence stays the note. Assumptions, and a spoken "not included"
 * the model dropped, go to Not included. When both come back, both are kept.
 */
export function splitVoiceCustomerCopy(
  extract: { clientSentence?: unknown; assumptions?: unknown },
  transcript: string,
): { clientSentence: string | null; exclusions: string | null } {
  const rawSentence = sanitizeClientFacingSentence(extract.clientSentence);
  const clientSentence =
    rawSentence && sentenceGroundedInTranscript(rawSentence, transcript) ? rawSentence : null;
  const parts: string[] = [];
  // A replacement (החלפה) is work. Only an exclusion the contractor said
  // ("not included" / לא כולל) can become Not included.
  if (transcriptHasExclusionCue(transcript)) {
    const fromModel = joinAssumptionsToClientSentence(extract.assumptions);
    if (fromModel) {
      for (const line of fromModel.split("\n")) {
        if (sentenceGroundedInTranscript(line, transcript)) parts.push(line);
      }
    }
  }
  const have = looseText(parts.join("\n"));
  for (const phrase of spokenExclusionPhrases(transcript)) {
    if (!have.includes(looseText(phrase))) {
      parts.push(phrase);
    }
  }
  if (parts.length === 0) {
    return { clientSentence, exclusions: null };
  }
  const joined = parts.join("\n");
  const exclusions = joined.length > EXCLUSIONS_MAX_LENGTH
    ? joined.slice(0, EXCLUSIONS_MAX_LENGTH)
    : joined;
  return { clientSentence, exclusions };
}
