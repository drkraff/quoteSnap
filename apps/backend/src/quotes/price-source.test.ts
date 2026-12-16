import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseOptionalPriceSource,
  priceSourceWhenUnset,
  SNAPSHOT_PRICE_SOURCES,
  snapshotPriceSourceFromRow,
} from "./price-source.js";

const MIGRATION_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../db/migrations/015_quote_line_item_price_source.sql",
);

describe("parseOptionalPriceSource", () => {
  it("treats omitted, null, and empty as preserve", () => {
    assert.deepEqual(parseOptionalPriceSource(undefined), { ok: true, source: undefined });
    assert.deepEqual(parseOptionalPriceSource(null), { ok: true, source: undefined });
    assert.deepEqual(parseOptionalPriceSource(""), { ok: true, source: undefined });
  });

  it("accepts every snapshot allow-list value including attach sources and known", () => {
    for (const source of SNAPSHOT_PRICE_SOURCES) {
      assert.deepEqual(parseOptionalPriceSource(source), { ok: true, source });
    }
  });

  it("rejects invented or guessed source labels", () => {
    assert.equal(parseOptionalPriceSource("guessed").ok, false);
    assert.equal(parseOptionalPriceSource("imported").ok, false);
    assert.equal(parseOptionalPriceSource(1).ok, false);
  });
});

describe("snapshotPriceSourceFromRow", () => {
  it("keeps a stored attach source", () => {
    assert.equal(snapshotPriceSourceFromRow("spoken"), "spoken");
    assert.equal(snapshotPriceSourceFromRow("catalog"), "catalog");
    assert.equal(snapshotPriceSourceFromRow("learned"), "learned");
    assert.equal(snapshotPriceSourceFromRow("computed"), "computed");
    assert.equal(snapshotPriceSourceFromRow("unknown"), "unknown");
    assert.equal(snapshotPriceSourceFromRow("known"), "known");
  });

  it("leaves a null source null when the price is above zero", () => {
    assert.equal(snapshotPriceSourceFromRow(null), null);
    assert.equal(snapshotPriceSourceFromRow(undefined), null);
    assert.equal(priceSourceWhenUnset(1500), null);
    assert.equal(priceSourceWhenUnset(0), "unknown");
  });
});

describe("015_quote_line_item_price_source.sql", () => {
  it("adds a nullable price_source with the snapshot CHECK allow-list", () => {
    const sql = readFileSync(MIGRATION_PATH, "utf8");
    assert.match(sql, /ADD COLUMN IF NOT EXISTS price_source VARCHAR\(20\)/);
    assert.match(sql, /CONSTRAINT quote_line_items_price_source_allowed/);
    for (const source of SNAPSHOT_PRICE_SOURCES) {
      assert.match(sql, new RegExp(`'${source}'`));
    }
    assert.match(sql, /Never invent a price/);
  });
});
