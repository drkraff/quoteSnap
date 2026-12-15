import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseOptionalQuantitySource,
  QUANTITY_SOURCES,
  quantitySourceFromRow,
  quantitySourceFromVoice,
} from "./quantity-source.js";

const MIGRATION_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../db/migrations/033_quote_line_item_quantity_source.sql",
);

describe("parseOptionalQuantitySource", () => {
  it("treats omitted, null, and empty as preserve", () => {
    assert.deepEqual(parseOptionalQuantitySource(undefined), { ok: true, source: undefined });
    assert.deepEqual(parseOptionalQuantitySource(null), { ok: true, source: undefined });
    assert.deepEqual(parseOptionalQuantitySource(""), { ok: true, source: undefined });
  });

  it("accepts heard, typed, and defaulted", () => {
    for (const source of QUANTITY_SOURCES) {
      assert.deepEqual(parseOptionalQuantitySource(source), { ok: true, source });
    }
  });

  it("rejects a price-source label used as a quantity source", () => {
    assert.equal(parseOptionalQuantitySource("spoken").ok, false);
    assert.equal(parseOptionalQuantitySource("known").ok, false);
    assert.equal(parseOptionalQuantitySource(1).ok, false);
  });
});

describe("quantitySourceFromRow", () => {
  it("keeps a stored source and leaves a missing column unknown", () => {
    assert.equal(quantitySourceFromRow("heard"), "heard");
    assert.equal(quantitySourceFromRow("typed"), "typed");
    assert.equal(quantitySourceFromRow("defaulted"), "defaulted");
    assert.equal(quantitySourceFromRow(null), null);
    assert.equal(quantitySourceFromRow(undefined), null);
    assert.equal(quantitySourceFromRow("spoken"), null);
  });
});

describe("quantitySourceFromVoice", () => {
  it("marks a supplied memo quantity heard and a filled-in quantity defaulted", () => {
    assert.equal(quantitySourceFromVoice({ supplied: true }), "heard");
    assert.equal(quantitySourceFromVoice({ supplied: true, quantitySpoken: true }), "heard");
    assert.equal(quantitySourceFromVoice({ supplied: true, quantitySpoken: false }), "defaulted");
    assert.equal(quantitySourceFromVoice({ supplied: false, quantitySpoken: true }), "defaulted");
    assert.equal(quantitySourceFromVoice({ supplied: false }), "defaulted");
  });
});

describe("033_quote_line_item_quantity_source.sql", () => {
  it("adds a nullable quantity_source with the heard, typed, defaulted check", () => {
    const sql = readFileSync(MIGRATION_PATH, "utf8");
    assert.match(sql, /ADD COLUMN IF NOT EXISTS quantity_source VARCHAR\(20\)/);
    assert.match(sql, /CONSTRAINT quote_line_items_quantity_source_allowed/);
    for (const source of QUANTITY_SOURCES) {
      assert.match(sql, new RegExp(`'${source}'`));
    }
    assert.match(sql, /do not infer heard/i);
  });
});
