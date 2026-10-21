/**
 * Speech-to-text and quote extraction over HTTP.
 *
 * xAI transcription is POST /v1/stt (multipart). Extraction for both
 * vendors is an OpenAI-compatible POST /v1/chat/completions. The file
 * field is last, which xAI requires. keyterm is not sent: it would bias
 * the transcript toward trade words the contractor may not have said.
 * Hebrew is not in xAI's published language list. That call still sends
 * language=he and omits format. If xAI rejects it and an OpenAI key was
 * passed, the same audio is transcribed with Whisper. Extraction does not
 * move.
 */

import type { UnitSystem } from "../money/currency.js";
import type { VoiceExtractResult } from "../types/voice.js";
import { whisperTranscriptionHint } from "../workers/whisper-language.js";
import { buildQuoteChatBody, readVoiceExtractResult, type VoiceCatalogListing } from "./quote-extract.js";
import {
  WHISPER_MODEL,
  XAI_STT_MODEL,
  chatCompletionsUrl,
  transcriptionUrl,
  isHebrewLanguage,
  xaiSttFormatEnabled,
  type VoiceProvider,
} from "./voice-provider.js";

export type VoiceFetch = typeof fetch;

export type VoiceTranscript = {
  text: string;
  raw: unknown;
  /** Model that produced this transcript. Whisper when Hebrew fell back. */
  model: string;
};

export type VoiceModelCompletion = {
  raw: unknown;
  parsed: VoiceExtractResult;
};

function audioBlob(audio: Buffer): Blob {
  return new Blob([new Uint8Array(audio)], { type: "audio/m4a" });
}

async function providerError(label: string, response: Response): Promise<Error> {
  let detail = "";
  try {
    const text = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 180);
    if (text) detail = `: ${text}`;
  } catch {
    detail = "";
  }
  return new Error(`${label} failed (${response.status})${detail}`);
}

async function readJson(response: Response, label: string): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${label} returned a response that is not JSON`);
  }
}

function transcriptText(body: unknown, label: string): string {
  if (!body || typeof body !== "object") {
    throw new Error(`${label} returned no text`);
  }
  const text = (body as { text?: unknown }).text;
  if (typeof text !== "string") throw new Error(`${label} returned no text`);
  return text;
}

function appendTranscriptionFields(
  form: FormData,
  provider: VoiceProvider,
  language: string | undefined,
): void {
  if (provider === "xai") {
    form.append("model", XAI_STT_MODEL);
    if (language) form.append("language", language);
    // format=true writes spoken numbers and currency as digits. It needs a
    // language, and Hebrew is outside the documented set, so it is omitted.
    if (xaiSttFormatEnabled(language)) form.append("format", "true");
    return;
  }
  form.append("model", WHISPER_MODEL);
  const hint = whisperTranscriptionHint(language);
  if (hint.language) form.append("language", hint.language);
  if (hint.prompt) form.append("prompt", hint.prompt);
}

/**
 * A 4xx other than auth or rate-limit means xAI refused this request.
 * 401, 403, and 429 are not a reason to transcribe with the other vendor.
 */
function xaiRejectedRequest(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429;
}

export async function transcribeVoiceAudio(input: {
  provider: VoiceProvider;
  apiKey: string;
  audio: Buffer;
  language: string | undefined;
  /** Used only when xAI rejects a Hebrew transcription. */
  openaiApiKey?: string | null;
  fetchImpl?: VoiceFetch;
}): Promise<VoiceTranscript> {
  const doFetch = input.fetchImpl ?? fetch;
  const form = new FormData();
  appendTranscriptionFields(form, input.provider, input.language);
  form.append("file", audioBlob(input.audio), "audio.m4a");

  const label = input.provider === "xai" ? "xAI speech-to-text" : "OpenAI transcription";
  const response = await doFetch(transcriptionUrl(input.provider), {
    method: "POST",
    headers: { Authorization: `Bearer ${input.apiKey}` },
    body: form,
  });
  const fallbackKey = input.openaiApiKey?.trim() ?? "";
  if (
    !response.ok &&
    input.provider === "xai" &&
    isHebrewLanguage(input.language) &&
    xaiRejectedRequest(response.status) &&
    fallbackKey !== ""
  ) {
    try {
      await response.text();
    } catch {
      // The xAI body is unused once Whisper takes the audio.
    }
    return transcribeVoiceAudio({
      provider: "openai",
      apiKey: fallbackKey,
      audio: input.audio,
      language: "he",
      fetchImpl: input.fetchImpl,
    });
  }
  if (!response.ok) throw await providerError(label, response);
  const raw = await readJson(response, label);
  return {
    text: transcriptText(raw, label),
    raw,
    model: input.provider === "xai" ? XAI_STT_MODEL : WHISPER_MODEL,
  };
}

export async function completeVoiceExtract(input: {
  provider: VoiceProvider;
  apiKey: string;
  model: string;
  transcript: string;
  catalogItems: VoiceCatalogListing[];
  unitSystem: UnitSystem | null;
  fetchImpl?: VoiceFetch;
}): Promise<VoiceModelCompletion> {
  const doFetch = input.fetchImpl ?? fetch;
  const body = buildQuoteChatBody(input);
  const label = input.provider === "xai" ? "xAI chat" : "OpenAI chat";
  const response = await doFetch(chatCompletionsUrl(input.provider), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await providerError(label, response);
  const raw = await readJson(response, label);
  return { raw, parsed: readVoiceExtractResult(raw) };
}
