export const TEXT_QUOTE_BODY_PREFIX = 'Your quote is ready:';

export type SmsQuotePlatform = 'android' | 'ios';

export type SmsQuoteUrlInput = {
  platform: SmsQuotePlatform;
  phone: string | null;
  approvalUrl: string;
};

export function buildSmsQuoteUrl(input: SmsQuoteUrlInput): string {
  const approvalUrl = input.approvalUrl.trim();
  if (approvalUrl === '') {
    throw new Error('Blank approval URL');
  }
  const recipient = input.phone == null ? '' : input.phone.replace(/[\s-]/g, '');
  const body = encodeURIComponent(`${TEXT_QUOTE_BODY_PREFIX} ${approvalUrl}`);
  // iOS Messages expects `&body=` even when the sms URL has no `?`.
  const delimiter = input.platform === 'android' ? '?' : '&';
  return `sms:${recipient}${delimiter}body=${body}`;
}
