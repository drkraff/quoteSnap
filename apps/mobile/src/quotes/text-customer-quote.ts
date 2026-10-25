import { Linking, Platform } from 'react-native';
import type { Quote } from '../db/models/quote';
import { COPY_APPROVAL_LINK_NEED_SYNC } from './copy-approval-link';
import type { CustomerQuoteSource } from './customer-payload';
import {
  markQuoteSentAfterShare,
  shareSentSnapshotFromSource,
  shouldMarkQuoteSentAfterShare,
  type MarkQuoteSentAfterShareResult,
  type ShareSentSnapshot,
} from './mark-quote-sent';
import {
  SEND_QUOTE_OFFLINE,
  issueApprovalLink,
  storedApprovalUrl,
} from './send-customer-quote';
import { defaultConfirmShareSent } from './share-and-mark-sent';
import { hasCustomerFacingLines } from './share-customer-quote';

export const TEXT_QUOTE_LABEL = 'Text quote';
export const TEXT_QUOTE_A11Y = 'Text quote to customer';
export const TEXT_QUOTE_BUSY = 'Texting…';
export const TEXT_QUOTE_EMPTY = 'Add at least one item before texting';
export const TEXT_QUOTE_ALERT_CANNOT = 'Cannot text';
export const TEXT_QUOTE_CANNOT_OPEN =
  'Messages could not be opened. The quote was not marked sent.';
export const TEXT_QUOTE_CONFIRM_BODY =
  'If you sent the text, we freeze these prices so they cannot change. If you left Messages without sending, pick Not yet.';
export const TEXT_QUOTE_BODY_PREFIX = 'Your quote is ready:';

export type SmsQuotePlatform = 'android' | 'ios';

export type SmsQuoteUrlInput = {
  platform: SmsQuotePlatform;
  phone: string | null;
  approvalUrl: string;
};

/** Digits only. A plus counts only when it leads, and only once. No digits means no recipient. */
function smsRecipient(phone: string | null): string {
  if (phone == null) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits === '') return '';
  return /^\s*\+/.test(phone) ? `+${digits}` : digits;
}

export function buildSmsQuoteUrl(input: SmsQuoteUrlInput): string {
  const approvalUrl = input.approvalUrl.trim();
  if (approvalUrl === '') {
    throw new Error('Blank approval URL');
  }
  const recipient = smsRecipient(input.phone);
  const body = encodeURIComponent(`${TEXT_QUOTE_BODY_PREFIX} ${approvalUrl}`);
  // iOS Messages expects `&body=` even when the sms URL has no `?`.
  const delimiter = input.platform === 'android' ? '?' : '&';
  return `sms:${recipient}${delimiter}body=${body}`;
}

export type TextCustomerQuoteInput = {
  source: CustomerQuoteSource;
  quote: Quote | null;
  online: boolean;
  storedUrl: string | null;
  syncDraft: (() => Promise<string>) | null;
  rememberUrl: (url: string) => Promise<void>;
  deps?: Partial<TextCustomerQuoteDeps>;
};

export type TextCustomerQuoteDeps = {
  platform: SmsQuotePlatform;
  canOpenURL: (url: string) => Promise<boolean>;
  openURL: (url: string) => Promise<void>;
  confirmSent: () => Promise<boolean>;
  markSent: (
    quote: Quote,
    now: Date,
    snapshot: ShareSentSnapshot,
  ) => Promise<MarkQuoteSentAfterShareResult>;
  now: Date;
  issueLink: typeof issueApprovalLink;
};

export type TextCustomerQuoteResult =
  | { ok: true; marked: 'sent' | 'noop' | 'skipped' }
  | { ok: false; title: string; message: string };

function cannotText(message: string): TextCustomerQuoteResult {
  return { ok: false, title: TEXT_QUOTE_ALERT_CANNOT, message };
}

function textDeps(partial: Partial<TextCustomerQuoteDeps> | undefined): TextCustomerQuoteDeps {
  return {
    platform: partial?.platform ?? (Platform.OS === 'android' ? 'android' : 'ios'),
    canOpenURL: partial?.canOpenURL ?? ((url) => Linking.canOpenURL(url)),
    openURL: partial?.openURL ?? ((url) => Linking.openURL(url)),
    confirmSent: partial?.confirmSent ?? (
      () => defaultConfirmShareSent({ body: TEXT_QUOTE_CONFIRM_BODY })
    ),
    markSent: partial?.markSent ?? (
      (quote, now, snapshot) => markQuoteSentAfterShare(quote, now, snapshot)
    ),
    now: partial?.now ?? new Date(),
    issueLink: partial?.issueLink ?? issueApprovalLink,
  };
}

async function resolveApprovalUrl(
  input: TextCustomerQuoteInput,
  deps: TextCustomerQuoteDeps,
): Promise<{ ok: true; url: string } | { ok: false; failure: TextCustomerQuoteResult }> {
  const stored = storedApprovalUrl(input.storedUrl);
  if (input.syncDraft == null) {
    if (stored) return { ok: true, url: stored };
    return {
      ok: false,
      failure: cannotText(input.online ? COPY_APPROVAL_LINK_NEED_SYNC : SEND_QUOTE_OFFLINE),
    };
  }
  const issued = await deps.issueLink({
    storedUrl: input.storedUrl,
    online: input.online,
    phone: input.source.customerPhone,
    syncDraft: input.syncDraft,
  });
  if (!issued.ok) return { ok: false, failure: cannotText(issued.message) };
  return { ok: true, url: issued.url };
}

export async function textCustomerQuote(
  input: TextCustomerQuoteInput,
): Promise<TextCustomerQuoteResult> {
  if (!hasCustomerFacingLines(input.source.lineItems)) {
    return cannotText(TEXT_QUOTE_EMPTY);
  }

  const deps = textDeps(input.deps);
  const resolved = await resolveApprovalUrl(input, deps);
  if (!resolved.ok) return resolved.failure;

  await input.rememberUrl(resolved.url);
  const smsUrl = buildSmsQuoteUrl({
    platform: deps.platform,
    phone: input.source.customerPhone,
    approvalUrl: resolved.url,
  });

  try {
    const canOpen = await deps.canOpenURL('sms:');
    if (!canOpen) return cannotText(TEXT_QUOTE_CANNOT_OPEN);
  } catch {
    return cannotText(TEXT_QUOTE_CANNOT_OPEN);
  }

  try {
    await deps.openURL(smsUrl);
  } catch {
    return cannotText(TEXT_QUOTE_CANNOT_OPEN);
  }

  const quote = input.quote;
  if (quote == null || !shouldMarkQuoteSentAfterShare(quote.status)) {
    return { ok: true, marked: 'noop' };
  }

  const confirmed = await deps.confirmSent();
  if (!confirmed) return { ok: true, marked: 'skipped' };

  const marked = await deps.markSent(
    quote,
    deps.now,
    shareSentSnapshotFromSource(input.source),
  );
  return { ok: true, marked };
}
