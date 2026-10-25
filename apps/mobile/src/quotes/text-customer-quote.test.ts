import { Alert } from 'react-native';
import type { Quote } from '../db/models/quote';
import { COPY_APPROVAL_LINK_ALREADY, COPY_APPROVAL_LINK_NEED_SYNC } from './copy-approval-link';
import type { CustomerQuoteSource } from './customer-payload';
import {
  shareSentSnapshotFromSource,
  type MarkQuoteSentAfterShareResult,
} from './mark-quote-sent';
import { SEND_QUOTE_OFFLINE } from './send-customer-quote';
import {
  SHARE_QUOTE_CONFIRM_SENT_NO,
  SHARE_QUOTE_CONFIRM_SENT_TITLE,
  SHARE_QUOTE_CONFIRM_SENT_YES,
} from './share-customer-quote';
import {
  TEXT_QUOTE_ALERT_CANNOT,
  TEXT_QUOTE_BODY_PREFIX,
  TEXT_QUOTE_CANNOT_OPEN,
  TEXT_QUOTE_CONFIRM_BODY,
  TEXT_QUOTE_EMPTY,
  buildSmsQuoteUrl,
  textCustomerQuote,
  type TextCustomerQuoteDeps,
} from './text-customer-quote';

jest.mock('../db', () => ({
  database: {
    write: jest.fn(async (fn: () => Promise<unknown>) => fn()),
  },
}));

jest.mock('../sync/sync-queue', () => ({
  enqueue: jest.fn(async () => undefined),
}));

const APPROVAL_URL = 'https://quotes.example/q/abc';

describe('buildSmsQuoteUrl', () => {
  it('uses the fixed body prefix', () => {
    expect(TEXT_QUOTE_BODY_PREFIX).toBe('Your quote is ready:');
  });

  it('keeps digits and one leading plus, and encodes the body once on Android', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: '+972 50-123-4567',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:+972501234567?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('uses an ampersand body delimiter on iOS', () => {
    expect(buildSmsQuoteUrl({
      platform: 'ios',
      phone: '+972 50-123-4567',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:+972501234567&body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('builds an empty Android recipient when the phone is missing', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: null,
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('builds an empty iOS recipient when the phone is blank', () => {
    expect(buildSmsQuoteUrl({
      platform: 'ios',
      phone: '   ',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:&body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('treats a phone of only dashes as an empty recipient', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: '---',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('drops parentheses and keeps the digits', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: '(555) 123-4567',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:5551234567?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('treats a phone with no digits as an empty recipient', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: 'abc',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
    expect(buildSmsQuoteUrl({
      platform: 'ios',
      phone: '+abc',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:&body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
  });

  it('encodes ampersand, question mark, hash, newline, and Hebrew in the body', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: null,
      approvalUrl: 'https://quotes.example/q/a&b?c#d\nשלום',
    })).toBe(
      'sms:?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fa%26b%3Fc%23d%0A%D7%A9%D7%9C%D7%95%D7%9D',
    );
  });

  it('throws when the approval URL is blank', () => {
    expect(() => buildSmsQuoteUrl({
      platform: 'android',
      phone: '+15555550100',
      approvalUrl: '   ',
    })).toThrow('Blank approval URL');
    expect(() => buildSmsQuoteUrl({
      platform: 'ios',
      phone: null,
      approvalUrl: '',
    })).toThrow('Blank approval URL');
  });
});

const ISSUED = 'https://quotes.example/q/abc';
const NOW = new Date('2026-10-25T15:00:00.000Z');

function sourceWith(phone: string | null): CustomerQuoteSource {
  return {
    customerPhone: phone,
    totalCents: 25000,
    lineItems: [
      {
        name: 'Replace outlet',
        quantity: 1,
        unitPriceCents: 25000,
        unit: 'each',
      },
    ],
  };
}

function makeQuote(status = 'draft_local'): Quote {
  return { id: 'local-q1', status } as Quote;
}

function baseDeps(overrides: Partial<TextCustomerQuoteDeps> = {}): TextCustomerQuoteDeps {
  return {
    platform: 'android',
    canOpenURL: jest.fn(async () => true),
    openURL: jest.fn(async () => undefined),
    confirmSent: jest.fn(async () => true),
    markSent: jest.fn(async (): Promise<MarkQuoteSentAfterShareResult> => 'sent'),
    now: NOW,
    issueLink: jest.fn(async () => ({ ok: true as const, url: ISSUED })),
    ...overrides,
  };
}

describe('textCustomerQuote', () => {
  const phone = '+15555550100';

  it('does not mint when there is no customer-facing line', async () => {
    const issueLink = jest.fn();
    const result = await textCustomerQuote({
      source: {
        customerPhone: phone,
        totalCents: 100,
        lineItems: [
          { name: 'Upgrade panel', quantity: 1, unitPriceCents: 100, optionRole: 'alt' },
        ],
      },
      quote: makeQuote(),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({ issueLink }),
    });

    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: TEXT_QUOTE_EMPTY,
    });
    expect(issueLink).not.toHaveBeenCalled();
  });

  it('does not open Messages or mark sent when sms cannot be opened', async () => {
    const openURL = jest.fn(async () => undefined);
    const markSent = jest.fn(async () => 'sent' as const);
    const canOpenURL = jest.fn(async () => false);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({ canOpenURL, openURL, markSent }),
    });

    expect(canOpenURL).toHaveBeenCalledWith('sms:');
    expect(openURL).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: TEXT_QUOTE_CANNOT_OPEN,
    });
  });

  it('does not open Messages or mark sent when the sms probe throws', async () => {
    const openURL = jest.fn(async () => undefined);
    const markSent = jest.fn(async () => 'sent' as const);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({
        canOpenURL: async () => {
          throw new Error('probe failed');
        },
        openURL,
        markSent,
      }),
    });

    expect(openURL).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: TEXT_QUOTE_CANNOT_OPEN,
    });
  });

  it('does not mark sent when Messages rejects the url', async () => {
    const markSent = jest.fn(async () => 'sent' as const);
    const confirmSent = jest.fn(async () => true);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({
        openURL: async () => {
          throw new Error('rejected');
        },
        markSent,
        confirmSent,
      }),
    });

    expect(confirmSent).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: TEXT_QUOTE_CANNOT_OPEN,
    });
  });

  it('skips the mark when the contractor chooses Not yet', async () => {
    const markSent = jest.fn(async () => 'sent' as const);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({ confirmSent: async () => false, markSent }),
    });

    expect(result).toEqual({ ok: true, marked: 'skipped' });
    expect(markSent).not.toHaveBeenCalled();
  });

  it('marks sent with the share snapshot when the contractor confirms', async () => {
    const source = sourceWith('(555) 123-4567');
    const quote = makeQuote('draft_local');
    const markSent = jest.fn(async (): Promise<MarkQuoteSentAfterShareResult> => 'sent');
    const openURL = jest.fn(async () => undefined);
    const result = await textCustomerQuote({
      source,
      quote,
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({ markSent, openURL, now: NOW, confirmSent: async () => true }),
    });

    expect(openURL).toHaveBeenCalledWith(
      'sms:5551234567?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
    );
    expect(markSent).toHaveBeenCalledWith(quote, NOW, shareSentSnapshotFromSource(source));
    expect(result).toEqual({ ok: true, marked: 'sent' });
  });

  it('opens Messages for an already sent quote and does not ask again', async () => {
    const openURL = jest.fn(async () => undefined);
    const confirmSent = jest.fn(async () => true);
    const markSent = jest.fn(async () => 'sent' as const);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote('sent'),
      online: true,
      storedUrl: ISSUED,
      syncDraft: async () => 'srv-1',
      rememberUrl: async () => undefined,
      deps: baseDeps({ openURL, confirmSent, markSent }),
    });

    expect(openURL).toHaveBeenCalledTimes(1);
    expect(confirmSent).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, marked: 'noop' });
  });

  it('opens Messages without a quote row and does not confirm', async () => {
    const confirmSent = jest.fn(async () => true);
    const markSent = jest.fn(async () => 'sent' as const);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: null,
      online: true,
      storedUrl: ISSUED,
      syncDraft: null,
      rememberUrl: async () => undefined,
      deps: baseDeps({ confirmSent, markSent }),
    });

    expect(result).toEqual({ ok: true, marked: 'noop' });
    expect(confirmSent).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
  });

  it('stays closed offline when no approval url is stored', async () => {
    const syncDraft = jest.fn(async () => 'srv-1');
    const openURL = jest.fn(async () => undefined);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: false,
      storedUrl: null,
      syncDraft,
      rememberUrl: async () => undefined,
      deps: {
        platform: 'android',
        canOpenURL: async () => true,
        openURL,
        confirmSent: async () => true,
        markSent: async () => 'sent',
        now: NOW,
      },
    });

    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: SEND_QUOTE_OFFLINE,
    });
    expect(openURL).not.toHaveBeenCalled();
    expect(syncDraft).not.toHaveBeenCalled();
  });

  it('reuses a stored url offline without syncing the draft', async () => {
    const syncDraft = jest.fn(async () => 'srv-1');
    const openURL = jest.fn(async () => undefined);
    const stored = 'https://quotes.example/q/stored';
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: false,
      storedUrl: stored,
      syncDraft,
      rememberUrl: async () => undefined,
      deps: {
        platform: 'android',
        canOpenURL: async () => true,
        openURL,
        confirmSent: async () => false,
        markSent: async () => 'sent',
        now: NOW,
      },
    });

    expect(syncDraft).not.toHaveBeenCalled();
    expect(openURL).toHaveBeenCalledWith(
      'sms:+15555550100?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fstored',
    );
    expect(result).toEqual({ ok: true, marked: 'skipped' });
  });

  it('stays closed offline when this screen cannot create a server quote', async () => {
    const issueLink = jest.fn();
    const openURL = jest.fn(async () => undefined);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: false,
      storedUrl: null,
      syncDraft: null,
      rememberUrl: async () => undefined,
      deps: baseDeps({ issueLink, openURL }),
    });

    expect(issueLink).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: SEND_QUOTE_OFFLINE,
    });
  });

  it('asks for a sync when this screen cannot create a server quote', async () => {
    const issueLink = jest.fn();
    const openURL = jest.fn(async () => undefined);
    const result = await textCustomerQuote({
      source: sourceWith(null),
      quote: makeQuote(),
      online: true,
      storedUrl: '   ',
      syncDraft: null,
      rememberUrl: async () => undefined,
      deps: baseDeps({ issueLink, openURL }),
    });

    expect(issueLink).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: COPY_APPROVAL_LINK_NEED_SYNC,
    });
  });

  it('opens a stored url without minting when this screen cannot sync', async () => {
    const issueLink = jest.fn();
    const openURL = jest.fn(async () => undefined);
    const stored = 'https://quotes.example/q/kept';
    await textCustomerQuote({
      source: sourceWith(null),
      quote: makeQuote('sent'),
      online: true,
      storedUrl: stored,
      syncDraft: null,
      rememberUrl: async () => undefined,
      deps: baseDeps({ issueLink, openURL, confirmSent: async () => true }),
    });

    expect(issueLink).not.toHaveBeenCalled();
    expect(openURL).toHaveBeenCalledWith(
      'sms:?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fkept',
    );
  });

  it('keeps Messages closed when the link was already issued', async () => {
    const openURL = jest.fn(async () => undefined);
    const rememberUrl = jest.fn(async () => undefined);
    const result = await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote(),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl,
      deps: baseDeps({
        openURL,
        issueLink: async () => ({
          ok: false as const,
          reason: 'already_issued' as const,
          message: COPY_APPROVAL_LINK_ALREADY,
        }),
      }),
    });

    expect(rememberUrl).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      title: TEXT_QUOTE_ALERT_CANNOT,
      message: COPY_APPROVAL_LINK_ALREADY,
    });
  });

  it('remembers the issued url before Messages opens', async () => {
    const events: string[] = [];
    await textCustomerQuote({
      source: sourceWith(phone),
      quote: makeQuote('sent'),
      online: true,
      storedUrl: null,
      syncDraft: async () => 'srv-1',
      rememberUrl: async (url) => {
        events.push(`remember:${url}`);
      },
      deps: baseDeps({
        issueLink: async () => ({ ok: true as const, url: ISSUED }),
        openURL: async () => {
          events.push('open');
        },
        confirmSent: async () => true,
      }),
    });

    expect(events).toEqual([`remember:${ISSUED}`, 'open']);
  });

  it('asks with the text confirm body before marking sent', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((
      _title,
      _message,
      buttons,
    ) => {
      const actions = (buttons ?? []) as { text?: string; onPress?: () => void }[];
      actions.find((button) => button.text === SHARE_QUOTE_CONFIRM_SENT_YES)?.onPress?.();
    });
    const quote = makeQuote();
    const source = sourceWith(phone);
    const markSent = jest.fn(async (): Promise<MarkQuoteSentAfterShareResult> => 'sent');
    const { confirmSent, ...deps } = baseDeps({ markSent, now: NOW });
    try {
      const result = await textCustomerQuote({
        source,
        quote,
        online: true,
        storedUrl: null,
        syncDraft: async () => 'srv-1',
        rememberUrl: async () => undefined,
        deps,
      });
      expect(alert).toHaveBeenCalledWith(
        SHARE_QUOTE_CONFIRM_SENT_TITLE,
        TEXT_QUOTE_CONFIRM_BODY,
        expect.arrayContaining([
          expect.objectContaining({ text: SHARE_QUOTE_CONFIRM_SENT_NO }),
          expect.objectContaining({ text: SHARE_QUOTE_CONFIRM_SENT_YES }),
        ]),
        expect.objectContaining({ cancelable: true }),
      );
      expect(confirmSent).not.toHaveBeenCalled();
      expect(markSent).toHaveBeenCalledWith(quote, NOW, shareSentSnapshotFromSource(source));
      expect(result).toEqual({ ok: true, marked: 'sent' });
    } finally {
      alert.mockRestore();
    }
  });
});
