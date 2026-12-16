import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AILineItem } from "../types/voice.js";
import { attachOneVoicePrice } from "../workers/voice-price-attach.js";
import { validateAndBuildLineItems } from "../workers/voice-validation.js";
import { splitVoiceCustomerCopy } from "./assumptions.js";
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
        quantitySource: "heard",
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
        quantitySource: "heard",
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
      assert.equal(lineItems[0]?.quantitySource, "defaulted", transcript);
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
    assert.equal(lineItems[0]?.quantitySource, "heard");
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

const HEBREW_PHONE =
  "שלושה שקעים, מאה עשרים שקל כל אחד. החלפת לוח חשמל, אלף חמש מאות שקל. שעתיים עבודה, מאתיים שקל לשעה.";

const SOCKET_ID = "11111111-1111-4111-8111-111111111111";

/** The phone draft: quantity glued to a fragment of the price, names dropped, saved labour rate. */
const MERGED_PHONE_GUESS: AILineItem[] = [
  { name: "Lump Sum", quantity: 1, unit: "job", spokenUnitPriceCents: 320, confidence: 0.4 },
  { name: "Lump Sum", quantity: 1, unit: "job", spokenUnitPriceCents: 150000, confidence: 0.4 },
  { name: "Labor", quantity: 2, unit: "hour", confidence: 0.5 },
];

describe("Hebrew spoken lines", () => {
  it("prices the phone sentence: 3 sockets at 120, panel at 1500, labour 2h at 200", () => {
    const extracted = supplementSpokenExtract(HEBREW_PHONE, MERGED_PHONE_GUESS, 0.5, [
      { id: SOCKET_ID, name: "Socket", unit: "each" },
    ]);
    const { lineItems, totalCents } = validateAndBuildLineItems(
      extracted.items,
      [{ id: SOCKET_ID, name: "Socket", unit: "each", unit_price_cents: 8000 }],
      {
        hourlyRateCents: SAVED_HOURLY_CENTS,
        spokenHours: extracted.spokenHours,
        transcript: HEBREW_PHONE,
        lookupRateCard: ({ name }) => (name === "Socket" ? 8000 : null),
      },
    );

    assert.equal(extracted.spokenHours, 2);
    assert.equal(lineItems.some((line) => /lump sum/i.test(line.name)), false);
    assert.equal(lineItems.some((line) => line.unitPriceCents === 320), false);

    const socket = lineItems.find((line) => line.name === "Socket");
    const panel = lineItems.find((line) => /לוח חשמל/.test(line.name));
    const labor = lineItems.find((line) => line.name === "Labor");
    assert.equal(socket?.catalogItemId, SOCKET_ID);
    assert.equal(socket?.quantity, 3);
    assert.equal(socket?.unit, "each");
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
    assert.equal(totalCents, 226000);
    assert.equal(lineItems.length, 3);

    const copy = splitVoiceCustomerCopy(
      {
        clientSentence: "Lump sum work with a total cost estimate provided.",
        assumptions: ["no electricity exchange"],
      },
      HEBREW_PHONE,
    );
    assert.equal(copy.clientSentence, null);
    assert.equal(copy.exclusions, null);
  });

  it("leaves an English line alone when the only Hebrew word is the currency", () => {
    const { items } = supplementSpokenExtract(
      "two double sockets, 80 שקל each",
      [socketLine()],
      null,
    );
    assert.equal(items.length, 1);
    assert.equal(items[0]?.name, "Double socket");
    assert.equal(items[0]?.quantity, 2);
  });

  it("keeps 3 and 120 apart when the transcript mixes digits and Hebrew", () => {
    const transcript = "3 שקעים, 120 שקל";
    const { items } = supplementSpokenExtract(transcript, MERGED_PHONE_GUESS, null);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.name, "שקעים");
    assert.equal(items[0]?.quantity, 3);
    assert.equal(items[0]?.unit, "each");
    assert.equal(items[0]?.spokenUnitPriceCents, 12000);
    assert.equal(items.some((item) => item.spokenUnitPriceCents === 320), false);
  });

  it("reads Hebrew '3 and 120' as quantity 3 at 120 shekels, never 3.20", () => {
    const transcripts = [
      "3 ו-120",
      "שלוש ו120",
      "3 ו־120",
      "שלוש ומאה עשרים",
      "שקעים 3 ו-120",
    ];
    for (const transcript of transcripts) {
      const priced = priceSpokenLabour(transcript, MERGED_PHONE_GUESS, null);
      assert.equal(priced.lineItems.length, 1, transcript);
      const line = priced.lineItems[0];
      assert.equal(line?.quantity, 3, transcript);
      assert.equal(line?.unit, "each", transcript);
      assert.equal(line?.unitPriceCents, 12000, transcript);
      assert.equal(line?.priceSource, "spoken", transcript);
      assert.equal(/lump sum/i.test(line?.name ?? ""), false, transcript);
      assert.equal(
        priced.lineItems.some((item) => item.unitPriceCents === 320),
        false,
        transcript,
      );
      assert.equal(/3\.20/.test(`${line?.name ?? ""} ${line?.unitPriceCents}`), false, transcript);
    }

    const named = priceSpokenLabour("שקעים 3 ו-120", MERGED_PHONE_GUESS, null);
    assert.equal(named.lineItems[0]?.name, "שקעים");

    const composed = priceSpokenLabour("שקע מאה ועשרים שקל", MERGED_PHONE_GUESS, null);
    assert.equal(composed.lineItems.length, 1);
    assert.equal(composed.lineItems[0]?.name, "שקע");
    assert.equal(composed.lineItems[0]?.quantity, 1);
    assert.equal(composed.lineItems[0]?.unitPriceCents, 12000);
  });

  it("reads English '3 and 120' as quantity 3 at 120, never 3.20", () => {
    const transcripts = [
      "3 and 120",
      "three and 120",
      "sockets 3 and 120",
      "sockets three and 120",
      "three and one hundred and twenty",
    ];
    for (const transcript of transcripts) {
      const priced = priceSpokenLabour(transcript, MERGED_PHONE_GUESS, null);
      assert.equal(priced.lineItems.length, 1, transcript);
      const line = priced.lineItems[0];
      assert.equal(line?.quantity, 3, transcript);
      assert.equal(line?.unit, "each", transcript);
      assert.equal(line?.unitPriceCents, 12000, transcript);
      assert.equal(line?.priceSource, "spoken", transcript);
      assert.equal(/lump sum/i.test(line?.name ?? ""), false, transcript);
      assert.equal(
        priced.lineItems.some((item) => item.unitPriceCents === 320),
        false,
        transcript,
      );
    }

    const named = priceSpokenLabour("sockets 3 and 120", MERGED_PHONE_GUESS, null);
    assert.equal(named.lineItems[0]?.name, "sockets");
  });

  it("keeps a real decimal instead of a quantity and a price", () => {
    const decimalGuess: AILineItem[] = [
      { name: "Outlet", quantity: 1, unit: "each", spokenUnitPriceCents: 320, confidence: 0.8 },
    ];
    for (const transcript of ["3.20", "three twenty", "three dollars and twenty cents"]) {
      const priced = priceSpokenLabour(transcript, decimalGuess, null);
      assert.equal(priced.lineItems.length, 1, transcript);
      assert.equal(priced.lineItems[0]?.name, "Outlet", transcript);
      assert.equal(priced.lineItems[0]?.quantity, 1, transcript);
      assert.equal(priced.lineItems[0]?.unitPriceCents, 320, transcript);
      assert.equal(priced.lineItems.some((item) => item.quantity === 3), false, transcript);
    }

    const spoken = supplementSpokenExtract(
      "3.20 dollars",
      [{ name: "Outlet", quantity: 1, unit: "each", confidence: 0.8 }],
      null,
    );
    assert.equal(spoken.items.length, 1);
    assert.equal(spoken.items[0]?.name, "Outlet");
    assert.equal(spoken.items[0]?.quantity, 1);
    assert.equal(spoken.items[0]?.spokenUnitPriceCents, 320);
  });

  it("keeps a spoken Hebrew labour rate ahead of the saved hourly rate", () => {
    const hourly = priceSpokenLabour(
      "שעתיים עבודה, מאתיים שקל לשעה",
      [{ name: "Labor", quantity: 2, unit: "hour", confidence: 0.5 }],
      null,
    );
    assert.equal(hourly.spokenHours, 2);
    assert.equal(hourly.lineItems.length, 1);
    assert.equal(hourly.lineItems[0]?.quantity, 2);
    assert.equal(hourly.lineItems[0]?.unit, "hour");
    assert.equal(hourly.lineItems[0]?.unitPriceCents, 20000);
    assert.equal(hourly.lineItems[0]?.priceSource, "spoken");

    const lump = priceSpokenLabour(
      "עבודה, מאתיים שקל",
      [{ name: "Labor", quantity: 0.5, unit: "hour", confidence: 0.5 }],
      0.5,
    );
    assert.equal(lump.spokenHours, null);
    assert.equal(lump.lineItems.length, 1);
    assert.equal(lump.lineItems[0]?.quantity, 1);
    assert.equal(lump.lineItems[0]?.unit, "job");
    assert.equal(lump.lineItems[0]?.unitPriceCents, 20000);
    assert.equal(lump.lineItems[0]?.priceSource, "spoken");

    const half = priceSpokenLabour(
      "חצי שעה עבודה",
      [{ name: "Labor", quantity: 1, unit: "hour", confidence: 0.5 }],
      1,
    );
    assert.equal(half.spokenHours, 0.5);
    assert.equal(half.lineItems[0]?.quantity, 0.5);
    assert.equal(half.lineItems[0]?.unit, "hour");
    assert.equal(half.lineItems[0]?.unitPriceCents, SAVED_HOURLY_CENTS);
    assert.equal(half.lineItems[0]?.priceSource, "computed");
  });
});
