import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type RateCardQueryFn, type RateCardRow } from "../rate-card/upsert.js";
import type { AILineItem } from "../types/voice.js";
import { lookupExactRateCardCents } from "../workers/voice-price-attach.js";
import {
  validateAndBuildLineItemsAsync,
  type CatalogItemRow,
  type ValidatedLineItem,
} from "../workers/voice-validation.js";
import { supplementSpokenExtract } from "./spoken-extract.js";

const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PEX_CENTS = 185;
const SOCKET_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function pexCard(): RateCardRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    contractor_id: CONTRACTOR_ID,
    normalized_name: "1/2 in pex",
    display_name: "1/2 in PEX",
    unit: "foot",
    trade: "plumbing",
    trade_key: "plumbing",
    unit_price_cents: PEX_CENTS,
    use_count: 1,
    source: "confirmed",
    price_history: [],
    created_at: new Date("2026-10-01T00:00:00.000Z"),
    updated_at: new Date("2026-10-01T00:00:00.000Z"),
  };
}

function cardQuery(rows: RateCardRow[]): RateCardQueryFn {
  return async (_sql, params = []) => {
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

async function draftSpeech(
  transcript: string,
  items: AILineItem[],
  options?: {
    hourlyRateCents?: number | null;
    catalog?: CatalogItemRow[];
    rows?: RateCardRow[];
  },
): Promise<ValidatedLineItem[]> {
  const supplemented = supplementSpokenExtract(transcript, items, null);
  const query = cardQuery(options?.rows ?? []);
  const priced = await validateAndBuildLineItemsAsync(supplemented.items, options?.catalog ?? [], {
    trade: "plumbing",
    hourlyRateCents: options?.hourlyRateCents ?? null,
    transcript,
    spokenHours: supplemented.spokenHours,
    lookupRateCard: ({ name, unit, trade }) =>
      lookupExactRateCardCents(query, {
        contractorId: CONTRACTOR_ID,
        name,
        unit,
        trade,
      }),
  });
  return priced.lineItems;
}

describe("contractor self-corrections", () => {
  it(
    'drafts $250 when the model kept "two hundred" and the words say "no wait, two fifty"',
    { todo: "known failure: drafted price stays 20000 cents" },
    async () => {
      const lines = await draftSpeech("two hundred, no wait, two fifty", [
        {
          name: "Water heater",
          quantity: 1,
          unit: "each",
          spokenUnitPriceCents: 20000,
          confidence: 0.8,
        },
      ]);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.unitPriceCents, 25000);
      assert.equal(lines[0]?.priceSource, "spoken");
    },
  );

  it(
    'drafts quantity 4 when the model kept three and the words say "actually four sockets"',
    { todo: "known failure: drafted quantity stays 3" },
    async () => {
      const lines = await draftSpeech("three, actually four sockets", [
        { name: "Sockets", quantity: 3, unit: "each", confidence: 0.8 },
      ]);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.name, "Sockets");
      assert.equal(lines[0]?.quantity, 4);
    },
  );
});

describe("loose rate-card names", () => {
  it(
    'fills the 1/2 in PEX rate when the contractor says "half-inch PEX"',
    { todo: "known failure: half-inch PEX does not fill the 1/2 in PEX rate" },
    async () => {
      const lines = await draftSpeech(
        "half-inch PEX",
        [{ name: "half-inch PEX", quantity: 10, unit: "foot", confidence: 0.9 }],
        { rows: [pexCard()] },
      );
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.unitPriceCents, PEX_CENTS);
      assert.equal(lines[0]?.priceSource, "learned");
    },
  );

  it('does not fill the 1/2 in PEX rate for a near miss or an unrelated item', async () => {
    for (const name of ["3/4 in PEX", "toilet flange"]) {
      const lines = await draftSpeech(
        name,
        [{ name, quantity: 10, unit: "foot", confidence: 0.9 }],
        { rows: [pexCard()] },
      );
      assert.equal(lines.length, 1, name);
      assert.equal(lines[0]?.unitPriceCents, null, name);
      assert.equal(lines[0]?.priceSource, "unknown", name);
    }
  });
});

describe("draft price source tags", () => {
  it("tags every drafted line spoken, catalog, learned, computed, or unknown", async () => {
    const lines = await draftSpeech(
      "outlet at two fifty, two hours, a panel, and sockets",
      [
        {
          name: "Socket",
          catalogItemId: SOCKET_ID,
          quantity: 4,
          unit: "each",
          confidence: 0.9,
        },
        {
          name: "Outlet",
          quantity: 1,
          unit: "each",
          spokenUnitPriceCents: 25000,
          confidence: 0.9,
        },
        { name: "Labor", quantity: 2, unit: "hour", confidence: 0.9 },
        { name: "Panel", quantity: 1, unit: "each", confidence: 0.9 },
        { name: "1/2 in PEX", quantity: 10, unit: "foot", confidence: 0.9 },
      ],
      {
        hourlyRateCents: 7500,
        catalog: [{ id: SOCKET_ID, name: "Socket", unit: "each", unit_price_cents: 8000 }],
        rows: [pexCard()],
      },
    );

    assert.deepEqual(
      lines.map((line) => ({
        name: line.name,
        unitPriceCents: line.unitPriceCents,
        priceSource: line.priceSource,
      })),
      [
        { name: "Socket", unitPriceCents: 8000, priceSource: "catalog" },
        { name: "Outlet", unitPriceCents: 25000, priceSource: "spoken" },
        { name: "Labor", unitPriceCents: 7500, priceSource: "computed" },
        { name: "Panel", unitPriceCents: null, priceSource: "unknown" },
        { name: "1/2 in PEX", unitPriceCents: PEX_CENTS, priceSource: "learned" },
      ],
    );
  });
});
