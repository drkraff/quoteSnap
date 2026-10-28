import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", "dist"]);

function filesWithToFixed(dir: string, found: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      filesWithToFixed(full, found);
      continue;
    }
    if (!/\.(ts|js)$/.test(entry.name)) continue;
    if (/\.test\.(ts|js)$/.test(entry.name)) continue;
    if (readFileSync(full, "utf8").includes(".toFixed(")) {
      found.push(path.relative(SRC, full));
    }
  }
}

describe("printed money formatting", () => {
  it("keeps toFixed off backend prices", () => {
    const found: string[] = [];
    filesWithToFixed(SRC, found);
    assert.deepEqual(found.sort(), []);
  });
});
