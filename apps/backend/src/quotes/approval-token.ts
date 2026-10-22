import crypto from "node:crypto";

/** SMS-10 default. QUOTE_APPROVAL_TTL_MS overrides this. */
export const DEFAULT_QUOTE_APPROVAL_TTL_MS = 72 * 60 * 60 * 1000;

/** 32 random bytes, unpadded base64url (43 characters). */
export const APPROVAL_TOKEN_BYTES = 32;

const APPROVAL_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Parse QUOTE_APPROVAL_TTL_MS. Unset, blank, non-finite, or non-positive
 * values fall back to 72 hours.
 */
export function resolveQuoteApprovalTtlMs(envValue: string | undefined): number {
  if (envValue === undefined || envValue.trim() === "") {
    return DEFAULT_QUOTE_APPROVAL_TTL_MS;
  }
  const parsed = Number(envValue);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_QUOTE_APPROVAL_TTL_MS;
  }
  return parsed;
}

export function approvalExpiresAt(now: Date, ttlMs: number): Date {
  return new Date(now.getTime() + ttlMs);
}

/** Raw token returned once. Only the SHA-256 hex of this string is stored. */
export function generateApprovalToken(): string {
  return crypto.randomBytes(APPROVAL_TOKEN_BYTES).toString("base64url");
}

export function hashApprovalToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Shape check only. A miss and a bad shape share one not-found response. */
export function isApprovalTokenShape(token: string): boolean {
  return APPROVAL_TOKEN_RE.test(token);
}

/** Local links only. Production must set PUBLIC_BASE_URL. */
export const LOCAL_PUBLIC_BASE_URL = "http://localhost:3000";

export const PUBLIC_BASE_URL_REQUIRED_ERROR =
  "PUBLIC_BASE_URL must be set in production";

export const PUBLIC_BASE_URL_MISSING_MSG = "public_base_url_missing";

/**
 * Production with no public origin. Outside production this is null so
 * local send can still use {@link LOCAL_PUBLIC_BASE_URL}.
 */
export function publicBaseUrlConfigError(
  envValue: string | undefined,
  nodeEnv: string | undefined,
): string | null {
  if (nodeEnv !== "production") return null;
  if (envValue !== undefined && envValue.trim() !== "") return null;
  return PUBLIC_BASE_URL_REQUIRED_ERROR;
}

/**
 * Absolute origin for `/q/<token>`. Blank is unset. Production throws
 * instead of building `http://localhost:3000` links a customer cannot open.
 * Development and tests keep that localhost default.
 */
export function resolvePublicBaseUrl(
  envValue: string | undefined,
  nodeEnv: string | undefined = process.env["NODE_ENV"],
): string {
  const error = publicBaseUrlConfigError(envValue, nodeEnv);
  if (error) {
    throw new Error(error);
  }
  if (envValue === undefined || envValue.trim() === "") {
    return LOCAL_PUBLIC_BASE_URL;
  }
  return envValue.trim().replace(/\/+$/, "");
}

/**
 * One error line at startup when production would otherwise copy localhost
 * approval links. Does not exit: auth and quotes still boot. Send refuses
 * the localhost fallback on its own.
 */
export function logMissingPublicBaseUrl(
  env: NodeJS.ProcessEnv,
  write: (level: "error", fields: { msg: string; error: string }) => void,
): void {
  const error = publicBaseUrlConfigError(env["PUBLIC_BASE_URL"], env["NODE_ENV"]);
  if (!error) return;
  write("error", { msg: PUBLIC_BASE_URL_MISSING_MSG, error });
}

export function buildApprovalUrl(publicBaseUrl: string, rawToken: string): string {
  const base = publicBaseUrl.replace(/\/+$/, "");
  return `${base}/q/${rawToken}`;
}
