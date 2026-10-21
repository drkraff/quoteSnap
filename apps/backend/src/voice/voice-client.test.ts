import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AILineItem } from "../types/voice.js";
import { parseSpokenHours } from "../workers/voice-price-attach.js";
import { validateAndBuildLineItems } from "../workers/voice-validation.js";
import { HEBREW_WHISPER_PROMPT, resolveWhisperLanguage } from "../workers/whisper-language.js";
import { supplementSpokenExtract } from "./spoken-extract.js";
import { readVoiceExtractResult } from "./quote-extract.js";
import { completeVoiceExtract, transcribeVoiceAudio, type VoiceFetch } from "./voice-client.js";
import type { VoiceProvider } from "./voice-provider.js";

const XAI_KEY = "xai-placeholder-not-a-real-key";
const OPENAI_KEY = "sk-proj-abc123def456ghi789";
const SOCKET_ID = "11111111-1111-4111-8111-111111111111";
const SAVED_HOURLY_CENTS = 1500;

const HEBREW_PHONE =
  "שלושה שקעים, מאה עשרים שקל כל אחד. החלפת לוח חשמל, אלף חמש מאות שקל. שעתיים עבודה, מאתיים שקל לשעה.";

const MERGED_PHONE_GUESS: AILineItem[] = [
  { name: "Lump Sum", quantity: 1, unit: "job", spokenUnitPriceCents: 320, confidence: 0.4 },
  { name: "Lump Sum", quantity: 1, unit: "job", spokenUnitPriceCents: 150000, confidence: 0.4 },
  { name: "Labor", quantity: 2, unit: "hour", confidence: 0.5 },
];

type Recorded = {
  url: string;
  method: string;
  headers: Headers;
  body: BodyInit | null | undefined;
};

function record(
  handler: (call: Recorded) => Response | Promise<Response>,
): { fetchImpl: VoiceFetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: VoiceFetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const call: Recorded = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body ?? null,
    };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

function formOf(body: BodyInit | null | undefined): FormData {
  assert.ok(body instanceof FormData);
  return body;
}

function jsonOf(body: BodyInit | null | undefined): Record<string, unknown> {
  assert.equal(typeof body, "string");
  const parsed: unknown = JSON.parse(body as string);
  assert.ok(parsed && typeof parsed === "object" && !Array.isArray(parsed));
  return parsed as Record<string, unknown>;
}

function toolCompletion(args: unknown): unknown {
  return {
    id: "chatcmpl-test",
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_test",
              type: "function",
              function: { name: "create_quote_items", arguments: args },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const CATALOG = [{ id: SOCKET_ID, name: "Socket", unit: "each" }];

describe("transcription request shape", () => {
  it("posts xAI speech-to-text with format for English and without it for Hebrew", async () => {
    const english = record(() =>
      jsonResponse({ text: "labour 100", language: "en", duration: 4.5 }),
    );
    const hebrew = record(() =>
      jsonResponse({ text: HEBREW_PHONE, language: "he", duration: 6 }),
    );
    const auto = record(() => jsonResponse({ text: "auto", duration: 1 }));

    await transcribeVoiceAudio({
      provider: "xai",
      apiKey: XAI_KEY,
      audio: Buffer.from("english-audio"),
      language: resolveWhisperLanguage(undefined, { countryCode: "US" }),
      fetchImpl: english.fetchImpl,
    });
    await transcribeVoiceAudio({
      provider: "xai",
      apiKey: XAI_KEY,
      audio: Buffer.from("hebrew-audio"),
      language: resolveWhisperLanguage(undefined, { countryCode: "IL" }),
      fetchImpl: hebrew.fetchImpl,
    });
    await transcribeVoiceAudio({
      provider: "xai",
      apiKey: XAI_KEY,
      audio: Buffer.from("auto-audio"),
      language: resolveWhisperLanguage(""),
      fetchImpl: auto.fetchImpl,
    });

    const englishCall = english.calls[0]!;
    assert.equal(englishCall.url, "https://api.x.ai/v1/stt");
    assert.equal(englishCall.method, "POST");
    assert.equal(englishCall.headers.get("authorization"), `Bearer ${XAI_KEY}`);
    assert.equal(englishCall.headers.get("content-type"), null);
    const englishForm = formOf(englishCall.body);
    assert.deepEqual([...englishForm.keys()], ["model", "language", "format", "file"]);
    assert.equal(englishForm.get("model"), "grok-voice-transcribe-2.0");
    assert.equal(englishForm.get("language"), "en");
    assert.equal(englishForm.get("format"), "true");
    assert.equal(englishForm.get("keyterm"), null);
    assert.equal(englishForm.get("audio_format"), null);
    const englishFile = englishForm.get("file");
    assert.ok(englishFile instanceof File);
    assert.equal(englishFile.name, "audio.m4a");
    assert.equal(englishFile.type, "audio/m4a");

    const hebrewForm = formOf(hebrew.calls[0]!.body);
    assert.deepEqual([...hebrewForm.keys()], ["model", "language", "file"]);
    assert.equal(hebrewForm.get("language"), "he");
    assert.equal(hebrewForm.get("format"), null);
    assert.equal(hebrewForm.get("keyterm"), null);
    assert.equal(hebrewForm.get("prompt"), null);
    assert.equal([...hebrewForm.keys()].includes(HEBREW_WHISPER_PROMPT), false);

    const autoForm = formOf(auto.calls[0]!.body);
    assert.deepEqual([...autoForm.keys()], ["model", "file"]);
    assert.equal(autoForm.get("language"), null);
    assert.equal(autoForm.get("format"), null);
  });

  it("posts OpenAI whisper with the Hebrew style hint and no format field", async () => {
    const seen = record(() => jsonResponse({ text: "labour 100" }));
    await transcribeVoiceAudio({
      provider: "openai",
      apiKey: OPENAI_KEY,
      audio: Buffer.from("hebrew-audio"),
      language: "he",
      fetchImpl: seen.fetchImpl,
    });
    await transcribeVoiceAudio({
      provider: "openai",
      apiKey: OPENAI_KEY,
      audio: Buffer.from("english-audio"),
      language: "en",
      fetchImpl: seen.fetchImpl,
    });

    const hebrew = seen.calls[0]!;
    assert.equal(hebrew.url, "https://api.openai.com/v1/audio/transcriptions");
    assert.equal(hebrew.headers.get("authorization"), `Bearer ${OPENAI_KEY}`);
    assert.equal(hebrew.headers.get("authorization")?.includes(XAI_KEY), false);
    const hebrewForm = formOf(hebrew.body);
    assert.deepEqual([...hebrewForm.keys()], ["model", "language", "prompt", "file"]);
    assert.equal(hebrewForm.get("model"), "whisper-1");
    assert.equal(hebrewForm.get("language"), "he");
    assert.equal(hebrewForm.get("prompt"), HEBREW_WHISPER_PROMPT);
    assert.equal(String(hebrewForm.get("prompt")).includes("שקע"), false);
    assert.equal(hebrewForm.get("format"), null);

    const englishForm = formOf(seen.calls[1]!.body);
    assert.deepEqual([...englishForm.keys()], ["model", "language", "file"]);
    assert.equal(englishForm.get("language"), "en");
    assert.equal(englishForm.get("prompt"), null);
  });

  it("uses Whisper when xAI rejects Hebrew and an OpenAI key is set", async () => {
    const seen = record((call) => {
      if (call.url === "https://api.x.ai/v1/stt") {
        return jsonResponse({ error: "unsupported language" }, 400);
      }
      return jsonResponse({ text: HEBREW_PHONE, duration: 6 });
    });
    const result = await transcribeVoiceAudio({
      provider: "xai",
      apiKey: XAI_KEY,
      openaiApiKey: OPENAI_KEY,
      audio: Buffer.from("hebrew-audio"),
      language: resolveWhisperLanguage(undefined, { countryCode: "IL" }),
      fetchImpl: seen.fetchImpl,
    });

    assert.equal(result.text, HEBREW_PHONE);
    assert.equal(result.model, "whisper-1");
    assert.equal(seen.calls.length, 2);

    const xaiCall = seen.calls[0]!;
    assert.equal(xaiCall.url, "https://api.x.ai/v1/stt");
    assert.equal(xaiCall.headers.get("authorization"), `Bearer ${XAI_KEY}`);
    const xaiForm = formOf(xaiCall.body);
    assert.deepEqual([...xaiForm.keys()], ["model", "language", "file"]);
    assert.equal(xaiForm.get("model"), "grok-voice-transcribe-2.0");
    assert.equal(xaiForm.get("language"), "he");
    assert.equal(xaiForm.get("format"), null);

    const whisper = seen.calls[1]!;
    assert.equal(whisper.url, "https://api.openai.com/v1/audio/transcriptions");
    assert.equal(whisper.headers.get("authorization"), `Bearer ${OPENAI_KEY}`);
    const whisperForm = formOf(whisper.body);
    assert.deepEqual([...whisperForm.keys()], ["model", "language", "prompt", "file"]);
    assert.equal(whisperForm.get("model"), "whisper-1");
    assert.equal(whisperForm.get("language"), "he");
    assert.equal(whisperForm.get("prompt"), HEBREW_WHISPER_PROMPT);
  });

  it("keeps a Hebrew xAI rejection when there is no OpenAI key, and does not fall back for other failures", async () => {
    async function onlyXai(status: number, language: string, openaiApiKey?: string) {
      const seen = record(() => jsonResponse({ error: "no" }, status));
      await assert.rejects(
        () =>
          transcribeVoiceAudio({
            provider: "xai",
            apiKey: XAI_KEY,
            openaiApiKey,
            audio: Buffer.from("audio"),
            language,
            fetchImpl: seen.fetchImpl,
          }),
        new RegExp(`xAI speech-to-text failed \\(${status}\\)`),
      );
      assert.equal(seen.calls.length, 1);
      assert.equal(seen.calls[0]!.url, "https://api.x.ai/v1/stt");
    }

    await onlyXai(400, "he");
    await onlyXai(400, "he", "   ");
    await onlyXai(401, "he", OPENAI_KEY);
    await onlyXai(403, "he-IL", OPENAI_KEY);
    await onlyXai(429, "he", OPENAI_KEY);
    await onlyXai(500, "he", OPENAI_KEY);
    await onlyXai(400, "en", OPENAI_KEY);

    const accepted = record(() => jsonResponse({ text: HEBREW_PHONE, duration: 2 }));
    const ok = await transcribeVoiceAudio({
      provider: "xai",
      apiKey: XAI_KEY,
      openaiApiKey: OPENAI_KEY,
      audio: Buffer.from("hebrew-audio"),
      language: "he-IL",
      fetchImpl: accepted.fetchImpl,
    });
    assert.equal(ok.model, "grok-voice-transcribe-2.0");
    assert.equal(ok.text, HEBREW_PHONE);
    assert.equal(accepted.calls.length, 1);
    assert.equal(formOf(accepted.calls[0]!.body).get("language"), "he-IL");
    assert.equal(formOf(accepted.calls[0]!.body).get("format"), null);
  });
});

describe("extraction request shape", () => {
  const allowed = new Set([
    "model",
    "messages",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "reasoning_effort",
  ]);

  async function chatBody(
    provider: VoiceProvider,
    model: string,
  ): Promise<Record<string, unknown>> {
    const seen = record(() => jsonResponse(toolCompletion(JSON.stringify({ items: [] }))));
    await completeVoiceExtract({
      provider,
      apiKey: provider === "xai" ? XAI_KEY : OPENAI_KEY,
      model,
      transcript: "labour 100",
      catalogItems: CATALOG,
      unitSystem: "metric",
      fetchImpl: seen.fetchImpl,
    });
    const call = seen.calls[0]!;
    const expectedUrl =
      provider === "xai"
        ? "https://api.x.ai/v1/chat/completions"
        : "https://api.openai.com/v1/chat/completions";
    assert.equal(call.url, expectedUrl);
    assert.equal(call.method, "POST");
    assert.equal(call.headers.get("content-type"), "application/json");
    assert.equal(
      call.headers.get("authorization"),
      `Bearer ${provider === "xai" ? XAI_KEY : OPENAI_KEY}`,
    );
    const body = jsonOf(call.body);
    for (const key of Object.keys(body)) {
      assert.equal(allowed.has(key), true, key);
    }
    assert.equal(body["parallel_tool_calls"], false);
    assert.deepEqual(body["tool_choice"], {
      type: "function",
      function: { name: "create_quote_items" },
    });
    return body;
  }

  it("sends the same tool schema to both providers and turns reasoning off for grok-4.3", async () => {
    const xai = await chatBody("xai", "grok-4.3");
    const openai = await chatBody("openai", "gpt-4o");
    const alias = await chatBody("xai", "grok-4.3-latest");
    const other = await chatBody("xai", "grok-4.5");

    assert.equal(xai["model"], "grok-4.3");
    assert.equal(xai["reasoning_effort"], "none");
    assert.equal(alias["reasoning_effort"], "none");
    assert.equal(openai["model"], "gpt-4o");
    assert.equal("reasoning_effort" in openai, false);
    assert.equal("reasoning_effort" in other, false);
    assert.equal(other["model"], "grok-4.5");
    assert.deepEqual(xai["tools"], openai["tools"]);
    assert.deepEqual(xai["messages"], openai["messages"]);

    const system = (xai["messages"] as Array<{ content: string }>)[0]!.content;
    assert.match(system, /labour 100/);
    assert.match(system, /Do NOT set quantity to 0\.5/);
    assert.match(system, /A spoken labour price always goes in spokenUnitPriceCents/);
    assert.match(system, /מאה עשרים/);
    assert.match(system, /Never name a line "Lump Sum"/);
    assert.match(system, new RegExp(SOCKET_ID));
    assert.match(system, /Prefer meter or sqm/);
    const tools = JSON.stringify(xai["tools"]);
    assert.match(tools, /create_quote_items/);
    assert.match(tools, /spokenUnitPriceCents/);
    assert.match(tools, /spokenMaterialCostCents/);
    assert.match(tools, /NEVER guess/);
    assert.equal(/"unitPriceCents"/.test(tools), false);
  });
});

describe("Hebrew and labour extraction for both providers", () => {
  function price(transcript: string, parsed: { items?: AILineItem[]; spokenHours?: number | null }) {
    const supplemented = supplementSpokenExtract(
      transcript,
      Array.isArray(parsed.items) ? parsed.items : [],
      parseSpokenHours(parsed.spokenHours),
      CATALOG,
    );
    const priced = validateAndBuildLineItems(supplemented.items, [
      { id: SOCKET_ID, name: "Socket", unit: "each", unit_price_cents: 8000 },
    ], {
      hourlyRateCents: SAVED_HOURLY_CENTS,
      spokenHours: supplemented.spokenHours,
      transcript,
      lookupRateCard: ({ name }) => (name === "Socket" ? 8000 : null),
    });
    return { spokenHours: supplemented.spokenHours, ...priced };
  }

  for (const provider of ["openai", "xai"] as const) {
    it(`keeps labour 100 and the Hebrew phone quote from a ${provider} tool call`, async () => {
      const labourArgs = {
        items: [{ name: "Labor", quantity: 0.5, unit: "hour", confidence: 0.7 }],
        spokenHours: 0.5,
      };
      const hebrewArgs = { items: MERGED_PHONE_GUESS, spokenHours: 0.5 };
      const queue = [
        provider === "xai" ? labourArgs : JSON.stringify(labourArgs),
        provider === "xai" ? hebrewArgs : JSON.stringify(hebrewArgs),
      ];
      const seen = record(() => jsonResponse(toolCompletion(queue.shift())));
      const labour = await completeVoiceExtract({
        provider,
        apiKey: provider === "xai" ? XAI_KEY : OPENAI_KEY,
        model: provider === "xai" ? "grok-4.3" : "gpt-4o",
        transcript: "labour 100",
        catalogItems: [],
        unitSystem: null,
        fetchImpl: seen.fetchImpl,
      });
      const hebrew = await completeVoiceExtract({
        provider,
        apiKey: provider === "xai" ? XAI_KEY : OPENAI_KEY,
        model: provider === "xai" ? "grok-4.3" : "gpt-4o",
        transcript: HEBREW_PHONE,
        catalogItems: CATALOG,
        unitSystem: "metric",
        fetchImpl: seen.fetchImpl,
      });

      const labourPriced = price("labour 100", labour.parsed);
      assert.equal(labourPriced.spokenHours, null);
      assert.equal(labourPriced.lineItems.length, 1);
      assert.equal(labourPriced.lineItems[0]?.name, "Labor");
      assert.equal(labourPriced.lineItems[0]?.quantity, 1);
      assert.equal(labourPriced.lineItems[0]?.unit, "job");
      assert.equal(labourPriced.lineItems[0]?.unitPriceCents, 10000);
      assert.equal(labourPriced.lineItems[0]?.priceSource, "spoken");
      assert.equal(labourPriced.lineItems.some((line) => line.quantity === 0.5), false);

      const hebrewPriced = price(HEBREW_PHONE, hebrew.parsed);
      assert.equal(hebrewPriced.spokenHours, 2);
      const socket = hebrewPriced.lineItems.find((line) => line.name === "Socket");
      const panel = hebrewPriced.lineItems.find((line) => /לוח חשמל/.test(line.name));
      const labor = hebrewPriced.lineItems.find((line) => line.name === "Labor");
      assert.equal(socket?.catalogItemId, SOCKET_ID);
      assert.equal(socket?.quantity, 3);
      assert.equal(socket?.unitPriceCents, 12000);
      assert.equal(socket?.priceSource, "spoken");
      assert.equal(panel?.quantity, 1);
      assert.equal(panel?.unit, "job");
      assert.equal(panel?.unitPriceCents, 150000);
      assert.equal(panel?.priceSource, "spoken");
      assert.equal(labor?.quantity, 2);
      assert.equal(labor?.unit, "hour");
      assert.equal(labor?.unitPriceCents, 20000);
      assert.equal(labor?.priceSource, "spoken");
      assert.equal(hebrewPriced.totalCents, 226000);
      assert.equal(hebrewPriced.lineItems.some((line) => /lump sum/i.test(line.name)), false);
    });
  }

  it("reads a tool call whose arguments are already an object", () => {
    const parsed = readVoiceExtractResult(
      toolCompletion({
        items: [{ name: "Labor", quantity: 0.5, unit: "hour", confidence: 0.7 }],
        spokenHours: 0.5,
      }),
    );
    assert.equal(parsed.items[0]?.name, "Labor");
    assert.equal(parsed.spokenHours, 0.5);
  });

  it("fails the transcription when the provider omits text", async () => {
    const seen = record(() => jsonResponse({ duration: 1 }, 200));
    await assert.rejects(
      () =>
        transcribeVoiceAudio({
          provider: "xai",
          apiKey: XAI_KEY,
          audio: Buffer.from("x"),
          language: "en",
          fetchImpl: seen.fetchImpl,
        }),
      /returned no text/,
    );
    const denied = record(() => jsonResponse({ error: "nope" }, 401));
    await assert.rejects(
      () =>
        transcribeVoiceAudio({
          provider: "openai",
          apiKey: OPENAI_KEY,
          audio: Buffer.from("x"),
          language: "en",
          fetchImpl: denied.fetchImpl,
        }),
      /OpenAI transcription failed \(401\)/,
    );
  });
});
