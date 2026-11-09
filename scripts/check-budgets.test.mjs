import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  countLockfilePackages,
  exceedsRatio,
  median,
  parseBudget,
  ratioLimit,
  readBudget,
} from "./check-budgets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("ratio ceiling allows the baseline and rejects growth past tolerance", () => {
  assert.equal(exceedsRatio(100, 100, 0.05), false);
  assert.equal(exceedsRatio(105, 100, 0.05), false);
  assert.equal(exceedsRatio(105.0001, 100, 0.05), true);
  assert.equal(exceedsRatio(100, 100, 0), false);
  assert.equal(exceedsRatio(101, 100, 0), true);
});

test("median is the middle sample", () => {
  assert.equal(median([312, 298, 291, 302, 304]), 302);
  assert.equal(median([10, 30]), 20);
});

test("parseBudget rejects a missing bundle baseline", () => {
  assert.throws(() => parseBudget({}), /mobileAndroidJsBytes\.baseline/);
});

test("the committed Android bundle baseline is inside its own ceiling", () => {
  const budget = readBudget(root);
  const { baseline, tolerance } = budget.mobileAndroidJsBytes;
  assert.equal(exceedsRatio(baseline, baseline, tolerance), false);
  const over = Math.floor(ratioLimit(baseline, tolerance)) + 1;
  assert.equal(exceedsRatio(over, baseline, tolerance), true);
});

test("lockfile package count stays inside the committed budget", () => {
  const budget = readBudget(root);
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const count = countLockfilePackages(lock);
  assert.equal(
    exceedsRatio(count, budget.lockfilePackages.baseline, budget.lockfilePackages.tolerance),
    false,
  );
});
