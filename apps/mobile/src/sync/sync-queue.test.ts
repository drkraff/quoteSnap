import {
  archiveCatalogItem,
  createCatalogItem,
  fetchCatalogItems,
  unarchiveCatalogItem,
  updateCatalogItem,
} from '../api/catalog';
import { seedCatalog, saveOnboardingProfile } from '../api/onboarding';
import { uploadAudio } from '../api/voice';
import { database } from '../db';
import { isOnline } from './network-monitor';
import { processQueue, resetSyncQueueForTests, retryDeadLetterItem, discardDeadLetterItem, getDeadLetterItems, enqueue, applyAudioDeadLetterQuoteFailures, retainQueuedWorkForContractor } from './sync-queue';
import { fetchQuote, archiveQuote, unarchiveQuote, updateQuoteOnServer, createQuoteOnServer, uploadQuotePhoto } from '../api/quotes';
import { upsertRateCardEntry, deleteRateCardEntry } from '../api/rate-card';
import { NEEDS_REVIEW_STATUS } from './draft-conflict';
import { QUOTE_MONEY_FROZEN_ERROR } from './frozen-quote';
import { rememberServerRevision, resetServerRevisionsForTests } from './server-revision';

jest.mock('../db', () => ({
  database: {
    write: jest.fn(async (fn: () => Promise<unknown>) => fn()),
    get: jest.fn(),
  },
}));

jest.mock('./network-monitor', () => ({
  isOnline: jest.fn(() => true),
  onConnectivityChange: jest.fn(() => jest.fn()),
}));

jest.mock('../api/catalog', () => ({
  createCatalogItem: jest.fn(),
  updateCatalogItem: jest.fn(),
  archiveCatalogItem: jest.fn(),
  unarchiveCatalogItem: jest.fn(),
  fetchCatalogItems: jest.fn(),
}));

jest.mock('../api/onboarding', () => ({
  seedCatalog: jest.fn(),
  saveOnboardingProfile: jest.fn(),
}));

jest.mock('../api/voice', () => ({
  uploadAudio: jest.fn(),
}));

jest.mock('../api/quotes', () => ({
  createQuoteOnServer: jest.fn(),
  updateQuoteOnServer: jest.fn(),
  fetchQuote: jest.fn(),
  archiveQuote: jest.fn(),
  unarchiveQuote: jest.fn(),
  uploadQuotePhoto: jest.fn(),
}));

jest.mock('../api/rate-card', () => ({
  upsertRateCardEntry: jest.fn(),
  lookupRateCardEntry: jest.fn(),
  deleteRateCardEntry: jest.fn(),
}));

const mockAuthState = {
  contractorId: 'contractor-1' as string | null,
  refreshSession: jest.fn(async () => false),
};

jest.mock('../store/auth-store', () => ({
  useAuthStore: {
    getState: () => ({
      contractor: mockAuthState.contractorId ? { id: mockAuthState.contractorId } : null,
      refreshSession: mockAuthState.refreshSession,
    }),
  },
}));

type FakeQueueItem = {
  entityType: string;
  entityId: string;
  action: string;
  payloadJson: string;
  status: string;
  retryCount: number;
  lastError: string | null;
  nextRetryAt: Date | null;
  createdAt: Date;
  update: (fn: (record: FakeQueueItem) => void) => Promise<void>;
  destroyPermanently: () => Promise<void>;
};

type FakeQuote = {
  id: string;
  serverId: string | null;
  contractorId: string;
  status: string;
  customerPhone: string | null;
  totalCents: number;
  updatedAt: Date;
  sentAt: Date | null;
  voiceJobId: string | null;
  roomsJson?: string | null;
  photosJson?: string | null;
  serverRevision?: string | null;
  localDirty?: string | null;
  privateNote?: string | null;
  clientSentence?: string | null;
  update: (fn: (record: FakeQuote) => void) => Promise<void>;
};

type FakeDraft = {
  id: string;
  quoteId: string;
  lineItemsJson: string;
  updatedAt: Date;
  update: (fn: (record: FakeDraft) => void) => Promise<void>;
};

type FakeCatalogItem = {
  id: string;
  serverId: string | null;
  name: string;
  update: (fn: (record: FakeCatalogItem) => void) => Promise<void>;
};

const mockedDatabase = database as unknown as {
  write: jest.Mock;
  get: jest.Mock;
};
const mockedIsOnline = isOnline as unknown as jest.Mock;
const mockedCreateCatalogItem = createCatalogItem as unknown as jest.Mock;
const mockedUpdateCatalogItem = updateCatalogItem as unknown as jest.Mock;
const mockedArchiveCatalogItem = archiveCatalogItem as unknown as jest.Mock;
const mockedUnarchiveCatalogItem = unarchiveCatalogItem as unknown as jest.Mock;
const mockedUploadAudio = uploadAudio as unknown as jest.Mock;
const mockedSeedCatalog = seedCatalog as unknown as jest.Mock;
const mockedSaveOnboardingProfile = saveOnboardingProfile as unknown as jest.Mock;
const mockedFetchCatalogItems = fetchCatalogItems as unknown as jest.Mock;
const mockedFetchQuote = fetchQuote as unknown as jest.Mock;
const mockedUpdateQuoteOnServer = updateQuoteOnServer as unknown as jest.Mock;
const mockedArchiveQuote = archiveQuote as unknown as jest.Mock;
const mockedUnarchiveQuote = unarchiveQuote as unknown as jest.Mock;
const mockedCreateQuoteOnServer = createQuoteOnServer as unknown as jest.Mock;
const mockedUploadQuotePhoto = uploadQuotePhoto as unknown as jest.Mock;
const mockedUpsertRateCardEntry = upsertRateCardEntry as unknown as jest.Mock;
const mockedDeleteRateCardEntry = deleteRateCardEntry as unknown as jest.Mock;

function makeQueueItem(overrides: Partial<FakeQueueItem> = {}): FakeQueueItem {
  const item: FakeQueueItem = {
    entityType: 'catalog_item',
    entityId: 'local-cat-1',
    action: 'create',
    payloadJson: JSON.stringify({ name: 'Pipe', unit: 'ea', unitPriceCents: 100 }),
    status: 'pending',
    retryCount: 0,
    lastError: null,
    nextRetryAt: null,
    createdAt: new Date(0),
    async update(fn) {
      fn(item);
    },
    async destroyPermanently() {
      item.status = 'destroyed';
    },
    ...overrides,
  };
  return item;
}

function makeQuote(overrides: Partial<FakeQuote> = {}): FakeQuote {
  const quote: FakeQuote = {
    id: 'local-quote-1',
    serverId: null,
    contractorId: 'contractor-1',
    status: 'ai_processing',
    customerPhone: null,
    totalCents: 0,
    updatedAt: new Date(0),
    sentAt: null,
    voiceJobId: null,
    async update(fn) {
      fn(quote);
    },
    ...overrides,
  };
  return quote;
}

function makeDraft(overrides: Partial<FakeDraft> = {}): FakeDraft {
  const draft: FakeDraft = {
    id: 'd1',
    quoteId: 'q1',
    lineItemsJson: '[]',
    updatedAt: new Date(0),
    async update(fn) {
      fn(draft);
    },
    ...overrides,
  };
  return draft;
}

const EQ_FIELD: Record<string, string> = {
  id: 'id',
  entity_id: 'entityId',
  entity_type: 'entityType',
  status: 'status',
  quote_id: 'quoteId',
  server_id: 'serverId',
  contractor_id: 'contractorId',
};

function whereEqFilters(clauses: unknown[]): { field: string; value: unknown }[] | null {
  const filters: { field: string; value: unknown }[] = [];
  for (const clause of clauses) {
    if (!clause || typeof clause !== 'object') return null;
    const node = clause as {
      type?: string;
      left?: string;
      comparison?: { operator?: string; right?: unknown };
    };
    if (node.type === 'sortBy') continue;
    if (node.type !== 'where' || node.comparison?.operator !== 'eq' || typeof node.left !== 'string') {
      return null;
    }
    const field = EQ_FIELD[node.left];
    if (!field) return null;
    const right = node.comparison.right;
    const value =
      right && typeof right === 'object' && 'value' in right
        ? (right as { value: unknown }).value
        : right;
    filters.push({ field, value });
  }
  return filters;
}

function filterRows<T extends object>(rows: T[], clauses: unknown[]): T[] {
  const filters = whereEqFilters(clauses);
  if (!filters || filters.length === 0) return rows;
  return rows.filter((row) =>
    filters.every((filter) => {
      const record = row as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, filter.field)) return true;
      return record[filter.field] === filter.value;
    }),
  );
}

async function flushTicks(times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

describe('processQueue', () => {
  let queueItems: FakeQueueItem[];
  let quotes: FakeQuote[];
  let drafts: FakeDraft[];
  let catalogItems: FakeCatalogItem[];

  beforeEach(() => {
    resetSyncQueueForTests();
    queueItems = [];
    quotes = [];
    drafts = [];
    catalogItems = [];
    mockedIsOnline.mockReturnValue(true);
    mockedCreateCatalogItem.mockReset();
    mockedUpdateCatalogItem.mockReset();
    mockedArchiveCatalogItem.mockReset();
    mockedUnarchiveCatalogItem.mockReset();
    mockedUploadAudio.mockReset();
    mockedSeedCatalog.mockReset();
    mockedSaveOnboardingProfile.mockReset();
    mockedFetchCatalogItems.mockReset();
    mockedFetchQuote.mockReset();
    mockedUpdateQuoteOnServer.mockReset();
    mockedArchiveQuote.mockReset();
    mockedUnarchiveQuote.mockReset();
    mockedCreateQuoteOnServer.mockReset();
    mockedUploadQuotePhoto.mockReset();
    mockedUpsertRateCardEntry.mockReset();
    mockedDeleteRateCardEntry.mockReset();
    mockAuthState.contractorId = 'contractor-1';
    mockAuthState.refreshSession.mockReset();
    mockAuthState.refreshSession.mockResolvedValue(false);
    resetServerRevisionsForTests();
    mockedDatabase.get.mockImplementation((table: string) => ({
      query: (...clauses: unknown[]) => ({
        fetch: async () => {
          if (table === 'sync_queue_items') {
            return filterRows(
              queueItems.filter((i) => i.status !== 'destroyed'),
              clauses,
            );
          }
          if (table === 'quotes') return filterRows(quotes, clauses);
          if (table === 'drafts') return filterRows(drafts, clauses);
          if (table === 'catalog_items') return filterRows(catalogItems, clauses);
          return [];
        },
        fetchCount: async () => queueItems.filter((i) => i.status === 'pending').length,
      }),
      create: async (writer: (record: FakeQueueItem) => void) => {
        const record = makeQueueItem({
          entityType: '',
          entityId: '',
          action: '',
          payloadJson: '',
          status: '',
        });
        writer(record);
        queueItems.push(record);
        return record;
      },
    }));
  });

  afterEach(() => {
    resetSyncQueueForTests();
  });

  it('retries failed items instead of leaving them in failed', async () => {
    const item = makeQueueItem();
    queueItems = [item];
    mockedCreateCatalogItem.mockRejectedValue(new Error('network down'));

    await processQueue();

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(1);
    expect(item.lastError).toBe('network down');
    expect(item.nextRetryAt).toBeInstanceOf(Date);
    expect(item.nextRetryAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('does not retry an item still inside its backoff window', async () => {
    const item = makeQueueItem({
      retryCount: 1,
      nextRetryAt: new Date(Date.now() + 60_000),
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockResolvedValue({ id: 'server-1' });

    await processQueue();

    expect(mockedCreateCatalogItem).not.toHaveBeenCalled();
    expect(item.status).toBe('pending');
  });

  it('retries a previously failed item once nextRetryAt has elapsed', async () => {
    const item = makeQueueItem({
      status: 'failed',
      retryCount: 1,
      nextRetryAt: new Date(Date.now() - 1),
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockResolvedValue({ id: 'server-1' });

    await processQueue();

    expect(mockedCreateCatalogItem).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('destroyed');
  });

  it('dead-letters after the 15m backoff attempt fails', async () => {
    const item = makeQueueItem({ retryCount: 5 });
    queueItems = [item];
    mockedCreateCatalogItem.mockRejectedValue(new Error('still down'));

    await processQueue();

    expect(item.status).toBe('dead_letter');
    expect(item.retryCount).toBe(6);
    expect(item.nextRetryAt).toBeNull();
  });

  it('keeps a failed sent mark pending after the 15m attempt so it retries', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      sentAt: new Date('2026-09-15T12:00:00.000Z'),
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      retryCount: 5,
      payloadJson: JSON.stringify({ status: 'sent' }),
    });
    queueItems = [item];
    mockedUpdateQuoteOnServer.mockRejectedValue(new Error('network down'));
    const before = Date.now();

    await processQueue();

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(6);
    expect(item.nextRetryAt).toBeInstanceOf(Date);
    expect(item.nextRetryAt!.getTime()).toBeGreaterThanOrEqual(before + 15 * 60_000);
    expect(quote.status).toBe('sent');
  });

  it('re-queues a dead-letter item and processes it (SYNC-04 retry)', async () => {
    const item = makeQueueItem({
      status: 'dead_letter',
      retryCount: 6,
      lastError: 'still down',
      nextRetryAt: null,
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockResolvedValue({ id: 'server-1' });

    await retryDeadLetterItem(item as never);

    expect(mockedCreateCatalogItem).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('destroyed');
    expect(item.retryCount).toBe(0);
  });

  it('does not retry items that are not dead_letter', async () => {
    const item = makeQueueItem({
      status: 'pending',
      retryCount: 2,
      nextRetryAt: new Date(Date.now() + 60_000),
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockResolvedValue({ id: 'server-1' });

    await retryDeadLetterItem(item as never);

    expect(mockedCreateCatalogItem).not.toHaveBeenCalled();
    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(2);
  });

  it('resets retry count so a failed retry starts SYNC-03 backoff again', async () => {
    const item = makeQueueItem({
      status: 'dead_letter',
      retryCount: 6,
      lastError: 'still down',
      nextRetryAt: null,
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockRejectedValue(new Error('network down'));

    await retryDeadLetterItem(item as never);

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(1);
    expect(item.nextRetryAt).toBeInstanceOf(Date);
    expect(item.lastError).toBe('network down');
  });

  it('re-queues a dead-letter item while offline without pushing', async () => {
    mockedIsOnline.mockReturnValue(false);
    const item = makeQueueItem({
      status: 'dead_letter',
      retryCount: 6,
      lastError: 'still down',
      nextRetryAt: null,
    });
    queueItems = [item];

    await retryDeadLetterItem(item as never);

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(0);
    expect(item.nextRetryAt).toBeNull();
    expect(mockedCreateCatalogItem).not.toHaveBeenCalled();
  });

  it('does not rewrite stored line items or totals when retrying a dead-letter quote', async () => {
    mockedIsOnline.mockReturnValue(false);
    const payload = {
      lineItems: [{ name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
      totalCents: 1500,
    };
    const payloadJson = JSON.stringify(payload);
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      status: 'dead_letter',
      retryCount: 6,
      lastError: QUOTE_MONEY_FROZEN_ERROR,
      nextRetryAt: null,
      payloadJson,
    });
    queueItems = [item];

    await retryDeadLetterItem(item as never);

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(0);
    expect(item.payloadJson).toBe(payloadJson);
    expect(JSON.parse(item.payloadJson)).toEqual(payload);
    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
  });

  it('lists dead-letter rows from getDeadLetterItems (SYNC-04)', async () => {
    const dead = makeQueueItem({
      status: 'dead_letter',
      retryCount: 6,
      lastError: 'still down',
    });
    queueItems = [dead];

    const listed = await getDeadLetterItems();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toBe(dead);
  });

  it('does not run two overlapping passes (no duplicate server writes)', async () => {
    const item = makeQueueItem();
    queueItems = [item];

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockedCreateCatalogItem.mockImplementation(async () => {
      await gate;
      return { id: 'server-1' };
    });

    const first = processQueue();
    const second = processQueue();
    release();
    await Promise.all([first, second]);

    expect(mockedCreateCatalogItem).toHaveBeenCalledTimes(1);
  });

  it('does not upload audio for a non-voice quote with no server id', async () => {
    const quote = makeQuote({ status: 'draft_local', serverId: null });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUploadAudio).not.toHaveBeenCalled();
    expect(item.status).toBe('pending');
    expect(item.lastError).toMatch(/parent quote has no server ID yet/);
  });

  it('does not destroy a draft when the parent quote has not synced yet', async () => {
    const quote = makeQuote({ id: 'q1', status: 'draft_local', serverId: null });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      payloadJson: JSON.stringify({ lineItemsJson: '[]', totalCents: 0 }),
    });
    queueItems = [item];

    await processQueue();

    expect(item.status).toBe('pending');
    expect(item.status).not.toBe('destroyed');
    expect(item.lastError).toMatch(/parent quote has no server ID yet/);
  });

  it('uploads voice-first audio without passing an empty parent server id', async () => {
    const quote = makeQuote({ status: 'ai_processing', serverId: null });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [item];
    mockedUploadAudio.mockResolvedValue({ jobId: 'job-1', quoteId: 'server-q1' });

    await processQueue();

    expect(mockedUploadAudio).toHaveBeenCalledWith('/tmp/a.m4a', undefined, 'local-quote-1');
    expect(quote.serverId).toBe('server-q1');
    expect(quote.voiceJobId).toBe('job-1');
    expect(item.status).toBe('destroyed');
  });

  it('passes a known quote server id so a retry does not create a second quote', async () => {
    const quote = makeQuote({
      status: 'ai_processing',
      serverId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [item];
    mockedUploadAudio.mockResolvedValue({
      jobId: 'job-2',
      quoteId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });

    await processQueue();

    expect(mockedUploadAudio).toHaveBeenCalledWith(
      '/tmp/a.m4a',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'local-quote-1',
    );
    expect(quote.serverId).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(quote.voiceJobId).toBe('job-2');
    expect(item.status).toBe('destroyed');
  });

  it('stamps quoteId from a 500 so the next retry can reuse the server row', async () => {
    const quote = makeQuote({ status: 'ai_processing', serverId: null });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [item];
    mockedUploadAudio.mockRejectedValue({
      status: 500,
      error: 'Internal server error',
      quoteId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });

    await processQueue();

    expect(mockedUploadAudio).toHaveBeenCalledWith('/tmp/a.m4a', undefined, 'local-quote-1');
    expect(quote.serverId).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(quote.voiceJobId).toBeNull();
    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(1);

    mockedUploadAudio.mockReset();
    mockedUploadAudio.mockResolvedValue({
      jobId: 'job-2',
      quoteId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });
    item.nextRetryAt = new Date(Date.now() - 1);

    await processQueue();

    expect(mockedUploadAudio).toHaveBeenCalledWith(
      '/tmp/a.m4a',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'local-quote-1',
    );
    expect(quote.voiceJobId).toBe('job-2');
    expect(item.status).toBe('destroyed');
  });

  it('FAIL-03: enqueues voice audio while offline without uploading or erroring', async () => {
    mockedIsOnline.mockReturnValue(false);
    const quote = makeQuote({ status: 'ai_processing', serverId: null });
    quotes = [quote];

    await expect(
      enqueue({
        entityType: 'audio',
        entityId: quote.id,
        action: 'create',
        payload: { filePath: '/tmp/a.m4a', quoteLocalId: quote.id },
      }),
    ).resolves.toBeUndefined();

    expect(queueItems).toHaveLength(1);
    expect(queueItems[0]!.entityType).toBe('audio');
    expect(queueItems[0]!.entityId).toBe(quote.id);
    expect(queueItems[0]!.status).toBe('pending');
    expect(queueItems[0]!.retryCount).toBe(0);
    expect(JSON.parse(queueItems[0]!.payloadJson)).toEqual({
      filePath: '/tmp/a.m4a',
      quoteLocalId: quote.id,
      _syncOwnerId: 'contractor-1',
    });
    expect(mockedUploadAudio).not.toHaveBeenCalled();
    expect(quote.status).toBe('ai_processing');
    expect(quote.voiceJobId).toBeNull();
  });

  it('FAIL-03: a failed online upload stays queued for SYNC-03 retry, not ai_failed', async () => {
    const quote = makeQuote({ status: 'ai_processing', serverId: null });
    quotes = [quote];
    mockedUploadAudio.mockRejectedValue(new Error('Network request failed'));

    await expect(
      enqueue({
        entityType: 'audio',
        entityId: quote.id,
        action: 'create',
        payload: { filePath: '/tmp/a.m4a', quoteLocalId: quote.id },
      }),
    ).resolves.toBeUndefined();
    await processQueue();

    expect(mockedUploadAudio).toHaveBeenCalledWith('/tmp/a.m4a', undefined, 'local-quote-1');
    expect(queueItems[0]!.status).toBe('pending');
    expect(queueItems[0]!.retryCount).toBe(1);
    expect(queueItems[0]!.lastError).toMatch(/network/i);
    expect(quote.status).toBe('ai_processing');
    expect(quote.voiceJobId).toBeNull();
  });

  it('FAIL-03 after SYNC-03: dead-letter audio marks the quote ai_failed without inventing a draft', async () => {
    const quote = makeQuote({
      status: 'ai_processing',
      serverId: null,
      customerPhone: null,
      totalCents: 0,
    });
    quotes = [quote];
    mockedUploadAudio.mockRejectedValue(new Error('Network request failed'));
    const item = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      action: 'create',
      retryCount: 5,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [item];

    await processQueue();

    expect(item.status).toBe('dead_letter');
    expect(quote.status).toBe('ai_failed');
    expect(quote.totalCents).toBe(0);
    expect(quote.customerPhone).toBeNull();
    expect(quote.voiceJobId).toBeNull();
    expect(JSON.stringify(quote)).not.toMatch(/unitPrice/);
  });

  it('does not mark ai_failed when a catalog item dead-letters', async () => {
    const quote = makeQuote({ status: 'ai_processing' });
    quotes = [quote];
    const item = makeQueueItem({ retryCount: 5 });
    queueItems = [item];
    mockedCreateCatalogItem.mockRejectedValue(new Error('still down'));

    await processQueue();

    expect(item.status).toBe('dead_letter');
    expect(quote.status).toBe('ai_processing');
  });

  it('flips leftover dead-letter audio quotes off inert Queued (upgrade / already-exhausted)', async () => {
    const quote = makeQuote({ status: 'ai_processing', totalCents: 0, customerPhone: null });
    quotes = [quote];
    queueItems = [
      makeQueueItem({
        entityType: 'audio',
        entityId: quote.id,
        action: 'create',
        status: 'dead_letter',
        retryCount: 6,
        payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
      }),
    ];

    await applyAudioDeadLetterQuoteFailures();

    expect(quote.status).toBe('ai_failed');
    expect(quote.totalCents).toBe(0);
    expect(quote.customerPhone).toBeNull();
  });

  it('Sync issues retry of dead-letter audio resumes ai_processing then uploads', async () => {
    const quote = makeQuote({ status: 'ai_failed', serverId: null, totalCents: 0 });
    quotes = [quote];
    mockedUploadAudio.mockResolvedValue({
      jobId: 'job-retry',
      quoteId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    });
    const item = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      action: 'create',
      status: 'dead_letter',
      retryCount: 6,
      lastError: 'still down',
      nextRetryAt: null,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [item];

    await retryDeadLetterItem(item as never);

    expect(mockedUploadAudio).toHaveBeenCalledWith('/tmp/a.m4a', undefined, 'local-quote-1');
    expect(item.status).toBe('destroyed');
    expect(quote.status).toBe('ai_processing');
    expect(quote.voiceJobId).toBe('job-retry');
    expect(quote.totalCents).toBe(0);
  });

  it('FAIL-04 retry reuses a dead-letter audio row instead of creating a second upload', async () => {
    const quote = makeQuote({ status: 'ai_failed', totalCents: 0 });
    quotes = [quote];
    mockedUploadAudio.mockResolvedValue({
      jobId: 'job-reuse',
      quoteId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    });
    const dead = makeQueueItem({
      entityType: 'audio',
      entityId: quote.id,
      action: 'create',
      status: 'dead_letter',
      retryCount: 6,
      payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
    });
    queueItems = [dead];

    await enqueue({
      entityType: 'audio',
      entityId: quote.id,
      action: 'create',
      payload: { filePath: '/tmp/a.m4a', quoteLocalId: quote.id },
    });
    await processQueue();

    expect(queueItems.filter((row) => row.entityType === 'audio')).toHaveLength(1);
    expect(dead.status).toBe('destroyed');
    expect(quote.status).toBe('ai_processing');
    expect(quote.voiceJobId).toBe('job-reuse');
  });

  it('syncs a typed draft with unique line ids while queued voice uploads are still in flight', async () => {
    const voiceA = makeQuote({
      id: 'voice-a',
      status: 'ai_processing',
      serverId: null,
      totalCents: 0,
      voiceJobId: null,
    });
    const voiceB = makeQuote({
      id: 'voice-b',
      status: 'ai_processing',
      serverId: null,
      totalCents: 0,
      voiceJobId: null,
    });
    const typed = makeQuote({
      id: 'typed-q',
      status: 'draft_local',
      serverId: null,
      totalCents: 28500,
    });
    const typedLines = [
      {
        name: 'Faucet',
        quantity: 1,
        unit: 'each',
        unitPriceCents: 8500,
        catalogItemId: 'line-0',
        clientId: 'line-0',
      },
      {
        name: 'Labor',
        quantity: 2,
        unit: 'hour',
        unitPriceCents: 10000,
        catalogItemId: 'line-0',
        clientId: 'line-0',
      },
    ];
    const draft = makeDraft({
      id: 'typed-d',
      quoteId: 'typed-q',
      lineItemsJson: JSON.stringify(typedLines),
    });
    quotes = [voiceA, voiceB, typed];
    drafts = [draft];
    mockedIsOnline.mockReturnValue(false);

    await enqueue({
      entityType: 'audio',
      entityId: 'voice-a',
      action: 'create',
      payload: { filePath: '/tmp/a.m4a', quoteLocalId: 'voice-a' },
    });
    await enqueue({
      entityType: 'audio',
      entityId: 'voice-b',
      action: 'create',
      payload: { filePath: '/tmp/b.m4a', quoteLocalId: 'voice-b' },
    });
    await enqueue({
      entityType: 'quote',
      entityId: 'typed-q',
      action: 'create',
      payload: { status: 'draft_local', totalCents: 28500 },
    });
    await enqueue({
      entityType: 'draft',
      entityId: 'typed-d',
      action: 'update',
      payload: { lineItemsJson: JSON.stringify(typedLines), totalCents: 28500 },
    });

    expect(mockedUploadAudio).not.toHaveBeenCalled();
    expect(mockedCreateQuoteOnServer).not.toHaveBeenCalled();
    const audioRows = queueItems.filter((row) => row.entityType === 'audio' && row.status === 'pending');
    expect(audioRows).toHaveLength(2);
    expect(JSON.parse(audioRows[0]!.payloadJson).quoteLocalId).toBe('voice-a');
    expect(JSON.parse(audioRows[1]!.payloadJson).quoteLocalId).toBe('voice-b');

    const byEntity = (entityType: string, entityId: string) =>
      queueItems.find((row) => row.entityType === entityType && row.entityId === entityId);
    byEntity('audio', 'voice-a')!.createdAt = new Date(1000);
    byEntity('audio', 'voice-b')!.createdAt = new Date(2000);
    byEntity('quote', 'typed-q')!.createdAt = new Date(3000);
    byEntity('draft', 'typed-d')!.createdAt = new Date(4000);

    const uploaded: string[] = [];
    const pendingUploads = new Map<string, (value: { jobId: string; quoteId: string }) => void>();
    const seen = { createsBeforeUpload: -1 };
    const outcomeFor = (filePath: string) =>
      filePath.endsWith('b.m4a')
        ? { jobId: 'job-b', quoteId: 'server-voice-b' }
        : { jobId: 'job-a', quoteId: 'server-voice-a' };
    mockedUploadAudio.mockImplementation((filePath: string) => {
      uploaded.push(filePath);
      if (seen.createsBeforeUpload < 0) {
        seen.createsBeforeUpload = mockedCreateQuoteOnServer.mock.calls.length;
      }
      return new Promise((resolve) => {
        pendingUploads.set(filePath, resolve);
      });
    });
    let serverUpdatedAt = '2026-10-08T00:00:00.000Z';
    mockedCreateQuoteOnServer.mockImplementation(async (body: { clientKey?: string }) => ({
      id: body.clientKey === 'typed-q' ? 'server-typed' : 'server-other',
      status: 'draft_local',
      updatedAt: serverUpdatedAt,
    }));
    mockedUpdateQuoteOnServer.mockImplementation(async () => {
      serverUpdatedAt = '2026-10-08T00:00:01.000Z';
      return {
        id: 'server-typed',
        status: 'draft_local',
        updatedAt: serverUpdatedAt,
      };
    });
    mockedFetchQuote.mockImplementation(async () => ({
      quote: {
        id: 'server-typed',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 0,
        createdAt: '2026-10-08T00:00:00.000Z',
        updatedAt: serverUpdatedAt,
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [],
    }));

    let syncing: Promise<void> | undefined;
    const finishUploads = () => {
      mockedUploadAudio.mockImplementation(async (filePath: string) => {
        if (!uploaded.includes(filePath)) uploaded.push(filePath);
        return outcomeFor(filePath);
      });
      for (const [filePath, resolve] of pendingUploads) {
        resolve(outcomeFor(filePath));
      }
      pendingUploads.clear();
    };

    mockedIsOnline.mockReturnValue(true);
    try {
      syncing = processQueue();
      for (
        let i = 0;
        i < 50 &&
        (mockedCreateQuoteOnServer.mock.calls.length === 0 || mockedUploadAudio.mock.calls.length === 0);
        i += 1
      ) {
        await flushTicks(1);
      }

      expect(seen.createsBeforeUpload).toBeGreaterThan(0);
      expect(mockedCreateQuoteOnServer).toHaveBeenCalledWith(
        expect.objectContaining({
          clientKey: 'typed-q',
          status: 'draft_local',
          totalCents: 28500,
        }),
      );

      const firstPut = mockedUpdateQuoteOnServer.mock.calls[0] as
        | [string, { lineItems: { name: string; quantity: number; unitPriceCents: number; clientId?: string }[] }]
        | undefined;
      expect(firstPut?.[0]).toBe('server-typed');
      const firstLines = firstPut?.[1].lineItems ?? [];
      expect(firstLines.map((line) => line.clientId)).toEqual([
        expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
        expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
      ]);
      expect(new Set(firstLines.map((line) => line.clientId)).size).toBe(2);
      expect(firstLines.map((line) => line.clientId)).not.toContain('line-0');
      expect(firstLines.find((line) => line.name === 'Faucet')).toMatchObject({
        quantity: 1,
        unitPriceCents: 8500,
      });
      expect(firstLines.find((line) => line.name === 'Labor')).toMatchObject({
        quantity: 2,
        unitPriceCents: 10000,
      });
      expect(voiceA.serverId).toBeNull();
      expect(voiceB.serverId).toBeNull();
      expect(voiceA.status).toBe('ai_processing');
      expect(voiceB.status).toBe('ai_processing');
      expect(typed.serverId).toBe('server-typed');

      const edited = firstLines.map((line) =>
        line.name === 'Faucet' ? { ...line, quantity: 3 } : line,
      );
      await enqueue({
        entityType: 'draft',
        entityId: 'typed-d',
        action: 'update',
        payload: { lineItemsJson: JSON.stringify(edited), totalCents: 45500 },
      });
      for (let i = 0; i < 40 && mockedUpdateQuoteOnServer.mock.calls.length < 2; i += 1) {
        await flushTicks(1);
      }

      const secondPut = mockedUpdateQuoteOnServer.mock.calls[1] as
        | [string, { totalCents?: number; lineItems: { name: string; quantity: number; unitPriceCents: number; clientId?: string }[] }]
        | undefined;
      expect(secondPut?.[0]).toBe('server-typed');
      expect(secondPut?.[1].totalCents).toBe(45500);
      const secondLines = secondPut?.[1].lineItems ?? [];
      expect(secondLines.find((line) => line.name === 'Faucet')).toMatchObject({
        quantity: 3,
        unitPriceCents: 8500,
      });
      expect(secondLines.find((line) => line.name === 'Labor')).toMatchObject({
        quantity: 2,
        unitPriceCents: 10000,
      });
      expect(secondLines.map((line) => line.clientId).sort()).toEqual(
        firstLines.map((line) => line.clientId).sort(),
      );

      finishUploads();
      await syncing;
      await flushTicks(10);

      expect(uploaded).toEqual(['/tmp/a.m4a', '/tmp/b.m4a']);
      expect(voiceA.voiceJobId).toBe('job-a');
      expect(voiceA.serverId).toBe('server-voice-a');
      expect(voiceB.voiceJobId).toBe('job-b');
      expect(voiceB.serverId).toBe('server-voice-b');
      expect(voiceA.totalCents).toBe(0);
      expect(voiceB.totalCents).toBe(0);
      expect(voiceA.status).toBe('ai_processing');
      expect(typed.serverId).toBe('server-typed');
    } finally {
      finishUploads();
      if (syncing) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          syncing!.catch(() => undefined).then(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  });

  it('does not yank a manual draft back to processing when leftover audio dead-letters', async () => {
    const quote = makeQuote({ status: 'draft_local', totalCents: 0 });
    quotes = [quote];
    queueItems = [
      makeQueueItem({
        entityType: 'audio',
        entityId: quote.id,
        action: 'create',
        status: 'dead_letter',
        retryCount: 6,
        payloadJson: JSON.stringify({ filePath: '/tmp/a.m4a', quoteLocalId: quote.id }),
      }),
    ];

    await applyAudioDeadLetterQuoteFailures();

    expect(quote.status).toBe('draft_local');
  });

  it('processes an onboarding seed job and stamps local catalog ids', async () => {
    const local = {
      id: 'local-cat-1',
      serverId: null as string | null,
      name: 'Faucet Repair',
      async update(fn: (record: FakeCatalogItem) => void) {
        fn(local);
      },
    };
    catalogItems = [local];
    const item = makeQueueItem({
      entityType: 'onboarding',
      entityId: 'contractor-1',
      action: 'seed',
      payloadJson: JSON.stringify({ trade: 'plumbing' }),
    });
    queueItems = [item];
    mockedSeedCatalog.mockResolvedValue({
      trade: 'plumbing',
      itemCount: 1,
      items: [{ id: 'srv-1', name: 'Faucet Repair' }],
    });

    await processQueue();

    expect(mockedSeedCatalog).toHaveBeenCalledWith('plumbing');
    expect(mockedCreateCatalogItem).not.toHaveBeenCalled();
    expect(local.serverId).toBe('srv-1');
    expect(item.status).toBe('destroyed');
  });

  it('treats a 409 seed as already-seeded and maps GET /catalog instead of creating', async () => {
    const local = {
      id: 'local-cat-1',
      serverId: null as string | null,
      name: 'Faucet Repair',
      async update(fn: (record: FakeCatalogItem) => void) {
        fn(local);
      },
    };
    catalogItems = [local];
    const item = makeQueueItem({
      entityType: 'onboarding',
      entityId: 'contractor-1',
      action: 'seed',
      payloadJson: JSON.stringify({ trade: 'plumbing' }),
    });
    queueItems = [item];
    mockedSeedCatalog.mockRejectedValue({ status: 409, error: 'Catalog already seeded' });
    mockedFetchCatalogItems.mockResolvedValue([{ id: 'srv-existing', name: 'Faucet Repair' }]);

    await processQueue();

    expect(mockedFetchCatalogItems).toHaveBeenCalledTimes(1);
    expect(mockedCreateCatalogItem).not.toHaveBeenCalled();
    expect(local.serverId).toBe('srv-existing');
    expect(item.status).toBe('destroyed');
  });

  it('retries a failed onboarding seed with the same backoff as other queue items', async () => {
    const item = makeQueueItem({
      entityType: 'onboarding',
      entityId: 'contractor-1',
      action: 'seed',
      payloadJson: JSON.stringify({ trade: 'hvac' }),
    });
    queueItems = [item];
    mockedSeedCatalog.mockRejectedValue({ status: 500, error: 'Internal server error' });

    await processQueue();

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(1);
    expect(item.nextRetryAt).toBeInstanceOf(Date);
  });

  it('processes an onboarding profile job without seeding catalog', async () => {
    const item = makeQueueItem({
      entityType: 'onboarding',
      entityId: 'contractor-1',
      action: 'profile',
      payloadJson: JSON.stringify({
        trade: 'plumbing',
        hourlyRateCents: 7500,
        markupPercent: 20,
      }),
    });
    queueItems = [item];
    mockedSaveOnboardingProfile.mockResolvedValue({
      contractor: {
        id: 'contractor-1',
        email: null,
        phone: null,
        displayName: null,
        trade: 'plumbing',
        hourlyRateCents: 7500,
        markupPercent: 20,
      },
    });

    await processQueue();

    expect(mockedSaveOnboardingProfile).toHaveBeenCalledWith({
      trade: 'plumbing',
      hourlyRateCents: 7500,
      markupPercent: 20,
    });
    expect(mockedSeedCatalog).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('forwards a US country on a queued profile save', async () => {
    const item = makeQueueItem({
      entityType: 'onboarding',
      entityId: 'contractor-1',
      action: 'profile',
      payloadJson: JSON.stringify({
        trade: 'electrical',
        hourlyRateCents: 8500,
        markupPercent: null,
        countryCode: 'US',
        currencyCode: 'USD',
        unitSystem: 'imperial',
        vatPercent: 0,
      }),
    });
    queueItems = [item];
    mockedSaveOnboardingProfile.mockResolvedValue({
      contractor: {
        id: 'contractor-1',
        email: null,
        phone: null,
        displayName: null,
        trade: 'electrical',
        hourlyRateCents: 8500,
        markupPercent: null,
      },
    });

    await processQueue();

    expect(mockedSaveOnboardingProfile).toHaveBeenCalledWith({
      trade: 'electrical',
      hourlyRateCents: 8500,
      markupPercent: null,
      countryCode: 'US',
      currencyCode: 'USD',
      unitSystem: 'imperial',
      vatPercent: 0,
    });
  });

  it('skips POST /catalog when a queued create already has a server id (seed de-dupe)', async () => {
    catalogItems = [
      {
        id: 'local-cat-1',
        serverId: 'srv-already',
        name: 'Faucet Repair',
        async update() {
          // no-op
        },
      },
    ];
    const item = makeQueueItem({
      entityType: 'catalog_item',
      entityId: 'local-cat-1',
      action: 'create',
    });
    queueItems = [item];

    await processQueue();

    expect(mockedCreateCatalogItem).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('maps seeded alias units to canonical units on catalog create (A-04)', async () => {
    const item = makeQueueItem({
      payloadJson: JSON.stringify({
        name: 'Pipe Repair',
        unit: 'per foot',
        unitPriceCents: 4500,
      }),
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockResolvedValue({ id: 'server-1' });

    await processQueue();

    expect(mockedCreateCatalogItem).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Pipe Repair', unit: 'foot', unitPriceCents: 4500 }),
    );
    expect(item.status).toBe('destroyed');
  });

  it('forwards tradeCategory on catalog create so POST /catalog can persist it (A-15)', async () => {
    const item = makeQueueItem({
      payloadJson: JSON.stringify({
        name: 'Custom Valve',
        unit: 'each',
        unitPriceCents: 12500,
        tradeCategory: 'plumbing',
      }),
    });
    queueItems = [item];
    mockedCreateCatalogItem.mockResolvedValue({ id: 'server-1' });

    await processQueue();

    expect(mockedCreateCatalogItem).toHaveBeenCalledWith({
      name: 'Custom Valve',
      unit: 'each',
      unitPriceCents: 12500,
      tradeCategory: 'plumbing',
      clientKey: 'local-cat-1',
    });
    expect(item.status).toBe('destroyed');
  });

  it('maps seeded alias units to canonical units on catalog update (A-04 CAT-02)', async () => {
    catalogItems = [
      {
        id: 'local-cat-1',
        serverId: 'srv-pipe',
        name: 'Pipe Repair',
        async update() {
          // no-op
        },
      },
    ];
    const item = makeQueueItem({
      action: 'update',
      payloadJson: JSON.stringify({
        name: 'Pipe Repair',
        unit: 'per foot',
        unitPriceCents: 5000,
      }),
    });
    queueItems = [item];
    mockedUpdateCatalogItem.mockResolvedValue({ id: 'srv-pipe' });

    await processQueue();

    expect(mockedUpdateCatalogItem).toHaveBeenCalledWith('srv-pipe', {
      name: 'Pipe Repair',
      unit: 'foot',
      unitPriceCents: 5000,
    });
    expect(item.status).toBe('destroyed');
  });

  it('archives via PATCH when the payload is isArchived true (CAT-03)', async () => {
    catalogItems = [
      {
        id: 'local-cat-1',
        serverId: 'srv-pipe',
        name: 'Pipe Repair',
        async update() {
          // no-op
        },
      },
    ];
    const item = makeQueueItem({
      action: 'update',
      payloadJson: JSON.stringify({ isArchived: true }),
    });
    queueItems = [item];
    mockedArchiveCatalogItem.mockResolvedValue(undefined);

    await processQueue();

    expect(mockedArchiveCatalogItem).toHaveBeenCalledWith('srv-pipe');
    expect(mockedUnarchiveCatalogItem).not.toHaveBeenCalled();
    expect(mockedUpdateCatalogItem).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('unarchives via PATCH on undo instead of PUT empty fields (A-05)', async () => {
    catalogItems = [
      {
        id: 'local-cat-1',
        serverId: 'srv-pipe',
        name: 'Pipe Repair',
        async update() {
          // no-op
        },
      },
    ];
    const item = makeQueueItem({
      action: 'update',
      payloadJson: JSON.stringify({ isArchived: false }),
    });
    queueItems = [item];
    mockedUnarchiveCatalogItem.mockResolvedValue(undefined);

    await processQueue();

    expect(mockedUnarchiveCatalogItem).toHaveBeenCalledWith('srv-pipe');
    expect(mockedArchiveCatalogItem).not.toHaveBeenCalled();
    expect(mockedUpdateCatalogItem).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('stamps a quote server id on create when the local row still exists', async () => {
    const quote = makeQuote({
      id: 'local-quote-1',
      serverId: null,
      status: 'draft_local',
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'create',
      payloadJson: JSON.stringify({ status: 'draft_local', totalCents: 0 }),
    });
    queueItems = [item];
    mockedCreateQuoteOnServer.mockResolvedValue({
      id: 'srv-new',
      updatedAt: '2026-09-14T12:00:00.000Z',
    });

    await processQueue();

    expect(mockedCreateQuoteOnServer).toHaveBeenCalledWith({
      status: 'draft_local',
      customerPhone: undefined,
      totalCents: 0,
      privateNote: undefined,
      clientSentence: undefined,
      clientKey: 'local-quote-1',
    });
    expect(quote.serverId).toBe('srv-new');
    expect(item.status).toBe('destroyed');
  });

  it('retries a lost quote create with the same local id and does not change the total', async () => {
    const quote = makeQuote({
      id: 'local-quote-1',
      serverId: null,
      status: 'draft_local',
      totalCents: 0,
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'create',
      payloadJson: JSON.stringify({ status: 'draft_local', totalCents: 0 }),
    });
    queueItems = [item];
    mockedCreateQuoteOnServer.mockRejectedValueOnce(new Error('response lost'));

    await processQueue();

    expect(quote.serverId).toBeNull();
    expect(quote.totalCents).toBe(0);
    expect(mockedCreateQuoteOnServer).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: 'local-quote-1', totalCents: 0 }),
    );

    item.nextRetryAt = new Date(Date.now() - 1);
    mockedCreateQuoteOnServer.mockResolvedValueOnce({
      id: 'srv-same',
      updatedAt: '2026-10-05T00:00:00.000Z',
    });

    await processQueue();

    expect(mockedCreateQuoteOnServer).toHaveBeenCalledTimes(2);
    expect(mockedCreateQuoteOnServer.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ clientKey: 'local-quote-1', totalCents: 0 }),
    );
    expect(quote.serverId).toBe('srv-same');
    expect(quote.totalCents).toBe(0);
  });

  it('does not POST a second quote when a queued create already has a server id', async () => {
    const quote = makeQuote({
      id: 'local-quote-1',
      serverId: 'srv-already',
      status: 'draft_local',
      totalCents: 0,
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'create',
      status: 'in_progress',
      payloadJson: JSON.stringify({ status: 'draft_local', totalCents: 0 }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedCreateQuoteOnServer).not.toHaveBeenCalled();
    expect(quote.serverId).toBe('srv-already');
    expect(quote.totalCents).toBe(0);
    expect(item.status).toBe('destroyed');
  });

  it('does not create a server quote when the local row was hard-deleted', async () => {
    quotes = [];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'create',
      payloadJson: JSON.stringify({ status: 'draft_local', totalCents: 0 }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedCreateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('archives a quote via PATCH when the payload is isArchived true', async () => {
    quotes = [
      makeQuote({
        id: 'local-quote-1',
        serverId: 'srv-q1',
        status: 'draft_local',
      }),
    ];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'update',
      payloadJson: JSON.stringify({ isArchived: true }),
    });
    queueItems = [item];
    mockedArchiveQuote.mockResolvedValue(undefined);

    await processQueue();

    expect(mockedArchiveQuote).toHaveBeenCalledWith('srv-q1');
    expect(mockedUnarchiveQuote).not.toHaveBeenCalled();
    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('unarchives a quote via PATCH when the payload is isArchived false', async () => {
    quotes = [
      makeQuote({
        id: 'local-quote-1',
        serverId: 'srv-q1',
        status: 'draft_local',
      }),
    ];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'update',
      payloadJson: JSON.stringify({ isArchived: false }),
    });
    queueItems = [item];
    mockedUnarchiveQuote.mockResolvedValue(undefined);

    await processQueue();

    expect(mockedUnarchiveQuote).toHaveBeenCalledWith('srv-q1');
    expect(mockedArchiveQuote).not.toHaveBeenCalled();
    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('PUTs a draft when the server revision is unchanged (unpushed local edits)', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
        totalCents: 3000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('destroyed');
    expect(queueItems.some((row) => row.status === NEEDS_REVIEW_STATUS)).toBe(false);
  });

  it('forwards line privateNote on a contractor draft PUT (not a customer payload)', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 2, unitPriceCents: 1500 }],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([
          {
            name: 'Pipe',
            quantity: 2,
            unitPriceCents: 1500,
            privateNote: 'moisture from neighbor',
          },
        ]),
        totalCents: 3000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith('srv-q1', {
      lineItems: [
        {
          name: 'Pipe',
          quantity: 2,
          unitPriceCents: 1500,
          privateNote: 'moisture from neighbor',
          catalogItemId: null,
          clientId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
        },
      ],
      totalCents: 3000,
    });
  });

  it('forwards a cleared line privateNote as null (does not omit the key)', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [
        {
          id: 'li-1',
          name: 'Pipe',
          quantity: 2,
          unitPriceCents: 1500,
          privateNote: 'moisture from neighbor',
        },
      ],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([
          {
            name: 'Pipe',
            quantity: 2,
            unitPriceCents: 1500,
            privateNote: '   ',
          },
        ]),
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith('srv-q1', {
      lineItems: [
        {
          name: 'Pipe',
          quantity: 2,
          unitPriceCents: 1500,
          privateNote: null,
          catalogItemId: null,
          clientId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
        },
      ],
      totalCents: undefined,
    });
  });

  it('forwards quote-level clientSentence on a contractor PUT (customer-facing)', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({
        clientSentence: 'Appliances and decorative lighting not included.',
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith('srv-q1', {
      status: undefined,
      customerPhone: undefined,
      totalCents: undefined,
      privateNote: undefined,
      clientSentence: 'Appliances and decorative lighting not included.',
      lineItems: undefined,
    });
    expect(item.status).toBe('destroyed');
  });

  it('forwards optionGroupId + optionRole on a contractor draft PUT', async () => {
    const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 180000,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [
        {
          id: 'li-1',
          name: 'Walk-in shower',
          quantity: 1,
          unitPriceCents: 180000,
          optionGroupId: groupId,
          optionRole: 'base',
        },
      ],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([
          {
            name: 'Walk-in shower',
            quantity: 1,
            unitPriceCents: 180000,
            optionGroupId: groupId,
            optionRole: 'base',
          },
          {
            name: 'Keep the tub',
            quantity: 1,
            unitPriceCents: 45000,
            optionGroupId: groupId,
            optionRole: 'alt',
          },
        ]),
        totalCents: 180000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith('srv-q1', {
      lineItems: [
        {
          name: 'Walk-in shower',
          quantity: 1,
          unitPriceCents: 180000,
          optionGroupId: groupId,
          optionRole: 'base',
          catalogItemId: null,
          clientId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
        },
        {
          name: 'Keep the tub',
          quantity: 1,
          unitPriceCents: 45000,
          optionGroupId: groupId,
          optionRole: 'alt',
          catalogItemId: null,
          clientId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
        },
      ],
      totalCents: 180000,
    });
  });

  it('forwards rooms and line roomId on a contractor draft PUT', async () => {
    const kitchenId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const rooms = [{ id: kitchenId, name: 'Kitchen', privateNote: null }];
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      roomsJson: JSON.stringify(rooms),
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 0,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
        rooms,
      },
      lineItems: [
        {
          id: 'li-1',
          name: 'Cabinets',
          quantity: 14,
          unitPriceCents: null,
          roomId: kitchenId,
        },
      ],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([
          {
            name: 'Cabinets',
            quantity: 14,
            unitPriceCents: null,
            roomId: kitchenId,
          },
        ]),
        totalCents: 0,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith('srv-q1', {
      lineItems: [
        {
          name: 'Cabinets',
          quantity: 14,
          unitPriceCents: null,
          roomId: kitchenId,
          catalogItemId: null,
          clientId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
        },
      ],
      totalCents: 0,
      rooms: [{ id: kitchenId, name: 'Kitchen' }],
    });
  });

  it('still PUTs a draft when the conflict GET fails', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    mockedFetchQuote.mockRejectedValue(new Error('network down'));
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
        totalCents: 3000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('destroyed');
  });

  it('clears a durable line marker after the matching draft push and keeps the quote', async () => {
    const lines = JSON.stringify([{ name: 'Valve', quantity: 1, unitPriceCents: 3400 }]);
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      totalCents: 3400,
      localDirty: JSON.stringify({ lines: 7 }),
    });
    const draft = makeDraft({ id: 'd1', quoteId: 'q1', lineItemsJson: lines });
    quotes = [quote];
    drafts = [draft];
    mockedFetchQuote.mockRejectedValue(new Error('network down'));
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({ lineItemsJson: lines, totalCents: 3400 }),
    });
    queueItems = [item];

    await processQueue();

    expect(item.status).toBe('destroyed');
    expect(quote.localDirty).toBeNull();
    expect(quote.totalCents).toBe(3400);
    const storedLines = JSON.parse(draft.lineItemsJson) as {
      name: string;
      quantity: number;
      unitPriceCents: number;
      clientId: string;
    }[];
    expect(storedLines[0]).toMatchObject({
      name: 'Valve',
      quantity: 1,
      unitPriceCents: 3400,
    });
    expect(storedLines[0]?.clientId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(quotes).toContain(quote);
  });

  it('discards a permanent 4xx dead-letter item without deleting the quote', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      totalCents: 3400,
      customerPhone: '555',
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      status: 'dead_letter',
      lastError: 'customerPhone must be at most 20 characters',
      payloadJson: JSON.stringify({ customerPhone: 'x'.repeat(40) }),
    });
    queueItems = [item];

    await discardDeadLetterItem(item as never);

    expect(item.status).toBe('destroyed');
    expect(quotes).toEqual([quote]);
    expect(quote.totalCents).toBe(3400);
    expect(quote.customerPhone).toBe('555');
    expect(quote.status).toBe('draft_local');
  });

  it('does not discard a queue item that is still pending', async () => {
    const item = makeQueueItem({ status: 'pending' });
    queueItems = [item];

    await discardDeadLetterItem(item as never);

    expect(item.status).toBe('pending');
  });

  it('does not PUT a forked draft; applies server lines and parks needs_review', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    const draft = makeDraft({
      id: 'd1',
      quoteId: 'q1',
      lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
    });
    quotes = [quote];
    drafts = [draft];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: '+15550001111',
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T13:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
        totalCents: 3000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
    expect(JSON.parse(draft.lineItemsJson)).toEqual([
      { catalogItemId: '', name: 'Pipe', quantity: 1, unitPriceCents: 1500 },
    ]);
    expect(quote.customerPhone).toBe('+15550001111');
    expect(queueItems.some((row) => row.status === NEEDS_REVIEW_STATUS)).toBe(true);
  });

  it('forks from the quote row revision after the in-memory map is cleared', async () => {
    resetServerRevisionsForTests();
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      serverRevision: '2026-09-01T12:00:00.000Z',
    });
    const draft = makeDraft({
      id: 'd1',
      quoteId: 'q1',
      lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
    });
    quotes = [quote];
    drafts = [draft];
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T13:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
    });
    queueItems = [
      makeQueueItem({
        entityType: 'draft',
        entityId: 'd1',
        action: 'update',
        payloadJson: JSON.stringify({
          lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
          totalCents: 3000,
        }),
      }),
    ];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(queueItems.some((row) => row.status === NEEDS_REVIEW_STATUS)).toBe(true);
    expect(quote.serverRevision).toBe('2026-09-01T13:00:00.000Z');
  });

  it('still PUTs when the persisted revision matches the server after a restart', async () => {
    resetServerRevisionsForTests();
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      serverRevision: '2026-09-01T12:00:00.000Z',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    queueItems = [
      makeQueueItem({
        entityType: 'draft',
        entityId: 'd1',
        action: 'update',
        payloadJson: JSON.stringify({
          lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
          totalCents: 3000,
        }),
      }),
    ];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(quote.serverRevision).toBe('2026-09-01T12:05:00.000Z');
  });

  it('does not PUT draft line replacements when the local quote is sent (SYNC-06)', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      totalCents: 1500,
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    mockedFetchQuote.mockRejectedValue(new Error('offline'));
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 9, unitPriceCents: 9999 }]),
        totalCents: 89991,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('dead_letter');
    expect(item.lastError).toBe(QUOTE_MONEY_FROZEN_ERROR);
    expect(item.nextRetryAt).toBeNull();
    expect(item.retryCount).toBe(0);
  });

  it('does not PUT line replacements for approved, declined, expired, or failed_send', async () => {
    for (const status of ['approved', 'declined', 'expired', 'failed_send']) {
      resetSyncQueueForTests();
      mockedUpdateQuoteOnServer.mockReset();
      mockedFetchQuote.mockReset();
      const quote = makeQuote({
        id: 'q1',
        status,
        serverId: 'srv-q1',
      });
      quotes = [quote];
      drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
      mockedFetchQuote.mockRejectedValue(new Error('offline'));
      const item = makeQueueItem({
        entityType: 'draft',
        entityId: 'd1',
        action: 'update',
        payloadJson: JSON.stringify({
          lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
          totalCents: 3000,
        }),
      });
      queueItems = [item];

      await processQueue();

      expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
      expect(item.status).toBe('dead_letter');
      expect(item.lastError).toBe(QUOTE_MONEY_FROZEN_ERROR);
    }
  });

  it('does not PUT a queued send payload when GET shows the quote is already sent', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_queued',
      serverId: 'srv-q1',
      totalCents: 3000,
    });
    const draft = makeDraft({
      id: 'd1',
      quoteId: 'q1',
      lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
    });
    quotes = [quote];
    drafts = [draft];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'sent',
        customerPhone: '+15550001111',
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T13:00:00.000Z',
        sentAt: '2026-09-01T13:00:00.000Z',
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
    });
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({
        status: 'draft_queued',
        totalCents: 3000,
        lineItems: [{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }],
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('dead_letter');
    expect(item.lastError).toBe(QUOTE_MONEY_FROZEN_ERROR);
    expect(quote.status).toBe('sent');
    expect(quote.totalCents).toBe(1500);
    expect(JSON.parse(draft.lineItemsJson)).toEqual([
      { catalogItemId: '', name: 'Pipe', quantity: 1, unitPriceCents: 1500 },
    ]);
  });

  it('adopts an approved server quote instead of putting the share mark', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      totalCents: 10000,
      sentAt: new Date('2026-10-01T00:00:00.000Z'),
    });
    quotes = [quote];
    drafts = [makeDraft({
      id: 'd1',
      quoteId: 'q1',
      lineItemsJson: JSON.stringify([{ name: 'Faucet', quantity: 1, unitPriceCents: 10000 }]),
    })];
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'approved',
        customerPhone: null,
        totalCents: 10000,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-02T00:00:00.000Z',
        sentAt: '2026-10-01T00:00:00.000Z',
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Faucet', quantity: 1, unitPriceCents: 10000 }],
    });
    mockedUpdateQuoteOnServer.mockRejectedValue({
      status: 409,
      error: QUOTE_MONEY_FROZEN_ERROR,
    });
    queueItems = [
      makeQueueItem({
        entityType: 'quote',
        entityId: 'q1',
        action: 'update',
        payloadJson: JSON.stringify({
          status: 'sent',
          totalCents: 10000,
          lineItems: [{ name: 'Faucet', quantity: 1, unitPriceCents: 10000 }],
        }),
      }),
    ];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(quote.status).toBe('approved');
    expect(queueItems[0]?.status).toBe('destroyed');
  });

  it('adopts the decided server quote when the share mark gets a 409', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      totalCents: 10000,
      sentAt: new Date('2026-10-01T00:00:00.000Z'),
    });
    quotes = [quote];
    drafts = [makeDraft({
      id: 'd1',
      quoteId: 'q1',
      lineItemsJson: JSON.stringify([{ name: 'Faucet', quantity: 1, unitPriceCents: 10000 }]),
    })];
    const approved = {
      quote: {
        id: 'srv-q1',
        status: 'approved',
        customerPhone: null,
        totalCents: 10000,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-02T00:00:00.000Z',
        sentAt: '2026-10-01T00:00:00.000Z',
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Faucet', quantity: 1, unitPriceCents: 10000 }],
    };
    mockedFetchQuote
      .mockResolvedValueOnce({
        quote: { ...approved.quote, status: 'draft_local', updatedAt: '2026-10-01T00:00:00.000Z' },
        lineItems: approved.lineItems,
      })
      .mockResolvedValueOnce(approved);
    mockedUpdateQuoteOnServer.mockRejectedValue({
      status: 409,
      error: QUOTE_MONEY_FROZEN_ERROR,
    });
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({
        status: 'sent',
        totalCents: 10000,
        lineItems: [{ name: 'Faucet', quantity: 1, unitPriceCents: 10000 }],
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(quote.status).toBe('approved');
    expect(item.status).toBe('destroyed');
  });

  it('still PUTs draft line replacements on draft_local', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    rememberServerRevision('srv-q1', '2026-09-01T12:00:00.000Z');
    mockedFetchQuote.mockResolvedValue({
      quote: {
        id: 'srv-q1',
        status: 'draft_local',
        customerPhone: null,
        totalCents: 1500,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T12:00:00.000Z',
        sentAt: null,
        voiceJobId: null,
      },
      lineItems: [{ id: 'li-1', name: 'Pipe', quantity: 1, unitPriceCents: 1500 }],
    });
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      status: 'draft_local',
      updatedAt: '2026-09-01T12:05:00.000Z',
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
        totalCents: 3000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('destroyed');
  });

  it('still archives a sent quote via PATCH', async () => {
    quotes = [
      makeQuote({
        id: 'local-quote-1',
        serverId: 'srv-q1',
        status: 'sent',
      }),
    ];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'local-quote-1',
      action: 'update',
      payloadJson: JSON.stringify({ isArchived: true }),
    });
    queueItems = [item];
    mockedArchiveQuote.mockResolvedValue(undefined);

    await processQueue();

    expect(mockedArchiveQuote).toHaveBeenCalledWith('srv-q1');
    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('dead-letters a freeze 409 from the server without retry backoff', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    mockedFetchQuote.mockRejectedValue(new Error('offline'));
    mockedUpdateQuoteOnServer.mockRejectedValue({
      status: 409,
      error: QUOTE_MONEY_FROZEN_ERROR,
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 2, unitPriceCents: 1500 }]),
        totalCents: 3000,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('dead_letter');
    expect(item.lastError).toBe(QUOTE_MONEY_FROZEN_ERROR);
    expect(item.nextRetryAt).toBeNull();
    expect(item.retryCount).toBe(0);
  });

  it('stores the ApiError reason instead of Unknown error', async () => {
    quotes = [
      makeQuote({
        id: 'q1',
        status: 'draft_queued',
        serverId: 'srv-q1',
      }),
    ];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({ status: 'draft_queued' }),
    });
    queueItems = [item];
    mockedUpdateQuoteOnServer.mockRejectedValue({
      status: 409,
      error: 'Quote cannot be updated in its current status',
    });

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(item.status).toBe('dead_letter');
    expect(item.retryCount).toBe(0);
    expect(item.nextRetryAt).toBeNull();
    expect(item.lastError).toBe('Quote cannot be updated in its current status');
    expect(item.lastError).not.toBe('Unknown error');
  });

  it('retrying a frozen money PUT does not rewrite totals or invent a price', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      totalCents: 1500,
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    mockedFetchQuote.mockRejectedValue(new Error('offline'));
    const payloadJson = JSON.stringify({
      lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 9, unitPriceCents: 9999 }]),
      totalCents: 89991,
    });
    const item = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      status: 'dead_letter',
      retryCount: 6,
      lastError: QUOTE_MONEY_FROZEN_ERROR,
      nextRetryAt: null,
      payloadJson,
    });
    queueItems = [item];

    await retryDeadLetterItem(item as never);

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.payloadJson).toBe(payloadJson);
    expect(quote.totalCents).toBe(1500);
    expect(item.status).toBe('dead_letter');
    expect(item.lastError).toBe(QUOTE_MONEY_FROZEN_ERROR);
  });

  it('PUTs status sent without inventing customerPhone (share-mark-sent)', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      customerPhone: null,
      sentAt: new Date('2026-09-15T12:00:00.000Z'),
    });
    quotes = [quote];
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      updatedAt: '2026-09-15T12:00:01.000Z',
    });
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({ status: 'sent' }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith(
      'srv-q1',
      expect.objectContaining({ status: 'sent' }),
    );
    const body = mockedUpdateQuoteOnServer.mock.calls[0]![1] as Record<string, unknown>;
    expect(body.customerPhone).toBeUndefined();
    expect(body.lineItems).toBeUndefined();
    expect(body.totalCents).toBeUndefined();
    expect(item.status).toBe('destroyed');
  });

  it('PUTs the shared line snapshot after local mark-sent so freeze matches the PDF', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'sent',
      serverId: 'srv-q1',
      customerPhone: null,
      totalCents: 25000,
      sentAt: new Date('2026-09-15T12:00:00.000Z'),
    });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    mockedFetchQuote.mockRejectedValue(new Error('offline'));
    mockedUpdateQuoteOnServer.mockResolvedValue({
      id: 'srv-q1',
      updatedAt: '2026-09-15T12:00:01.000Z',
    });
    const lineItems = [
      { name: 'Replace outlet', quantity: 1, unitPriceCents: 25000, unit: 'each' },
    ];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({
        status: 'sent',
        totalCents: 25000,
        lineItems,
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedFetchQuote).toHaveBeenCalledTimes(1);
    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledWith(
      'srv-q1',
      expect.objectContaining({
        status: 'sent',
        totalCents: 25000,
        lineItems,
      }),
    );
    const body = mockedUpdateQuoteOnServer.mock.calls[0]![1] as Record<string, unknown>;
    expect(body.customerPhone).toBeUndefined();
    expect(item.status).toBe('destroyed');
    expect(quote.totalCents).toBe(25000);
  });

  it('forwards imported source on rate-card upsert', async () => {
    const item = makeQueueItem({
      entityType: 'rate_card',
      entityId: 'rate-card:copper pipe|foot|plumbing',
      action: 'update',
      payloadJson: JSON.stringify({
        name: 'Copper Pipe',
        unit: 'foot',
        unitPriceCents: 5200,
        trade: 'plumbing',
        source: 'imported',
      }),
    });
    queueItems = [item];
    mockedUpsertRateCardEntry.mockResolvedValue({ id: 'rc-1', useCount: 1 });

    await processQueue();

    expect(mockedUpsertRateCardEntry).toHaveBeenCalledWith({
      name: 'Copper Pipe',
      unit: 'foot',
      unitPriceCents: 5200,
      trade: 'plumbing',
      source: 'imported',
    });
    expect(item.status).toBe('destroyed');
  });

  it('posts a typed rate-card upsert and maps alias units', async () => {
    const item = makeQueueItem({
      entityType: 'rate_card',
      entityId: 'rate-card:copper pipe|foot|plumbing',
      action: 'update',
      payloadJson: JSON.stringify({
        name: 'Copper Pipe',
        unit: 'per foot',
        unitPriceCents: 5200,
        trade: 'plumbing',
        source: 'typed',
      }),
    });
    queueItems = [item];
    mockedUpsertRateCardEntry.mockResolvedValue({ id: 'rc-1', useCount: 1 });

    await processQueue();

    expect(mockedUpsertRateCardEntry).toHaveBeenCalledWith({
      name: 'Copper Pipe',
      unit: 'foot',
      unitPriceCents: 5200,
      trade: 'plumbing',
      source: 'typed',
    });
    expect(item.status).toBe('destroyed');
  });

  it('retries a failed rate-card upsert with the same backoff as other queue items', async () => {
    const item = makeQueueItem({
      entityType: 'rate_card',
      entityId: 'rate-card:copper pipe|foot|',
      action: 'update',
      payloadJson: JSON.stringify({
        name: 'Copper Pipe',
        unit: 'foot',
        unitPriceCents: 4500,
        source: 'typed',
      }),
    });
    queueItems = [item];
    mockedUpsertRateCardEntry.mockRejectedValue(new Error('network down'));

    await processQueue();

    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(1);
    expect(item.nextRetryAt).toBeInstanceOf(Date);
  });

  it('deletes a rate-card row by id without posting an upsert', async () => {
    const item = makeQueueItem({
      entityType: 'rate_card',
      entityId: '11111111-1111-4111-8111-111111111111',
      action: 'delete',
      payloadJson: JSON.stringify({
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Copper Pipe',
      }),
    });
    queueItems = [item];
    mockedDeleteRateCardEntry.mockResolvedValue({ deleted: true });

    await processQueue();

    expect(mockedDeleteRateCardEntry).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(mockedUpsertRateCardEntry).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
  });

  it('uploads a pending still once the parent quote has a server id', async () => {
    const photoId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const serverPhotoId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      photosJson: JSON.stringify([
        {
          id: photoId,
          localUri: 'file:///docs/photos/q1/a.jpg',
          mime: 'image/jpeg',
          status: 'pending',
        },
      ]),
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'photo',
      entityId: 'q1',
      action: 'create',
      payloadJson: JSON.stringify({
        quoteLocalId: 'q1',
        photoId,
        filePath: 'file:///docs/photos/q1/a.jpg',
        mime: 'image/jpeg',
      }),
    });
    queueItems = [item];
    mockedUploadQuotePhoto.mockResolvedValue({
      photo: {
        id: serverPhotoId,
        clientId: photoId,
        mime: 'image/jpeg',
        roomId: null,
        lineClientId: null,
        uploaded: true,
      },
    });

    await processQueue();

    expect(mockedUploadQuotePhoto).toHaveBeenCalledWith('srv-q1', {
      filePath: 'file:///docs/photos/q1/a.jpg',
      clientId: photoId,
      mime: 'image/jpeg',
      roomId: null,
      lineClientId: null,
    });
    expect(item.status).toBe('destroyed');
    const stored = JSON.parse(quote.photosJson ?? '[]') as { status: string; serverId: string }[];
    expect(stored[0]!.status).toBe('uploaded');
    expect(stored[0]!.serverId).toBe(serverPhotoId);
  });

  it('keeps a photo pending when the parent quote has no server id yet', async () => {
    const quote = makeQuote({ id: 'q1', status: 'draft_local', serverId: null });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'photo',
      entityId: 'q1',
      action: 'create',
      payloadJson: JSON.stringify({
        quoteLocalId: 'q1',
        photoId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        filePath: 'file:///docs/a.jpg',
        mime: 'image/jpeg',
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUploadQuotePhoto).not.toHaveBeenCalled();
    expect(item.status).toBe('pending');
    expect(item.lastError).toMatch(/parent quote has no server ID yet/);
  });

  it('does not upload a still after it was removed from the local strip', async () => {
    const quote = makeQuote({
      id: 'q1',
      status: 'draft_local',
      serverId: 'srv-q1',
      photosJson: '[]',
    });
    quotes = [quote];
    const item = makeQueueItem({
      entityType: 'photo',
      entityId: 'q1',
      action: 'create',
      payloadJson: JSON.stringify({
        quoteLocalId: 'q1',
        photoId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        filePath: 'file:///docs/photos/q1/a.jpg',
        mime: 'image/jpeg',
      }),
    });
    queueItems = [item];

    await processQueue();

    expect(mockedUploadQuotePhoto).not.toHaveBeenCalled();
    expect(item.status).toBe('destroyed');
    expect(JSON.parse(quote.photosJson ?? '[]')).toEqual([]);
  });

  it('syncs a draft that was queued before its quote create in the same flush', async () => {
    const quote = makeQuote({ id: 'q1', status: 'draft_local', serverId: null, totalCents: 0 });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1', lineItemsJson: '[]' })];
    const draftItem = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      createdAt: new Date(1),
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 1, unitPriceCents: 100 }]),
        totalCents: 100,
      }),
    });
    const createItem = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'create',
      createdAt: new Date(2),
      payloadJson: JSON.stringify({ status: 'draft_local', totalCents: 0 }),
    });
    queueItems = [draftItem, createItem];
    mockedCreateQuoteOnServer.mockResolvedValue({
      id: 'srv-new',
      updatedAt: '2026-10-05T00:00:00.000Z',
    });
    mockedFetchQuote.mockRejectedValue(new Error('offline'));
    mockedUpdateQuoteOnServer.mockResolvedValue({ updatedAt: '2026-10-05T00:00:01.000Z' });

    await processQueue();

    expect(mockedCreateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(quote.serverId).toBe('srv-new');
    expect(draftItem.status).toBe('destroyed');
    expect(createItem.status).toBe('destroyed');
  });

  it('does not dead-letter a draft while its quote create is waiting to retry', async () => {
    const quote = makeQuote({ id: 'q1', status: 'draft_local', serverId: null });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    const createItem = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'create',
      createdAt: new Date(1),
      nextRetryAt: new Date(Date.now() + 60_000),
      payloadJson: JSON.stringify({ status: 'draft_local', totalCents: 0 }),
    });
    const draftItem = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      createdAt: new Date(2),
      payloadJson: JSON.stringify({ lineItemsJson: '[]', totalCents: 0 }),
    });
    queueItems = [createItem, draftItem];

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await processQueue();
    }

    expect(mockedCreateQuoteOnServer).not.toHaveBeenCalled();
    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(draftItem.status).toBe('pending');
    expect(draftItem.retryCount).toBe(0);
    expect(draftItem.status).not.toBe('dead_letter');
  });

  it('sends only the latest draft snapshot when an older update is still queued', async () => {
    const quote = makeQuote({ id: 'q1', status: 'draft_local', serverId: 'srv-q1' });
    quotes = [quote];
    drafts = [makeDraft({ id: 'd1', quoteId: 'q1' })];
    const older = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      createdAt: new Date(1),
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Pipe', quantity: 1, unitPriceCents: 100 }]),
        totalCents: 100,
      }),
    });
    const newer = makeQueueItem({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      createdAt: new Date(2),
      payloadJson: JSON.stringify({
        lineItemsJson: JSON.stringify([{ name: 'Valve', quantity: 1, unitPriceCents: 900 }]),
        totalCents: 900,
      }),
    });
    queueItems = [older, newer];
    mockedFetchQuote.mockRejectedValue(new Error('offline'));
    mockedUpdateQuoteOnServer.mockResolvedValue({ updatedAt: '2026-10-05T00:00:00.000Z' });

    await processQueue();

    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(1);
    expect(mockedUpdateQuoteOnServer.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ totalCents: 900 }),
    );
    expect(older.status).toBe('destroyed');
    expect(newer.status).toBe('destroyed');
  });

  it('replaces a pending draft payload when a newer edit is enqueued', async () => {
    mockedIsOnline.mockReturnValue(false);
    const quote = makeQuote({ id: 'q1', status: 'draft_local', serverId: 'srv-q1' });
    quotes = [quote];
    await enqueue({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payload: { lineItemsJson: '[{"name":"Pipe"}]', totalCents: 100 },
    });
    await enqueue({
      entityType: 'draft',
      entityId: 'd1',
      action: 'update',
      payload: { lineItemsJson: '[{"name":"Valve"}]', totalCents: 900 },
    });
    const live = queueItems.filter((item) => item.status !== 'destroyed');
    expect(live).toHaveLength(1);
    expect(JSON.parse(live[0]!.payloadJson).totalCents).toBe(900);
    expect(JSON.parse(live[0]!.payloadJson).lineItemsJson).toContain('Valve');
  });

  it('refreshes a 401 and finishes the item instead of parking it', async () => {
    quotes = [makeQuote({ id: 'q1', status: 'draft_local', serverId: 'srv-q1' })];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({ customerPhone: '555' }),
    });
    queueItems = [item];
    mockAuthState.refreshSession.mockResolvedValue(true);
    mockedUpdateQuoteOnServer
      .mockRejectedValueOnce({ status: 401, error: 'Unauthorized' })
      .mockResolvedValueOnce({ updatedAt: '2026-10-05T00:00:00.000Z' });

    await processQueue();

    expect(mockAuthState.refreshSession).toHaveBeenCalledTimes(1);
    expect(mockedUpdateQuoteOnServer).toHaveBeenCalledTimes(2);
    expect(item.status).toBe('destroyed');
    expect(item.retryCount).toBe(0);
  });

  it('does not let one permanent 400 block the next queued create', async () => {
    const bad = makeQueueItem({
      entityId: 'local-bad',
      createdAt: new Date(1),
      payloadJson: JSON.stringify({ name: '', unit: 'each', unitPriceCents: 100 }),
    });
    const good = makeQueueItem({
      entityId: 'local-good',
      createdAt: new Date(2),
      payloadJson: JSON.stringify({ name: 'Valve', unit: 'each', unitPriceCents: 100 }),
    });
    queueItems = [bad, good];
    mockedCreateCatalogItem
      .mockRejectedValueOnce({ status: 400, error: 'name is required' })
      .mockResolvedValueOnce({ id: 'srv-good' });

    await processQueue();

    expect(bad.status).toBe('dead_letter');
    expect(bad.retryCount).toBe(0);
    expect(bad.lastError).toBe('name is required');
    expect(good.status).toBe('destroyed');
    expect(mockedCreateCatalogItem).toHaveBeenCalledTimes(2);
  });

  it('does not upload queued work that belongs to another contractor', async () => {
    quotes = [makeQuote({ id: 'q1', status: 'draft_local', serverId: 'srv-q1' })];
    const item = makeQueueItem({
      entityType: 'quote',
      entityId: 'q1',
      action: 'update',
      payloadJson: JSON.stringify({ customerPhone: '555', _syncOwnerId: 'contractor-b' }),
    });
    queueItems = [item];
    mockAuthState.contractorId = 'contractor-a';

    await processQueue();

    expect(mockedUpdateQuoteOnServer).not.toHaveBeenCalled();
    expect(item.status).toBe('pending');
    expect(item.retryCount).toBe(0);
  });

  it('stamps unowned rows on logout so the next account cannot upload them', async () => {
    const item = makeQueueItem({
      entityType: 'rate_card',
      action: 'update',
      payloadJson: JSON.stringify({ name: 'Pipe', unit: 'foot', unitPriceCents: 100 }),
    });
    queueItems = [item];

    await retainQueuedWorkForContractor('contractor-a');
    mockAuthState.contractorId = 'contractor-b';
    await processQueue();

    expect(JSON.parse(item.payloadJson)._syncOwnerId).toBe('contractor-a');
    expect(mockedUpsertRateCardEntry).not.toHaveBeenCalled();
    expect(item.status).toBe('pending');
  });
});
