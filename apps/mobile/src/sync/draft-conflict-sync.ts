import { fetchQuote } from '../api/quotes';
import { database } from '../db';
import { Draft } from '../db/models/draft';
import { Quote } from '../db/models/quote';
import { applyServerQuoteInWrite, serverLineItemsJsonForContractor } from './apply-server-quote';
import {
  comparableLineItems,
  isDraftContentFork,
  isPreSendDraftStatus,
  type ComparableLine,
} from './draft-conflict';
import { isFrozenQuoteStatus } from './frozen-quote';
import {
  dropPendingQuoteDraftUpdatesInWrite,
  ensureNeedsReviewInWrite,
} from './draft-conflict-queue';
import {
  assignServerRevision,
  getServerRevision,
  rememberServerRevision,
  rememberServerRevisionIfAbsent,
} from './server-revision';
import { draftForkShouldHoldLocalLines, fieldHeld } from './local-dirty';

export type DraftForkOutcome = 'conflict' | 'clear' | 'skipped' | 'frozen';

/**
 * GET /quotes/:id and, on a true fork, apply server-as-truth then park needs_review.
 * Frozen post-send statuses apply the server snapshot and return `frozen` (no PUT).
 * Network failures return `skipped` so offline send/sync still proceeds.
 */
export async function fetchAndResolveDraftFork(args: {
  quote: Quote;
  draft: Draft;
  localLines: ComparableLine[];
}): Promise<DraftForkOutcome> {
  const serverId = args.quote.serverId;
  if (!serverId) return 'skipped';

  let remote;
  try {
    remote = await fetchQuote(serverId);
  } catch {
    return 'skipped';
  }

  rememberServerRevisionIfAbsent(serverId, args.quote.serverRevision);
  const lastKnownUpdatedAt = getServerRevision(serverId);

  if (isFrozenQuoteStatus(remote.quote.status)) {
    const lineItemsJson = await serverLineItemsJsonForContractor(
      args.quote.contractorId,
      remote.lineItems,
    );
    await database.write(async () => {
      await applyServerQuoteInWrite(args.quote, args.draft, remote.quote, lineItemsJson);
    });
    rememberServerRevision(serverId, remote.quote.updatedAt);
    return 'frozen';
  }

  if (
    draftForkShouldHoldLocalLines({
      frozen: false,
      linesHeld: fieldHeld(args.quote.id, args.quote.localDirty, 'lines'),
    })
  ) {
    return 'skipped';
  }

  const serverLines = comparableLineItems(remote.lineItems);
  const forked =
    isPreSendDraftStatus(remote.quote.status)
    && isDraftContentFork({
      lastKnownUpdatedAt,
      serverUpdatedAt: remote.quote.updatedAt,
      localLines: args.localLines,
      serverLines,
    });

  rememberServerRevision(serverId, remote.quote.updatedAt);
  if (!forked) {
    if (args.quote.serverRevision !== remote.quote.updatedAt) {
      await database.write(async () => {
        await args.quote.update((record) => {
          assignServerRevision(record, serverId, remote.quote.updatedAt);
        });
      });
    }
    return 'clear';
  }

  const lineItemsJson = await serverLineItemsJsonForContractor(
    args.quote.contractorId,
    remote.lineItems,
  );
  await database.write(async () => {
    await applyServerQuoteInWrite(args.quote, args.draft, remote.quote, lineItemsJson);
    await dropPendingQuoteDraftUpdatesInWrite(args.quote.id, args.draft.id);
    await ensureNeedsReviewInWrite(args.draft.id);
  });
  return 'conflict';
}

export async function adoptDecidedServerQuote(
  quote: Quote,
  draft: Draft | undefined,
): Promise<boolean> {
  const serverId = quote.serverId;
  if (!serverId) return false;
  try {
    const remote = await fetchQuote(serverId);
    if (!isFrozenQuoteStatus(remote.quote.status)) return false;
    if (draft) {
      const lineItemsJson = await serverLineItemsJsonForContractor(
        quote.contractorId,
        remote.lineItems,
      );
      await database.write(async () => {
        await applyServerQuoteInWrite(quote, draft, remote.quote, lineItemsJson);
      });
    } else {
      await database.write(async () => {
        await quote.update((record) => {
          record.status = remote.quote.status;
          assignServerRevision(record, serverId, remote.quote.updatedAt);
        });
      });
    }
    rememberServerRevision(serverId, remote.quote.updatedAt);
    return true;
  } catch {
    return false;
  }
}
