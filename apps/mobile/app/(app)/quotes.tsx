import { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  Pressable,
  StyleSheet,
  SafeAreaView,
  Alert,
} from 'react-native';
import { useRouter, useNavigation } from 'expo-router';
import { Q } from '@nozbe/watermelondb';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { database } from '../../src/db';
import { Quote } from '../../src/db/models/quote';
import { Draft } from '../../src/db/models/draft';
import { SyncQueueItem } from '../../src/db/models/sync-queue-item';
import { enqueue } from '../../src/sync/sync-queue';
import { useContractorLocale } from '../../src/money/use-contractor-locale';
import { useAuthStore } from '../../src/store/auth-store';
import { QuoteRow } from '../../src/components/quotes/quote-row';
import { QuotesEmptyState } from '../../src/components/quotes/empty-state';
import {
  FollowUpEmptyState,
  FollowUpFilterChip,
  FollowUpRow,
} from '../../src/components/quotes/follow-up-list';
import { QuotesListModeToggle } from '../../src/components/quotes/list-mode-toggle';
import { SyncStatusLine } from '../../src/components/sync/sync-status-line';
import { DraftReadyToast } from '../../src/components/voice/draft-ready-toast';
import { useIsOnline } from '../../src/sync/use-is-online';
import { colors, radius, spacing, typography } from '../../src/theme/tokens';
import {
  QUOTES_DOCK_GAP_DP,
  QUOTES_DOCK_SIDE_INSET_DP,
  QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP,
  QUOTES_RECORD_LABEL,
  QUOTES_RECORD_TEST_ID,
  QUOTES_TYPE_LINK_MIN_HEIGHT_DP,
  quotesListPaddingBottomDp,
  quotesRecordRoute,
} from '../../src/quotes/quotes-record-cta';
import { getVoiceStatus, getDraftLineItems } from '../../src/api/voice';
import { fetchQuote } from '../../src/api/quotes';
import { rememberServerRevision } from '../../src/sync/server-revision';
import { fieldHeld, unsyncedLinesProtected } from '../../src/sync/local-dirty';
import { quotePressTarget } from '../../src/quotes/status-display';
import {
  ARCHIVE_QUOTE_CONFIRM_MESSAGE,
  ARCHIVE_QUOTE_CONFIRM_TITLE,
  UNARCHIVE_QUOTE_CONFIRM_MESSAGE,
  UNARCHIVE_QUOTE_CONFIRM_TITLE,
  archiveQuoteSyncPayload,
  unarchiveQuoteSyncPayload,
} from '../../src/quotes/archive-quote';
import {
  DELETE_LOCAL_QUOTE_CONFIRM_MESSAGE,
  DELETE_LOCAL_QUOTE_CONFIRM_TITLE,
  canHardDeleteLocalQuote,
  draftLineItemsJsonByQuoteId,
  hardDeleteEmptyLocalQuote,
  lineItemsJsonForQuoteListSwipe,
  quoteListHardDeleteGateKey,
  quoteRowSwipeAction,
} from '../../src/quotes/delete-local-quote';
import {
  ACTIVE_QUOTES_HEADER_TITLE,
  ARCHIVED_QUOTES_HEADER_TITLE,
  type QuotesListMode,
} from '../../src/quotes/list-mode';
import {
  draftFailedLocalFields,
  draftReadyLocalFields,
  QUOTE_LIST_OBSERVE_COLUMNS,
  quoteListRenderKey,
} from '../../src/quotes/quote-list-observe';
import {
  pollOneAiProcessingQuote,
  shouldPollAiProcessing,
  shouldRunQuotesAiPoller,
} from '../../src/quotes/poll-ai-processing';
import { assignStoredAiFailureStage } from '../../src/quotes/ai-failed-recovery';
import { audioRetryInFlight } from '../../src/quotes/retry-voice-quote';
import { useResumeAfterCrashPrompt } from '../../src/quotes/use-resume-prompt';
import { parseLineItems, serializeLineItems } from '../../src/utils/line-items';
import {
  assignRoomPhotosToNearestLine,
  parsePhotosJson,
  serializePhotos,
} from '../../src/quotes/photos';
import {
  FOLLOW_UP_FILTER_LABEL,
  applyDismissFollowUp,
  applyMarkFollowedUp,
  followUpRowView,
  quotesNeedingFollowUp,
} from '../../src/quotes/follow-up';
import {
  applyFollowUpNotification,
  createOptionalExpoNotificationScheduler,
  planFollowUpNotification,
} from '../../src/quotes/follow-up-notification';
import {
  DUPLICATE_QUOTE_FAILED_MESSAGE,
  DUPLICATE_QUOTE_FAILED_TITLE,
  DUPLICATE_QUOTE_MISSING_MESSAGE,
  createDuplicateTapGuard,
  duplicateQuoteOnDevice,
  runDuplication,
} from '../../src/quotes/duplicate-quote';

const followUpScheduler = createOptionalExpoNotificationScheduler();

// Tab bar height constant (safe default for both iOS/Android)
const TAB_BAR_HEIGHT = 56;

export default function QuotesScreen(): JSX.Element {
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [listMode, setListMode] = useState<QuotesListMode>('active');
  const [followUpOnly, setFollowUpOnly] = useState(false);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [draftJsonByQuoteId, setDraftJsonByQuoteId] = useState<Record<string, string> | null>(
    null,
  );
  const [isCreating, setIsCreating] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const duplicateGuard = useRef(createDuplicateTapGuard()).current;
  const [readyDraftId, setReadyDraftId] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const online = useIsOnline();
  const locale = useContractorLocale();
  const showArchived = listMode === 'archived';
  const followUpMode = followUpOnly && !showArchived;
  const now = new Date();
  const followUpQuotes = showArchived ? [] : quotesNeedingFollowUp(quotes, now);
  const visibleQuotes = followUpMode ? followUpQuotes : quotes;
  const navigateResume = useCallback((href: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    router.push(href as any);
  }, [router]);
  useResumeAfterCrashPrompt(navigateResume);

  useEffect(() => {
    navigation.setOptions({
      headerTitle: showArchived
        ? ARCHIVED_QUOTES_HEADER_TITLE
        : followUpMode
          ? FOLLOW_UP_FILTER_LABEL
          : ACTIVE_QUOTES_HEADER_TITLE,
    });
  }, [navigation, showArchived, followUpMode]);

  useEffect(() => {
    if (showArchived) return;
    for (const quote of quotes) {
      const plan = planFollowUpNotification(
        {
          status: quote.status,
          sentAt: quote.sentAt,
          followedUpAt: quote.followedUpAt,
          isArchived: quote.isArchived,
          followUpDismissed: quote.followUpDismissed,
        },
        new Date(),
      );
      void applyFollowUpNotification(followUpScheduler, quote.id, plan).catch(() => {
        // The list is the reminder. A missing local notification must not block it.
      });
    }
  }, [quotes, showArchived]);

  useEffect(() => {
    const contractorId = useAuthStore.getState().contractor?.id ?? '';
    const archiveClause = showArchived
      ? Q.where('is_archived', true)
      : Q.or(Q.where('is_archived', false), Q.where('is_archived', null));
    const subscription = database
      .get<Quote>('quotes')
      .query(
        Q.where('contractor_id', contractorId),
        archiveClause,
        Q.sortBy('created_at', 'desc'),
      )
      .observeWithColumns(QUOTE_LIST_OBSERVE_COLUMNS)
      .subscribe(setQuotes);
    return () => subscription.unsubscribe();
  }, [showArchived]);

  // Swipe Delete must see draft JSON (named $0 lines are not empty junk).
  useEffect(() => {
    const subscription = database
      .get<Draft>('drafts')
      .query()
      .observeWithColumns(['line_items_json'])
      .subscribe((drafts) => {
        setDraftJsonByQuoteId(draftLineItemsJsonByQuoteId(drafts));
      });
    return () => subscription.unsubscribe();
  }, []);

  // Polling for ai_processing quotes (job id, or serverId so we can recover one)
  useEffect(() => {
    const processingQuotes = quotes.filter(shouldPollAiProcessing);

    if (!shouldRunQuotesAiPoller(quotes, online)) {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      return;
    }

    async function pollProcessing(): Promise<void> {
      let queueItems: SyncQueueItem[] = [];
      try {
        queueItems = await database.get<SyncQueueItem>('sync_queue_items').query().fetch();
      } catch {
        queueItems = [];
      }
      for (const q of processingQuotes) {
        try {
          const outcome = await pollOneAiProcessingQuote(
            {
              id: q.id,
              status: q.status,
              serverId: q.serverId,
              voiceJobId: q.voiceJobId,
            },
            {
              getVoiceStatus,
              fetchQuote,
              getDraftLineItems,
              async markDraftReady(_quote, lineItemsJson, clientSentence, roomsJson, exclusions) {
                const ready = draftReadyLocalFields(lineItemsJson);
                const assigned = assignRoomPhotosToNearestLine(
                  parsePhotosJson(q.photosJson),
                  parseLineItems(lineItemsJson),
                );
                const nextLineJson = serializeLineItems(assigned.items);
                await database.write(async () => {
                  const draftCollection = database.get<Draft>('drafts');
                  const drafts = await draftCollection.query(Q.where('quote_id', q.id)).fetch();
                  const holdLines = unsyncedLinesProtected({
                    quoteId: q.id,
                    localDirty: q.localDirty,
                    draftIds: drafts.map((draft) => draft.id),
                    queue: queueItems.map((item) => ({
                      entityType: item.entityType,
                      entityId: item.entityId,
                      status: item.status,
                    })),
                  });
                  // Write line items JSON to the draft record BEFORE updating quote status
                  if (!holdLines && drafts.length > 0) {
                    const draft = drafts[0]!;
                    await draft.update((d) => {
                      d.lineItemsJson = nextLineJson;
                    });
                  }
                  await q.update((r) => {
                    r.status = ready.status;
                    if (!holdLines) {
                      r.totalCents = ready.totalCents;
                    }
                    assignStoredAiFailureStage(r, ready.status);
                    r.photosJson = serializePhotos(assigned.photos);
                    if (clientSentence !== undefined && !fieldHeld(q.id, r.localDirty, 'clientSentence')) {
                      r.clientSentence = clientSentence;
                    }
                    if (exclusions && !fieldHeld(q.id, r.localDirty, 'exclusions')) {
                      r.exclusions = exclusions;
                    }
                    if (roomsJson && !fieldHeld(q.id, r.localDirty, 'rooms')) {
                      r.roomsJson = roomsJson;
                    }
                  });
                });
              },
              async markFailed(_quote, lineItemsJson, clientSentence, roomsJson, failureStage, exclusions) {
                const failed = draftFailedLocalFields(lineItemsJson);
                await database.write(async () => {
                  const draftCollection = database.get<Draft>('drafts');
                  const drafts = await draftCollection.query(Q.where('quote_id', q.id)).fetch();
                  const holdLines = unsyncedLinesProtected({
                    quoteId: q.id,
                    localDirty: q.localDirty,
                    draftIds: drafts.map((draft) => draft.id),
                    queue: queueItems.map((item) => ({
                      entityType: item.entityType,
                      entityId: item.entityId,
                      status: item.status,
                    })),
                  });
                  if (!holdLines && drafts.length > 0) {
                    await drafts[0]!.update((d) => {
                      d.lineItemsJson = lineItemsJson;
                    });
                  }
                  await q.update((r) => {
                    r.status = failed.status;
                    if (!holdLines) {
                      r.totalCents = failed.totalCents;
                    }
                    assignStoredAiFailureStage(r, failed.status, failureStage);
                    if (clientSentence !== undefined && !fieldHeld(q.id, r.localDirty, 'clientSentence')) {
                      r.clientSentence = clientSentence;
                    }
                    if (exclusions && !fieldHeld(q.id, r.localDirty, 'exclusions')) {
                      r.exclusions = exclusions;
                    }
                    if (roomsJson && !fieldHeld(q.id, r.localDirty, 'rooms')) {
                      r.roomsJson = roomsJson;
                    }
                  });
                });
              },
              async stampVoiceJobId(_quote, jobId) {
                await database.write(async () => {
                  await q.update((r) => {
                    r.voiceJobId = jobId;
                  });
                });
              },
            },
            {
              audioRetryInFlight: audioRetryInFlight(queueItems, q.id),
            },
          );
          if (outcome === 'draft_ready') {
            setReadyDraftId(q.id);
            const serverId = q.serverId;
            if (serverId) {
              void fetchQuote(serverId)
                .then(async (remote) => {
                  rememberServerRevision(serverId, remote.quote.updatedAt);
                  try {
                    await database.write(async () => {
                      await q.update((record) => {
                        record.serverRevision = remote.quote.updatedAt;
                      });
                    });
                  } catch {
                    // The map has this observation. The next hydrate writes the column.
                  }
                })
                .catch(() => {
                  // Offline — next hydrate/GET will stamp the revision.
                });
            }
          }
        } catch {
          // Network / DB error — will retry next poll
        }
      }
      pollTimerRef.current = setTimeout(() => { void pollProcessing(); }, 1500);
    }

    pollTimerRef.current = setTimeout(() => { void pollProcessing(); }, 1500);

    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [quotes, online]);

  function handleQuotePress(quote: Quote): void {
    const target = quotePressTarget(quote.status);
    if (target === 'none') return;

    if (target === 'draft') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      router.push(`/draft/${quote.id}` as any);
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    router.push(`/quote/${quote.id}` as any);
  }

  function confirmArchiveQuote(quote: Quote): void {
    Alert.alert(ARCHIVE_QUOTE_CONFIRM_TITLE, ARCHIVE_QUOTE_CONFIRM_MESSAGE, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Archive',
        style: 'destructive',
        onPress: () => {
          void persistArchiveFlag(quote, true);
        },
      },
    ]);
  }

  function confirmUnarchiveQuote(quote: Quote): void {
    Alert.alert(UNARCHIVE_QUOTE_CONFIRM_TITLE, UNARCHIVE_QUOTE_CONFIRM_MESSAGE, [
      { text: 'Keep archived', style: 'cancel' },
      {
        text: 'Unarchive',
        onPress: () => {
          void persistArchiveFlag(quote, false);
        },
      },
    ]);
  }

  function confirmDeleteLocalQuote(quote: Quote): void {
    Alert.alert(DELETE_LOCAL_QUOTE_CONFIRM_TITLE, DELETE_LOCAL_QUOTE_CONFIRM_MESSAGE, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void handleDeleteLocalQuote(quote);
        },
      },
    ]);
  }

  async function handleDeleteLocalQuote(quote: Quote): Promise<void> {
    try {
      const drafts = await database.get<Draft>('drafts').query(Q.where('quote_id', quote.id)).fetch();
      const queueByQuoteId = await database
        .get<SyncQueueItem>('sync_queue_items')
        .query(Q.where('entity_id', quote.id))
        .fetch();
      const queueByDraftId: SyncQueueItem[] = [];
      for (const draft of drafts) {
        const items = await database
          .get<SyncQueueItem>('sync_queue_items')
          .query(Q.where('entity_id', draft.id))
          .fetch();
        queueByDraftId.push(...items);
      }
      await hardDeleteEmptyLocalQuote({
        quote,
        drafts,
        queueItems: [...queueByQuoteId, ...queueByDraftId],
        write: (work) => database.write(work),
      });
    } catch {
      // Stay on the list; swipe again to retry
    }
  }

  async function persistArchiveFlag(quote: Quote, isArchived: boolean): Promise<void> {
    try {
      await database.write(async () => {
        await quote.update((record) => {
          record.isArchived = isArchived;
          record.updatedAt = new Date();
        });
      });
      if (isArchived) {
        const plan = planFollowUpNotification(
          {
            status: quote.status,
            sentAt: quote.sentAt,
            followedUpAt: quote.followedUpAt,
            followUpDismissed: quote.followUpDismissed,
            isArchived: true,
          },
          new Date(),
        );
        void applyFollowUpNotification(followUpScheduler, quote.id, plan).catch(() => {
          // Archive already saved. A leftover local alarm is not the list.
        });
      }
      await enqueue({
        entityType: 'quote',
        entityId: quote.id,
        action: 'update',
        payload: isArchived ? archiveQuoteSyncPayload() : unarchiveQuoteSyncPayload(),
      });
    } catch {
      // Stay on the list; swipe again to retry
    }
  }

  async function handleDuplicateQuote(quote: Quote): Promise<void> {
    try {
      await runDuplication(duplicateGuard, async () => {
        setDuplicating(true);
        try {
          const created = await duplicateQuoteOnDevice({
            sourceQuoteId: quote.id,
            contractorId: useAuthStore.getState().contractor?.id ?? '',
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

  async function handleManualQuotePress(): Promise<void> {
    if (isCreating) return;
    setIsCreating(true);
    try {
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      const quoteCollection = database.get<Quote>('quotes');
      const draftCollection = database.get<Draft>('drafts');
      let newQuoteId: string = '';
      await database.write(async () => {
        const newQuote = await quoteCollection.create((r) => {
          r.contractorId = contractorId;
          r.status = 'draft_local';
          r.totalCents = 0;
          r.isArchived = false;
        });
        newQuoteId = newQuote.id;
        await draftCollection.create((r) => {
          r.quoteId = newQuote.id;
          r.lineItemsJson = '[]';
        });
      });
      await enqueue({
        entityType: 'quote',
        entityId: newQuoteId,
        action: 'create',
        payload: { status: 'draft_local', totalCents: 0 },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      router.push(`/draft/${newQuoteId}` as any);
    } finally {
      setIsCreating(false);
    }
  }

  async function markFollowedUp(quote: Quote): Promise<void> {
    try {
      const markedAt = new Date();
      await database.write(async () => {
        await quote.update((record) => {
          applyMarkFollowedUp(record, markedAt);
        });
      });
    } catch {
      // Stay on the list; tap again to retry. Local columns only — no sync PUT.
    }
  }

  async function dismissFollowUp(quote: Quote): Promise<void> {
    try {
      await database.write(async () => {
        await quote.update((record) => {
          applyDismissFollowUp(record);
        });
      });
    } catch {
      // Stay on the list; tap again to retry. Local columns only — no sync PUT.
    }
  }

  function swipeHandlerFor(action: ReturnType<typeof quoteRowSwipeAction>): (quote: Quote) => void {
    if (action === 'delete') return confirmDeleteLocalQuote;
    if (action === 'unarchive') return confirmUnarchiveQuote;
    return confirmArchiveQuote;
  }

  const dockVisible = !showArchived && !followUpMode;
  const listPaddingBottom = quotesListPaddingBottomDp({
    bottomInsetDp: insets.bottom,
    tabBarDp: TAB_BAR_HEIGHT,
    dockVisible,
  });

  return (
    <SafeAreaView style={styles.container}>
      <FlatList
        data={visibleQuotes}
        extraData={`${quoteListRenderKey(quotes, online)}:${quoteListHardDeleteGateKey(
          quotes,
          draftJsonByQuoteId,
        )}:${followUpMode ? 'follow' : 'all'}`}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => {
          if (followUpMode) {
            const view = followUpRowView({
              customerName: item.customerName,
              customerPhone: item.customerPhone,
              totalCents: item.totalCents,
              sentAt: item.sentAt,
              now,
              currency: locale.currencyCode,
            });
            if (!view) return null;
            return (
              <FollowUpRow
                view={view}
                onPress={() => handleQuotePress(item)}
                onMarkFollowedUp={() => { void markFollowedUp(item); }}
                onDismiss={() => { void dismissFollowUp(item); }}
              />
            );
          }
          const swipeAction = quoteRowSwipeAction(
            listMode,
            canHardDeleteLocalQuote({
              serverId: item.serverId,
              status: item.status,
              totalCents: item.totalCents,
              lineItemsJson: lineItemsJsonForQuoteListSwipe(draftJsonByQuoteId, item.id),
            }),
          );
          return (
            <QuoteRow
              quote={item}
              online={online}
              onPress={handleQuotePress}
              swipeAction={swipeAction}
              onSwipeAction={swipeHandlerFor(swipeAction)}
              onDuplicate={(row) => { void handleDuplicateQuote(row); }}
              duplicateDisabled={duplicating}
            />
          );
        }}
        ListHeaderComponent={
          <>
            <SyncStatusLine
              onRetry={() => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                router.push('/sync-issues' as any);
              }}
            />
            <View style={styles.tools}>
              <Pressable
                onPress={() => {
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  router.push('/stats' as any);
                }}
                accessibilityRole="button"
                accessibilityLabel="Stats"
                style={styles.statsLink}
              >
                <Text style={styles.statsLinkText}>Stats</Text>
              </Pressable>
            </View>
            <View style={styles.filters}>
              <QuotesListModeToggle
                mode={listMode}
                onChange={(mode) => {
                  setListMode(mode);
                  if (mode === 'archived') setFollowUpOnly(false);
                }}
              />
              {!showArchived ? (
                <FollowUpFilterChip
                  selected={followUpMode}
                  count={followUpQuotes.length}
                  onPress={() => setFollowUpOnly((selected) => !selected)}
                />
              ) : null}
            </View>
            {!showArchived && !followUpMode ? (
              <Text style={styles.recentLabel}>Recent</Text>
            ) : null}
          </>
        }
        ListEmptyComponent={
          followUpMode ? <FollowUpEmptyState /> : <QuotesEmptyState archived={showArchived} />
        }
        contentContainerStyle={
          visibleQuotes.length === 0
            ? [styles.emptyContent, { paddingBottom: listPaddingBottom }]
            : { paddingBottom: listPaddingBottom }
        }
      />

      {dockVisible ? (
        <View style={[styles.dock, { bottom: insets.bottom + TAB_BAR_HEIGHT + spacing.sm }]}>
          <Pressable
            testID="quotes-type"
            style={[styles.typeLink, isCreating && styles.typeLinkBusy]}
            onPress={() => { void handleManualQuotePress(); }}
            accessibilityRole="button"
            accessibilityLabel="Type a quote"
            disabled={isCreating}
          >
            <Text style={styles.typeLinkText}>Type a quote</Text>
          </Pressable>
          <Pressable
            testID={QUOTES_RECORD_TEST_ID}
            style={({ pressed }) => [styles.recordButton, pressed && styles.recordButtonPressed]}
            onPress={() => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              router.push(quotesRecordRoute() as any);
            }}
            accessibilityRole="button"
            accessibilityLabel={QUOTES_RECORD_LABEL}
          >
            <Ionicons name="mic" size={22} color={colors.text} />
            <Text style={styles.recordButtonText}>{QUOTES_RECORD_LABEL}</Text>
          </Pressable>
        </View>
      ) : null}

      <DraftReadyToast
        visible={readyDraftId !== null}
        draftId={readyDraftId}
        onDismiss={() => setReadyDraftId(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.dominant,
  },
  emptyContent: {
    flex: 1,
  },
  dock: {
    position: 'absolute',
    left: QUOTES_DOCK_SIDE_INSET_DP,
    right: QUOTES_DOCK_SIDE_INSET_DP,
    alignItems: 'center',
    gap: QUOTES_DOCK_GAP_DP,
  },
  typeLink: {
    minHeight: QUOTES_TYPE_LINK_MIN_HEIGHT_DP,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  typeLinkBusy: {
    opacity: 0.6,
  },
  typeLinkText: {
    color: colors.mutedText,
    fontSize: typography.body.fontSize,
    lineHeight: typography.body.lineHeight,
  },
  recordButton: {
    alignSelf: 'stretch',
    minHeight: QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  recordButtonPressed: {
    opacity: 0.85,
  },
  recordButtonText: {
    color: colors.text,
    fontSize: typography.body.fontSize,
    fontWeight: '700',
    lineHeight: typography.body.lineHeight,
  },
  filters: {
    alignSelf: 'stretch',
  },
  recentLabel: {
    fontSize: typography.label.fontSize,
    fontWeight: typography.label.fontWeight,
    lineHeight: typography.label.lineHeight,
    color: colors.mutedText,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xs,
  },
  tools: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: spacing.md,
  },
  statsLink: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  statsLinkText: {
    color: colors.mutedText,
    fontSize: typography.label.fontSize,
  },
});
