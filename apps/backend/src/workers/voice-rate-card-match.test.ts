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
 * The voice matcher is lookupExactRateCardCents: trim, collapse spaces, and
 * lowercase the name, then exact-match that key plus the canonical unit.
 * This store compares the query parameters the way the SQL unique key does.
 */
function pipeCard(): RateCardRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    contractor_id: CONTRACTOR_ID,
    normalized_name: "copper pipe",
    display_name: "Copper Pipe",
    unit: "foot",
    trade: "plumbing",
    trade_key: "plumbing",
    unit_price_cents: CARD_CENTS,
    use_count: 1,
    source: "confirmed",
    price_history: [],
    created_at: new Date("2026-10-01T00:00:00.000Z"),
    updated_at: new Date("2026-10-01T00:00:00.000Z"),
  };
}

function cardQuery(calls: unknown[][]): RateCardQueryFn {
  const row = pipeCard();
  return async (sql, params = []) => {
    assert.equal(sql, SELECT_RATE_CARD_BY_KEY_SQL);
    calls.push(params);
    const [contractorId, normalizedName, unit, tradeKey] = params;
    const hit =
      contractorId === row.contractor_id &&
      normalizedName === row.normalized_name &&
      unit === row.unit &&
      tradeKey === row.trade_key;
    return { rows: hit ? [row] : [] };
  };
}

async function priceSpokenLines(items: AILineItem[], calls: unknown[][]) {
  return validateAndBuildLineItemsAsync(items, [], {
    trade: "plumbing",
    lookupRateCard: ({ name, unit, trade }) =>
      lookupExactRateCardCents(cardQuery(calls), {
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

  it("does not apply the card price on a plural name or a different unit", async () => {
    const pluralCalls: unknown[][] = [];
    const plural = await priceSpokenLines(
      [{ name: "Copper Pipes", quantity: 3, unit: "foot", confidence: 0.8 }],
      pluralCalls,
    );
    assert.equal(plural.lineItems[0]?.name, "Copper Pipes");
    assert.equal(plural.lineItems[0]?.unit, "foot");
    assert.equal(plural.lineItems[0]?.unitPriceCents, null);
    assert.equal(plural.lineItems[0]?.priceSource, "unknown");
    assert.deepEqual(
      pluralCalls.map((params) => [params[1], params[2], params[3]]),
      [
        ["copper pipes", "foot", "plumbing"],
        ["copper pipes", "foot", ""],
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
        ["copper pipe", "each", ""],
      ],
    );
  });

  it("does not match a unit that differs only by case", async () => {
    const calls: unknown[][] = [];
    const { lineItems } = await priceSpokenLines(
      [
        { name: "Copper Pipe", quantity: 2, unit: "Foot", confidence: 0.8 },
        { name: "Copper Pipe", quantity: 2, unit: "FOOT", confidence: 0.8 },
      ],
      calls,
    );

    assert.equal(lineItems[0]?.unit, null);
    assert.equal(lineItems[0]?.unitPriceCents, null);
    assert.equal(lineItems[0]?.priceSource, "unknown");
    assert.equal(lineItems[1]?.unit, null);
    assert.equal(lineItems[1]?.unitPriceCents, null);
    assert.equal(lineItems[1]?.priceSource, "unknown");
    assert.deepEqual(calls, []);
  });
});
