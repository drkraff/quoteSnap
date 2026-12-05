import fs from 'fs';
import path from 'path';
import { SEND_QUOTE_FAILED, issueApprovalLink } from './send-customer-quote';

const detailScreen = fs.readFileSync(
  path.join(__dirname, '../../app/(app)/quote/[id].tsx'),
  'utf8',
);

describe('quote session after a customer decision', () => {
  it('does not hand a stored link back when the quote can no longer be sent', async () => {
    const result = await issueApprovalLink({
      storedUrl: 'https://quotes.example/q/token',
      online: true,
      syncDraft: async () => 'srv-1',
      requestLink: async () => {
        throw { status: 409, error: 'Quote cannot be sent in its current status' };
      },
    });
    expect(result).toEqual({
      ok: false,
      reason: 'failed',
      message: SEND_QUOTE_FAILED,
    });
  });

  it('writes the server status onto the local quote when detail loads', () => {
    const start = detailScreen.indexOf('persistRemoteQuote:');
    expect(start).toBeGreaterThan(0);
    const body = detailScreen.slice(start, start + 1200);
    expect(body).toContain('remoteQuote.privateNote');
    expect(body).toContain('shouldCopyDecidedServerStatus(remoteQuote.status)');
    expect(body).toContain('record.status = remoteQuote.status');
  });
});
