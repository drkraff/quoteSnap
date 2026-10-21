/**
 * Whisper language pin for transcription.
 *
 * An explicit WHISPER_LANGUAGE wins. An empty string opts into auto-detect.
 * When the env var is unset, the contractor's account decides: Israel
 * (country IL, or ILS when no country is stored) is Hebrew, the United
 * States is English. Forcing English on an Israeli account turns Hebrew
 * speech into the wrong language.
 */

export type WhisperAccountLanguage = {
  countryCode?: string | null;
  currencyCode?: string | null;
};

/** Style hint only. Not a list of job items, so those words are not planted. */
export const HEBREW_WHISPER_PROMPT = "תמלול בעברית, כפי שנאמר.";

export function resolveWhisperLanguage(
  envValue: string | undefined,
  account?: WhisperAccountLanguage | null,
): string | undefined {
  if (envValue === "") return undefined;
  if (typeof envValue === "string") {
    const trimmed = envValue.trim();
    if (trimmed !== "") return trimmed;
  }
  const country = account?.countryCode?.trim().toUpperCase() ?? "";
  if (country === "IL") return "he";
  if (country === "US") return "en";
  const currency = account?.currencyCode?.trim().toUpperCase() ?? "";
  if (currency === "ILS") return "he";
  if (currency === "USD") return "en";
  return "en";
}

export function whisperTranscriptionHint(language: string | undefined): {
  language?: string;
  prompt?: string;
} {
  if (!language) return {};
  if (language === "he") return { language: "he", prompt: HEBREW_WHISPER_PROMPT };
  return { language };
}
