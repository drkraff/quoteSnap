import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  HEBREW_WHISPER_PROMPT,
  resolveWhisperLanguage,
  whisperTranscriptionHint,
} from "./whisper-language.js";

describe("resolveWhisperLanguage", () => {
  it("defaults to English when the env var is unset and the account is unknown", () => {
    assert.equal(resolveWhisperLanguage(undefined), "en");
    assert.equal(resolveWhisperLanguage(undefined, null), "en");
  });

  it("keeps an explicit override such as Hebrew", () => {
    assert.equal(resolveWhisperLanguage("he"), "he");
    assert.equal(resolveWhisperLanguage("en", { countryCode: "IL" }), "en");
  });

  it("omits the language pin when the env var is empty (auto-detect)", () => {
    assert.equal(resolveWhisperLanguage(""), undefined);
    assert.equal(resolveWhisperLanguage("", { countryCode: "IL" }), undefined);
  });

  it("transcribes an Israeli account as Hebrew when the env var is unset", () => {
    assert.equal(resolveWhisperLanguage(undefined, { countryCode: "IL" }), "he");
    assert.equal(resolveWhisperLanguage(undefined, { countryCode: "il", currencyCode: "ILS" }), "he");
    assert.equal(resolveWhisperLanguage(undefined, { currencyCode: "ILS" }), "he");
  });

  it("keeps a United States account in English", () => {
    assert.equal(resolveWhisperLanguage(undefined, { countryCode: "US" }), "en");
    assert.equal(resolveWhisperLanguage(undefined, { currencyCode: "USD" }), "en");
  });
});

describe("whisperTranscriptionHint", () => {
  it("asks Whisper to stay in Hebrew without planting job words", () => {
    const hint = whisperTranscriptionHint("he");
    assert.equal(hint.language, "he");
    assert.equal(hint.prompt, HEBREW_WHISPER_PROMPT);
    assert.equal(hint.prompt?.includes("שקע"), false);
    assert.equal(whisperTranscriptionHint("en").prompt, undefined);
    assert.deepEqual(whisperTranscriptionHint(undefined), {});
  });
});
