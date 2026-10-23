import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SELECT_RATE_CARD_BY_KEY_SQL,
  type RateCardQueryFn,
  type RateCardRow,
} from "../rate-card/upsert.js";
import type { AILineItem } from "../types/voice.js";
import { lookupExactRateCardCents } from "./voice-price-attach.js";
import { validateAndBuildLineItemsAsync } from "./voice-validation.js";

const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CARD_CENTS = 4500;

/**
 * The voice matcher is lookupExactRateCardCents. Names are trimmed, collapsed,
 * and lowercased, then tried again with the other singular/plural of the last
 * word. Units fold to the catalog unit (case, feet/ft/', meters/m, hours/hr/h).
 * This store compares the query parameters the way the SQL unique key does.
 */
function rateCard(
  overrides: Partial<RateCardRow> &
    Pick<RateCardRow, "normalized_name" | "display_name" | "unit" | "unit_price_cents">,
): RateCardRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    contractor_id: CONTRACTOR_ID,
    trade: "plumbing",
    trade_key: "plumbing",
    use_count: 1,
    source: "confirmed",
    price_history: [],
    created_at: new Date("2026-10-01T00:00:00.000Z"),
    updated_at: new Date("2026-10-01T00:00:00.000Z"),
    ...overrides,
  };
}

function pipeCard(): RateCardRow {
  return rateCard({
    normalized_name: "copper pipe",
    display_name: "Copper Pipe",
    unit: "foot",
    unit_price_cents: CARD_CENTS,
  });
}

function cardQuery(calls: unknown[][], rows: RateCardRow[] = [pipeCard()]): RateCardQueryFn {
  return async (sql, params = []) => {
    assert.equal(sql, SELECT_RATE_CARD_BY_KEY_SQL);
    calls.push(params);
    const [contractorId, normalizedName, unit, tradeKey] = params;
    const hit = rows.find(
      (row) =>
        contractorId === row.contractor_id &&
        normalizedName === row.normalized_name &&
        unit === row.unit &&
        tradeKey === row.trade_key,
    );
    return { rows: hit ? [hit] : [] };
  };
}

async function priceSpokenLines(
  items: AILineItem[],
  calls: unknown[][],
  rows?: RateCardRow[],
) {
  return validateAndBuildLineItemsAsync(items, [], {
    trade: "plumbing",
    lookupRateCard: ({ name, unit, trade }) =>
      lookupExactRateCardCents(cardQuery(calls, rows), {
        contractorId: CONTRACTOR_ID,
        name,
        unit,
        trade,
      }),
  });
}

describe("voice rate-card matcher", () => {
  it("uses the card price when a spoken line names the item and states no price", async () => {
    const calls: unknown[][] = [];
    const { lineItems } = await priceSpokenLines(
      [{ name: "Copper Pipe", quantity: 2, unit: "foot", confidence: 0.9 }],
      calls,
    );

    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]?.name, "Copper Pipe");
    assert.equal(lineItems[0]?.quantity, 2);
    assert.equal(lineItems[0]?.unit, "foot");
    assert.equal(lineItems[0]?.unitPriceCents, CARD_CENTS);
    assert.equal(lineItems[0]?.priceSource, "learned");
    assert.equal(lineItems[0]?.catalogItemId, null);
    assert.deepEqual(calls, [[CONTRACTOR_ID, "copper pipe", "foot", "plumbing"]]);
  });

  it("lets a spoken price beat the card", async () => {
    const calls: unknown[][] = [];
    const { lineItems } = await priceSpokenLines(
      [
        { name: "Copper Pipe", quantity: 2, unit: "foot", confidence: 0.9 },
        {
          name: "Copper Pipe",
          quantity: 1,
          unit: "foot",
          spokenUnitPriceCents: 8000,
          confidence: 0.9,
        },
      ],
      calls,
    );

    assert.equal(lineItems[0]?.unitPriceCents, CARD_CENTS);
    assert.equal(lineItems[0]?.priceSource, "learned");
    assert.equal(lineItems[1]?.unitPriceCents, 8000);
    assert.equal(lineItems[1]?.priceSource, "spoken");
    assert.equal(calls.length, 1);
  });

  it("matches the card name when only case or spacing differs", async () => {
    const calls: unknown[][] = [];
    const { lineItems } = await priceSpokenLines(
      [
        { name: "copper pipe", quantity: 1, unit: "foot", confidence: 0.8 },
        { name: "  COPPER   PIPE  ", quantity: 4, unit: "foot", confidence: 0.8 },
      ],
      calls,
    );

    assert.equal(lineItems[0]?.unitPriceCents, CARD_CENTS);
    assert.equal(lineItems[0]?.priceSource, "learned");
    assert.equal(lineItems[1]?.name, "COPPER PIPE");
    assert.equal(lineItems[1]?.unitPriceCents, CARD_CENTS);
    assert.equal(lineItems[1]?.priceSource, "learned");
    assert.deepEqual(calls, [
      [CONTRACTOR_ID, "copper pipe", "foot", "plumbing"],
      [CONTRACTOR_ID, "copper pipe", "foot", "plumbing"],
    ]);
  });

  it("matches a plural item name and still rejects a different unit", async () => {
    const pluralCalls: unknown[][] = [];
    const plural = await priceSpokenLines(
      [{ name: "Copper Pipes", quantity: 3, unit: "foot", confidence: 0.8 }],
      pluralCalls,
    );
    assert.equal(plural.lineItems[0]?.name, "Copper Pipes");
    assert.equal(plural.lineItems[0]?.unit, "foot");
    assert.equal(plural.lineItems[0]?.unitPriceCents, CARD_CENTS);
    assert.equal(plural.lineItems[0]?.priceSource, "learned");
    assert.deepEqual(
      pluralCalls.map((params) => [params[1], params[2], params[3]]),
      [
        ["copper pipes", "foot", "plumbing"],
        ["copper pipe", "foot", "plumbing"],
      ],
    );

    const unitCalls: unknown[][] = [];
    const otherUnit = await priceSpokenLines(
      [{ name: "Copper Pipe", quantity: 1, unit: "each", confidence: 0.8 }],
      unitCalls,
    );
    assert.equal(otherUnit.lineItems[0]?.unit, "each");
    assert.equal(otherUnit.lineItems[0]?.unitPriceCents, null);
    assert.equal(otherUnit.lineItems[0]?.priceSource, "unknown");
    assert.deepEqual(
      unitCalls.map((params) => [params[1], params[2], params[3]]),
      [
        ["copper pipe", "each", "plumbing"],
        ["copper pipes", "each", "plumbing"],
        ["copper pipe", "each", ""],
        ["copper pipes", "each", ""],
      ],
    );
  });

  it("matches a foot card when the spoken unit differs by case, plural, or alias", async () => {
    for (const unit of ["Foot", "FOOT", "feet", "ft", "ft.", "'"]) {
      const calls: unknown[][] = [];
      const { lineItems } = await priceSpokenLines(
        [{ name: "Copper Pipe", quantity: 2, unit, confidence: 0.8 }],
        calls,
      );
      assert.equal(lineItems[0]?.unit, "foot", unit);
      assert.equal(lineItems[0]?.unitPriceCents, CARD_CENTS, unit);
      assert.equal(lineItems[0]?.priceSource, "learned", unit);
      assert.deepEqual(calls, [[CONTRACTOR_ID, "copper pipe", "foot", "plumbing"]], unit);
    }
  });

  it("matches meter and hour cards from spoken aliases", async () => {
    const rows = [
      rateCard({
        id: "22222222-2222-4222-8222-222222222222",
        normalized_name: "cable",
        display_name: "Cable",
        unit: "meter",
        unit_price_cents: 1100,
      }),
      rateCard({
        id: "33333333-3333-4333-8333-333333333333",
        normalized_name: "labor",
        display_name: "Labor",
        unit: "hour",
        unit_price_cents: 7500,
      }),
      rateCard({
        id: "44444444-4444-4444-8444-444444444444",
        normalized_name: "call out",
        display_name: "Call out",
        unit: "job",
        unit_price_cents: 15000,
      }),
    ];
    const spoken: Array<{ name: string; unit: string; canonical: string; key: string; cents: number }> = [
      { name: "Cable", unit: "meter", canonical: "meter", key: "cable", cents: 1100 },
      { name: "Cable", unit: "meters", canonical: "meter", key: "cable", cents: 1100 },
      { name: "Cable", unit: "metres", canonical: "meter", key: "cable", cents: 1100 },
      { name: "Cable", unit: "M", canonical: "meter", key: "cable", cents: 1100 },
      { name: "Labor", unit: "hours", canonical: "hour", key: "labor", cents: 7500 },
      { name: "Labor", unit: "hr", canonical: "hour", key: "labor", cents: 7500 },
      { name: "Labor", unit: "hrs", canonical: "hour", key: "labor", cents: 7500 },
      { name: "Labor", unit: "h", canonical: "hour", key: "labor", cents: 7500 },
      { name: "Call out", unit: "jobs", canonical: "job", key: "call out", cents: 15000 },
    ];

    for (const spec of spoken) {
      const calls: unknown[][] = [];
      const { lineItems } = await priceSpokenLines(
        [{ name: spec.name, quantity: 2, unit: spec.unit, confidence: 0.8 }],
        calls,
        rows,
      );
      assert.equal(lineItems[0]?.unit, spec.canonical, spec.unit);
      assert.equal(lineItems[0]?.unitPriceCents, spec.cents, spec.unit);
      assert.equal(lineItems[0]?.priceSource, "learned", spec.unit);
      assert.deepEqual(
        calls,
        [[CONTRACTOR_ID, spec.key, spec.canonical, "plumbing"]],
        spec.unit,
      );
    }
  });

  it("matches socket and outlet names across singular, plural, and case", async () => {
    const socket = rateCard({
      id: "55555555-5555-4555-8555-555555555555",
      normalized_name: "socket",
      display_name: "Socket",
      unit: "each",
      unit_price_cents: 8000,
    });
    const outlets = rateCard({
      id: "66666666-6666-4666-8666-666666666666",
      normalized_name: "outlets",
      display_name: "Outlets",
      unit: "each",
      unit_price_cents: 9000,
    });
    const doubleSocket = rateCard({
      id: "77777777-7777-4777-8777-777777777777",
      normalized_name: "double socket",
      display_name: "Double socket",
      unit: "each",
      unit_price_cents: 12000,
    });

    const socketCalls: unknown[][] = [];
    const spokenSockets = await priceSpokenLines(
      [{ name: "SOCKETS", quantity: 2, unit: "each", confidence: 0.9 }],
      socketCalls,
      [socket],
    );
    assert.equal(spokenSockets.lineItems[0]?.name, "SOCKETS");
    assert.equal(spokenSockets.lineItems[0]?.unitPriceCents, 8000);
    assert.equal(spokenSockets.lineItems[0]?.priceSource, "learned");
    assert.deepEqual(
      socketCalls.map((params) => [params[1], params[2], params[3]]),
      [
        ["sockets", "each", "plumbing"],
        ["socket", "each", "plumbing"],
      ],
    );

    const outletCalls: unknown[][] = [];
    const spokenOutlet = await priceSpokenLines(
      [{ name: "outlet", quantity: 1, unit: "each", confidence: 0.9 }],
      outletCalls,
      [outlets],
    );
    assert.equal(spokenOutlet.lineItems[0]?.unitPriceCents, 9000);
    assert.equal(spokenOutlet.lineItems[0]?.priceSource, "learned");
    assert.deepEqual(
      outletCalls.map((params) => [params[1], params[2], params[3]]),
      [
        ["outlet", "each", "plumbing"],
        ["outlets", "each", "plumbing"],
      ],
    );

    const doubleCalls: unknown[][] = [];
    const spokenDouble = await priceSpokenLines(
      [{ name: "Double sockets", quantity: 2, unit: "Each", confidence: 0.9 }],
      doubleCalls,
      [doubleSocket],
    );
    assert.equal(spokenDouble.lineItems[0]?.name, "Double sockets");
    assert.equal(spokenDouble.lineItems[0]?.unit, "each");
    assert.equal(spokenDouble.lineItems[0]?.unitPriceCents, 12000);
    assert.equal(spokenDouble.lineItems[0]?.priceSource, "learned");
    assert.deepEqual(
      doubleCalls.map((params) => [params[1], params[2], params[3]]),
      [
        ["double sockets", "each", "plumbing"],
        ["double socket", "each", "plumbing"],
      ],
    );
  });

  it("keeps the exact stored name when both singular and plural rows exist", async () => {
    const rows = [
      rateCard({
        id: "55555555-5555-4555-8555-555555555555",
        normalized_name: "socket",
        display_name: "Socket",
        unit: "each",
        unit_price_cents: 1000,
      }),
      rateCard({
        id: "88888888-8888-4888-8888-888888888888",
        normalized_name: "sockets",
        display_name: "Sockets",
        unit: "each",
        unit_price_cents: 2000,
      }),
    ];

    const singularCalls: unknown[][] = [];
    const singular = await priceSpokenLines(
      [{ name: "Socket", quantity: 1, unit: "each", confidence: 0.9 }],
      singularCalls,
      rows,
    );
    assert.equal(singular.lineItems[0]?.unitPriceCents, 1000);
    assert.deepEqual(singularCalls, [[CONTRACTOR_ID, "socket", "each", "plumbing"]]);

    const pluralCalls: unknown[][] = [];
    const plural = await priceSpokenLines(
      [{ name: "Sockets", quantity: 1, unit: "each", confidence: 0.9 }],
      pluralCalls,
      rows,
    );
    assert.equal(plural.lineItems[0]?.unitPriceCents, 2000);
    assert.deepEqual(pluralCalls, [[CONTRACTOR_ID, "sockets", "each", "plumbing"]]);
  });

  it("does not price an unrelated name from a nearby card", async () => {
    const calls: unknown[][] = [];
    const { lineItems } = await priceSpokenLines(
      [{ name: "Brass valve", quantity: 1, unit: "foot", confidence: 0.8 }],
      calls,
    );
    assert.equal(lineItems[0]?.unitPriceCents, null);
    assert.equal(lineItems[0]?.priceSource, "unknown");
    assert.deepEqual(
      calls.map((params) => [params[1], params[2], params[3]]),
      [
        ["brass valve", "foot", "plumbing"],
        ["brass valves", "foot", "plumbing"],
        ["brass valve", "foot", ""],
        ["brass valves", "foot", ""],
      ],
    );
  });
});
