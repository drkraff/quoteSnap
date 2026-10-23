import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

describe("032_draft_snapshot_refresh.sql", () => {
  it("follows 031 and lets a pre-send draft replace the snapshot payload", () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith(".sql")).sort();
    const own = "032_draft_snapshot_refresh.sql";
    const index = files.indexOf(own);
    assert.ok(index > 0, `${own} is missing`);
    assert.equal(files[index - 1], "031_quote_lifecycle_guard.sql");

    const sql = readFileSync(path.join(MIGRATIONS_DIR, own), "utf8");
    assert.match(sql, /CREATE OR REPLACE FUNCTION reject_quote_snapshot_update/);
    assert.match(sql, /parent_status IN \('draft_local', 'draft_queued', 'ai_failed'\)/);
    assert.match(sql, /quote_snapshots are write-once/);
    assert.doesNotMatch(sql, /ADD COLUMN/i);
    assert.doesNotMatch(sql, /CREATE TABLE/i);
    assert.doesNotMatch(sql, /ai_processing/);
  });
});
