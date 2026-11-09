import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const port = Number(process.env.VELA_STUB_PORT);
const fixtureDir = process.env.VELA_VOICE_FIXTURE;
if (!Number.isInteger(port) || port <= 0) throw new Error("VELA_STUB_PORT is required");
if (!fixtureDir) throw new Error("VELA_VOICE_FIXTURE is required");

const transcript = readFileSync(join(fixtureDir, "transcript.txt"), "utf8").trim();
const model = JSON.parse(readFileSync(join(fixtureDir, "model.json"), "utf8"));
const bucket = process.env.R2_BUCKET || "vela-verify";
const objects = new Map();

function vendorJson(url) {
  const path = new URL(url).pathname;
  if (path.endsWith("/audio/transcriptions") || path.endsWith("/v1/stt")) {
    return { text: transcript };
  }
  if (path.endsWith("/chat/completions")) {
    return {
      id: "chatcmpl-verify",
      choices: [{
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_verify",
            type: "function",
            function: { name: "create_quote_items", arguments: model },
          }],
        },
      }],
      usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
    };
  }
  return null;
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (!url.startsWith("https://api.openai.com/") && !url.startsWith("https://api.x.ai/")) {
    return originalFetch(input, init);
  }
  const body = vendorJson(url);
  console.error(`vela-stub fetch ${new URL(url).pathname} ${body ? 200 : 404}`);
  return new Response(JSON.stringify(body ?? { error: "verify stub has no fixture for this path" }), {
    status: body ? 200 : 404,
    headers: { "content-type": "application/json" },
  });
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function objectKey(req) {
  const host = String(req.headers["x-vela-original-host"] || req.headers.host || "");
  const parts = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname).split("/").filter(Boolean);
  if (host.startsWith(`${bucket}.`)) return parts.join("/");
  if (parts[0] === bucket) return parts.slice(1).join("/");
  return parts.join("/");
}

const stubServer = http.createServer(async (req, res) => {
  const key = objectKey(req);
  const method = req.method || "GET";
  if (method === "PUT") {
    const body = await readBody(req);
    objects.set(key, { body, type: String(req.headers["content-type"] || "application/octet-stream") });
    res.writeHead(200, { etag: '"verify"' });
    res.end();
  } else if (method === "GET" || method === "HEAD") {
    const stored = objects.get(key);
    if (!stored) {
      res.writeHead(404);
      res.end();
    } else {
      res.writeHead(200, { "content-type": stored.type, "content-length": stored.body.length });
      res.end(method === "HEAD" ? undefined : stored.body);
    }
  } else if (method === "DELETE") {
    objects.delete(key);
    res.writeHead(204);
    res.end();
  } else {
    res.writeHead(405);
    res.end();
  }
  console.error(`vela-stub store ${method} ${key}`);
});
stubServer.on("error", (err) => {
  console.error(`vela-stub listen ${err.code || "error"}`);
});
stubServer.listen(port, "127.0.0.1");

const originalRequest = https.request.bind(https);
https.request = function patchedRequest(opts, cb) {
  if (!opts || typeof opts !== "object") return originalRequest(opts, cb);
  const host = String(opts.host || opts.hostname || "").split(":")[0];
  const stubbed = host.endsWith(".r2.cloudflarestorage.com") || host === "api.openai.com" || host === "api.x.ai";
  if (!stubbed) return originalRequest(opts, cb);
  const headers = { ...(opts.headers || {}) };
  headers["x-vela-original-host"] = headers.host || headers.Host || host;
  return http.request({
    host: "127.0.0.1",
    port,
    method: opts.method || "GET",
    path: opts.path || "/",
    headers,
  }, cb);
};
