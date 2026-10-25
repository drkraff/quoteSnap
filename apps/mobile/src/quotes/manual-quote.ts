import { database } from '../db';
import { Draft } from '../db/models/draft';
import { Quote } from '../db/models/quote';
import { enqueue } from '../sync/sync-queue';

export async function createOfflineTypedQuote(contractorId: string): Promise<string> {
  const quoteCollection = database.get<Quote>('quotes');
  const draftCollection = database.get<Draft>('drafts');
  let newQuoteId = '';
  await database.write(async () => {
    const newQuote = await quoteCollection.create((record) => {
      record.contractorId = contractorId;
      record.status = 'draft_local';
      record.totalCents = 0;
      record.isArchived = false;
    });
    newQuoteId = newQuote.id;
    await draftCollection.create((record) => {
      record.quoteId = newQuote.id;
      record.lineItemsJson = '[]';
    });
  });
  await enqueue({
    entityType: 'quote',
    entityId: newQuoteId,
    action: 'create',
    payload: { status: 'draft_local', totalCents: 0 },
  });
  return newQuoteId;
}
