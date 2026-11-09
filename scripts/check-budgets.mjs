import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL, fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function ratioLimit(baseline, tolerance) {
  return baseline + baseline * tolerance;
}

export function exceedsRatio(actual, baseline, tolerance) {
  return actual > ratioLimit(baseline, tolerance);
}

export function median(values) {
  if (values.length === 0) {
    throw new Error("median requires at least one sample");
  }
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
  return sorted[mid];
}

export function countLockfilePackages(lock) {
  const packages = lock.packages;
  if (packages === null || typeof packages !== "object" || Array.isArray(packages)) {
    throw new Error("package-lock.json has no packages object");
  }
  return Object.keys(packages).filter((name) => name !== "").length;
}

function requireNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number`);
  }
  return value;
}

export function parseBudget(raw) {
  const mobile = raw?.mobileAndroidJsBytes;
  const lockfile = raw?.lockfilePackages;
  const boot = raw?.backendColdStartMs;
  const parsed = {
    mobileAndroidJsBytes: {
      baseline: requireNumber(mobile?.baseline, "mobileAndroidJsBytes.baseline"),
      tolerance: requireNumber(mobile?.tolerance, "mobileAndroidJsBytes.tolerance"),
    },
    lockfilePackages: {
      baseline: requireNumber(lockfile?.baseline, "lockfilePackages.baseline"),
      tolerance: requireNumber(lockfile?.tolerance, "lockfilePackages.tolerance"),
    },
    backendColdStartMs: {
      ceilingMs: requireNumber(boot?.ceilingMs, "backendColdStartMs.ceilingMs"),
      samples: boot?.samples,
    },
  };
  const samples = parsed.backendColdStartMs.samples;
  if (!Number.isInteger(samples) || samples < 1 || samples > 10) {
    throw new Error("backendColdStartMs.samples must be an integer from 1 to 10");
  }
  return parsed;
}

export function readBudget(root) {
  const file = path.join(root, "budgets", "ci-budget.json");
  return parseBudget(JSON.parse(readFileSync(file, "utf8")));
}

function report(name, detail, failed) {
  console.log(`${failed ? "FAIL" : "ok"} ${name} ${detail}`);
  return failed;
}

export function androidBundleBytes(exportDir) {
  const metadata = JSON.parse(readFileSync(path.join(exportDir, "metadata.json"), "utf8"));
  const relative = metadata?.fileMetadata?.android?.bundle;
  if (typeof relative !== "string" || relative.length === 0) {
    throw new Error("expo export metadata has no android bundle");
  }
  const file = path.join(exportDir, relative);
  if (!existsSync(file)) {
    throw new Error(`android bundle missing at ${relative}`);
  }
  return { bytes: readFileSync(file).length, relative };
}

function checkMobile(root, budget) {
  const require = createRequire(path.join(root, "apps", "mobile", "package.json"));
  const expoCli = require.resolve("expo/bin/cli");
  const exportDir = mkdtempSync(path.join(tmpdir(), "quotesnap-budget-"));
  try {
    const result = spawnSync(process.execPath, [expoCli, "export", "--platform", "android", "--output-dir", exportDir], {
      cwd: path.join(root, "apps", "mobile"),
      stdio: "inherit",
    });
    if (result.status !== 0) {
      throw new Error(`expo export --platform android exited ${result.status}`);
    }
    const measured = androidBundleBytes(exportDir);
    const limit = ratioLimit(budget.baseline, budget.tolerance);
    const failed = exceedsRatio(measured.bytes, budget.baseline, budget.tolerance);
    return report(
      "mobile-android-js-bytes",
      `${measured.bytes} bytes file ${measured.relative} limit ${limit}`,
      failed,
    );
  } finally {
    rmSync(exportDir, { recursive: true, force: true });
  }
}

function checkLockfile(root, budget) {
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const count = countLockfilePackages(lock);
  const limit = ratioLimit(budget.baseline, budget.tolerance);
  const failed = exceedsRatio(count, budget.baseline, budget.tolerance);
  return report("lockfile-packages", `${count} packages limit ${limit}`, failed);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function timeColdStart(root, port) {
  const entry = path.join(root, "apps", "backend", "dist", "index.js");
  if (!existsSync(entry)) {
    throw new Error("apps/backend/dist/index.js is missing. Run npm run build --workspace=apps/backend");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required to time backend cold start");
  }
  if (!process.env.JWT_ACCESS_SECRET) {
    throw new Error("JWT_ACCESS_SECRET is required to time backend cold start");
  }
  const child = spawn(process.execPath, ["dist/index.js"], {
    cwd: path.join(root, "apps", "backend"),
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });
  const started = performance.now();
  const deadline = started + 20000;
  let healthy = false;
  while (performance.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      const text = await response.text();
      const body = JSON.parse(text);
      if (response.status === 200 && body.status === "ok") {
        healthy = true;
        break;
      }
    } catch {
    }
    await sleep(10);
  }
  const elapsed = Math.round(performance.now() - started);
  const closed = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const killer = setTimeout(() => child.kill("SIGKILL"), 5000);
  await closed;
  clearTimeout(killer);
  if (!healthy) {
    throw new Error(`cold start did not serve /health within 20000ms\n${stderr}`);
  }
  return elapsed;
}

async function checkBoot(root, budget) {
  const samples = [];
  for (let index = 0; index < budget.samples; index += 1) {
    const elapsed = await timeColdStart(root, 3979 + index);
    samples.push(elapsed);
    console.log(`sample backend-cold-start-ms ${elapsed}`);
  }
  const mid = median(samples);
  const low = Math.min(...samples);
  const high = Math.max(...samples);
  const failed = mid > budget.ceilingMs;
  return report(
    "backend-cold-start-ms",
    `median ${mid} min ${low} max ${high} ceiling ${budget.ceilingMs}`,
    failed,
  );
}

async function main() {
  const selected = process.argv.slice(2);
  const names = selected.length === 0 ? ["mobile", "lockfile"] : selected;
  const budget = readBudget(repoRoot);
  let failed = false;
  for (const name of names) {
    if (name === "mobile") failed = checkMobile(repoRoot, budget.mobileAndroidJsBytes) || failed;
    else if (name === "lockfile") failed = checkLockfile(repoRoot, budget.lockfilePackages) || failed;
    else if (name === "boot") failed = (await checkBoot(repoRoot, budget.backendColdStartMs)) || failed;
    else throw new Error(`unknown budget check ${name}`);
  }
  if (failed) {
    console.error("budget exceeded. Update budgets/ci-budget.json in this pull request to accept the new number.");
    return 1;
  }
  return 0;
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
