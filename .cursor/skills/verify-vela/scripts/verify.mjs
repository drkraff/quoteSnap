#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, writeFileSync, existsSync, openSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const skillRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const stubPath = join(skillRoot, "scripts", "external-stub.mjs");
const fixtureDir = join(repoRoot, "apps/backend/src/voice/fixtures/labour-100");
const audioPath = join(repoRoot, "e2e/android/fixtures/sample-quote.wav");
const stateDir = "/tmp/vela-verify";
const currentPath = join(stateDir, "current.json");
const PRIVATE_NOTE = "don't tell the client about the neighbor pipe";
const EXPECTED_STATUSES = ["ai_processing", "draft_local", "sent", "approved"];
const LOCAL_PASSWORD = "vela-verify-local";
const LOCAL_ROLE = "vela_verify";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readState() {
  if (!existsSync(currentPath)) fail("No verification instance. Run up first.");
  return JSON.parse(readFileSync(currentPath, "utf8"));
}

function assertLocalHost(hostname) {
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    fail("Verification refuses a database host that is not local.");
  }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
    server.on("error", reject);
  });
}

function commandExists(name) {
  try {
    execFileSync("bash", ["-lc", `command -v ${name}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function psql(sql) {
  execFileSync(
    "sudo",
    ["-u", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-d", "postgres", "-c", sql],
    { stdio: "pipe" },
  );
}

async function prepareDatabase(runId) {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    assertLocalHost(url.hostname);
    return { databaseUrl: process.env.DATABASE_URL, databaseName: url.pathname.slice(1), created: false, mode: "external" };
  }
  const databaseName = `vela_verify_${runId}`;
  if (commandExists("docker")) {
    execFileSync("docker", ["compose", "up", "-d", "--wait"], { cwd: repoRoot, stdio: "pipe" });
    const admin = "postgresql://postgres:postgres@127.0.0.1:5433/postgres";
    execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${databaseName}`], {
      stdio: "pipe",
    });
    return {
      databaseUrl: `postgresql://postgres:postgres@127.0.0.1:5433/${databaseName}`,
      databaseName,
      created: true,
      mode: "docker",
    };
  }
  psql(`DO $$ BEGIN CREATE ROLE ${LOCAL_ROLE} LOGIN PASSWORD '${LOCAL_PASSWORD}'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
  psql(`CREATE DATABASE ${databaseName} OWNER ${LOCAL_ROLE}`);
  return {
    databaseUrl: `postgresql://${LOCAL_ROLE}:${LOCAL_PASSWORD}@127.0.0.1:5432/${databaseName}`,
    databaseName,
    created: true,
    mode: "local",
  };
}

function dropDatabase(state) {
  if (!state.created) return;
  if (!/^vela_verify_[a-f0-9]+$/.test(state.databaseName)) {
    fail("Refusing to drop a database this run did not create.");
  }
  const terminate = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${state.databaseName}' AND pid <> pg_backend_pid()`;
  const drop = `DROP DATABASE IF EXISTS ${state.databaseName}`;
  if (state.mode === "docker") {
    const admin = "postgresql://postgres:postgres@127.0.0.1:5433/postgres";
    execFileSync("psql", [admin, "-c", terminate], { stdio: "pipe" });
    execFileSync("psql", [admin, "-c", drop], { stdio: "pipe" });
    return;
  }
  psql(terminate);
  psql(drop);
}

async function waitForReady(baseUrl) {
  const deadline = Date.now() + 30_000;
  let last = "not started";
  while (Date.now() < deadline) {
    try {
      const ready = await fetch(`${baseUrl}/ready`);
      const body = await ready.json();
      if (ready.status === 200 && body.status === "ready") return;
      last = `ready ${ready.status}`;
    } catch (err) {
      last = err instanceof Error ? err.message : "fetch failed";
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`Server did not become ready (${last}).`);
}

async function up() {
  if (existsSync(currentPath)) {
    const existing = JSON.parse(readFileSync(currentPath, "utf8"));
    let alive = true;
    try {
      process.kill(existing.pid, 0);
    } catch {
      alive = false;
    }
    if (alive) fail(`Instance ${existing.baseUrl} is already running. Run down first.`);
  }
  mkdirSync(stateDir, { recursive: true });
  const runId = randomBytes(4).toString("hex");
  const evidenceDir = `/tmp/vela-verify-evidence/${runId}`;
  mkdirSync(evidenceDir, { recursive: true });
  const database = await prepareDatabase(runId);
  const [port, stubPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${port}`;
  execFileSync("npm", ["run", "migrate", "--workspace=apps/backend"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: database.databaseUrl },
  });
  const logPath = join(stateDir, `${runId}.log`);
  const logFd = openSync(logPath, "a");
  const child = spawn("node", ["--import", "tsx", "src/index.ts"], {
    cwd: join(repoRoot, "apps/backend"),
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "development",
      DATABASE_URL: database.databaseUrl,
      JWT_ACCESS_SECRET: "integration-test-jwt-secret-32-chars-min",
      PORT: String(port),
      PUBLIC_BASE_URL: baseUrl,
      SMS_SENDER: "dry-run",
      VOICE_PROVIDER: "openai",
      OPENAI_API_KEY: "verify-local-not-a-vendor-key",
      R2_ACCOUNT_ID: "verify-local",
      R2_ACCESS_KEY_ID: "verify-local",
      R2_SECRET_ACCESS_KEY: "verify-local-secret",
      R2_BUCKET: "vela-verify",
      VELA_STUB_PORT: String(stubPort),
      VELA_VOICE_FIXTURE: fixtureDir,
      NODE_OPTIONS: `--import ${stubPath}`,
    },
  });
  child.unref();
  const state = {
    runId,
    pid: child.pid,
    port,
    stubPort,
    baseUrl,
    evidenceDir,
    logPath,
    databaseName: database.databaseName,
    created: database.created,
    mode: database.mode,
  };
  writeFileSync(currentPath, JSON.stringify(state, null, 2));
  try {
    await waitForReady(baseUrl);
  } catch (err) {
    console.error(readFileSync(logPath, "utf8").slice(-4000));
    throw err;
  }
  console.log(`ready ${baseUrl}`);
  console.log(`evidence ${evidenceDir}`);
}

async function doctor() {
  const state = readState();
  try {
    process.kill(state.pid, 0);
  } catch {
    fail(`Server pid ${state.pid} is not running.`);
  }
  const health = await fetch(`${state.baseUrl}/health`);
  const healthBody = await health.json();
  if (health.status !== 200 || healthBody.status !== "ok") {
    fail(`Health check failed (${health.status}).`);
  }
  const ready = await fetch(`${state.baseUrl}/ready`);
  const readyBody = await ready.json();
  if (ready.status !== 200 || readyBody.status !== "ready") {
    fail(`Ready check failed (${ready.status}).`);
  }
  console.log(`doctor ok ${state.baseUrl} pid ${state.pid}`);
}

async function jsonRequest(baseUrl, path, { method, token, body, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${path}`, { method: method || (payload ? "POST" : "GET"), headers, body: payload });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text, contentType: response.headers.get("content-type") || "" };
}

function writeReport(state, checks) {
  const failed = checks.filter((check) => !check.pass);
  const lines = [
    "# Vela verification",
    "",
    `result: ${failed.length === 0 ? "pass" : "fail"}`,
    `run: ${state.runId}`,
    `base: ${state.baseUrl}`,
    "",
    "## Checks",
    ...checks.map((check) => `- ${check.pass ? "pass" : "fail"} ${check.id} ${check.detail}`),
    "",
    "## Evidence",
    `- ${join(state.evidenceDir, "report.md")}`,
    `- ${join(state.evidenceDir, "quote-draft.json")}`,
    `- ${join(state.evidenceDir, "approval.html")}`,
    `- ${join(state.evidenceDir, "approval.pdf")}`,
    `- ${join(state.evidenceDir, "approval.txt")}`,
    `- ${join(state.evidenceDir, "approved.html")}`,
    "",
    "Statuses follow docs/quote-lifecycle-statechart.md.",
    "ai_processing is the voice row the chart leaves out, then Draft (draft_local), Sent, and Approved.",
    "Send without linkOnly mints the approval link and marks the quote sent in one request.",
    "The phone is not in this run, so PhoneNotLeftOnDraft and PhoneNotLeftOnSent are not claimed.",
    "",
  ];
  writeFileSync(join(state.evidenceDir, "report.md"), lines.join("\n"));
  console.log(lines.join("\n"));
}

function chromeBin() {
  if (existsSync("/opt/google/chrome/chrome")) return "/opt/google/chrome/chrome";
  return "google-chrome";
}

function printPdf(htmlPath, pdfPath) {
  const profile = join(dirname(pdfPath), "chrome-profile");
  rmSync(profile, { recursive: true, force: true });
  execFileSync(
    chromeBin(),
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      `--user-data-dir=${profile}`,
      `--print-to-pdf=${pdfPath}`,
      `file://${htmlPath}`,
    ],
    { stdio: "pipe" },
  );
  rmSync(profile, { recursive: true, force: true });
}

async function drive() {
  const state = readState();
  await doctor();
  const checks = [];
  const record = (id, pass, detail) => {
    checks.push({ id, pass, detail });
  };
  try {
    const email = `verify-${randomUUID()}@example.test`;
    const signedUp = await jsonRequest(state.baseUrl, "/auth/register", {
      body: { email, password: "tester-pass-1", displayName: "Ada Electric" },
    });
    record("register", signedUp.status === 201 && typeof signedUp.json?.accessToken === "string", `HTTP ${signedUp.status}`);
    if (!signedUp.json?.accessToken) throw new Error("register");
    const token = signedUp.json.accessToken;
    const profile = await jsonRequest(state.baseUrl, "/onboarding/profile", {
      token,
      body: {
        trade: "electrical",
        hourlyRateCents: 1500,
        currencyCode: "ILS",
        unitSystem: "metric",
        vatPercent: 0,
        countryCode: "IL",
      },
    });
    record("profile", profile.status === 200, `HTTP ${profile.status}`);
    const audio = readFileSync(audioPath);
    const form = new FormData();
    form.append("audio", new Blob([audio], { type: "audio/wav" }), "sample-quote.wav");
    form.append("clientKey", randomUUID());
    const uploaded = await jsonRequest(state.baseUrl, "/voice/upload", { token, form });
    const quoteId = uploaded.json?.quoteId;
    record("voice-upload", uploaded.status === 202 && typeof quoteId === "string", `HTTP ${uploaded.status}`);
    if (!quoteId) throw new Error("upload");
    const statuses = [];
    const processing = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, { method: "GET", token });
    statuses.push(processing.json?.quote?.status);
    record("status-ai-processing", processing.json?.quote?.status === "ai_processing", processing.json?.quote?.status || "missing");
    let draft = null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const polled = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, { method: "GET", token });
      const status = polled.json?.quote?.status;
      if (status === "draft_local") {
        draft = polled;
        break;
      }
      if (status === "ai_failed") {
        draft = polled;
        break;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    }
    statuses.push(draft?.json?.quote?.status);
    const line = draft?.json?.lineItems?.[0];
    const linesOk =
      draft?.json?.quote?.status === "draft_local" &&
      draft.json.quote.totalCents === 10000 &&
      draft.json.lineItems?.length === 1 &&
      line?.name === "Labor" &&
      line?.quantity === 1 &&
      line?.unit === "job" &&
      line?.unitPriceCents === 10000 &&
      line?.priceSource === "spoken";
    record(
      "draft-lines",
      Boolean(linesOk),
      linesOk ? "Labor 1 job 10000 spoken" : JSON.stringify(draft?.json?.quote?.status || "timeout"),
    );
    writeFileSync(join(state.evidenceDir, "quote-draft.json"), JSON.stringify(draft?.json ?? {}, null, 2));
    const noted = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, {
      method: "PUT",
      token,
      body: { privateNote: PRIVATE_NOTE },
    });
    const notedGet = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, { method: "GET", token });
    record(
      "private-note-saved",
      noted.status === 200 && notedGet.json?.quote?.privateNote === PRIVATE_NOTE && notedGet.json?.quote?.status === "draft_local",
      `HTTP ${noted.status}`,
    );
    const sent = await jsonRequest(state.baseUrl, `/quotes/${quoteId}/send`, {
      token,
      body: { customerPhone: "5551234567" },
    });
    statuses.push(sent.json?.status);
    const approvalUrl = typeof sent.json?.approvalUrl === "string" ? sent.json.approvalUrl : "";
    record("send", sent.status === 201 && sent.json?.status === "sent" && sent.json?.sms?.mode === "dry-run" && approvalUrl.startsWith(`${state.baseUrl}/q/`), `HTTP ${sent.status} ${sent.json?.status || ""}`);
    const page = await fetch(approvalUrl);
    const html = await page.text();
    writeFileSync(join(state.evidenceDir, "approval.html"), html);
    const htmlOk =
      page.status === 200 &&
      html.includes("Ada Electric") &&
      html.includes("Labor") &&
      html.includes("₪100.00") &&
      html.includes(">Approve<") &&
      !html.includes(PRIVATE_NOTE);
    record("approval-page", htmlOk, `HTTP ${page.status}`);
    const htmlPath = join(state.evidenceDir, "approval.html");
    const pdfPath = join(state.evidenceDir, "approval.pdf");
    printPdf(htmlPath, pdfPath);
    const pdfBytes = readFileSync(pdfPath);
    execFileSync("pdftotext", ["-layout", pdfPath, join(state.evidenceDir, "approval.txt")], { stdio: "pipe" });
    const pdfText = readFileSync(join(state.evidenceDir, "approval.txt"), "utf8");
    const pdfOk =
      pdfBytes.subarray(0, 5).toString() === "%PDF-" &&
      pdfText.includes("Labor") &&
      pdfText.includes("100.00") &&
      pdfText.includes("Ada Electric") &&
      !pdfText.includes(PRIVATE_NOTE) &&
      !pdfText.includes("7.50");
    record("approval-pdf", pdfOk, pdfOk ? "text has Labor, 100.00, and Ada Electric" : "pdf text missed a field");
    const approved = await fetch(`${approvalUrl}/approve`, { method: "POST" });
    const approvedHtml = await approved.text();
    writeFileSync(join(state.evidenceDir, "approved.html"), approvedHtml);
    const after = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, { method: "GET", token });
    statuses.push(after.json?.quote?.status);
    const approvedOk =
      approved.status === 200 &&
      approvedHtml.includes("You approved this quote") &&
      approvedHtml.includes("₪100.00") &&
      !approvedHtml.includes(PRIVATE_NOTE) &&
      after.json?.quote?.status === "approved" &&
      after.json?.quote?.totalCents === 10000 &&
      after.json?.quote?.privateNote === PRIVATE_NOTE;
    record("approve", approvedOk, after.json?.quote?.status || `HTTP ${approved.status}`);
    const thaw = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, {
      method: "PUT",
      token,
      body: { lineItems: [{ name: "Labor", quantity: 2, unitPriceCents: 10000, unit: "job" }] },
    });
    const still = await jsonRequest(state.baseUrl, `/quotes/${quoteId}`, { method: "GET", token });
    record(
      "no-thaw",
      thaw.status === 409 && still.json?.quote?.status === "approved" && still.json?.quote?.totalCents === 10000,
      `HTTP ${thaw.status}`,
    );
    record("status-path", JSON.stringify(statuses) === JSON.stringify(EXPECTED_STATUSES), statuses.join(" -> "));
  } catch (err) {
    record("drive-error", false, err instanceof Error ? err.message : "drive failed");
  }
  writeReport(state, checks);
  if (checks.some((check) => !check.pass)) process.exit(1);
}

function signal(pid) {
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

function down() {
  const state = readState();
  if (!signal(-state.pid)) signal(state.pid);
  dropDatabase(state);
  rmSync(currentPath, { force: true });
  const evidence = join(state.evidenceDir, "report.md");
  console.log(`stopped ${state.pid}`);
  if (existsSync(evidence)) console.log(`evidence kept ${state.evidenceDir}`);
  else console.log(`no report at ${state.evidenceDir}`);
}

const command = process.argv[2];
const actions = { up, doctor, drive, down };
if (!actions[command]) fail("Usage: verify.mjs up|doctor|drive|down");
await actions[command]();
