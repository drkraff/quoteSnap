import * as fc from 'fast-check';
import { FROZEN_QUOTE_STATUSES, isFrozenQuoteStatus } from '../sync/frozen-quote';
import {
  assignDuplicateQuoteRecord,
  buildDuplicateDraft,
  duplicateQuoteEnqueuePlan,
  type DuplicateDraft,
  type DuplicateLocalQuoteFields,
  type DuplicateLock,
  type DuplicateQuoteSource,
} from './duplicate-quote';

jest.mock('../db', () => ({
  database: {
    write: jest.fn(),
    get: jest.fn(),
  },
}));

jest.mock('../sync/sync-queue', () => ({
  enqueue: jest.fn(),
}));

const duplicateDraftCarriesNoLock: DuplicateDraft extends DuplicateLock ? true : false = true;

const sentAtArb: fc.Arbitrary<Date | string | number | null> = fc.oneof(
  fc.constant(null),
  fc.date({
    min: new Date('2020-01-01T00:00:00.000Z'),
    max: new Date('2030-01-01T00:00:00.000Z'),
  }),
  fc
    .date({
      min: new Date('2020-01-01T00:00:00.000Z'),
      max: new Date('2030-01-01T00:00:00.000Z'),
    })
    .map((date) => date.toISOString()),
  fc.integer({ min: 0, max: 2_000_000_000_000 }),
);

const statusArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...FROZEN_QUOTE_STATUSES),
  fc.string({ maxLength: 24 }),
);

const sourceArb: fc.Arbitrary<DuplicateQuoteSource> = fc.record({
  status: statusArb,
  sentAt: sentAtArb,
  isArchived: fc.boolean(),
  serverId: fc.oneof(fc.constant<string | null>(null), fc.string({ maxLength: 20 })),
});

const sentAtDate = new Date('2026-03-01T00:00:00.000Z');

const sourceExamples: DuplicateQuoteSource[][] = [
  [{ status: 'sent', sentAt: null }],
  [{ status: 'sent', sentAt: sentAtDate }],
  ...FROZEN_QUOTE_STATUSES.map((status) => [{ status, sentAt: sentAtDate }]),
  [{ status: 'not-a-real-status', sentAt: null }],
];

function blankSentRecord(): DuplicateLocalQuoteFields {
  return {
    contractorId: '',
    status: 'sent',
    totalCents: 1,
    isArchived: true,
    customerPhone: '+1999',
    privateNote: 'old',
    clientSentence: 'old sentence',
    customerName: 'old name',
    exclusions: 'old exclusions',
    roomsJson: 'old',
    photosJson: 'old-photos',
    serverId: '77777777-7777-4777-8777-777777777777',
    sentAt: new Date('2020-01-01T00:00:00.000Z'),
    voiceJobId: 'job',
    aiFailureStage: 'asr',
    followedUpAt: new Date('2020-01-02T00:00:00.000Z'),
    followUpDismissed: true,
  };
}

describe('duplicate lock', () => {
  it('copies an unlocked draft from a frozen source and leaves the source alone', () => {
    expect(duplicateDraftCarriesNoLock).toBe(true);

    fc.assert(
      fc.property(sourceArb, (source) => {
        const statusBefore = source.status;
        const sentAtBefore = source.sentAt;
        const draft = buildDuplicateDraft(source, () => 'id-1');
        expect(duplicateDraftCarriesNoLock).toBe(true);
        expect(draft.status).toBe('draft_local');
        expect(draft.sentAt).toBeNull();
        expect(draft.approvedAt).toBeNull();
        expect(draft.declinedAt).toBeNull();
        expect(draft.serverId).toBeNull();
        expect(draft.isArchived).toBe(false);
        expect(isFrozenQuoteStatus(draft.status)).toBe(false);
        expect(source.status).toBe(statusBefore);
        expect(source.sentAt).toBe(sentAtBefore);

        const record = blankSentRecord();
        expect(record.status).toBe('sent');
        assignDuplicateQuoteRecord(record, 'contractor-1', draft);
        expect(record.status).toBe('draft_local');
        expect(record.sentAt).toBeNull();
        assignDuplicateQuoteRecord(record, 'contractor-1', draft);
        expect(record.status).toBe('draft_local');
        expect(record.sentAt).toBeNull();

        const plan = duplicateQuoteEnqueuePlan({
          quoteId: 'copy-1',
          draftId: 'draft-1',
          sourceQuoteId: 'source-1',
          draft,
        });
        expect(plan.quoteCreate.payload.status).toBe('draft_local');
        expect('sentAt' in plan.quoteCreate.payload).toBe(false);
      }),
      { examples: sourceExamples },
    );
  });
});
