/**
 * Which vendor transcribes a voice quote and extracts the line items.
 *
 * VOICE_PROVIDER=xai|openai wins when it is set. When it is unset, xAI is
 * used if XAI_API_KEY is present, and OpenAI otherwise. An unrecognized
 * value disables voice instead of guessing a vendor.
 */

export type VoiceProvider = "xai" | "openai";

export const WHISPER_MODEL = "whisper-1";
export const MAPPING_MODEL = "gpt-4o";
export const XAI_STT_MODEL = "grok-voice-transcribe-2.0";
export const XAI_MAPPING_MODEL = "grok-4.3";

export const XAI_STT_URL = "https://api.x.ai/v1/stt";
export const XAI_CHAT_URL = "https://api.x.ai/v1/chat/completions";
export const OPENAI_TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions";
export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";

/**
 * Inverse text normalization (`format=true`) is documented for these
 * languages only. Hebrew is not in the list.
 * https://docs.x.ai/developers/model-capabilities/audio/speech-to-text
 */
const XAI_STT_FORMAT_LANGUAGES = new Set([
  "ar",
  "de",
  "en",
  "es",
  "fr",
  "ja",
  "pt",
  "ru",
  "sv",
  "vi",
  "zh",
]);

function isBlank(value: string | undefined): boolean {
  return typeof value !== "string" || value.trim() === "";
}

export function resolveVoiceProvider(env: NodeJS.ProcessEnv): VoiceProvider | null {
  const raw = env["VOICE_PROVIDER"];
  if (typeof raw === "string" && raw.trim() !== "") {
    const value = raw.trim().toLowerCase();
    if (value === "xai" || value === "openai") return value;
    return null;
  }
  if (!isBlank(env["XAI_API_KEY"])) return "xai";
  return "openai";
}

export function voiceApiKeyName(provider: VoiceProvider): "XAI_API_KEY" | "OPENAI_API_KEY" {
  return provider === "xai" ? "XAI_API_KEY" : "OPENAI_API_KEY";
}

export function voiceApiKey(env: NodeJS.ProcessEnv, provider: VoiceProvider): string | null {
  const value = env[voiceApiKeyName(provider)];
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

/** xAI extraction model. OpenAI stays on gpt-4o so a rollback ignores this. */
export function resolveVoiceLlmModel(env: NodeJS.ProcessEnv): string {
  const raw = env["VOICE_LLM_MODEL"];
  if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  return XAI_MAPPING_MODEL;
}

export function voiceModelsForProvider(
  provider: VoiceProvider,
  env: NodeJS.ProcessEnv,
): { transcription: string; mapping: string } {
  if (provider === "xai") {
    return { transcription: XAI_STT_MODEL, mapping: resolveVoiceLlmModel(env) };
  }
  return { transcription: WHISPER_MODEL, mapping: MAPPING_MODEL };
}

/**
 * `reasoning_effort` is documented for grok-4.3 only, including the
 * grok-4.3-latest alias. Other models reject the field.
 */
export function usesGrok43ReasoningSwitch(model: string): boolean {
  const id = model.trim().toLowerCase();
  return id === "grok-4.3" || id.startsWith("grok-4.3-");
}

function primaryLanguage(language: string | undefined): string {
  if (!language) return "";
  return language.trim().toLowerCase().split("-")[0] ?? "";
}

export function xaiSttFormatEnabled(language: string | undefined): boolean {
  return XAI_STT_FORMAT_LANGUAGES.has(primaryLanguage(language));
}

/** Hebrew is not in xAI's published speech-to-text language list. */
export function isHebrewLanguage(language: string | undefined): boolean {
  return primaryLanguage(language) === "he";
}

export function transcriptionUrl(provider: VoiceProvider): string {
  return provider === "xai" ? XAI_STT_URL : OPENAI_TRANSCRIPTIONS_URL;
}

export function chatCompletionsUrl(provider: VoiceProvider): string {
  return provider === "xai" ? XAI_CHAT_URL : OPENAI_CHAT_URL;
}
