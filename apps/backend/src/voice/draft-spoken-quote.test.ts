import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { VoiceExtractResult } from "../types/voice.js";
import { draftSpokenQuote } from "./draft-spoken-quote.js";

const fixtureDir = fileURLToPath(new URL("./fixtures/labour-100/", import.meta.url));

function labour100(): { transcript: string; model: VoiceExtractResult; quote: string } {
  const transcript = readFileSync(`${fixtureDir}transcript.txt`, "utf8").replace(/\n$/, "");
  const model = JSON.parse(readFileSync(`${fixtureDir}model.json`, "utf8")) as VoiceExtractResult;
  const quote = readFileSync(`${fixtureDir}quote.txt`, "utf8");
  return { transcript, model, quote };
}

test("labour 100 matches the shekel fixture when the saved rate is 1500 cents", async () => {
  const fixture = labour100();
  const draft = await draftSpokenQuote({
    transcript: fixture.transcript,
    model: fixture.model,
    currencyCode: "ILS",
    hourlyRateCents: 1500,
    catalog: [],
  });
  assert.equal(draft.text, fixture.quote);
  assert.equal(draft.totalCents, 10000);
  assert.equal(draft.lineItems[0]?.name, "Labor");
  assert.equal(draft.lineItems[0]?.quantity, 1);
  assert.equal(draft.lineItems[0]?.unit, "job");
  assert.equal(draft.lineItems[0]?.unitPriceCents, 10000);
  assert.equal(draft.lineItems[0]?.priceSource, "spoken");
});

test("labour 100 stays $100 on the US emulator profile when Labor is $75 an hour", async () => {
  const fixture = labour100();
  const draft = await draftSpokenQuote({
    transcript: fixture.transcript,
    model: fixture.model,
    currencyCode: "USD",
    hourlyRateCents: 7500,
    catalog: [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        name: "Labor",
        unit: "hour",
        unitPriceCents: 7500,
      },
    ],
  });
  assert.equal(draft.text, "Labor | 1 job | $100.00 | $100.00\nSubtotal | $100.00\n");
  assert.equal(draft.totalCents, 10000);
  assert.equal(draft.lineItems.length, 1);
  assert.equal(draft.lineItems[0]?.unitPriceCents, 10000);
  assert.equal(draft.lineItems[0]?.priceSource, "spoken");
});
