import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CatalogUnit } from "../catalog/units.js";
import {
  linesCorrectPercent,
  scoreSpokenLines,
  spokenCents,
  type ExpectedLine,
  type LineAlignment,
  type RoomCheck,
  type SpokenLine,
} from "./voice-score.js";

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
