import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AILineItem } from "../types/voice.js";
import { attachOneVoicePrice } from "../workers/voice-price-attach.js";
import { validateAndBuildLineItems } from "../workers/voice-validation.js";
import {
  spokenHoursFromTranscript,
  supplementSpokenExtract,
} from "./spoken-extract.js";

function socketLine(overrides: Partial<AILineItem> = {}): AILineItem {
  return {
    name: "Double socket",
    quantity: 2,
    unit: "each",
    confidence: 0.8,
    room: "living room",
    ...overrides,
  };
}

describe("supplementSpokenExtract", () => {
  it("uses the spoken each-price and keeps the lump sum", () => {
    const transcript =
      "two double sockets living room, 3h labour, sockets 80 shekels each, plus 150 cable/materials";
    const { items, spokenHours } = supplementSpokenExtract(
      transcript,
      [socketLine(), { name: "Labor", quantity: 3, unit: "hour", confidence: 0.8 }],
      3,
    );

    assert.equal(spokenHours, 3);
    assert.equal(items[0]?.spokenUnitPriceCents, 8000);
    const lump = items.find((item) => /cable/i.test(item.name ?? ""));
    assert.ok(lump);
    assert.equal(lump?.quantity, 1);
    assert.equal(lump?.unit, "job");
    assert.equal(lump?.spokenUnitPriceCents, 15000);
    assert.equal(lump?.catalogItemId, null);
    assert.equal(items.filter((item) => item.name === "Double socket").length, 1);

    const priced = attachOneVoicePrice(
      {
        catalogItemId: null,
        name: "Double socket",
        quantity: 2,
        unit: "each",
        spokenUnitPriceCents: items[0]?.spokenUnitPriceCents ?? null,
        spokenMaterialCostCents: null,
        catalogUnitPriceCents: 10000,
        confidence: 0.9,
        roomName: "living room",
      },
      10000,
      1500,
      null,
    );
    assert.deepEqual(priced, { unitPriceCents: 8000, priceSource: "spoken" });
  });

  it("lands a leading dollar amount on the line and beats the rate card", () => {
    const perFoot = supplementSpokenExtract(
      "14 feet of 12/2 at $4.50 a foot",
      [{ name: "12/2", quantity: 14, unit: "sqft", confidence: 0.8 }],
      null,
    );
    assert.equal(perFoot.items[0]?.spokenUnitPriceCents, 450);

    const outlet = supplementSpokenExtract(
      "$80 for the outlet",
      [{ name: "Outlet", quantity: 1, unit: "each", confidence: 0.8 }],
      null,
    );
    assert.equal(outlet.items[0]?.spokenUnitPriceCents, 8000);

    const dollars = supplementSpokenExtract(
      "80 dollars for the outlet",
      [{ name: "Outlet", quantity: 1, unit: "each", confidence: 0.8 }],
      null,
    );
    assert.equal(dollars.items[0]?.spokenUnitPriceCents, 8000);

    const both = supplementSpokenExtract(
      "14 feet of 12/2 at $4.50 a foot and $80 for the outlet",
      [
        { name: "12/2", quantity: 14, unit: "foot", confidence: 0.8 },
        { name: "Outlet", quantity: 1, unit: "each", confidence: 0.8 },
      ],
      null,
    );
    assert.equal(both.items[0]?.spokenUnitPriceCents, 450);
    assert.equal(both.items[1]?.spokenUnitPriceCents, 8000);

    const named = supplementSpokenExtract(
      "14 feet of cable at $4.50 a foot and $80 for the outlet",
      [
        { name: "Cable", quantity: 14, unit: "sqft", confidence: 0.8 },
        { name: "Outlet", quantity: 1, unit: "each", confidence: 0.8 },
      ],
      null,
    );
    assert.equal(named.items[0]?.spokenUnitPriceCents, 450);
    assert.equal(named.items[1]?.spokenUnitPriceCents, 8000);

    const priced = attachOneVoicePrice(
      {
        catalogItemId: null,
        name: "12/2",
        quantity: 14,
        unit: "foot",
        spokenUnitPriceCents: perFoot.items[0]?.spokenUnitPriceCents ?? null,
        spokenMaterialCostCents: null,
        catalogUnitPriceCents: null,
        confidence: 0.8,
        roomName: null,
      },
      900,
      null,
      null,
    );
    assert.deepEqual(priced, { unitPriceCents: 450, priceSource: "spoken" });
  });

  it("keeps half an hour instead of rounding it up to 1", () => {
    const transcript = "replace one light switch, 40 shekels, half an hour";
    assert.equal(spokenHoursFromTranscript(transcript), 0.5);
    const { items, spokenHours } = supplementSpokenExtract(
      transcript,
      [
        { name: "Light switch", quantity: 1, unit: "each", confidence: 0.8 },
        { name: "Labor", quantity: 1, unit: "hour", confidence: 0.7 },
      ],
      1,
    );
    assert.equal(spokenHours, 0.5);
    assert.equal(items[1]?.quantity, 0.5);
    assert.ok((items[1]?.confidence ?? 0) >= 0.9);
    assert.equal(items[0]?.spokenUnitPriceCents, 4000);
  });

  it("parses one and a half and two and a half hours, and keeps half an hour at 0.5", () => {
    assert.equal(spokenHoursFromTranscript("half an hour"), 0.5);
    assert.equal(spokenHoursFromTranscript("one and a half hours"), 1.5);
    assert.equal(spokenHoursFromTranscript("two and a half hours of labor"), 2.5);
    assert.equal(spokenHoursFromTranscript("an hour and a half"), 1.5);
    assert.equal(spokenHoursFromTranscript("3 hours and a half"), 3.5);
    assert.equal(spokenHoursFromTranscript("call it 3 hours"), 3);
    assert.equal(spokenHoursFromTranscript("two hours"), 2);
    assert.equal(spokenHoursFromTranscript("an hour of labour"), 1);
    assert.equal(spokenHoursFromTranscript("labour 100"), null);
    assert.equal(spokenHoursFromTranscript("labour one hundred"), null);
    assert.equal(spokenHoursFromTranscript("labour 100 per hour"), null);

    const one = supplementSpokenExtract(
      "one and a half hours",
      [{ name: "Labor", quantity: 1, unit: "hour", confidence: 0.7 }],
      1,
    );
    assert.equal(one.spokenHours, 1.5);
    assert.equal(one.items[0]?.quantity, 1.5);

    const two = supplementSpokenExtract(
      "two and a half hours of labor",
      [{ name: "Labor", quantity: 2.5, unit: "hour", confidence: 0.8 }],
      2.5,
    );
    assert.equal(two.spokenHours, 2.5);
    assert.equal(two.items[0]?.quantity, 2.5);

    const half = supplementSpokenExtract(
      "half an hour",
      [{ name: "Labor", quantity: 1, unit: "hour", confidence: 0.7 }],
      1,
    );
    assert.equal(half.spokenHours, 0.5);
    assert.equal(half.items[0]?.quantity, 0.5);
  });

  it("does not invent a price or a line the contractor did not say", () => {
    const { items, spokenHours } = supplementSpokenExtract(
      "two double sockets in the living room",
      [socketLine()],
      null,
    );
    assert.equal(items.length, 1);
    assert.equal(items[0]?.spokenUnitPriceCents, undefined);
    assert.equal(spokenHours, null);
  });

  it("drops a raw transcript fragment from the client sentence path via hours only", () => {
    assert.equal(
      spokenHoursFromTranscript("Sockets are 80 shekels each, plus 150 for cable and materials."),
      null,
    );
    const { items } = supplementSpokenExtract(
      "Sockets are 80 shekels each, plus 150 for cable and materials.",
      [socketLine()],
      null,
    );
    assert.equal(items[0]?.spokenUnitPriceCents, 8000);
    const lump = items.find((item) => /cable/i.test(item.name ?? ""));
    assert.equal(lump?.spokenUnitPriceCents, 15000);
    assert.equal(lump?.name, "cable and materials");
  });
});

const SAVED_HOURLY_CENTS = 1500;

function priceSpokenLabour(
  transcript: string,
  modelItems: AILineItem[],
  modelHours: number | null,
) {
  const extracted = supplementSpokenExtract(transcript, modelItems, modelHours);
  const priced = validateAndBuildLineItems(extracted.items, [], {
    hourlyRateCents: SAVED_HOURLY_CENTS,
    spokenHours: extracted.spokenHours,
    transcript,
    lookupRateCard: ({ name }) => (name === "Socket" ? 8000 : null),
  });
  return { ...extracted, ...priced };
}

describe("spoken labour price beats the saved hourly rate", () => {
  const inventedHalfHour: AILineItem[] = [
    { name: "Labor", quantity: 0.5, unit: "hour", confidence: 0.7 },
  ];

  it("treats labour 100 with no hours as a ₪100 lump, not 0.5h at the saved rate", () => {
    for (const transcript of ["labour 100", "labour one hundred", "labor 100"]) {
      const { spokenHours, lineItems } = priceSpokenLabour(transcript, inventedHalfHour, 0.5);
      assert.equal(spokenHours, null, transcript);
      assert.equal(lineItems.length, 1, transcript);
      assert.equal(lineItems[0]?.name, "Labor", transcript);
      assert.equal(lineItems[0]?.quantity, 1, transcript);
      assert.equal(lineItems[0]?.unit, "job", transcript);
      assert.equal(lineItems[0]?.unitPriceCents, 10000, transcript);
      assert.equal(lineItems[0]?.priceSource, "spoken", transcript);
      assert.equal(lineItems.some((line) => line.quantity === 0.5), false, transcript);
    }

    const omitted = priceSpokenLabour("labour 100", [], 0.5);
    assert.equal(omitted.spokenHours, null);
    assert.equal(omitted.lineItems.length, 1);
    assert.equal(omitted.lineItems[0]?.quantity, 1);
    assert.equal(omitted.lineItems[0]?.unit, "job");
    assert.equal(omitted.lineItems[0]?.unitPriceCents, 10000);
    assert.equal(omitted.lineItems[0]?.priceSource, "spoken");
  });

  it("keeps the phone phrase: socket rate, materials 150, labour one hundred", () => {
    const transcript = "1 socket, 150 exactly and labour one hundred";
    const { spokenHours, lineItems, totalCents } = priceSpokenLabour(
      transcript,
      [
        { name: "Socket", quantity: 1, unit: "each", confidence: 0.9 },
        {
          name: "Materials",
          quantity: 1,
          unit: "job",
          spokenUnitPriceCents: 15000,
          confidence: 0.9,
        },
        { name: "Labor", quantity: 0.5, unit: "hour", confidence: 0.7 },
      ],
      0.5,
    );
    assert.equal(spokenHours, null);
    const socket = lineItems.find((line) => line.name === "Socket");
    const materials = lineItems.find((line) => line.name === "Materials");
    const labor = lineItems.find((line) => line.name === "Labor");
    assert.equal(socket?.unitPriceCents, 8000);
    assert.equal(socket?.priceSource, "learned");
    assert.equal(materials?.quantity, 1);
    assert.equal(materials?.unitPriceCents, 15000);
    assert.equal(materials?.priceSource, "spoken");
    assert.equal(labor?.quantity, 1);
    assert.equal(labor?.unit, "job");
    assert.equal(labor?.unitPriceCents, 10000);
    assert.equal(labor?.priceSource, "spoken");
    assert.equal(lineItems.filter((line) => line.unit === "hour").length, 0);
    assert.equal(totalCents, 8000 + 15000 + 10000);
  });

  it("prices labour 2 hours at 100 as two hours at the spoken rate", () => {
    const transcript = "labour 2 hours at 100";
    const { spokenHours, lineItems, totalCents } = priceSpokenLabour(
      transcript,
      inventedHalfHour,
      0.5,
    );
    assert.equal(spokenHours, 2);
    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]?.quantity, 2);
    assert.equal(lineItems[0]?.unit, "hour");
    assert.equal(lineItems[0]?.unitPriceCents, 10000);
    assert.equal(lineItems[0]?.priceSource, "spoken");
    assert.equal(totalCents, 20000);
  });

  it("prices labour 100 per hour, 3 hours at the spoken hourly rate", () => {
    const transcript = "labour 100 per hour, 3 hours";
    const { spokenHours, lineItems, totalCents } = priceSpokenLabour(
      transcript,
      inventedHalfHour,
      0.5,
    );
    assert.equal(spokenHours, 3);
    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]?.quantity, 3);
    assert.equal(lineItems[0]?.unit, "hour");
    assert.equal(lineItems[0]?.unitPriceCents, 10000);
    assert.equal(lineItems[0]?.priceSource, "spoken");
    assert.equal(totalCents, 30000);
  });

  it("keeps half an hour of labour on the saved rate when no price was spoken", () => {
    const transcript = "half an hour of labour";
    const roundedUp = priceSpokenLabour(
      transcript,
      [{ name: "Labor", quantity: 1, unit: "hour", confidence: 0.7 }],
      1,
    );
    assert.equal(roundedUp.spokenHours, 0.5);
    assert.equal(roundedUp.lineItems.length, 1);
    assert.equal(roundedUp.lineItems[0]?.quantity, 0.5);
    assert.equal(roundedUp.lineItems[0]?.unit, "hour");
    assert.equal(roundedUp.lineItems[0]?.unitPriceCents, SAVED_HOURLY_CENTS);
    assert.equal(roundedUp.lineItems[0]?.priceSource, "computed");
    assert.equal(roundedUp.totalCents, 750);

    const missingLine = priceSpokenLabour(transcript, [], null);
    assert.equal(missingLine.spokenHours, 0.5);
    assert.equal(missingLine.lineItems.length, 1);
    assert.equal(missingLine.lineItems[0]?.name, "Labor");
    assert.equal(missingLine.lineItems[0]?.quantity, 0.5);
    assert.equal(missingLine.lineItems[0]?.unit, "hour");
    assert.equal(missingLine.lineItems[0]?.unitPriceCents, SAVED_HOURLY_CENTS);
    assert.equal(missingLine.lineItems[0]?.priceSource, "computed");
  });
});
