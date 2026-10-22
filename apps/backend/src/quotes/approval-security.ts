import type { NextFunction, Request, Response } from "express";
import { rateLimit, type Options, type RateLimitRequestHandler } from "express-rate-limit";

/** Per-IP window for the public approval page and its approve/decline posts. */
export const APPROVAL_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/** High enough for a customer to open the page and tap once, including retries. */
export const APPROVAL_RATE_LIMIT_MAX = 60;

export const APPROVAL_RATE_LIMIT_MESSAGE = {
  error: "Too many requests, please try again later",
} as const;

/**
 * `same-origin`, not `no-referrer`. Fetch nulls `Origin` on a non-CORS POST
 * when the policy is `no-referrer`, so this page's own Approve/Decline form
 * arrived as `Origin: null` and the host check rejected it. `same-origin`
 * still omits `Referer` on cross-origin requests, so the token in the path
 * is not leaked, and a same-origin form POST sends this host as `Origin`.
 */
export const APPROVAL_REFERRER_POLICY = "same-origin";

export const APPROVAL_SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": APPROVAL_REFERRER_POLICY,
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
} as const;

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

/**
 * Browser cross-site approve/decline. A missing Origin still proceeds: the
 * token is the capability, and non-browser clients do not send Origin.
 * `Sec-Fetch-Site: cross-site` or an Origin host other than this host is rejected.
 *
 * The literal `Origin: null` is an opaque origin, not a URL. A same-origin
 * form may still send it. That is accepted only when the browser also sets
 * `Sec-Fetch-Site: same-origin` (a forbidden header a page cannot forge).
 * A bare `null`, or `null` from a same-site sibling, stays rejected so a
 * cross-site form that strips Origin cannot skip the host check.
 */
export function isCrossSiteApprovalPost(req: Request): boolean {
  const fetchSite = headerValue(req.headers["sec-fetch-site"]).toLowerCase();
  if (fetchSite === "cross-site") return true;
  const origin = headerValue(req.headers.origin).trim();
  if (!origin) return false;
  if (origin.toLowerCase() === "null") {
    return fetchSite !== "same-origin";
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true;
  }
  const host = headerValue(req.headers.host);
  if (!host) return true;
  return originHost.toLowerCase() !== host.toLowerCase();
}

export function approvalSecurityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  for (const [name, value] of Object.entries(APPROVAL_SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
  next();
}

export type ApprovalLimiterOverrides = Pick<
  Partial<Options>,
  "windowMs" | "limit" | "max" | "validate" | "store"
>;

export function createApprovalLimiter(
  overrides: ApprovalLimiterOverrides = {},
): RateLimitRequestHandler {
  return rateLimit({
    windowMs: APPROVAL_RATE_LIMIT_WINDOW_MS,
    max: APPROVAL_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: APPROVAL_RATE_LIMIT_MESSAGE,
    ...overrides,
  });
}

export const approvalLimiter = createApprovalLimiter();
