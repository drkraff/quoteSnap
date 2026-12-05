/**
 * SMS-04 / SMS-06 / SMS-07 / SMS-09: public approval HTML from the snapshot.
 * Lookup treats a past expires_at as expired even before the pg-boss job runs.
 * A second tap, or the opposite tap, does not flip approved/declined.
 * That repeat POST is 409 with the same decided page. GET of it stays 200.
 *
 * An issued token is served for any quote that still has it, including a
 * draft. linkOnly mints the link before the contractor marks the quote sent.
 * Unknown tokens and deleted quotes (the token row cascades away) are 404.
 * The HTML is the snapshot. If a draft's lines or total no longer match that
 * snapshot, the page shows a notice and refuses approve/decline until the
 * next Send refreshes it. Frozen quotes keep the snapshot (SYNC-06) and do
 * not consult live lines. This path does not write quote_snapshots.
 */

import { customerUnitLabel } from "../catalog/units.js";
import { LINE_ITEM_COLUMNS, type QuoteLineItemRow } from "../routes/quotes-payload.js";
import {
  approvalSeenMoney,
  customerQuoteMoneyChanged,
  type CustomerQuotePayload,
} from "./customer-payload.js";
import { buildQuoteSnapshotPayload, type SnapshotQueryFn } from "./quote-snapshot.js";
import { isFrozenQuoteStatus } from "./statuses.js";
import {
  formatMoneyCents,
  formatVatPercent,
  parseCountryCode,
  parseVatPercent,
  taxLabelForCountry,
  type CurrencyCode,
} from "../money/currency.js";
import { quoteVatTotals } from "../money/vat.js";
import { capitalizeItemName } from "./customer-fields.js";
import type { CustomerLineItemPayload } from "./customer-payload.js";
import { hashApprovalToken, isApprovalTokenShape } from "./approval-token.js";
import { APPROVAL_REFERRER_POLICY } from "./approval-security.js";

export const APPROVAL_NOT_FOUND_MESSAGE = "This quote could not be found.";
export const APPROVAL_EXPIRED_MESSAGE = "This quote has expired";
export const APPROVAL_UPDATED_MESSAGE =
  "This quote was updated, ask your contractor for the latest version";

/** Live draft rows used only to see if lines or the total moved since the snapshot. */
export const SELECT_APPROVAL_QUOTE_SQL = `SELECT
    customer_phone,
    customer_name,
    total_cents,
    client_sentence,
    exclusions,
    private_note,
    rooms
  FROM quotes
  WHERE id = $1`;

export const SELECT_APPROVAL_LINES_SQL = `SELECT ${LINE_ITEM_COLUMNS}
  FROM quote_line_items
  WHERE quote_id = $1
  ORDER BY created_at ASC`;

export const SELECT_APPROVAL_SQL = `SELECT
    t.expires_at,
    t.quote_id,
    s.payload,
    s.contractor_display_name,
    s.contractor_trade,
    q.status,
    q.approved_at,
    q.declined_at
  FROM quote_approval_tokens t
  JOIN quote_snapshots s ON s.id = t.snapshot_id
  JOIN quotes q ON q.id = t.quote_id
  WHERE t.token_hash = $1`;

export const SELECT_APPROVAL_FOR_UPDATE_SQL = `${SELECT_APPROVAL_SQL}
  FOR UPDATE OF q`;

/**
 * First approval only. Decided and expired quotes cannot flip.
 * A draft (or any other still-open status) is decided in place and stamped
 * sent_at when that column is still null, so history matches a send.
 */
export const MARK_QUOTE_APPROVED_SQL = `UPDATE quotes
  SET status = 'approved',
      approved_at = COALESCE(approved_at, $2),
      sent_at = COALESCE(sent_at, $2)
  WHERE id = $1
    AND status NOT IN ('approved', 'declined', 'expired')
  RETURNING approved_at`;

/**
 * First decline only. Decided and expired quotes cannot flip.
 * sent_at is filled when it is still null (draft link, not yet marked sent).
 */
export const MARK_QUOTE_DECLINED_SQL = `UPDATE quotes
  SET status = 'declined',
      declined_at = COALESCE(declined_at, $2),
      sent_at = COALESCE(sent_at, $2)
  WHERE id = $1
    AND status NOT IN ('approved', 'declined', 'expired')
  RETURNING declined_at`;

export type ApprovalAction = "approve" | "decline";

export type ApprovalPageLine = {
  name: string;
  quantityLabel: string;
  unitPriceLabel: string;
  amountLabel: string;
  roomName: string | null;
};

export type ApprovalPageModel = {
  contractorName: string | null;
  trade: string | null;
  clientSentence: string | null;
  exclusions: string | null;
  customerName: string | null;
  lines: ApprovalPageLine[];
  subtotalLabel: string;
  vatLabel: string | null;
  vatPercent: number | null;
  taxLabel: string;
  totalLabel: string;
  token: string;
  seen: string;
};

export type ApprovalView =
  | { kind: "not_found" }
  | { kind: "expired" }
  | { kind: "open"; page: ApprovalPageModel }
  | { kind: "updated" }
  | { kind: "approved"; page: ApprovalPageModel; decidedAt: string | null; alreadyDecided?: boolean }
  | { kind: "declined"; page: ApprovalPageModel; decidedAt: string | null; alreadyDecided?: boolean };

export type ApprovalHttpResult = {
  status: number;
  html: string;
};

type ApprovalRow = {
  expires_at: Date | string;
  quote_id: string;
  payload: unknown;
  contractor_display_name: string | null;
  contractor_trade: string | null;
  status: string;
  approved_at: Date | string | null;
  declined_at: Date | string | null;
};

const TRADE_LABELS: Record<string, string> = {
  plumbing: "Plumbing",
  electrical: "Electrical",
  hvac: "HVAC",
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Blank / unknown prices stay blank — never $0.00 on a line. */
export function formatApprovalLineMoney(
  cents: number | null | undefined,
  currency: CurrencyCode = "USD",
): string {
  if (cents == null || cents === 0) {
    return "";
  }
  return formatMoneyCents(cents, currency);
}

export function formatApprovalDollars(cents: number): string {
  return formatMoneyCents(cents, "USD");
}

export function formatApprovalTrade(trade: string | null | undefined): string | null {
  if (trade == null) {
    return null;
  }
  const trimmed = trade.trim();
  if (trimmed === "") {
    return null;
  }
  const mapped = TRADE_LABELS[trimmed.toLowerCase()];
  if (mapped) {
    return mapped;
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function formatApprovalDisplayName(
  displayName: string | null | undefined,
): string | null {
  if (displayName == null) {
    return null;
  }
  const trimmed = displayName.trim();
  return trimmed === "" ? null : trimmed;
}

export function formatDecisionTimestamp(value: Date): string {
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  const hh = String(value.getUTCHours()).padStart(2, "0");
  const mm = String(value.getUTCMinutes()).padStart(2, "0");
  return `${value.getUTCDate()} ${months[value.getUTCMonth()]} ${value.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

function quantityLabel(quantity: number, unit: string | null): string {
  if (!unit) return String(quantity);
  const label = customerUnitLabel(unit);
  return label ? `${quantity} ${label}` : `${quantity} ${unit}`;
}

/**
 * A number is a quantity. Snapshots written before the pool parsed numeric
 * columns may still store decimal text ("10.00", "0.50"). Anything else is
 * not a quantity.
 */
function parseSnapshotQuantity(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) {
    return null;
  }
  return Math.round(n * 100) / 100;
}

export function parseSnapshotPayload(value: unknown): CustomerQuotePayload | null {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.lineItems)) {
    return null;
  }
  if (typeof obj.totalCents !== "number" || !Number.isInteger(obj.totalCents) || obj.totalCents < 0) {
    return null;
  }
  const lineItems: CustomerLineItemPayload[] = [];
  for (const entry of obj.lineItems) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      return null;
    }
    const line = entry as Record<string, unknown>;
    const quantity = parseSnapshotQuantity(line.quantity);
    if (typeof line.name !== "string" || quantity == null) {
      return null;
    }
    let unitPriceCents: number | null;
    if (line.unitPriceCents === null) {
      unitPriceCents = null;
    } else if (typeof line.unitPriceCents === "number") {
      unitPriceCents = line.unitPriceCents;
    } else {
      return null;
    }
    lineItems.push({
      name: line.name,
      quantity,
      unitPriceCents,
      unit: typeof line.unit === "string" ? line.unit : null,
      roomName: typeof line.roomName === "string" && line.roomName.trim() !== ""
        ? line.roomName
        : null,
    });
  }
  const vatPercent = parseVatPercent(obj.vatPercent);
  const currencyCode = obj.currencyCode === "ILS" || obj.currencyCode === "USD"
    ? obj.currencyCode
    : "USD";
  return {
    customerPhone: typeof obj.customerPhone === "string" ? obj.customerPhone : null,
    customerName: typeof obj.customerName === "string" && obj.customerName.trim() !== ""
      ? obj.customerName.trim()
      : null,
    totalCents: obj.totalCents,
    clientSentence: typeof obj.clientSentence === "string" && obj.clientSentence.trim() !== ""
      ? obj.clientSentence
      : null,
    exclusions: typeof obj.exclusions === "string" && obj.exclusions.trim() !== ""
      ? obj.exclusions.trim()
      : null,
    currencyCode,
    vatPercent,
    countryCode: parseCountryCode(obj.countryCode),
    lineItems,
  };
}

export function approvalPageModel(args: {
  payload: CustomerQuotePayload;
  contractorDisplayName: string | null;
  contractorTrade: string | null;
  token: string;
}): ApprovalPageModel {
  const currency = args.payload.currencyCode === "ILS" ? "ILS" : "USD";
  const totals = args.payload.vatPercent == null
    ? null
    : quoteVatTotals(args.payload.totalCents, args.payload.vatPercent);
  return {
    contractorName: formatApprovalDisplayName(args.contractorDisplayName),
    trade: formatApprovalTrade(args.contractorTrade),
    clientSentence: args.payload.clientSentence,
    exclusions: args.payload.exclusions,
    customerName: args.payload.customerName,
    lines: args.payload.lineItems.map((item) => ({
      name: capitalizeItemName(item.name),
      quantityLabel: quantityLabel(item.quantity, item.unit),
      unitPriceLabel: formatApprovalLineMoney(item.unitPriceCents, currency),
      amountLabel: formatApprovalLineMoney(
        item.unitPriceCents == null || item.unitPriceCents === 0
          ? null
          : item.unitPriceCents * item.quantity,
        currency,
      ),
      roomName: item.roomName,
    })),
    subtotalLabel: formatMoneyCents(args.payload.totalCents, currency),
    vatPercent: totals ? totals.vatPercent : null,
    vatLabel: totals ? formatMoneyCents(totals.vatCents, currency) : null,
    taxLabel: taxLabelForCountry(args.payload.countryCode),
    totalLabel: formatMoneyCents(totals ? totals.totalCents : args.payload.totalCents, currency),
    token: args.token,
    seen: approvalSeenMoney(args.payload),
  };
}

function asDate(value: Date | string | null): Date | null {
  if (value == null) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Approved and declined stay visible after the TTL. A quote whose token is
 * past expires_at, or whose status is already expired, is expired even when
 * the pg-boss job has not run. Every other status with this token is open,
 * including drafts. The page model is the snapshot payload.
 */
export function classifyApprovalRow(
  row: ApprovalRow,
  now: Date,
  token: string,
): ApprovalView {
  const payload = parseSnapshotPayload(row.payload);
  const expiresAt = asDate(row.expires_at);
  if (!payload || !expiresAt) {
    return { kind: "not_found" };
  }
  const page = approvalPageModel({
    payload,
    contractorDisplayName: row.contractor_display_name,
    contractorTrade: row.contractor_trade,
    token,
  });
  if (row.status === "approved") {
    const decided = asDate(row.approved_at);
    return {
      kind: "approved",
      page,
      decidedAt: decided ? formatDecisionTimestamp(decided) : null,
    };
  }
  if (row.status === "declined") {
    const decided = asDate(row.declined_at);
    return {
      kind: "declined",
      page,
      decidedAt: decided ? formatDecisionTimestamp(decided) : null,
    };
  }
  if (row.status === "expired" || expiresAt.getTime() <= now.getTime()) {
    return { kind: "expired" };
  }
  return { kind: "open", page };
}

const PAGE_STYLE = `body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#111;margin:0 auto;padding:20px 16px 48px;max-width:640px;line-height:1.4}
h1{font-size:1.5rem;margin:0 0 4px}
.trade{color:#555;margin:0 0 16px}
.assumptions{margin:0 0 20px}
.assumptions h2{font-size:.8rem;letter-spacing:.02em;text-transform:uppercase;color:#555;margin:0 0 6px}
.sentence{white-space:pre-wrap;margin:0}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:10px 4px;border-bottom:1px solid #ddd;vertical-align:top}
th.num,td.num{text-align:right;white-space:nowrap}
tr.room td{background:#f6f6f6;font-weight:700}
.total{display:flex;justify-content:space-between;font-size:1.25rem;font-weight:700;margin:16px 0 24px}
.actions{display:flex;flex-direction:column;gap:12px}
button{appearance:none;width:100%;min-height:48px;font-size:1.05rem;border-radius:10px;font-weight:700}
.approve{background:#146c43;color:#fff;border:0}
.decline{background:#fff;color:#111;border:1px solid #111}
.decision{font-size:1.1rem;font-weight:700;margin:0 0 16px}
.neutral{font-size:1.15rem;margin:24px 0}`;

function htmlDocument(title: string, main: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="${APPROVAL_REFERRER_POLICY}">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
${main}
</body>
</html>
`;
}

export function renderNotFoundPage(): string {
  return htmlDocument(
    "Quote",
    `<p class="neutral">${escapeHtml(APPROVAL_NOT_FOUND_MESSAGE)}</p>`,
  );
}

export function renderExpiredPage(): string {
  return htmlDocument(
    "Quote",
    `<p class="neutral">${escapeHtml(APPROVAL_EXPIRED_MESSAGE)}</p>`,
  );
}

export function renderUpdatedPage(): string {
  return htmlDocument(
    "Quote",
    `<p class="neutral">${escapeHtml(APPROVAL_UPDATED_MESSAGE)}</p>`,
  );
}

function groupApprovalLines(
  lines: ApprovalPageLine[],
): Array<{ heading: string | null; lines: ApprovalPageLine[] }> {
  const hasRoom = lines.some((line) => line.roomName);
  if (!hasRoom) {
    return [{ heading: null, lines }];
  }
  const order: string[] = [];
  const buckets = new Map<string, ApprovalPageLine[]>();
  const ungrouped: ApprovalPageLine[] = [];
  for (const line of lines) {
    if (!line.roomName) {
      ungrouped.push(line);
      continue;
    }
    const existing = buckets.get(line.roomName);
    if (existing) {
      existing.push(line);
    } else {
      order.push(line.roomName);
      buckets.set(line.roomName, [line]);
    }
  }
  const sections = order.map((roomName) => ({
    heading: roomName,
    lines: buckets.get(roomName) ?? [],
  }));
  if (ungrouped.length > 0) {
    sections.push({ heading: "Job", lines: ungrouped });
  }
  return sections;
}

function renderLineRow(line: ApprovalPageLine): string {
  return `<tr>
<td>${escapeHtml(line.name)}</td>
<td class="num">${escapeHtml(line.quantityLabel)}</td>
<td class="num">${escapeHtml(line.unitPriceLabel)}</td>
<td class="num">${escapeHtml(line.amountLabel)}</td>
</tr>`;
}

function renderQuoteBody(page: ApprovalPageModel, decisionHtml: string, actionsHtml: string): string {
  const title = page.contractorName ?? "Quote";
  const trade = page.trade ? `<p class="trade">${escapeHtml(page.trade)}</p>` : "";
  const sentence = page.clientSentence
    ? `<section class="assumptions"><h2>Note</h2><p class="sentence">${escapeHtml(page.clientSentence)}</p></section>`
    : "";
  const excluded = page.exclusions
    ? `<section class="assumptions"><h2>Not included</h2><p class="sentence">${escapeHtml(page.exclusions)}</p></section>`
    : "";
  const vat = page.vatLabel != null && page.vatPercent != null
    ? `<p class="total"><span>${escapeHtml(page.taxLabel)} ${formatVatPercent(page.vatPercent)}%</span><span>${escapeHtml(page.vatLabel)}</span></p>`
    : "";
  const rows = groupApprovalLines(page.lines).map((section) => {
    const heading = section.heading
      ? `<tr class="room"><td colspan="4">${escapeHtml(section.heading)}</td></tr>`
      : "";
    return heading + section.lines.map(renderLineRow).join("");
  }).join("");
  return htmlDocument(
    title,
    `<h1>${escapeHtml(title)}</h1>
${trade}
${decisionHtml}
${sentence}
<table>
<thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th></tr></thead>
<tbody>${rows}</tbody>
</table>
${page.vatLabel != null ? `<p class="total"><span>Subtotal</span><span>${escapeHtml(page.subtotalLabel)}</span></p>` : ""}
${vat}
<p class="total"><span>Total</span><span>${escapeHtml(page.totalLabel)}</span></p>
${excluded}
${actionsHtml}`,
  );
}

function actionForms(page: ApprovalPageModel): string {
  const encoded = escapeHtml(encodeURIComponent(page.token));
  const seen = escapeHtml(page.seen);
  return `<div class="actions">
<form method="post" action="/q/${encoded}/approve"><input type="hidden" name="seen" value="${seen}"><button class="approve" type="submit">Approve</button></form>
<form method="post" action="/q/${encoded}/decline"><input type="hidden" name="seen" value="${seen}"><button class="decline" type="submit">Decline</button></form>
</div>`;
}

export function renderApprovalView(view: ApprovalView): ApprovalHttpResult {
  if (view.kind === "not_found") {
    return { status: 404, html: renderNotFoundPage() };
  }
  if (view.kind === "expired") {
    return { status: 200, html: renderExpiredPage() };
  }
  if (view.kind === "updated") {
    return { status: 200, html: renderUpdatedPage() };
  }
  if (view.kind === "approved") {
    const when = view.decidedAt ? ` ${view.decidedAt}` : "";
    return {
      status: 200,
      html: renderQuoteBody(
        view.page,
        `<p class="decision">${escapeHtml(`You approved this quote.${when}`)}</p>`,
        "",
      ),
    };
  }
  if (view.kind === "declined") {
    const when = view.decidedAt ? ` ${view.decidedAt}` : "";
    return {
      status: 200,
      html: renderQuoteBody(
        view.page,
        `<p class="decision">${escapeHtml(`You declined this quote.${when}`)}</p>`,
        "",
      ),
    };
  }
  return {
    status: 200,
    html: renderQuoteBody(view.page, "", actionForms(view.page)),
  };
}

async function loadApprovalRow(
  queryFn: SnapshotQueryFn,
  tokenHash: string,
  forUpdate: boolean,
): Promise<ApprovalRow | null> {
  const sql = forUpdate ? SELECT_APPROVAL_FOR_UPDATE_SQL : SELECT_APPROVAL_SQL;
  const result = await queryFn(sql, [tokenHash]);
  if (result.rows.length === 0) {
    return null;
  }
  return result.rows[0] as ApprovalRow;
}

type LiveQuoteRow = {
  customer_phone: string | null;
  customer_name: string | null;
  total_cents: number;
  client_sentence: string | null;
  exclusions: string | null;
  private_note: string | null;
  rooms: unknown;
};

/**
 * True when a draft's customer lines or total differ from the issued snapshot.
 * Frozen quotes are not checked here.
 */
export async function draftSnapshotIsStale(
  queryFn: SnapshotQueryFn,
  row: ApprovalRow,
): Promise<boolean> {
  const issued = parseSnapshotPayload(row.payload);
  if (!issued) return true;
  const quoteResult = await queryFn(SELECT_APPROVAL_QUOTE_SQL, [row.quote_id]);
  if (quoteResult.rows.length === 0) return true;
  const live = quoteResult.rows[0] as LiveQuoteRow;
  const lineResult = await queryFn(SELECT_APPROVAL_LINES_SQL, [row.quote_id]);
  const current = buildQuoteSnapshotPayload({
    quote: {
      customer_phone: live.customer_phone,
      customer_name: live.customer_name,
      total_cents: live.total_cents,
      client_sentence: live.client_sentence,
      exclusions: live.exclusions,
      private_note: live.private_note,
      rooms: live.rooms,
    },
    lineItems: lineResult.rows as QuoteLineItemRow[],
    currencyCode: issued.currencyCode,
    vatPercent: issued.vatPercent,
    countryCode: issued.countryCode,
  });
  return customerQuoteMoneyChanged(issued, current);
}

async function resolveApprovalView(
  queryFn: SnapshotQueryFn,
  row: ApprovalRow,
  now: Date,
  token: string,
): Promise<ApprovalView> {
  const classified = classifyApprovalRow(row, now, token);
  if (classified.kind !== "open" || isFrozenQuoteStatus(row.status)) {
    return classified;
  }
  if (await draftSnapshotIsStale(queryFn, row)) {
    return { kind: "updated" };
  }
  return classified;
}

export async function viewApproval(
  queryFn: SnapshotQueryFn,
  token: string,
  now: Date,
): Promise<ApprovalView> {
  if (!isApprovalTokenShape(token)) {
    return { kind: "not_found" };
  }
  const row = await loadApprovalRow(queryFn, hashApprovalToken(token), false);
  if (!row) {
    return { kind: "not_found" };
  }
  return resolveApprovalView(queryFn, row, now, token);
}

/**
 * The decision was already on the row before this POST wrote anything.
 * GET does not set this, so the same page stays 200 there.
 */
function flagAlreadyDecided(view: ApprovalView): ApprovalView {
  if (view.kind === "approved" || view.kind === "declined") {
    return { ...view, alreadyDecided: true };
  }
  return view;
}

/**
 * One-tap approve or decline. Decided quotes stay decided. Expired quotes
 * are not approved. A draft decision also stamps sent_at when it is null.
 * The snapshot row is never updated.
 */
function seenMatchesIssuedSnapshot(payload: unknown, seen: string): boolean {
  const issued = parseSnapshotPayload(payload);
  if (!issued) return false;
  return seen === approvalSeenMoney(issued);
}

export async function decideApproval(
  queryFn: SnapshotQueryFn,
  token: string,
  action: ApprovalAction,
  now: Date,
  seen?: string,
): Promise<ApprovalView> {
  if (!isApprovalTokenShape(token)) {
    return { kind: "not_found" };
  }
  const tokenHash = hashApprovalToken(token);
  const row = await loadApprovalRow(queryFn, tokenHash, true);
  if (!row) {
    return { kind: "not_found" };
  }
  const current = await resolveApprovalView(queryFn, row, now, token);
  if (current.kind !== "open") {
    return flagAlreadyDecided(current);
  }
  if (seen !== undefined && !seenMatchesIssuedSnapshot(row.payload, seen)) {
    return { kind: "updated" };
  }
  const sql = action === "approve" ? MARK_QUOTE_APPROVED_SQL : MARK_QUOTE_DECLINED_SQL;
  const updated = await queryFn(sql, [row.quote_id, now]);
  if (updated.rows.length === 0) {
    const again = await loadApprovalRow(queryFn, tokenHash, false);
    if (!again) {
      return { kind: "not_found" };
    }
    return flagAlreadyDecided(await resolveApprovalView(queryFn, again, now, token));
  }
  const decidedAt = asDate(
    (updated.rows[0] as { approved_at?: Date | string | null; declined_at?: Date | string | null })[
      action === "approve" ? "approved_at" : "declined_at"
    ] ?? null,
  );
  if (action === "approve") {
    return {
      kind: "approved",
      page: current.page,
      decidedAt: decidedAt ? formatDecisionTimestamp(decidedAt) : null,
    };
  }
  return {
    kind: "declined",
    page: current.page,
    decidedAt: decidedAt ? formatDecisionTimestamp(decidedAt) : null,
  };
}

export async function approvalHttpResult(args: {
  token: string;
  action?: ApprovalAction;
  seen?: string;
  queryFn: SnapshotQueryFn;
  now: Date;
}): Promise<ApprovalHttpResult> {
  const view = args.action
    ? await decideApproval(args.queryFn, args.token, args.action, args.now, args.seen)
    : await viewApproval(args.queryFn, args.token, args.now);
  const rendered = renderApprovalView(view);
  if (
    args.action &&
    (view.kind === "updated" ||
      ((view.kind === "approved" || view.kind === "declined") && view.alreadyDecided))
  ) {
    return { status: 409, html: rendered.html };
  }
  return rendered;
}
