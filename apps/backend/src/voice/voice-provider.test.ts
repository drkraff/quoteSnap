import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  resolveVoiceLlmModel,
  resolveVoiceProvider,
  usesGrok43ReasoningSwitch,
  voiceApiKey,
  voiceModelsForProvider,
  xaiSttFormatEnabled,
} from "./voice-provider.js";

const XAI_KEY = "xai-placeholder-not-a-real-key";
const OPENAI_KEY = "sk-proj-abc123def456ghi789";

describe("resolveVoiceProvider", () => {
  it("uses xAI when that key is set and the provider is unset", () => {
    assert.equal(resolveVoiceProvider({ XAI_API_KEY: XAI_KEY }), "xai");
    assert.equal(
      resolveVoiceProvider({ XAI_API_KEY: XAI_KEY, OPENAI_API_KEY: OPENAI_KEY }),
      "xai",
    );
    assert.equal(resolveVoiceProvider({ XAI_API_KEY: "  " }), "openai");
  });

  it("uses OpenAI when no xAI key is set", () => {
    assert.equal(resolveVoiceProvider({}), "openai");
    assert.equal(resolveVoiceProvider({ OPENAI_API_KEY: OPENAI_KEY }), "openai");
    assert.equal(resolveVoiceProvider({ VOICE_PROVIDER: "" }), "openai");
    assert.equal(resolveVoiceProvider({ VOICE_PROVIDER: "   " }), "openai");
  });

  it("lets VOICE_PROVIDER override which key is present", () => {
    assert.equal(
      resolveVoiceProvider({ VOICE_PROVIDER: "openai", XAI_API_KEY: XAI_KEY }),
      "openai",
    );
    assert.equal(
      resolveVoiceProvider({ VOICE_PROVIDER: " XAI ", OPENAI_API_KEY: OPENAI_KEY }),
      "xai",
    );
    assert.equal(resolveVoiceProvider({ VOICE_PROVIDER: "OpenAI" }), "openai");
  });

  it("rejects an unrecognized provider instead of guessing", () => {
    assert.equal(
      resolveVoiceProvider({ VOICE_PROVIDER: "grok", XAI_API_KEY: XAI_KEY }),
      null,
    );
  });
});

describe("voice model and key selection", () => {
  it("keeps OpenAI on whisper-1 and gpt-4o", () => {
    assert.deepEqual(voiceModelsForProvider("openai", { VOICE_LLM_MODEL: "grok-4.3" }), {
      transcription: "whisper-1",
      mapping: "gpt-4o",
    });
    assert.equal(voiceApiKey({ OPENAI_API_KEY: ` ${OPENAI_KEY} ` }, "openai"), OPENAI_KEY);
    assert.equal(voiceApiKey({ XAI_API_KEY: XAI_KEY }, "openai"), null);
  });

  it("defaults xAI extraction to grok-4.3 and honors VOICE_LLM_MODEL", () => {
    assert.equal(resolveVoiceLlmModel({}), "grok-4.3");
    assert.equal(resolveVoiceLlmModel({ VOICE_LLM_MODEL: "  " }), "grok-4.3");
    assert.equal(resolveVoiceLlmModel({ VOICE_LLM_MODEL: " grok-4.3-latest " }), "grok-4.3-latest");
    assert.deepEqual(voiceModelsForProvider("xai", {}), {
      transcription: "grok-voice-transcribe-2.0",
      mapping: "grok-4.3",
    });
    assert.equal(voiceApiKey({ XAI_API_KEY: XAI_KEY }, "xai"), XAI_KEY);
    assert.equal(voiceApiKey({ OPENAI_API_KEY: OPENAI_KEY }, "xai"), null);
  });

  it("sends reasoning_effort only for grok-4.3", () => {
    assert.equal(usesGrok43ReasoningSwitch("grok-4.3"), true);
    assert.equal(usesGrok43ReasoningSwitch("grok-4.3-latest"), true);
    assert.equal(usesGrok43ReasoningSwitch("Grok-4.3"), true);
    assert.equal(usesGrok43ReasoningSwitch("grok-4.5"), false);
    assert.equal(usesGrok43ReasoningSwitch("gpt-4o"), false);
  });
});

describe("xaiSttFormatEnabled", () => {
  it("turns format on only for languages the speech-to-text docs list", () => {
    for (const code of ["ar", "de", "en", "es", "fr", "ja", "pt", "ru", "sv", "vi", "zh"]) {
      assert.equal(xaiSttFormatEnabled(code), true, code);
    }
    assert.equal(xaiSttFormatEnabled("en-US"), true);
    assert.equal(xaiSttFormatEnabled("pt-BR"), true);
    assert.equal(xaiSttFormatEnabled("he"), false);
    assert.equal(xaiSttFormatEnabled("he-IL"), false);
    assert.equal(xaiSttFormatEnabled("HE"), false);
    assert.equal(xaiSttFormatEnabled(undefined), false);
    assert.equal(xaiSttFormatEnabled(""), false);
  });
});
