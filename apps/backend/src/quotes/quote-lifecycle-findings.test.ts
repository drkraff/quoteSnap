import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MARK_QUOTE_APPROVED_SQL,
  SELECT_APPROVAL_LINES_SQL,
  SELECT_APPROVAL_QUOTE_SQL,
  approvalHttpResult,
} from "./approval-page.js";
import { generateApprovalToken, hashApprovalToken } from "./approval-token.js";
import { buildQuoteSnapshotPayload, type SnapshotQueryFn } from "./quote-snapshot.js";
import type { QuoteLineItemRow } from "../routes/quotes-payload.js";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-10-04T23:04:00.000Z");
const FUTURE = new Date("2026-10-07T23:04:00.000Z");

function line(cents: number): QuoteLineItemRow {
  return {
    id: "line-1",
    quote_id: QUOTE_ID,
    name: "Faucet",
    quantity: 1,
    unit_price_cents: cents,
    created_at: NOW,
    confidence: null,
    catalog_item_id: null,
    unit: "each",
    private_note: null,
    price_source: "known",
    option_group_id: null,
    option_role: null,
    room_id: null,
    client_id: "line-client-1",
  };
}

function snapshotFor(cents: number) {
  return buildQuoteSnapshotPayload({
    quote: {
      customer_phone: null,
      customer_name: null,
      total_cents: cents,
      client_sentence: null,
      exclusions: null,
      private_note: null,
      rooms: [],
    },
    lineItems: [line(cents)],
    currencyCode: "USD",
    vatPercent: null,
    countryCode: "US",
  });
}

describe("open approval page", () => {
  it.skip("does not approve a total the open page did not show", async () => {
    const token = generateApprovalToken();
    let cents = 10000;
    let status = "draft_local";
    const calls: string[] = [];
    const queryFn: SnapshotQueryFn = async (sql, params = []) => {
      calls.push(sql);
      if (sql === SELECT_APPROVAL_QUOTE_SQL) {
        return {
          rows: [{
            customer_phone: null,
            customer_name: null,
            total_cents: cents,
            client_sentence: null,
            exclusions: null,
            private_note: null,
            rooms: [],
          }],
        };
      }
      if (sql === SELECT_APPROVAL_LINES_SQL) {
        return { rows: [line(cents)] };
      }
      if (sql.includes("FROM quote_approval_tokens")) {
        if (params[0] !== hashApprovalToken(token)) return { rows: [] };
        return {
          rows: [{
            expires_at: FUTURE,
            quote_id: QUOTE_ID,
            payload: snapshotFor(cents),
            contractor_display_name: "Sam",
            contractor_trade: "plumbing",
            status,
            approved_at: null,
            declined_at: null,
          }],
        };
      }
      if (sql === MARK_QUOTE_APPROVED_SQL) {
        status = "approved";
        return { rows: [{ approved_at: params[1] }] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    };

    const opened = await approvalHttpResult({ token, queryFn, now: NOW });
    assert.equal(opened.status, 200);
    assert.match(opened.html, /\$100\.00/);
    assert.match(opened.html, />Approve</);

    cents = 20000;
    const tapped = await approvalHttpResult({
      token,
      action: "approve",
      queryFn,
      now: NOW,
    });
    assert.equal(tapped.status, 409);
    assert.equal(status, "draft_local");
    assert.equal(tapped.html.includes("$200.00"), false);
  });
});
