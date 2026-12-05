/**
 * Primary Send: mint the approval link, share a PDF that includes
 * "Accept this quote", then mark sent. A customer phone is optional
 * because this path does not send SMS.
 */

import { isConflictError } from '../api/client';
import { sendQuoteForApproval, type ApprovalSendBody } from '../api/quotes';
import { REVIEW_BEFORE_SENDING } from '../sync/draft-conflict';
import {
  approvalPhoneOk,
  COPY_APPROVAL_LINK_ALREADY,
} from './copy-approval-link';
import {
  toContractorLineItemSync,
  type CustomerQuoteSource,
} from './customer-payload';

export const SEND_QUOTE_LABEL = 'Send';
export const SEND_QUOTE_A11Y = 'Send quote to customer';
export const SEND_QUOTE_BUSY = 'Sending…';
export const SEND_QUOTE_EMPTY = 'Add at least one item before sending';
export const SEND_QUOTE_OFFLINE = 'Connect to the internet to send this quote.';
export const SEND_QUOTE_FAILED = 'Could not create the approval link. Try again.';
export const SEND_QUOTE_ALERT = 'Cannot send';
export const QUOTE_NOT_SENDABLE_ERROR = 'Quote cannot be sent in its current status';

export function approvalConflictKeepsStoredLink(error: unknown): boolean {
  return isConflictError(error) && error.error !== QUOTE_NOT_SENDABLE_ERROR;
}

export type ApprovalPushBody = {
  totalCents: number;
  lineItems: ReturnType<typeof toContractorLineItemSync>[];
  privateNote: string | null;
  clientSentence: string | null;
  customerName: string | null;
  exclusions: string | null;
  rooms: { id: string; name: string; privateNote?: string | null }[];
  customerPhone?: string;
};

/** Contractor PUT before the snapshot. Never sets status and never invents a phone. */
export function buildApprovalPushBody(source: CustomerQuoteSource): ApprovalPushBody {
  const body: ApprovalPushBody = {
    totalCents: source.totalCents,
    lineItems: source.lineItems.map((item) => toContractorLineItemSync(item)),
    privateNote: source.privateNote ?? null,
    clientSentence: source.clientSentence ?? null,
    customerName: source.customerName ?? null,
    exclusions: source.exclusions ?? null,
    rooms: source.rooms ?? [],
  };
  if (approvalPhoneOk(source.customerPhone)) {
    body.customerPhone = source.customerPhone!.trim();
  }
  return body;
}

/** Mobile always asks for the link only. Mark-sent happens after the share sheet. */
export function approvalSendBody(phone: string | null | undefined): ApprovalSendBody {
  const body: ApprovalSendBody = { linkOnly: true };
  if (approvalPhoneOk(phone)) {
    body.customerPhone = phone!.trim();
  }
  return body;
}

export type SendQuoteGate =
  | { ok: true }
  | { ok: false; message: string };

export function sendQuoteGate(input: {
  customerFacingLines: boolean;
  needsReview: boolean;
}): SendQuoteGate {
  if (!input.customerFacingLines) {
    return { ok: false, message: SEND_QUOTE_EMPTY };
  }
  if (input.needsReview) {
    return { ok: false, message: REVIEW_BEFORE_SENDING };
  }
  return { ok: true };
}

export function storedApprovalUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

export async function syncDraftForApproval(deps: {
  flush: () => Promise<void>;
  readServerId: () => Promise<string | null>;
  create: () => Promise<string>;
  push: (serverId: string) => Promise<void>;
  /** Frozen quotes cannot accept a line PUT. The snapshot then uses server lines. */
  ignorePushError?: (error: unknown) => boolean;
}): Promise<string> {
  await deps.flush();
  const existing = (await deps.readServerId())?.trim() ?? '';
  const serverId = existing !== '' ? existing : (await deps.create()).trim();
  if (serverId === '') {
    throw new Error('missing server id');
  }
  try {
    await deps.push(serverId);
  } catch (error) {
    if (!deps.ignorePushError?.(error)) throw error;
  }
  return serverId;
}

export type IssuedApprovalLink =
  | { ok: true; url: string }
  | { ok: false; reason: 'offline' | 'already_issued' | 'failed'; message: string };

/**
 * Sync the draft and POST /quotes/:id/send so a changed draft refreshes the
 * snapshot. The same stored link is kept. Offline, a stored link is reused
 * and the server is not called. Does not mark the quote sent.
 */
export async function issueApprovalLink(input: {
  storedUrl?: string | null;
  online: boolean;
  phone?: string | null;
  syncDraft: () => Promise<string>;
  requestLink?: (serverId: string, body: ApprovalSendBody) => Promise<{ approvalUrl?: string }>;
  isAlreadyIssued?: (error: unknown) => boolean;
}): Promise<IssuedApprovalLink> {
  const stored = storedApprovalUrl(input.storedUrl);
  if (!input.online) {
    if (stored) return { ok: true, url: stored };
    return { ok: false, reason: 'offline', message: SEND_QUOTE_OFFLINE };
  }
  try {
    const serverId = await input.syncDraft();
    const request = input.requestLink ?? sendQuoteForApproval;
    const sent = await request(serverId, approvalSendBody(input.phone));
    const url = storedApprovalUrl(sent.approvalUrl) ?? stored;
    if (!url) return { ok: false, reason: 'failed', message: SEND_QUOTE_FAILED };
    return { ok: true, url };
  } catch (error) {
    const already = input.isAlreadyIssued ?? approvalConflictKeepsStoredLink;
    if (already(error) && stored) return { ok: true, url: stored };
    if (already(error)) {
      return { ok: false, reason: 'already_issued', message: COPY_APPROVAL_LINK_ALREADY };
    }
    return { ok: false, reason: 'failed', message: SEND_QUOTE_FAILED };
  }
}

export function sendFailureAlert(message: string): { title: string; message: string } {
  return { title: SEND_QUOTE_ALERT, message };
}
