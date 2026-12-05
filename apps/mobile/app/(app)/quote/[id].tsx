import { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  ActivityIndicator,
  StyleSheet,
  ScrollView,
  Alert,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Q } from '@nozbe/watermelondb';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { database } from '../../../src/db';
import { Quote } from '../../../src/db/models/quote';
import { Draft } from '../../../src/db/models/draft';
import { fetchQuote, sendQuoteForApproval, QuoteLineItemResponse } from '../../../src/api/quotes';
import { approvalSendBody } from '../../../src/quotes/send-customer-quote';
import { isConflictError } from '../../../src/api/client';
import * as Clipboard from 'expo-clipboard';
import { QuoteDetail } from '../../../src/components/quotes/quote-detail';
import {
  FilledAction,
  QuoteActionBar,
  TextAction,
  quoteScrollPadding,
  useQuoteScreenChrome,
  type QuoteHandoff,
} from '../../../src/components/quotes/quote-screen-chrome';
import { isOnline } from '../../../src/sync/network-monitor';
import { useIsOnline } from '../../../src/sync/use-is-online';
import { useContractorLocale } from '../../../src/money/use-contractor-locale';
import {
  COPY_APPROVAL_LINK_LABEL,
  copyApprovalMessage,
  planAfterApprovalSend,
  planCopyApprovalLink,
} from '../../../src/quotes/copy-approval-link';
import {
  loadQuoteDetail,
  remoteLineItemsToDraftJson,
  type QuoteDetailSnapshot,
} from '../../../src/quotes/load-quote-detail';
import { serializeRooms } from '../../../src/quotes/rooms';
import { normalizePrivateNote } from '../../../src/quotes/private-notes';
import { mergeStoredPhotosWithServer, serializePhotos } from '../../../src/quotes/photos';
import { useAuthStore } from '../../../src/store/auth-store';
import {
  SHARE_QUOTE_ALERT_CANNOT,
  SHARE_QUOTE_ALERT_FAILED,
  SHARE_QUOTE_EMPTY,
  SHARE_QUOTE_FAILED,
  SHARE_QUOTE_LABEL,
  alertForFailedShare,
  hasCustomerFacingLines,
} from '../../../src/quotes/share-customer-quote';
import { shareCustomerQuoteAndMarkSent } from '../../../src/quotes/share-and-mark-sent';
import {
  TEXT_QUOTE_A11Y,
  TEXT_QUOTE_ALERT_CANNOT,
  TEXT_QUOTE_BUSY,
  TEXT_QUOTE_CANNOT_OPEN,
  TEXT_QUOTE_LABEL,
  textCustomerQuote,
} from '../../../src/quotes/text-customer-quote';
import { findQuoteRecord } from '../../../src/quotes/find-quote';
import {
  DUPLICATE_QUOTE_A11Y,
  DUPLICATE_QUOTE_FAILED_MESSAGE,
  DUPLICATE_QUOTE_FAILED_TITLE,
  DUPLICATE_QUOTE_HINT,
  DUPLICATE_QUOTE_LABEL,
  DUPLICATE_QUOTE_MISSING_MESSAGE,
  createDuplicateTapGuard,
  duplicateQuoteOnDevice,
  runDuplication,
} from '../../../src/quotes/duplicate-quote';
import { fieldHeld, quoteDetailPreserve, unsyncedLinesProtected } from '../../../src/sync/local-dirty';
import { shouldCopyDecidedServerStatus } from '../../../src/sync/sent-mark-hold';
import { SyncQueueItem } from '../../../src/db/models/sync-queue-item';
import { colors, spacing, typography } from '../../../src/theme/tokens';

export default function QuoteDetailScreen(): JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const contractor = useAuthStore((s) => s.contractor);
  const locale = useContractorLocale();
  const online = useIsOnline();
  const duplicateGuard = useRef(createDuplicateTapGuard()).current;
  const textingRef = useRef(false);

  const [quote, setQuote] = useState<QuoteDetailSnapshot | null>(null);
  const [lineItems, setLineItems] = useState<QuoteLineItemResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [handoff, setHandoff] = useState<QuoteHandoff>('idle');
  const [duplicating, setDuplicating] = useState(false);
  const [copyingLink, setCopyingLink] = useState(false);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function linesProtected(): Promise<boolean> {
      if (typeof id !== 'string') return false;
      try {
        const q = await database.get<Quote>('quotes').find(id);
        const drafts = await database.get<Draft>('drafts').query(Q.where('quote_id', id)).fetch();
        const queue = await database.get<SyncQueueItem>('sync_queue_items').query().fetch();
        return unsyncedLinesProtected({
          quoteId: id,
          localDirty: q.localDirty,
          draftIds: drafts.map((draft) => draft.id),
          queue: queue.map((item) => ({
            entityType: item.entityType,
            entityId: item.entityId,
            status: item.status,
          })),
        });
      } catch {
        return fieldHeld(id, null, 'lines');
      }
    }

    async function persistRemoteLineItems(
      items: QuoteLineItemResponse[],
    ): Promise<void> {
      if (await linesProtected()) return;
      const json = remoteLineItemsToDraftJson(items);
      const draftCollection = database.get<Draft>('drafts');
      const drafts = await draftCollection.query(Q.where('quote_id', id)).fetch();
      await database.write(async () => {
        if (drafts[0]) {
          await drafts[0].update((record) => {
            record.lineItemsJson = json;
          });
          return;
        }
        await draftCollection.create((record) => {
          record.quoteId = id;
          record.lineItemsJson = json;
        });
      });
    }

    async function load(): Promise<void> {
      const result = await loadQuoteDetail({
        findQuote: () => database.get<Quote>('quotes').find(id),
        findDrafts: () =>
          database.get<Draft>('drafts').query(Q.where('quote_id', id)).fetch(),
        fetchRemote: fetchQuote,
        isOnline,
        onLocalSnapshot: (local) => {
          if (cancelled || !local.quote) return;
          setQuote(local.quote);
          setLineItems(local.lineItems);
          setError('');
          setLoading(false);
        },
        persistRemoteLineItems,
        preserveLocal: async (local) => {
          const drafts = await database.get<Draft>('drafts').query(Q.where('quote_id', local.id)).fetch();
          let queue: SyncQueueItem[] = [];
          try {
            queue = await database.get<SyncQueueItem>('sync_queue_items').query().fetch();
          } catch {
            queue = [];
          }
          return quoteDetailPreserve({
            quoteId: local.id,
            localDirty: local.localDirty,
            draftIds: drafts.map((draft) => draft.id),
            queue: queue.map((item) => ({
              entityType: item.entityType,
              entityId: item.entityId,
              status: item.status,
            })),
          });
        },
        persistRemoteQuote: async (remoteQuote) => {
          try {
            const q = await database.get<Quote>('quotes').find(id);
            await database.write(async () => {
              await q.update((record) => {
                if (shouldCopyDecidedServerStatus(remoteQuote.status)) {
                  record.status = remoteQuote.status;
                }
                if (!fieldHeld(q.id, record.localDirty, 'privateNote')) {
                  record.privateNote = normalizePrivateNote(remoteQuote.privateNote);
                }
                if (!fieldHeld(q.id, record.localDirty, 'clientSentence')) {
                  record.clientSentence = remoteQuote.clientSentence ?? null;
                }
                if (!fieldHeld(q.id, record.localDirty, 'customerName')) {
                  record.customerName = remoteQuote.customerName ?? null;
                }
                if (!fieldHeld(q.id, record.localDirty, 'exclusions')) {
                  record.exclusions = remoteQuote.exclusions ?? null;
                }
                if (!fieldHeld(q.id, record.localDirty, 'rooms')) {
                  record.roomsJson = serializeRooms(remoteQuote.rooms ?? []);
                }
                record.photosJson = serializePhotos(
                  mergeStoredPhotosWithServer(q.photosJson, remoteQuote.photos ?? []),
                );
              });
            });
          } catch {
            // Local persist is best-effort; the in-memory snapshot still shows.
          }
        },
      });

      if (cancelled) return;

      if (!result.found || !result.quote) {
        setError(result.error ?? 'Quote not found');
        setLoading(false);
        return;
      }

      setQuote(result.quote);
      setLineItems(result.lineItems);
      setError(result.error ?? '');
      setLoading(false);
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const headerMenu = useQuoteScreenChrome({
    title: 'Quote Details',
    status: quote?.status ?? '',
    quoteId: typeof id === 'string' ? id : undefined,
  });

  async function handleSharePress(): Promise<void> {
    if (!quote || handoff !== 'idle') return;
    if (!hasCustomerFacingLines(lineItems)) {
      Alert.alert(SHARE_QUOTE_ALERT_CANNOT, SHARE_QUOTE_EMPTY);
      return;
    }
    setHandoff('file');
    try {
      const found = await findQuoteRecord(() =>
        database.get<Quote>('quotes').find(id),
      );
      const { share, marked } = await shareCustomerQuoteAndMarkSent(
        {
          customerPhone: quote.customerPhone,
          customerName: quote.customerName,
          totalCents: quote.totalCents,
          clientSentence: quote.clientSentence,
          exclusions: quote.exclusions,
          currencyCode: locale.currencyCode,
          vatPercent: locale.vatPercent,
          countryCode: locale.countryCode,
          privateNote: quote.privateNote,
          rooms: quote.rooms,
          photos: quote.photos,
          lineItems,
        },
        found.ok ? found.record : null,
        {
          displayName: contractor?.displayName,
          trade: contractor?.trade,
          phone: contractor?.phone,
          email: contractor?.email,
          quoteId: id,
          issuedAt: quote.createdAt,
          approvalUrl: found.ok ? found.record.approvalUrl : null,
        },
      );
      if (!share.ok) {
        const alert = alertForFailedShare(share);
        Alert.alert(alert.title, alert.message);
        return;
      }
      if (marked === 'sent' && found.ok) {
        setQuote((prev) =>
          prev
            ? {
                ...prev,
                status: found.record.status,
                sentAt: found.record.sentAt?.toISOString() ?? prev.sentAt,
              }
            : prev,
        );
      }
    } catch {
      Alert.alert(SHARE_QUOTE_ALERT_FAILED, SHARE_QUOTE_FAILED);
    } finally {
      setHandoff('idle');
    }
  }

  async function handleTextQuotePress(): Promise<void> {
    if (!quote || handoff !== 'idle' || textingRef.current) return;
    textingRef.current = true;
    setHandoff('text');
    try {
      const found = await findQuoteRecord(() => database.get<Quote>('quotes').find(id));
      const record = found.ok ? found.record : null;
      const serverId = record?.serverId?.trim() ?? '';
      const result = await textCustomerQuote({
        source: {
          customerPhone: quote.customerPhone,
          customerName: quote.customerName,
          totalCents: quote.totalCents,
          clientSentence: quote.clientSentence,
          exclusions: quote.exclusions,
          currencyCode: locale.currencyCode,
          vatPercent: locale.vatPercent,
          countryCode: locale.countryCode,
          privateNote: quote.privateNote,
          rooms: quote.rooms,
          photos: quote.photos,
          lineItems,
        },
        quote: record,
        online,
        storedUrl: record?.approvalUrl ?? null,
        syncDraft: serverId === '' ? null : async () => serverId,
        rememberUrl: async (url) => {
          if (!record || record.approvalUrl === url) return;
          await database.write(async () => {
            await record.update((row) => {
              row.approvalUrl = url;
            });
          });
        },
      });
      if (!result.ok) {
        Alert.alert(result.title, result.message);
        return;
      }
      if (result.marked === 'sent' && record) {
        setQuote((prev) =>
          prev
            ? {
                ...prev,
                status: record.status,
                sentAt: record.sentAt?.toISOString() ?? prev.sentAt,
              }
            : prev,
        );
      }
    } catch {
      Alert.alert(TEXT_QUOTE_ALERT_CANNOT, TEXT_QUOTE_CANNOT_OPEN);
    } finally {
      textingRef.current = false;
      setHandoff('idle');
    }
  }

  async function handleCopyApprovalLink(): Promise<void> {
    if (!id || copyingLink) return;
    setCopyingLink(true);
    setCopyMessage(null);
    try {
      const found = await findQuoteRecord(() => database.get<Quote>('quotes').find(id));
      const record = found.ok ? found.record : null;
      const plan = planCopyApprovalLink({
        storedUrl: record?.approvalUrl,
        serverId: record?.serverId,
        online,
      });
      if (plan.action === 'copy') {
        await Clipboard.setStringAsync(plan.url);
        setCopyMessage(copyApprovalMessage(plan));
        return;
      }
      if (plan.action !== 'request' || !record?.serverId) {
        setCopyMessage(copyApprovalMessage(plan));
        return;
      }
      try {
        const sent = await sendQuoteForApproval(
          record.serverId,
          approvalSendBody(quote?.customerPhone),
        );
        const after = planAfterApprovalSend({ approvalUrl: sent.approvalUrl });
        if (after.action === 'copy') {
          await database.write(async () => {
            await record.update((row) => {
              row.approvalUrl = after.url;
            });
          });
          await Clipboard.setStringAsync(after.url);
        }
        setCopyMessage(copyApprovalMessage(after));
      } catch (error) {
        const after = planAfterApprovalSend({ alreadyIssued: isConflictError(error) });
        setCopyMessage(copyApprovalMessage(after));
      }
    } catch {
      setCopyMessage(copyApprovalMessage({ action: 'failed' }));
    } finally {
      setCopyingLink(false);
    }
  }

  async function handleDuplicatePress(): Promise<void> {
    if (!id) return;
    try {
      await runDuplication(duplicateGuard, async () => {
        setDuplicating(true);
        try {
          const created = await duplicateQuoteOnDevice({
            sourceQuoteId: id,
            contractorId: contractor?.id ?? '',
          });
          if (!created.ok) {
            Alert.alert(DUPLICATE_QUOTE_FAILED_TITLE, DUPLICATE_QUOTE_MISSING_MESSAGE);
            return;
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          router.push(`/draft/${created.quoteId}` as any);
        } finally {
          setDuplicating(false);
        }
      });
    } catch {
      Alert.alert(DUPLICATE_QUOTE_FAILED_TITLE, DUPLICATE_QUOTE_FAILED_MESSAGE);
    }
  }

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={colors.accent} />
        {headerMenu}
      </View>
    );
  }

  if (error && lineItems.length === 0) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorText}>{error}</Text>
        {headerMenu}
      </View>
    );
  }

  if (!quote) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorText}>Quote not found</Text>
        {headerMenu}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.content, { paddingBottom: quoteScrollPadding(insets.bottom) }]}
      >
        <QuoteDetail
          quote={{
            status: quote.status,
            customerPhone: quote.customerPhone,
            totalCents: quote.totalCents,
            createdAt: quote.createdAt,
            sentAt: quote.sentAt,
            privateNote: quote.privateNote,
            clientSentence: quote.clientSentence,
            customerName: quote.customerName,
            exclusions: quote.exclusions,
            rooms: quote.rooms,
            photos: quote.photos,
          }}
          lineItems={lineItems}
        />
        {copyMessage ? <Text style={styles.copyMessage}>{copyMessage}</Text> : null}
      </ScrollView>
      <QuoteActionBar bottomInset={insets.bottom}>
        <FilledAction
          testID="quote-share"
          slot="primary"
          label={SHARE_QUOTE_LABEL}
          onPress={() => { void handleSharePress(); }}
          disabled={handoff !== 'idle'}
        />
        {quote.status === 'sent' ? (
          <TextAction
            slot="copyApprovalLink"
            label={copyingLink ? 'Copying…' : COPY_APPROVAL_LINK_LABEL}
            accessibilityLabel={COPY_APPROVAL_LINK_LABEL}
            onPress={() => { void handleCopyApprovalLink(); }}
            disabled={copyingLink || handoff !== 'idle'}
          />
        ) : null}
        <TextAction
          testID="quote-text-quote"
          slot="textQuote"
          label={handoff === 'text' ? TEXT_QUOTE_BUSY : TEXT_QUOTE_LABEL}
          accessibilityLabel={TEXT_QUOTE_A11Y}
          onPress={() => { void handleTextQuotePress(); }}
          disabled={handoff !== 'idle' || copyingLink || duplicating}
        />
        <TextAction
          slot="duplicate"
          label={DUPLICATE_QUOTE_LABEL}
          accessibilityLabel={DUPLICATE_QUOTE_A11Y}
          accessibilityHint={DUPLICATE_QUOTE_HINT}
          onPress={() => { void handleDuplicatePress(); }}
          disabled={duplicating || handoff !== 'idle'}
        />
      </QuoteActionBar>
      {headerMenu}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.dominant,
  },
  content: {
    paddingBottom: spacing.xl,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.dominant,
  },
  errorText: {
    fontSize: typography.body.fontSize,
    fontWeight: typography.body.fontWeight,
    lineHeight: typography.body.lineHeight,
    color: colors.mutedText,
    textAlign: 'center',
  },
  copyMessage: {
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    fontSize: typography.label.fontSize,
    lineHeight: typography.label.lineHeight,
    color: colors.mutedText,
  },
});
