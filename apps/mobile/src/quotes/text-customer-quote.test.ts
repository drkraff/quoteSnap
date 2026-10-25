import { TEXT_QUOTE_BODY_PREFIX, buildSmsQuoteUrl } from './text-customer-quote';

const APPROVAL_URL = 'https://quotes.example/q/abc';

describe('buildSmsQuoteUrl', () => {
  it('uses the fixed body prefix', () => {
    expect(TEXT_QUOTE_BODY_PREFIX).toBe('Your quote is ready:');
  });

  it('strips spaces and dashes, keeps a leading plus, and encodes the body once on Android', () => {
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

  it('keeps parentheses in the recipient', () => {
    expect(buildSmsQuoteUrl({
      platform: 'android',
      phone: '(555) 123-4567',
      approvalUrl: APPROVAL_URL,
    })).toBe(
      'sms:(555)1234567?body=Your%20quote%20is%20ready%3A%20https%3A%2F%2Fquotes.example%2Fq%2Fabc',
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
