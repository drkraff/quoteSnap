import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { CatalogUnit } from "../catalog/units.js";
import { COUNTRY_PRESETS, voiceUnitRule } from "../money/currency.js";
import { runVoiceScoreCli } from "./voice-score-main.js";
import {
  estimateVoiceCost,
  MAPPING_MODEL,
  readMappingUsage,
  readTranscriptionUsage,
  WHISPER_MODEL,
} from "./voice-cost.js";
import type { VoiceFetch } from "./voice-client.js";
import {
  OPENAI_CHAT_URL,
  OPENAI_TRANSCRIPTIONS_URL,
  XAI_CHAT_URL,
  XAI_STT_URL,
} from "./voice-provider.js";
import {
  linesCorrectPercent,
  scoreSpokenLines,
  scoreVoiceDirectory,
  spokenCents,
  type ExpectedLine,
  type LineAlignment,
  type RoomCheck,
  type ScoreDirectoryOptions,
  type SpokenLine,
} from "./voice-score.js";

type Assert<T extends true> = T;
type DirectoryOptions = Parameters<typeof scoreVoiceDirectory>[1];
type _fetchImplIsRequired = Assert<
  undefined extends DirectoryOptions
    ? false
    : undefined extends ScoreDirectoryOptions["fetchImpl"]
      ? false
      : true
>;

function expectedLine(input: {
  keywords: readonly [string, ...string[]];
  quantity: number;
  priceCents: number | null;
  unit: CatalogUnit;
  room?: RoomCheck;
}): ExpectedLine {
  return {
    keywords: input.keywords,
    quantity: input.quantity,
    priceCents: input.priceCents === null ? null : spokenCents(input.priceCents),
    unit: input.unit,
    room: input.room ?? { scored: false },
  };
}

function spokenLine(input: {
  name: string;
  quantity: number;
  priceCents: number | null;
  unit: CatalogUnit | null;
  room?: string | null;
}): SpokenLine {
  return {
    name: input.name,
    quantity: input.quantity,
    priceCents: input.priceCents === null ? null : spokenCents(input.priceCents),
    unit: input.unit,
    room: input.room ?? null,
  };
}

function kinds(alignments: readonly LineAlignment[]): string[] {
  return alignments.map((alignment) => alignment.kind);
}

function editsOf(alignment: LineAlignment | undefined): readonly string[] {
  assert.equal(alignment?.kind, "edited");
  if (alignment?.kind !== "edited") return [];
  return alignment.edits;
}

describe("scoreSpokenLines", () => {
  it("pairs swapped outlet lines as two clean lines", () => {
    const alignments = scoreSpokenLines(
      [
        expectedLine({
          keywords: ["kitchen", "outlet"],
          quantity: 2,
          priceCents: 8000,
          unit: "each",
        }),
        expectedLine({
          keywords: ["bath", "outlet"],
          quantity: 1,
          priceCents: 4000,
          unit: "each",
        }),
      ],
      [
        spokenLine({ name: "Bath outlet", quantity: 1, priceCents: 4000, unit: "each" }),
        spokenLine({ name: "Kitchen outlet", quantity: 2, priceCents: 8000, unit: "each" }),
      ],
    );
    assert.deepEqual(kinds(alignments), ["clean", "clean"]);
    assert.equal(alignments[0]?.kind === "clean" && alignments[0].observed.name, "Kitchen outlet");
    assert.equal(alignments[1]?.kind === "clean" && alignments[1].observed.name, "Bath outlet");
  });

  it("keeps an earlier expected line on the shared best match", () => {
    const alignments = scoreSpokenLines(
      [
        expectedLine({ keywords: ["outlet"], quantity: 1, priceCents: 10000, unit: "each" }),
        expectedLine({
          keywords: ["gfci", "outlet"],
          quantity: 1,
          priceCents: 10000,
          unit: "each",
        }),
      ],
      [
        spokenLine({ name: "gfci outlet", quantity: 1, priceCents: 10000, unit: "each" }),
        spokenLine({ name: "outlet", quantity: 1, priceCents: 5000, unit: "each" }),
      ],
    );
    assert.deepEqual(kinds(alignments), ["clean", "missing", "extra"]);
    assert.equal(alignments[0]?.kind === "clean" && alignments[0].observed.name, "gfci outlet");
    assert.equal(alignments[2]?.kind === "extra" && alignments[2].observed.name, "outlet");
  });

  it("prefers fewer field edits, then less leftover name, then the earlier line", () => {
    const byEdits = scoreSpokenLines(
      [expectedLine({ keywords: ["outlet"], quantity: 2, priceCents: 10000, unit: "each" })],
      [
        spokenLine({ name: "outlet", quantity: 1, priceCents: 10000, unit: "each" }),
        spokenLine({ name: "outlet", quantity: 2, priceCents: 10000, unit: "each" }),
      ],
    );
    assert.deepEqual(kinds(byEdits), ["clean", "extra"]);
    assert.equal(byEdits[0]?.kind === "clean" && byEdits[0].observed.quantity, 2);

    const byLeftover = scoreSpokenLines(
      [expectedLine({ keywords: ["outlet"], quantity: 1, priceCents: 10000, unit: "each" })],
      [
        spokenLine({ name: "kitchen outlet", quantity: 1, priceCents: 10000, unit: "each" }),
        spokenLine({ name: "outlet", quantity: 1, priceCents: 10000, unit: "each" }),
      ],
    );
    assert.equal(byLeftover[0]?.kind === "clean" && byLeftover[0].observed.name, "outlet");
    assert.equal(byLeftover[1]?.kind === "extra" && byLeftover[1].observed.name, "kitchen outlet");

    const byIndex = scoreSpokenLines(
      [expectedLine({ keywords: ["outlet"], quantity: 1, priceCents: 10000, unit: "each" })],
      [
        spokenLine({
          name: "outlet",
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: "first",
        }),
        spokenLine({
          name: "outlet",
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: "second",
        }),
      ],
    );
    assert.equal(byIndex[0]?.kind === "clean" && byIndex[0].observed.room, "first");
    assert.equal(byIndex[1]?.kind === "extra" && byIndex[1].observed.room, "second");
  });

  it("records a quantity miss and treats null prices as equal", () => {
    const quantity = scoreSpokenLines(
      [expectedLine({ keywords: ["outlet"], quantity: 2, priceCents: 10000, unit: "each" })],
      [spokenLine({ name: "outlet", quantity: 3, priceCents: 10000, unit: "each" })],
    );
    assert.deepEqual(editsOf(quantity[0]), ["quantity"]);

    const bothNull = scoreSpokenLines(
      [expectedLine({ keywords: ["labor"], quantity: 1, priceCents: null, unit: "hour" })],
      [spokenLine({ name: "Labor", quantity: 1, priceCents: null, unit: "hour" })],
    );
    assert.deepEqual(kinds(bothNull), ["clean"]);

    const spokenPrice = scoreSpokenLines(
      [expectedLine({ keywords: ["labor"], quantity: 1, priceCents: null, unit: "job" })],
      [spokenLine({ name: "Labor", quantity: 1, priceCents: 10000, unit: "job" })],
    );
    assert.deepEqual(editsOf(spokenPrice[0]), ["price"]);

    const ordered = scoreSpokenLines(
      [
        expectedLine({
          keywords: ["outlet"],
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: { scored: true, name: "kitchen" },
        }),
      ],
      [
        spokenLine({
          name: "outlet",
          quantity: 2,
          priceCents: 10000,
          unit: "each",
          room: "bath",
        }),
      ],
    );
    assert.deepEqual(editsOf(ordered[0]), ["quantity", "room"]);
  });

  it("counts a keyword miss as missing plus extra, and ignores one extra in the percent", () => {
    const missed = scoreSpokenLines(
      [expectedLine({ keywords: ["panel"], quantity: 1, priceCents: 150000, unit: "job" })],
      [spokenLine({ name: "cable and materials", quantity: 1, priceCents: 150000, unit: "job" })],
    );
    assert.deepEqual(kinds(missed), ["missing", "extra"]);

    const withExtra = scoreSpokenLines(
      [expectedLine({ keywords: ["labor"], quantity: 1, priceCents: 10000, unit: "job" })],
      [
        spokenLine({ name: "Labor", quantity: 1, priceCents: 10000, unit: "job" }),
        spokenLine({ name: "cable and materials", quantity: 1, priceCents: 15000, unit: "job" }),
      ],
    );
    assert.deepEqual(kinds(withExtra), ["clean", "extra"]);
    const clean = withExtra.filter((alignment) => alignment.kind === "clean").length;
    const expectedCount = withExtra.filter((alignment) => alignment.kind !== "extra").length;
    assert.equal(linesCorrectPercent(clean, expectedCount), 100);
  });

  it("scores a room only when the expected line asks for one", () => {
    const ignored = scoreSpokenLines(
      [expectedLine({ keywords: ["outlet"], quantity: 1, priceCents: 10000, unit: "each" })],
      [
        spokenLine({
          name: "outlet",
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: "Kitchen",
        }),
      ],
    );
    assert.deepEqual(kinds(ignored), ["clean"]);

    const folded = scoreSpokenLines(
      [
        expectedLine({
          keywords: ["outlet"],
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: { scored: true, name: "Kitchen" },
        }),
      ],
      [
        spokenLine({
          name: "outlet",
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: "kitchen",
        }),
      ],
    );
    assert.deepEqual(kinds(folded), ["clean"]);

    const wrong = scoreSpokenLines(
      [
        expectedLine({
          keywords: ["outlet"],
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: { scored: true, name: "kitchen" },
        }),
      ],
      [
        spokenLine({
          name: "outlet",
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: "bath",
        }),
      ],
    );
    assert.deepEqual(editsOf(wrong[0]), ["room"]);

    const ungrouped = scoreSpokenLines(
      [
        expectedLine({
          keywords: ["outlet"],
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: { scored: true, name: null },
        }),
      ],
      [
        spokenLine({
          name: "outlet",
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: "Kitchen",
        }),
      ],
    );
    assert.deepEqual(editsOf(ungrouped[0]), ["room"]);

    const bothUngrouped = scoreSpokenLines(
      [
        expectedLine({
          keywords: ["outlet"],
          quantity: 1,
          priceCents: 10000,
          unit: "each",
          room: { scored: true, name: null },
        }),
      ],
      [spokenLine({ name: "outlet", quantity: 1, priceCents: 10000, unit: "each", room: null })],
    );
    assert.deepEqual(kinds(bothUngrouped), ["clean"]);
  });
});

describe("linesCorrectPercent", () => {
  it("rounds one of three to 33.3 and returns null when nothing was expected", () => {
    assert.equal(linesCorrectPercent(1, 3), 33.3);
    assert.equal(linesCorrectPercent(0, 0), null);
    assert.equal(linesCorrectPercent(0, 1), 0);
  });
});

describe("spokenCents", () => {
  it("accepts a positive integer cent count", () => {
    assert.equal(spokenCents(10000), 10000);
    assert.throws(() => spokenCents(0), /positive integer/);
  });
});

const SAMPLE_DIR = fileURLToPath(new URL("./score-cases/", import.meta.url));
const OPENAI_ENV = {
  VOICE_PROVIDER: "openai",
  OPENAI_API_KEY: "test-key",
};
const HEBREW_PANEL =
  "שלושה שקעים, מאה עשרים שקל כל אחד. החלפת לוח חשמל, אלף חמש מאות שקל. שעתיים עבודה, מאתיים שקל לשעה.";

type RecordedCall = {
  url: string;
  body: string;
  authorization: string | null;
  language: string | null;
};

function requestUrl(input: Parameters<VoiceFetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function emptyToolCall(): unknown {
  return {
    choices: [
      {
        message: {
          tool_calls: [
            {
              function: {
                name: "create_quote_items",
                arguments: JSON.stringify({ items: [] }),
              },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
}

function toolCall(items: readonly unknown[]): unknown {
  return {
    choices: [
      {
        message: {
          tool_calls: [
            {
              function: {
                name: "create_quote_items",
                arguments: JSON.stringify({ items }),
              },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
}

function recordFetch(handler: (call: RecordedCall) => Response): {
  fetchImpl: VoiceFetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchImpl: VoiceFetch = async (input, init) => {
    const body = init?.body;
    let language: string | null = null;
    let bodyText = "";
    if (body instanceof FormData) language = stringOrNull(body.get("language"));
    else if (typeof body === "string") bodyText = body;
    const headers = new Headers(init?.headers);
    const call: RecordedCall = {
      url: requestUrl(input),
      body: bodyText,
      authorization: headers.get("authorization"),
      language,
    };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

function stringOrNull(value: FormDataEntryValue | null): string | null {
  return typeof value === "string" ? value : null;
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "voice-score-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeTranscriptCase(
  dir: string,
  id: string,
  transcript: string,
  document: unknown,
): Promise<void> {
  await writeFile(path.join(dir, `${id}.txt`), `${transcript}\n`);
  await writeFile(path.join(dir, `${id}.json`), `${JSON.stringify(document, null, 2)}\n`);
}

function laborDocument(quantity: number, unitPrice: number | null, unit: string): unknown {
  return {
    language: "en",
    lines: [{ keywords: ["labor"], quantity, unitPrice, unit }],
  };
}

function lineDocument(
  keywords: readonly string[],
  quantity: number,
  unitPrice: number | null,
  unit: string,
  room?: string | null,
): unknown {
  const line: Record<string, unknown> = { keywords, quantity, unitPrice, unit };
  if (room !== undefined) line["room"] = room;
  return { language: "en", lines: [line] };
}

describe("scoreVoiceDirectory", () => {
  it("scores the sample transcripts at 100 without calling speech-to-text", async () => {
    const { fetchImpl, calls } = recordFetch(() => Response.json(emptyToolCall()));
    const run = await scoreVoiceDirectory(SAMPLE_DIR, {
      env: { ...OPENAI_ENV, WHISPER_LANGUAGE: "en" },
      fetchImpl,
    });
    assert.equal(run.summary.linesCorrectPercent, 100);
    assert.equal(run.summary.cleanLines, 7);
    assert.equal(run.summary.expectedLines, 7);
    assert.equal(run.summary.byLanguage.en.linesCorrectPercent, 100);
    assert.equal(run.summary.byLanguage.en.expectedLines, 4);
    assert.equal(run.summary.byLanguage.he.linesCorrectPercent, 100);
    assert.equal(run.summary.byLanguage.he.expectedLines, 3);
    assert.equal(calls.length, 5);
    const transcripts = new Map(run.summary.cases.map((item) => [item.id, item]));
    assert.equal(transcripts.get("labor-100")?.transcript, "labour 100");
    assert.equal(transcripts.get("half-hour-labor")?.transcript, "half an hour of labour");
    assert.equal(transcripts.get("cable-and-materials")?.transcript, "plus 150 for cable and materials");
    assert.equal(transcripts.get("two-hours-labour")?.transcript, "2 hours of labour at 95 an hour");
    assert.equal(transcripts.get("hebrew-panel")?.transcript, HEBREW_PANEL);
    for (const scored of run.summary.cases) {
      assert.equal(scored.counts.linesCorrectPercent, 100, scored.id);
      assert.equal(scored.counts.extraLines, 0, scored.id);
      assert.equal(scored.counts.missingLines, 0, scored.id);
      assert.equal(typeof scored.cost.mappingUsd, "number", scored.id);
      assert.equal(scored.cost.estimatedCostUsd, null, scored.id);
      assert.equal(scored.cost.transcriptionUsd, null, scored.id);
      assert.equal(scored.cost.audioDurationSeconds, null, scored.id);
      assert.equal(run.markdown.includes(scored.transcript), true, scored.id);
      assert.equal(run.json.includes(scored.transcript), true, scored.id);
    }
    assert.equal(run.markdown.includes("transcriptionUsd"), true);
    assert.equal(run.markdown.includes("mappingUsd"), true);
    assert.equal(run.markdown.includes("estimatedCostUsd"), true);
    assert.equal(run.markdown.includes("Elapsed"), true);
    for (const call of calls) {
      assert.equal(call.url.includes("audio/transcriptions"), false);
      assert.equal(call.url.includes("/v1/stt"), false);
      assert.equal(call.authorization, "Bearer test-key");
      const rule = call.body.includes(HEBREW_PANEL)
        ? voiceUnitRule(COUNTRY_PRESETS.IL.unitSystem)
        : voiceUnitRule(COUNTRY_PRESETS.US.unitSystem);
      assert.equal(call.body.includes(rule), true);
    }
  });

  it("pools one clean line and a two-line miss as 33.3", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "hit", "labour 100", laborDocument(1, 100, "job"));
      await writeTranscriptCase(dir, "miss", "hello there", {
        language: "en",
        lines: [
          { keywords: ["socket"], quantity: 1, unitPrice: 80, unit: "each" },
          { keywords: ["panel"], quantity: 1, unitPrice: 1500, unit: "job" },
        ],
      });
      const { fetchImpl } = recordFetch(() => Response.json(emptyToolCall()));
      const run = await scoreVoiceDirectory(dir, { env: OPENAI_ENV, fetchImpl });
      assert.equal(run.summary.cleanLines, 1);
      assert.equal(run.summary.expectedLines, 3);
      assert.equal(run.summary.linesCorrectPercent, 33.3);
      assert.equal(run.summary.byLanguage.en.linesCorrectPercent, 33.3);
      const hit = run.summary.cases.find((item) => item.id === "hit");
      const miss = run.summary.cases.find((item) => item.id === "miss");
      assert.equal(hit?.counts.linesCorrectPercent, 100);
      assert.equal(miss?.counts.linesCorrectPercent, 0);
    });
  });

  it("ranks the five lowest ratios with zero expected lines last", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "b-extra", "labour 100", lineDocument(["socket"], 1, null, "each"));
      await writeTranscriptCase(dir, "c-miss", "hello there", {
        language: "en",
        lines: [
          { keywords: ["socket"], quantity: 1, unitPrice: null, unit: "each" },
          { keywords: ["panel"], quantity: 1, unitPrice: null, unit: "job" },
        ],
      });
      await writeTranscriptCase(dir, "a-none", "hello there", lineDocument(["socket"], 1, null, "each"));
      await writeTranscriptCase(dir, "f-clean", "labour 100", laborDocument(1, 100, "job"));
      await writeTranscriptCase(dir, "e-zero", "hello there", { language: "en", lines: [] });
      const { fetchImpl } = recordFetch(() => Response.json(emptyToolCall()));
      const run = await scoreVoiceDirectory(dir, { env: OPENAI_ENV, fetchImpl });
      assert.deepEqual(
        run.summary.worstCases.map((item) => item.id),
        ["b-extra", "c-miss", "a-none", "f-clean", "e-zero"],
      );
    });
  });

  it("counts a quantity miss in the summary and leaves the price correct", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "qty", "labour 100", laborDocument(2, 100, "job"));
      const { fetchImpl } = recordFetch(() => Response.json(emptyToolCall()));
      const run = await scoreVoiceDirectory(dir, { env: OPENAI_ENV, fetchImpl });
      const scored = run.summary.cases[0];
      assert.equal(scored?.counts.quantityCorrect, 0);
      assert.equal(scored?.counts.priceCorrect, 1);
      assert.equal(scored?.counts.matchedLines, 1);
      assert.equal(scored?.alignments[0]?.kind, "edited");
      if (scored?.alignments[0]?.kind === "edited") {
        assert.deepEqual(scored.alignments[0].edits, ["quantity"]);
      }
    });
  });

  it("treats JSON null room as ungrouped and folds a scored room name", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(
        dir,
        "ungrouped",
        "paint the wall",
        lineDocument(["outlets"], 2, 50, "each", null),
      );
      await writeTranscriptCase(
        dir,
        "folded",
        "paint the door",
        lineDocument(["outlets"], 2, 50, "each", "Kitchen"),
      );
      const { fetchImpl } = recordFetch((call) => {
        const room = call.body.includes("paint the wall") ? "Kitchen" : "kitchen";
        return Response.json(
          toolCall([
            {
              name: "Outlets",
              quantity: 2,
              unit: "each",
              spokenUnitPriceCents: 5000,
              room,
            },
          ]),
        );
      });
      const run = await scoreVoiceDirectory(dir, { env: OPENAI_ENV, fetchImpl });
      const ungrouped = run.summary.cases.find((item) => item.id === "ungrouped");
      const folded = run.summary.cases.find((item) => item.id === "folded");
      assert.equal(ungrouped?.alignments[0]?.kind, "edited");
      if (ungrouped?.alignments[0]?.kind === "edited") {
        assert.deepEqual(ungrouped.alignments[0].edits, ["room"]);
      }
      assert.equal(folded?.alignments[0]?.kind, "clean");
    });
  });

  it("prices audio from the speech response and keeps the case language", async () => {
    await withDir(async (dir) => {
      await writeFile(path.join(dir, "labour.m4a"), "audio");
      await writeFile(
        path.join(dir, "labour.json"),
        `${JSON.stringify(laborDocument(1, 100, "job"), null, 2)}\n`,
      );
      const transcriptBody = { text: "labour 100", duration: 60 };
      const chatBody = emptyToolCall();
      const { fetchImpl, calls } = recordFetch((call) => {
        if (call.url === OPENAI_TRANSCRIPTIONS_URL) return Response.json(transcriptBody);
        return Response.json(chatBody);
      });
      const run = await scoreVoiceDirectory(dir, {
        env: { ...OPENAI_ENV, WHISPER_LANGUAGE: "he" },
        fetchImpl,
      });
      assert.deepEqual(
        calls.map((call) => call.url),
        [OPENAI_TRANSCRIPTIONS_URL, OPENAI_CHAT_URL],
      );
      assert.equal(calls[0]?.language, "en");
      assert.equal(calls[0]?.authorization, "Bearer test-key");
      const scored = run.summary.cases[0];
      assert.equal(scored?.counts.linesCorrectPercent, 100);
      const expected = estimateVoiceCost({
        transcriptionModel: WHISPER_MODEL,
        mappingModel: MAPPING_MODEL,
        audioDurationSeconds: 60,
        transcriptionUsage: readTranscriptionUsage(transcriptBody),
        mappingUsage: readMappingUsage(chatBody),
      });
      assert.equal(scored?.cost.transcriptionUsd, expected.transcriptionUsd);
      assert.equal(scored?.cost.mappingUsd, expected.mappingUsd);
      assert.equal(scored?.cost.estimatedCostUsd, expected.estimatedCostUsd);
      assert.equal(scored?.cost.audioDurationSeconds, 60);
    });
  });

  it("sends Hebrew to speech-to-text when WHISPER_LANGUAGE is en", async () => {
    await withDir(async (dir) => {
      await writeFile(path.join(dir, "panel.m4a"), "audio");
      await writeFile(path.join(dir, "panel.json"), await readFile(path.join(SAMPLE_DIR, "hebrew-panel.json")));
      const { fetchImpl, calls } = recordFetch((call) => {
        if (call.url === OPENAI_TRANSCRIPTIONS_URL) {
          return Response.json({ text: HEBREW_PANEL, duration: 12 });
        }
        return Response.json(emptyToolCall());
      });
      const run = await scoreVoiceDirectory(dir, {
        env: { ...OPENAI_ENV, WHISPER_LANGUAGE: "en" },
        fetchImpl,
      });
      assert.equal(calls[0]?.url, OPENAI_TRANSCRIPTIONS_URL);
      assert.equal(calls[0]?.language, "he");
      assert.equal(calls[1]?.url, OPENAI_CHAT_URL);
      assert.equal(calls[1]?.body.includes(voiceUnitRule(COUNTRY_PRESETS.IL.unitSystem)), true);
      assert.equal(run.summary.linesCorrectPercent, 100);
      assert.equal(run.summary.expectedLines, 3);
    });
  });

  it("falls back from a rejected xAI Hebrew transcription and still extracts with xAI", async () => {
    await withDir(async (dir) => {
      await writeFile(path.join(dir, "panel.m4a"), "audio");
      await writeFile(
        path.join(dir, "panel.json"),
        `${JSON.stringify(
          {
            language: "he",
            lines: [{ keywords: ["labor"], quantity: 1, unitPrice: 100, unit: "job" }],
          },
          null,
          2,
        )}\n`,
      );
      const { fetchImpl, calls } = recordFetch((call) => {
        if (call.url === XAI_STT_URL) return new Response("no", { status: 400 });
        if (call.url === OPENAI_TRANSCRIPTIONS_URL) {
          return Response.json({ text: "labour 100", duration: 30 });
        }
        return Response.json(emptyToolCall());
      });
      const run = await scoreVoiceDirectory(dir, {
        env: {
          VOICE_PROVIDER: "xai",
          XAI_API_KEY: "test-key",
          OPENAI_API_KEY: "test-key",
          WHISPER_LANGUAGE: "en",
        },
        fetchImpl,
      });
      assert.deepEqual(
        calls.map((call) => call.url),
        [XAI_STT_URL, OPENAI_TRANSCRIPTIONS_URL, XAI_CHAT_URL],
      );
      assert.equal(calls[0]?.authorization, "Bearer test-key");
      assert.equal(calls[1]?.authorization, "Bearer test-key");
      assert.equal(run.summary.linesCorrectPercent, 100);
    });
  });

  it("returns a failed case when chat responds 500 and keeps going", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "a-fail", "hello there", lineDocument(["socket"], 1, null, "each"));
      await writeTranscriptCase(dir, "b-ok", "labour 100", laborDocument(1, 100, "job"));
      const { fetchImpl, calls } = recordFetch((call) => {
        if (call.body.includes("hello there")) return new Response("nope", { status: 500 });
        return Response.json(emptyToolCall());
      });
      const run = await scoreVoiceDirectory(dir, { env: OPENAI_ENV, fetchImpl });
      assert.equal(calls.length, 2);
      assert.equal(run.summary.failed.length, 1);
      assert.equal(run.summary.failed[0]?.id, "a-fail");
      assert.match(run.summary.failed[0]?.error ?? "", /500/);
      assert.equal(run.summary.cases.length, 1);
      assert.equal(run.summary.cases[0]?.id, "b-ok");
      assert.equal(run.summary.linesCorrectPercent, 100);
      assert.equal(run.summary.expectedLines, 1);
    });
  });

  it("returns null percent when the only case fails", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "only", "labour 100", laborDocument(1, 100, "job"));
      const { fetchImpl } = recordFetch(() => new Response("nope", { status: 500 }));
      const run = await scoreVoiceDirectory(dir, { env: OPENAI_ENV, fetchImpl });
      assert.equal(run.summary.linesCorrectPercent, null);
      assert.equal(run.summary.failed.length, 1);
      assert.equal(run.summary.cases.length, 0);
      assert.equal(run.summary.cleanLines, 0);
      assert.equal(run.summary.expectedLines, 0);
    });
  });

  it("rejects a bad provider or a missing key before fetch", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "labour", "labour 100", laborDocument(1, 100, "job"));
      const nope = recordFetch(() => Response.json(emptyToolCall()));
      await assert.rejects(
        () =>
          scoreVoiceDirectory(dir, {
            env: { VOICE_PROVIDER: "nope", OPENAI_API_KEY: "test-key" },
            fetchImpl: nope.fetchImpl,
          }),
        /VOICE_PROVIDER must be xai or openai/,
      );
      assert.equal(nope.calls.length, 0);
      const missing = recordFetch(() => Response.json(emptyToolCall()));
      await assert.rejects(
        () => scoreVoiceDirectory(dir, { env: { VOICE_PROVIDER: "openai" }, fetchImpl: missing.fetchImpl }),
        /OPENAI_API_KEY/,
      );
      assert.equal(missing.calls.length, 0);
    });
  });

  it("rejects two inputs, a subdirectory, invalid JSON, or an empty directory before fetch", async () => {
    await withDir(async (dir) => {
      const both = path.join(dir, "both");
      await mkdir(both);
      await writeFile(path.join(both, "clip.txt"), "labour 100\n");
      await writeFile(path.join(both, "clip.m4a"), "audio");
      await writeFile(path.join(both, "clip.json"), "{}\n");
      const bothFetch = recordFetch(() => Response.json(emptyToolCall()));
      await assert.rejects(
        () => scoreVoiceDirectory(both, { env: OPENAI_ENV, fetchImpl: bothFetch.fetchImpl }),
        /clip has two inputs/,
      );
      assert.equal(bothFetch.calls.length, 0);

      const nested = path.join(dir, "nested");
      await mkdir(path.join(nested, "child"), { recursive: true });
      const nestedFetch = recordFetch(() => Response.json(emptyToolCall()));
      await assert.rejects(
        () => scoreVoiceDirectory(nested, { env: OPENAI_ENV, fetchImpl: nestedFetch.fetchImpl }),
        /child is a directory/,
      );
      assert.equal(nestedFetch.calls.length, 0);

      const broken = path.join(dir, "broken");
      await mkdir(broken);
      await writeFile(path.join(broken, "clip.txt"), "labour 100\n");
      await writeFile(path.join(broken, "clip.json"), "{");
      const brokenFetch = recordFetch(() => Response.json(emptyToolCall()));
      await assert.rejects(
        () => scoreVoiceDirectory(broken, { env: OPENAI_ENV, fetchImpl: brokenFetch.fetchImpl }),
        /invalid JSON/,
      );
      assert.equal(brokenFetch.calls.length, 0);

      const empty = path.join(dir, "empty");
      await mkdir(empty);
      const emptyFetch = recordFetch(() => Response.json(emptyToolCall()));
      await assert.rejects(
        () => scoreVoiceDirectory(empty, { env: OPENAI_ENV, fetchImpl: emptyFetch.fetchImpl }),
        /directory has no cases/,
      );
      assert.equal(emptyFetch.calls.length, 0);
    });
  });
});

describe("runVoiceScoreCli", () => {
  it("returns 1 for usage and for an invalid directory without calling fetch", async () => {
    const usage = recordFetch(() => Response.json(emptyToolCall()));
    let usageErr = "";
    const usageCode = await runVoiceScoreCli([], {
      env: OPENAI_ENV,
      fetchImpl: usage.fetchImpl,
      stderr: (text) => {
        usageErr += text;
      },
    });
    assert.equal(usageCode, 1);
    assert.match(usageErr, /usage: npm run voice:score --workspace=apps\/backend -- <dir>/);
    assert.equal(usage.calls.length, 0);

    await withDir(async (dir) => {
      const missing = recordFetch(() => Response.json(emptyToolCall()));
      let err = "";
      const code = await runVoiceScoreCli([path.join(dir, "missing")], {
        env: OPENAI_ENV,
        fetchImpl: missing.fetchImpl,
        stderr: (text) => {
          err += text;
        },
      });
      assert.equal(code, 1);
      assert.equal(err.length > 0, true);
      assert.equal(missing.calls.length, 0);
      assert.deepEqual(await readdir(dir), []);
    });
  });

  it("exits 0 for a low percent and writes both reports", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "miss", "hello there", laborDocument(1, 100, "job"));
      const { fetchImpl } = recordFetch(() => Response.json(emptyToolCall()));
      let out = "";
      const code = await runVoiceScoreCli([dir], {
        env: OPENAI_ENV,
        fetchImpl,
        stdout: (text) => {
          out += text;
        },
      });
      assert.equal(code, 0);
      assert.equal(out, "0\n");
      assert.equal(out.includes("hello"), false);
      const names = await readdir(dir);
      assert.equal(names.includes("voice-score.json"), true);
      assert.equal(names.includes("voice-score.md"), true);
      assert.equal(names.some((name) => name.endsWith(".tmp")), false);
      const saved = JSON.parse(await readFile(path.join(dir, "voice-score.json"), "utf8")) as {
        linesCorrectPercent: number;
        cases: { transcript: string }[];
      };
      assert.equal(saved.linesCorrectPercent, 0);
      assert.equal(saved.cases[0]?.transcript, "hello there");
      const markdown = await readFile(path.join(dir, "voice-score.md"), "utf8");
      assert.equal(markdown.includes("hello there"), true);
      assert.equal(markdown.includes("Elapsed"), true);
      assert.equal(markdown.includes("mappingUsd"), true);
    });
  });

  it("exits 1 after a failed case and still writes the reports", async () => {
    await withDir(async (dir) => {
      await writeTranscriptCase(dir, "only", "labour 100", laborDocument(1, 100, "job"));
      const { fetchImpl } = recordFetch(() => new Response("nope", { status: 500 }));
      let out = "";
      let err = "";
      const code = await runVoiceScoreCli([dir], {
        env: OPENAI_ENV,
        fetchImpl,
        stdout: (text) => {
          out += text;
        },
        stderr: (text) => {
          err += text;
        },
      });
      assert.equal(code, 1);
      assert.equal(out, "null\n");
      assert.equal(out.includes("labour"), false);
      assert.match(err, /only:/);
      const saved = JSON.parse(await readFile(path.join(dir, "voice-score.json"), "utf8")) as {
        linesCorrectPercent: null;
        failed: { id: string }[];
      };
      assert.equal(saved.linesCorrectPercent, null);
      assert.equal(saved.failed[0]?.id, "only");
    });
  });
});
