import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { generateApprovalToken, hashApprovalToken } from "./approval-token.js";
import { renderNotFoundPage } from "./approval-page.js";
import { MARK_QUOTE_APPROVED_SQL, MARK_QUOTE_DECLINED_SQL } from "./approval-page.js";
import {
  APPROVAL_RATE_LIMIT_MAX,
  APPROVAL_RATE_LIMIT_MESSAGE,
  APPROVAL_RATE_LIMIT_WINDOW_MS,
  APPROVAL_REFERRER_POLICY,
  APPROVAL_SECURITY_HEADERS,
  createApprovalLimiter,
} from "./approval-security.js";
import { createApprovalRouter } from "../routes/approval-router.js";
import { applyApiHardening } from "../http/api-hardening.js";
import type { SnapshotQueryFn } from "./quote-snapshot.js";

async function listen(app: express.Express): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

describe("approval security headers and rate limit", () => {
  it("uses a 60-request / 15-minute public cap and the locked-down headers", () => {
    assert.equal(APPROVAL_RATE_LIMIT_MAX, 60);
    assert.equal(APPROVAL_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000);
    assert.equal(APPROVAL_SECURITY_HEADERS["X-Content-Type-Options"], "nosniff");
    assert.equal(APPROVAL_SECURITY_HEADERS["X-Frame-Options"], "DENY");
    assert.equal(APPROVAL_SECURITY_HEADERS["Cache-Control"], "no-store");
    assert.match(APPROVAL_SECURITY_HEADERS["Content-Security-Policy"], /script-src 'none'/);
    assert.match(APPROVAL_SECURITY_HEADERS["Content-Security-Policy"], /frame-ancestors 'none'/);
    assert.equal(APPROVAL_SECURITY_HEADERS["Referrer-Policy"], APPROVAL_REFERRER_POLICY);
    assert.equal(APPROVAL_REFERRER_POLICY, "same-origin");
  });

  it("returns the same not-found page for unknown and malformed tokens, with security headers", async () => {
    const token = generateApprovalToken();
    const queryFn: SnapshotQueryFn = async (_sql, params = []) => {
      if (params[0] !== hashApprovalToken(token)) {
        return { rows: [] };
      }
      return {
        rows: [{
          expires_at: new Date("2026-10-07T00:00:00.000Z"),
          quote_id: "11111111-1111-4111-8111-111111111111",
          payload: {
            customerPhone: "+15555550100",
            totalCents: 100,
            clientSentence: null,
            privateNote: "do not render",
            lineItems: [
              {
                name: "<script>alert(1)</script>",
                quantity: 1,
                unitPriceCents: 100,
                unit: null,
                roomName: null,
              },
            ],
          },
          contractor_display_name: "Sam",
          contractor_trade: "plumbing",
          status: "sent",
          approved_at: null,
          declined_at: null,
        }],
      };
    };
    const app = express();
    app.use("/q", createApprovalRouter({
      queryFn,
      now: () => new Date("2026-10-04T00:00:00.000Z"),
      limiter: createApprovalLimiter({ max: 20, validate: false }),
    }));
    const server = await listen(app);
    try {
      const unknown = await fetch(`${server.url}/q/${generateApprovalToken()}`);
      const malformed = await fetch(`${server.url}/q/${encodeURIComponent("<script>")}`);
      const unknownHtml = await unknown.text();
      const malformedHtml = await malformed.text();
      assert.equal(unknown.status, 404);
      assert.equal(malformed.status, 404);
      assert.equal(unknownHtml, malformedHtml);
      assert.equal(unknownHtml, renderNotFoundPage());
      for (const response of [unknown, malformed]) {
        for (const [name, value] of Object.entries(APPROVAL_SECURITY_HEADERS)) {
          assert.equal(response.headers.get(name.toLowerCase()), value);
        }
      }

      const page = await fetch(`${server.url}/q/${token}`);
      const html = await page.text();
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("x-content-type-options"), "nosniff");
      assert.equal(page.headers.get("cache-control"), "no-store");
      assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.equal(html.toLowerCase().includes("<script"), false);
      assert.equal(html.includes("do not render"), false);
      assert.equal(html.includes("+15555550100"), false);
      assert.match(html, />Approve</);
      assert.match(html, />Decline</);
    } finally {
      await server.close();
    }
  });

  it("returns 429 after the public cap, including the security headers", async () => {
    const app = express();
    app.use("/q", createApprovalRouter({
      queryFn: async () => ({ rows: [] }),
      limiter: createApprovalLimiter({ max: 2, validate: false }),
    }));
    const server = await listen(app);
    try {
      const token = generateApprovalToken();
      for (let i = 0; i < 2; i++) {
        const ok = await fetch(`${server.url}/q/${token}`);
        assert.equal(ok.status, 404);
      }
      const blocked = await fetch(`${server.url}/q/${token}`);
      assert.equal(blocked.status, 429);
      assert.deepEqual(await blocked.json(), APPROVAL_RATE_LIMIT_MESSAGE);
      assert.equal(blocked.headers.get("x-content-type-options"), "nosniff");
      assert.equal(blocked.headers.get("cache-control"), "no-store");
    } finally {
      await server.close();
    }
  });

  it("sets a same-origin referrer policy so the token is not leaked and Origin is sent", () => {
    assert.match(
      renderNotFoundPage(),
      new RegExp(`<meta name="referrer" content="${APPROVAL_REFERRER_POLICY}">`),
    );
    assert.equal(renderNotFoundPage().includes("no-referrer"), false);
  });

  it("rejects a cross-site approve POST before the decision query", async () => {
    const token = generateApprovalToken();
    const calls: string[] = [];
    const queryFn: SnapshotQueryFn = async (sql) => {
      calls.push(sql);
      return { rows: [] };
    };
    const app = express();
    app.use("/q", createApprovalRouter({
      queryFn,
      now: () => new Date("2026-10-04T00:00:00.000Z"),
      limiter: createApprovalLimiter({ max: 20, validate: false }),
    }));
    const server = await listen(app);
    try {
      const cross = await fetch(`${server.url}/q/${token}/approve`, {
        method: "POST",
        headers: { origin: "https://evil.example" },
      });
      const html = await cross.text();
      assert.equal(cross.status, 403);
      assert.equal(html, renderNotFoundPage());
      assert.equal(calls.includes(MARK_QUOTE_APPROVED_SQL), false);
      assert.equal(calls.length, 0);

      const fetchSite = await fetch(`${server.url}/q/${token}/approve`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      });
      assert.equal(fetchSite.status, 403);
      assert.equal(calls.length, 0);

      const same = await fetch(`${server.url}/q/${token}/approve`, { method: "POST" });
      assert.notEqual(same.status, 403);
      assert.ok(calls.length > 0);

      const origin = new URL(server.url).origin;
      const browser = await fetch(`${server.url}/q/${token}/decline`, {
        method: "POST",
        headers: { origin },
      });
      assert.notEqual(browser.status, 403);

      const opaque = await fetch(`${server.url}/q/${token}/approve`, {
        method: "POST",
        headers: { origin: "null" },
      });
      assert.equal(opaque.status, 403);
      const opaqueCrossSite = await fetch(`${server.url}/q/${token}/approve`, {
        method: "POST",
        headers: { origin: "null", "sec-fetch-site": "cross-site" },
      });
      assert.equal(opaqueCrossSite.status, 403);
      assert.equal(calls.includes(MARK_QUOTE_APPROVED_SQL), false);
    } finally {
      await server.close();
    }
  });

  it("accepts a browser form POST for approve and decline", async () => {
    const approveToken = generateApprovalToken();
    const declineToken = generateApprovalToken();
    const strippedToken = generateApprovalToken();
    const states = new Map<string, {
      quoteId: string;
      status: string;
      approved_at: Date | null;
      declined_at: Date | null;
    }>([
      [hashApprovalToken(approveToken), {
        quoteId: "11111111-1111-4111-8111-111111111111",
        status: "sent",
        approved_at: null,
        declined_at: null,
      }],
      [hashApprovalToken(declineToken), {
        quoteId: "22222222-2222-4222-8222-222222222222",
        status: "sent",
        approved_at: null,
        declined_at: null,
      }],
      [hashApprovalToken(strippedToken), {
        quoteId: "33333333-3333-4333-8333-333333333333",
        status: "sent",
        approved_at: null,
        declined_at: null,
      }],
    ]);
    const queryFn: SnapshotQueryFn = async (sql, params = []) => {
      if (sql.includes("quote_approval_tokens")) {
        const state = states.get(String(params[0]));
        if (!state) return { rows: [] };
        return { rows: [approvalRow(state)] };
      }
      if (sql === MARK_QUOTE_APPROVED_SQL || sql === MARK_QUOTE_DECLINED_SQL) {
        const state = [...states.values()].find((entry) => entry.quoteId === params[0]);
        if (!state || state.status === "approved" || state.status === "declined" || state.status === "expired") {
          return { rows: [] };
        }
        const at = params[1] as Date;
        if (sql === MARK_QUOTE_APPROVED_SQL) {
          state.status = "approved";
          state.approved_at = at;
          return { rows: [{ approved_at: at }] };
        }
        state.status = "declined";
        state.declined_at = at;
        return { rows: [{ declined_at: at }] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    };
    const app = express();
    applyApiHardening(app);
    app.use("/q", createApprovalRouter({
      queryFn,
      now: () => new Date("2026-10-04T00:00:00.000Z"),
      limiter: createApprovalLimiter({ max: 20, validate: false }),
    }));
    const server = await listen(app);
    try {
      const origin = new URL(server.url).origin;
      const approvePageUrl = `${server.url}/q/${approveToken}`;
      const approvePage = await fetch(approvePageUrl);
      const approveHtml = await approvePage.text();
      assert.equal(approvePage.status, 200);
      assert.equal(approvePage.headers.get("referrer-policy"), "same-origin");
      assert.match(approveHtml, /<meta name="referrer" content="same-origin">/);
      assert.match(approveHtml, new RegExp(`action="/q/${approveToken}/approve"`));
      assert.match(approveHtml, new RegExp(`action="/q/${approveToken}/decline"`));

      const approved = await postBrowserForm(
        `${server.url}/q/${approveToken}/approve`,
        origin,
        approvePageUrl,
      );
      const approvedHtml = await approved.text();
      assert.equal(approved.status, 200);
      assert.match(approvedHtml, /You approved this quote/);

      const declinePageUrl = `${server.url}/q/${declineToken}`;
      const declined = await postBrowserForm(
        `${server.url}/q/${declineToken}/decline`,
        origin,
        declinePageUrl,
      );
      const declinedHtml = await declined.text();
      assert.equal(declined.status, 200);
      assert.match(declinedHtml, /You declined this quote/);
      assert.equal(declinedHtml.includes("You approved this quote"), false);

      const stripped = await fetch(`${server.url}/q/${strippedToken}/approve`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "null",
          "sec-fetch-site": "same-origin",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
        body: "",
      });
      const strippedHtml = await stripped.text();
      assert.equal(stripped.status, 200);
      assert.match(strippedHtml, /You approved this quote/);
    } finally {
      await server.close();
    }
  });
});

function approvalRow(state: {
  quoteId: string;
  status: string;
  approved_at: Date | null;
  declined_at: Date | null;
}): Record<string, unknown> {
  return {
    expires_at: new Date("2026-10-07T00:00:00.000Z"),
    quote_id: state.quoteId,
    payload: {
      customerPhone: null,
      totalCents: 100,
      clientSentence: null,
      lineItems: [
        { name: "Faucet", quantity: 1, unitPriceCents: 100, unit: null, roomName: null },
      ],
    },
    contractor_display_name: "Sam",
    contractor_trade: "plumbing",
    status: state.status,
    approved_at: state.approved_at,
    declined_at: state.declined_at,
  };
}

/** Headers a browser sends for this page's same-origin form under `same-origin` policy. */
function postBrowserForm(url: string, origin: string, referrer: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin,
      referer: referrer,
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      "sec-fetch-user": "?1",
    },
    body: "",
  });
}
