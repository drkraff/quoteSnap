/**
 * Speech-to-text and quote extraction over HTTP.
 *
 * xAI transcription is POST /v1/stt (multipart). Extraction for both
 * vendors is an OpenAI-compatible POST /v1/chat/completions. The file
 * field is last, which xAI requires. keyterm is not sent: it would bias
 * the transcript toward trade words the contractor may not have said.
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
  xaiSttFormatEnabled,
  type VoiceProvider,
} from "./voice-provider.js";

export type VoiceFetch = typeof fetch;

export type VoiceTranscript = {
  text: string;
  raw: unknown;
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

export async function transcribeVoiceAudio(input: {
  provider: VoiceProvider;
  apiKey: string;
  audio: Buffer;
  language: string | undefined;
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
  if (!response.ok) throw await providerError(label, response);
  const raw = await readJson(response, label);
  return { text: transcriptText(raw, label), raw };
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
