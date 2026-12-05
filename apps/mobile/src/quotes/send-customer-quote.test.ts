import { isConflictError } from '../api/client';
import { COPY_APPROVAL_LINK_ALREADY } from './copy-approval-link';
import {
  REVIEW_BEFORE_SENDING,
} from '../sync/draft-conflict';
import {
  SEND_QUOTE_ALERT,
  SEND_QUOTE_EMPTY,
  SEND_QUOTE_FAILED,
  SEND_QUOTE_OFFLINE,
  approvalSendBody,
  buildApprovalPushBody,
  approvalConflictKeepsStoredLink,
  issueApprovalLink,
  QUOTE_NOT_SENDABLE_ERROR,
  sendFailureAlert,
  sendQuoteGate,
  syncDraftForApproval,
} from './send-customer-quote';

const source = {
  customerPhone: null as string | null,
  customerName: 'Jordan',
  totalCents: 25000,
  clientSentence: 'Appliances not included.',
  exclusions: null,
  privateNote: 'do not tell the client',
  rooms: [{ id: 'room-1', name: 'Kitchen' }],
  lineItems: [
    {
      name: 'Faucet',
      quantity: 1,
      unitPriceCents: 25000,
      unit: 'each',
      privateNote: 'neighbor pipe',
    },
  ],
};

describe('sendQuoteGate', () => {
  it('requires a customer-facing line and a clear review', () => {
    expect(sendQuoteGate({ customerFacingLines: false, needsReview: false })).toEqual({
      ok: false,
      message: SEND_QUOTE_EMPTY,
    });
    expect(sendQuoteGate({ customerFacingLines: true, needsReview: true })).toEqual({
      ok: false,
      message: REVIEW_BEFORE_SENDING,
    });
    expect(sendQuoteGate({ customerFacingLines: true, needsReview: false })).toEqual({ ok: true });
  });
});

describe('approval send body', () => {
  it('asks for the link only and omits a missing or invalid phone', () => {
    expect(approvalSendBody(null)).toEqual({ linkOnly: true });
    expect(approvalSendBody('  ')).toEqual({ linkOnly: true });
    expect(approvalSendBody('12')).toEqual({ linkOnly: true });
    expect(approvalSendBody(' 5551234567 ')).toEqual({
      linkOnly: true,
      customerPhone: '5551234567',
    });
  });

  it('pushes stored lines without status and without inventing a phone', () => {
    const body = buildApprovalPushBody(source);
    expect(body.totalCents).toBe(25000);
    expect(body.lineItems[0]?.name).toBe('Faucet');
    expect(body.lineItems[0]?.unitPriceCents).toBe(25000);
    expect(body.privateNote).toBe('do not tell the client');
    expect(body).not.toHaveProperty('status');
    expect(body).not.toHaveProperty('customerPhone');
    expect(JSON.stringify(body)).not.toContain('photos');

    const withPhone = buildApprovalPushBody({ ...source, customerPhone: '+15555550100' });
    expect(withPhone.customerPhone).toBe('+15555550100');
  });
});

describe('syncDraftForApproval', () => {
  it('creates the server quote when flush did not stamp an id, then pushes lines', async () => {
    const order: string[] = [];
    const serverId = await syncDraftForApproval({
      flush: async () => {
        order.push('flush');
      },
      readServerId: async () => {
        order.push('read');
        return null;
      },
      create: async () => {
        order.push('create');
        return 'srv-1';
      },
      push: async (id) => {
        order.push(`push:${id}`);
      },
    });
    expect(serverId).toBe('srv-1');
    expect(order).toEqual(['flush', 'read', 'create', 'push:srv-1']);
  });

  it('skips create when the quote already has a server id', async () => {
    const create = jest.fn(async () => 'nope');
    const serverId = await syncDraftForApproval({
      flush: async () => undefined,
      readServerId: async () => ' srv-9 ',
      create,
      push: async () => undefined,
    });
    expect(serverId).toBe('srv-9');
    expect(create).not.toHaveBeenCalled();
  });

  it('continues when a frozen quote rejects the line push', async () => {
    const serverId = await syncDraftForApproval({
      flush: async () => undefined,
      readServerId: async () => 'srv-1',
      create: async () => 'nope',
      push: async () => {
        throw new Error('frozen');
      },
      ignorePushError: () => true,
    });
    expect(serverId).toBe('srv-1');
  });
});

describe('issueApprovalLink', () => {
  it('reuses a stored link offline without calling the server', async () => {
    const syncDraft = jest.fn(async () => 'srv-1');
    const requestLink = jest.fn(async () => ({ approvalUrl: 'https://vela.example/q/new' }));
    const issued = await issueApprovalLink({
      storedUrl: ' https://vela.example/q/stored ',
      online: false,
      phone: null,
      syncDraft,
      requestLink,
    });
    expect(issued).toEqual({ ok: true, url: 'https://vela.example/q/stored' });
    expect(syncDraft).not.toHaveBeenCalled();
    expect(requestLink).not.toHaveBeenCalled();
  });

  it('stays offline when there is no link yet', async () => {
    const issued = await issueApprovalLink({
      storedUrl: null,
      online: false,
      syncDraft: async () => 'srv-1',
    });
    expect(issued).toEqual({ ok: false, reason: 'offline', message: SEND_QUOTE_OFFLINE });
    expect(sendFailureAlert(SEND_QUOTE_OFFLINE).title).toBe(SEND_QUOTE_ALERT);
  });

  it('syncs, requests a link-only send, and does not require a phone', async () => {
    const requestLink = jest.fn(async () => ({ approvalUrl: 'https://vela.example/q/new' }));
    const issued = await issueApprovalLink({
      storedUrl: null,
      online: true,
      phone: null,
      syncDraft: async () => 'srv-1',
      requestLink,
    });
    expect(issued).toEqual({ ok: true, url: 'https://vela.example/q/new' });
    expect(requestLink).toHaveBeenCalledWith('srv-1', { linkOnly: true });
  });

  it('passes a real phone and reports a snapshot that already exists', async () => {
    const requestLink = jest.fn(async () => {
      throw { status: 409, error: 'Quote snapshot already exists' };
    });
    const issued = await issueApprovalLink({
      online: true,
      phone: '+15555550100',
      syncDraft: async () => 'srv-1',
      requestLink,
      isAlreadyIssued: (error) => isConflictError(error),
    });
    expect(requestLink).toHaveBeenCalledWith('srv-1', {
      linkOnly: true,
      customerPhone: '+15555550100',
    });
    expect(issued).toEqual({
      ok: false,
      reason: 'already_issued',
      message: COPY_APPROVAL_LINK_ALREADY,
    });
  });

  it('syncs an online send that already has a link so the snapshot can refresh', async () => {
    const requestLink = jest.fn(async () => ({}));
    const syncDraft = jest.fn(async () => 'srv-1');
    const issued = await issueApprovalLink({
      storedUrl: 'https://vela.example/q/stored',
      online: true,
      phone: null,
      syncDraft,
      requestLink,
    });
    expect(syncDraft).toHaveBeenCalledTimes(1);
    expect(requestLink).toHaveBeenCalledWith('srv-1', { linkOnly: true });
    expect(issued).toEqual({ ok: true, url: 'https://vela.example/q/stored' });
  });

  it('keeps the stored link when the snapshot is already current', async () => {
    const issued = await issueApprovalLink({
      storedUrl: 'https://vela.example/q/stored',
      online: true,
      syncDraft: async () => 'srv-1',
      requestLink: async () => {
        throw { status: 409, error: 'Quote snapshot already exists' };
      },
      isAlreadyIssued: (error) => isConflictError(error),
    });
    expect(issued).toEqual({ ok: true, url: 'https://vela.example/q/stored' });
  });

  it('does not invent a link when the server omits the URL', async () => {
    const issued = await issueApprovalLink({
      online: true,
      syncDraft: async () => 'srv-1',
      requestLink: async () => ({}),
    });
    expect(issued).toEqual({ ok: false, reason: 'failed', message: SEND_QUOTE_FAILED });
  });

  it('keeps a stored link when the default conflict is a current snapshot', async () => {
    const issued = await issueApprovalLink({
      storedUrl: 'https://vela.example/q/stored',
      online: true,
      syncDraft: async () => 'srv-1',
      requestLink: async () => {
        throw { status: 409, error: 'Quote snapshot already exists' };
      },
    });
    expect(issued).toEqual({ ok: true, url: 'https://vela.example/q/stored' });
    expect(approvalConflictKeepsStoredLink({
      status: 409,
      error: 'Quote snapshot already exists',
    })).toBe(true);
    expect(approvalConflictKeepsStoredLink({
      status: 409,
      error: QUOTE_NOT_SENDABLE_ERROR,
    })).toBe(false);
  });
});
