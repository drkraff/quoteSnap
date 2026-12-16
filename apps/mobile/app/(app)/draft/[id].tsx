import { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  FlatList,
  Pressable,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
} from 'react-native';
import { confidenceTier } from '../../../src/utils/confidence';
import { useLocalSearchParams, useRouter, useFocusEffect, type Href } from 'expo-router';
import { Q } from '@nozbe/watermelondb';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { database } from '../../../src/db';
import { Quote } from '../../../src/db/models/quote';
import { Draft } from '../../../src/db/models/draft';
import { CatalogItem } from '../../../src/db/models/catalog-item';
import {
  LineItem,
  parseLineItems,
  ADD_LINE_LABEL,
  addItem,
  addAlternate,
  addFreeTextLine,
  removeItem,
  setLineQuantity,
  updateLineName,
  updatePrice,
  updatePrivateNote,
  recalculateTotal,
  serializeLineItems,
  formatMoneyCents,
  isUnknownUnitPrice,
  selectOptionForTotal,
} from '../../../src/utils/line-items';
import { formatVatPercent, taxLabelForCountry } from '../../../src/money/currency';
import { useContractorLocale } from '../../../src/money/use-contractor-locale';
import { quoteVatTotals } from '../../../src/money/vat';
import {
  CUSTOMER_NAME_LABEL,
  EXCLUSIONS_HINT,
  EXCLUSIONS_LABEL,
  EXCLUSIONS_PLACEHOLDER,
  normalizeCustomerName,
  normalizeExclusions,
} from '../../../src/quotes/customer-fields';
import { repairDraftLineItems } from '../../../src/quotes/repair-draft-ids';
import { canSend } from '../../../src/utils/quote-validation';
import { enqueue, processQueue } from '../../../src/sync/sync-queue';
import { createQuoteOnServer, updateQuoteOnServer } from '../../../src/api/quotes';
import { isConflictError } from '../../../src/api/client';
import * as Clipboard from 'expo-clipboard';
import { commitDraftLineEdit } from '../../../src/quotes/commit-draft-lines';
import { isDirtyField, localDirtyWith, markDirtyField, type DirtyField } from '../../../src/sync/local-dirty';
import { clearDurableDirtyField, resumeDurableDirtyEdits } from '../../../src/sync/local-dirty-store';
import { flushDraftFieldSyncs } from '../../../src/sync/draft-field-flush';
import { buildRateCardLearnPayload, rateCardQueueEntityId } from '../../../src/rate-card/learn';
import { isOnline } from '../../../src/sync/network-monitor';
import {
  REVIEW_BEFORE_SENDING,
  comparableLineItems,
} from '../../../src/sync/draft-conflict';
import { fetchAndResolveDraftFork } from '../../../src/sync/draft-conflict-sync';
import {
  FROZEN_QUOTE_WRITE_MESSAGE,
  draftEditorKey,
  isFrozenQuoteStatus,
} from '../../../src/sync/frozen-quote';
import {
  acknowledgeDraftReview,
  isNeedsReviewForDraft,
} from '../../../src/sync/draft-conflict-queue';
import { SyncQueueItem } from '../../../src/db/models/sync-queue-item';
import { useAuthStore } from '../../../src/store/auth-store';
import { createDraftPhoneSync, createLatestDebouncer, PHONE_SYNC_DEBOUNCE_MS } from '../../../src/quotes/draft-phone-sync';
import { QUOTE_NOT_FOUND, findQuoteRecord } from '../../../src/quotes/find-quote';
import { LineItemRow } from '../../../src/components/quotes/line-item-row';
import { PriceEditSheet, type PriceEditSave } from '../../../src/components/quotes/price-edit-sheet';
import { AddLineSheet, type FreeTextLineDraft } from '../../../src/components/quotes/catalog-picker-sheet';
import { SyncStatusLine } from '../../../src/components/sync/sync-status-line';
import { AlternateOptionSheet } from '../../../src/components/quotes/alternate-option-sheet';
import { PrivateNoteField } from '../../../src/components/quotes/private-note-field';
import { ClientSentenceField } from '../../../src/components/quotes/client-sentence-field';
import { PrivateNoteSheet } from '../../../src/components/quotes/private-note-sheet';
import { PhotoStrip } from '../../../src/components/quotes/photo-strip';
import { UndoToast } from '../../../src/components/catalog/undo-toast';
import {
  FilledAction,
  QuoteActionBar,
  QuoteTotalsBlock,
  TextAction,
  quoteScrollPadding,
  useQuoteScreenChrome,
  type QuoteHandoff,
} from '../../../src/components/quotes/quote-screen-chrome';
import { AiFailedBanner } from '../../../src/components/quotes/ai-failed-banner';
import { ReviewBeforeSendingBanner } from '../../../src/components/quotes/review-before-sending-banner';
import {
  aiFailedRecoveryView,
  assignStoredAiFailureStage,
  parseAiFailureStage,
  recoverAiFailedPlan,
} from '../../../src/quotes/ai-failed-recovery';
import { retryVoiceQuotePlan } from '../../../src/quotes/retry-voice-quote';
import { localVoiceAudioPath } from '../../../src/quotes/voice-audio';
import {
  LINE_PRIVATE_NOTE_ADD,
  PRIVATE_NOTE_INTERNAL_HINT,
  hasPrivateNote,
  normalizePrivateNote,
  privateNoteFieldValue,
} from '../../../src/quotes/private-notes';
import { normalizeClientSentence } from '../../../src/quotes/client-sentence';
import {
  SHARE_QUOTE_ALERT_FAILED,
  SHARE_QUOTE_FAILED,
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
import {
  COPY_APPROVAL_LINK_COPIED,
  COPY_APPROVAL_LINK_LABEL,
  copyApprovalMessage,
  planCopyApprovalLink,
} from '../../../src/quotes/copy-approval-link';
import {
  SEND_QUOTE_A11Y,
  SEND_QUOTE_ALERT,
  SEND_QUOTE_BUSY,
  SEND_QUOTE_LABEL,
  buildApprovalPushBody,
  issueApprovalLink,
  sendFailureAlert,
  sendQuoteGate,
  syncDraftForApproval,
} from '../../../src/quotes/send-customer-quote';
import {
  optionLineChrome,
} from '../../../src/quotes/option-groups';
import {
  ADD_ROOM_LABEL,
  ADD_ROOM_PLACEHOLDER,
  ROOM_DELETE_CONFIRM_ACTION,
  ROOM_DELETE_CONFIRM_MESSAGE,
  ROOM_DELETE_CONFIRM_TITLE,
  ROOM_DELETE_LABEL,
  ROOM_MOVE_LABEL,
  ROOM_NAME_MAX_LENGTH,
  ROOM_NOTE_ADD,
  ROOM_RENAME_LABEL,
  ROOM_UNGROUPED_CHOICE,
  UNGROUPED_ROOM_LABEL,
  addRoom,
  newRoomId,
  assignLineRoom,
  draftListRowKey,
  draftListRows,
  parseRoomsJson,
  removeRoom,
  renameRoom,
  rowIndexForLineIndex,
  sanitizeLineRooms,
  serializeRooms,
  updateRoomPrivateNote,
  type QuoteRoom,
} from '../../../src/quotes/rooms';
import {
  ADD_PHOTO_LABEL,
  PHOTO_CAMERA_LABEL,
  PHOTO_LIBRARY_LABEL,
  PHOTO_PRIVATE_HINT,
  PHOTO_REMOVE_CONFIRM_ACTION,
  PHOTO_REMOVE_CONFIRM_MESSAGE,
  PHOTO_REMOVE_CONFIRM_TITLE,
  addPhoto,
  ensureLineClientId,
  parsePhotosJson,
  photosForLine,
  photosForQuote,
  photosForRoom,
  removePhoto,
  serializePhotos,
  type QuotePhoto,
} from '../../../src/quotes/photos';
import {
  persistStillPlan,
  photoQueuePayload,
  shouldDropPhotoQueueItem,
} from '../../../src/quotes/persist-photo';
import {
  IMPORT_FROM_PHOTO_LABEL,
  PHOTO_IMPORT_BLANK_PRICE_HINT,
  VISION_PHOTO_IMPORT_ENABLED,
  importLineFromPhoto,
} from '../../../src/quotes/photo-import';
import { typedPriceSource } from '../../../src/utils/price-source';
import { colors, spacing, typography } from '../../../src/theme/tokens';
import { BuildingQuoteState } from '../../../src/components/quotes/building-quote-state';
import { showBuildingQuote } from '../../../src/quotes/building-quote';
import { createOfflineTypedQuote } from '../../../src/quotes/manual-quote';
import { liveDraftQuoteFields } from '../../../src/quotes/live-draft-quote';
import {
  RESUME_KIND_DRAFT,
  draftResumeCheckpointPlan,
  draftResumeWriteIsCurrent,
} from '../../../src/quotes/resume-checkpoint';
import {
  clearResumeCheckpoints,
  upsertResumeCheckpoint,
} from '../../../src/quotes/resume-checkpoint-store';

function DraftScreen(): JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const markupPercent = useAuthStore((s) => s.contractor?.markupPercent ?? null);

  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteStatus, setQuoteStatus] = useState('');
  const [quoteAiFailureStage, setQuoteAiFailureStage] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lineItems, setLineItems] = useState<LineItem[]>([]);
  const [phone, setPhone] = useState('');
  const [privateNote, setPrivateNote] = useState('');
  const [clientSentence, setClientSentence] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [exclusions, setExclusions] = useState('');
  const locale = useContractorLocale();
  const [rooms, setRooms] = useState<QuoteRoom[]>([]);
  const [photos, setPhotos] = useState<QuotePhoto[]>([]);
  const [newRoomName, setNewRoomName] = useState('');
  const [addToRoomId, setAddToRoomId] = useState<string | null>(null);
  const [roomPickerIndex, setRoomPickerIndex] = useState<number | null>(null);
  const [roomNoteId, setRoomNoteId] = useState<string | null>(null);
  const [roomRenameId, setRoomRenameId] = useState<string | null>(null);
  const [roomRenameDraft, setRoomRenameDraft] = useState('');
  const [priceEditIndex, setPriceEditIndex] = useState<number | null>(null);
  const [lineNoteIndex, setLineNoteIndex] = useState<number | null>(null);
  const [alternateForIndex, setAlternateForIndex] = useState<number | null>(null);
  const [showCatalogPicker, setShowCatalogPicker] = useState(false);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [validationError, setValidationError] = useState('');
  const [undoItem, setUndoItem] = useState<{ item: LineItem; index: number } | null>(null);
  const [showUndo, setShowUndo] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [needsReview, setNeedsReview] = useState(false);
  const [audioExists, setAudioExists] = useState(false);
  const [retryingVoice, setRetryingVoice] = useState(false);
  const [handoff, setHandoff] = useState<QuoteHandoff>('idle');
  const [copyingLink, setCopyingLink] = useState(false);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);

  const textingRef = useRef(false);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingQuoteRef = useRef(false);
  const flatListRef = useRef<FlatList>(null);
  const quoteRef = useRef<Quote | null>(null);
  const draftEditorFocusedRef = useRef(false);
  const draftResumeGenRef = useRef(0);
  const fieldWriteGen = useRef<Partial<Record<DirtyField, number>>>({});
  const phoneSync = useRef(
    createDraftPhoneSync(
      async ({ quoteId, customerPhone }) => {
        await enqueue({
          entityType: 'quote',
          entityId: quoteId,
          action: 'update',
          payload: { customerPhone },
        });
      },
      PHONE_SYNC_DEBOUNCE_MS,
      async ({ quoteId, dirtyToken }) => {
        if (dirtyToken == null) return;
        await clearDurableDirtyField(quoteId, 'phone', dirtyToken);
      },
    ),
  ).current;
  const noteSync = useRef(
    createLatestDebouncer(async (value: { quoteId: string; privateNote: string | null; dirtyToken?: number }) => {
      await enqueue({
        entityType: 'quote',
        entityId: value.quoteId,
        action: 'update',
        payload: { privateNote: value.privateNote },
      });
      if (value.dirtyToken != null) {
        await clearDurableDirtyField(value.quoteId, 'privateNote', value.dirtyToken);
      }
    }, PHONE_SYNC_DEBOUNCE_MS),
  ).current;
  const sentenceSync = useRef(
    createLatestDebouncer(async (value: { quoteId: string; clientSentence: string | null; dirtyToken?: number }) => {
      await enqueue({
        entityType: 'quote',
        entityId: value.quoteId,
        action: 'update',
        payload: { clientSentence: value.clientSentence },
      });
      if (value.dirtyToken != null) {
        await clearDurableDirtyField(value.quoteId, 'clientSentence', value.dirtyToken);
      }
    }, PHONE_SYNC_DEBOUNCE_MS),
  ).current;
  const nameSync = useRef(
    createLatestDebouncer(async (value: { quoteId: string; customerName: string | null; dirtyToken?: number }) => {
      await enqueue({
        entityType: 'quote',
        entityId: value.quoteId,
        action: 'update',
        payload: { customerName: value.customerName },
      });
      if (value.dirtyToken != null) {
        await clearDurableDirtyField(value.quoteId, 'customerName', value.dirtyToken);
      }
    }, PHONE_SYNC_DEBOUNCE_MS),
  ).current;
  const exclusionsSync = useRef(
    createLatestDebouncer(async (value: { quoteId: string; exclusions: string | null; dirtyToken?: number }) => {
      await enqueue({
        entityType: 'quote',
        entityId: value.quoteId,
        action: 'update',
        payload: { exclusions: value.exclusions },
      });
      if (value.dirtyToken != null) {
        await clearDurableDirtyField(value.quoteId, 'exclusions', value.dirtyToken);
      }
    }, PHONE_SYNC_DEBOUNCE_MS),
  ).current;
  const roomsSync = useRef(
    createLatestDebouncer(async (value: { quoteId: string; rooms: QuoteRoom[]; dirtyToken?: number }) => {
      await enqueue({
        entityType: 'quote',
        entityId: value.quoteId,
        action: 'update',
        payload: { rooms: value.rooms },
      });
      if (value.dirtyToken != null) {
        await clearDurableDirtyField(value.quoteId, 'rooms', value.dirtyToken);
      }
    }, PHONE_SYNC_DEBOUNCE_MS),
  ).current;

  // Load quote + draft on mount. Voice/hydrate usually already wrote a draft;
  // create an empty one if missing so catalog add works on ai_failed quotes.
  useEffect(() => {
    let cancelled = false;

    async function load(): Promise<void> {
      const found = await findQuoteRecord(() =>
        database.get<Quote>('quotes').find(id),
      );
      if (cancelled) return;
      if (!found.ok) {
        setLoadError(found.error);
        setLoading(false);
        return;
      }

      try {
        const q = found.record;
        quoteRef.current = q;
        phoneSync.markSynced({
          quoteId: q.id,
          customerPhone: q.customerPhone ?? '',
        });
        setQuote(q);
        setQuoteStatus(q.status);
        setQuoteAiFailureStage(q.aiFailureStage ?? null);
        setPhone(q.customerPhone ?? '');
        setPrivateNote(privateNoteFieldValue(q.privateNote));
        setClientSentence(q.clientSentence ?? '');
        setCustomerName(q.customerName ?? '');
        setExclusions(q.exclusions ?? '');
        setRooms(parseRoomsJson(q.roomsJson));
        setPhotos(parsePhotosJson(q.photosJson));
        const draftCollection = database.get<Draft>('drafts');
        const drafts = await draftCollection.query(Q.where('quote_id', id)).fetch();
        if (cancelled) return;
        let loadedDraft: Draft;
        if (drafts[0]) {
          loadedDraft = drafts[0];
          const repaired = repairDraftLineItems(parseLineItems(loadedDraft.lineItemsJson));
          if (repaired.changed) {
            const lineItemsJson = serializeLineItems(repaired.items);
            await database.write(async () => {
              await loadedDraft.update((record) => {
                record.lineItemsJson = lineItemsJson;
              });
            });
          }
          if (cancelled) return;
          setDraft(loadedDraft);
          setLineItems(repaired.items);
        } else {
          let createdId = '';
          await database.write(async () => {
            const created = await draftCollection.create((r) => {
              r.quoteId = id;
              r.lineItemsJson = '[]';
            });
            createdId = created.id;
          });
          loadedDraft = await draftCollection.find(createdId);
          if (cancelled) return;
          setDraft(loadedDraft);
          setLineItems([]);
        }
        void resumeDurableDirtyEdits({
          quoteId: q.id,
          localDirty: q.localDirty,
          customerPhone: q.customerPhone,
          privateNote: q.privateNote,
          clientSentence: q.clientSentence,
          customerName: q.customerName,
          exclusions: q.exclusions,
          roomsJson: q.roomsJson,
          draftId: loadedDraft.id,
          lineItemsJson: loadedDraft.lineItemsJson,
          totalCents: q.totalCents,
          frozen: isFrozenQuoteStatus(q.status),
        }).catch(() => {
          // A failed resume leaves the durable marker in place.
        });
        setLoading(false);
      } catch {
        if (cancelled) return;
        setLoadError(QUOTE_NOT_FOUND);
        setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [id, phoneSync]);

  // The Quotes list poller writes the finished lines and rooms. This screen
  // is already open, so follow the local row instead of waiting on remount.
  useEffect(() => {
    if (!showBuildingQuote({ status: quoteStatus, lineCount: lineItems.length })) return;
    const quoteSub = database.get<Quote>('quotes').findAndObserve(id).subscribe({
      next(record) {
        setQuote(record);
        const live = liveDraftQuoteFields(record);
        setQuoteStatus(live.status);
        setQuoteAiFailureStage(live.aiFailureStage);
        setRooms(live.rooms);
      },
      error() {
        // The load effect already reported a missing quote.
      },
    });
    const draftSub = database
      .get<Draft>('drafts')
      .query(Q.where('quote_id', id))
      .observeWithColumns(['line_items_json'])
      .subscribe({
        next(drafts) {
          const loaded = drafts[0];
          if (!loaded) return;
          setDraft(loaded);
          setLineItems(parseLineItems(loaded.lineItemsJson));
        },
        error() {
          // Keep the skeleton until the next local write.
        },
      });
    return () => {
      quoteSub.unsubscribe();
      draftSub.unsubscribe();
    };
  }, [id, quoteStatus, lineItems.length]);

  useFocusEffect(
    useCallback(() => {
      if (loading || loadError || !quote) {
        return;
      }
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      if (!contractorId) return;
      draftEditorFocusedRef.current = true;
      // A quote that finishes loading while the app is already backgrounded
      // must not write a mark a normal close would leave behind. Returning
      // to the editor marks it from the AppState listener.
      if (draftResumeCheckpointPlan(AppState.currentState) === 'mark') {
        draftResumeGenRef.current += 1;
        void upsertResumeCheckpoint({
          contractorId,
          kind: RESUME_KIND_DRAFT,
          quoteId: quote.id,
        }).catch(() => {
          // FAIL-07 must not block editing.
        });
      }
      return () => {
        draftEditorFocusedRef.current = false;
        draftResumeGenRef.current += 1;
        void flushDraftFieldSyncs([phoneSync, noteSync, sentenceSync, nameSync, exclusionsSync, roomsSync]);
        void clearResumeCheckpoints(contractorId, RESUME_KIND_DRAFT).catch(() => {
          // Leaving the editor must not throw.
        });
      };
    }, [loading, loadError, quote, phoneSync, noteSync, sentenceSync, nameSync, exclusionsSync, roomsSync]),
  );

  useEffect(() => {
    let cancelled = false;
    const path = localVoiceAudioPath(id, FileSystem.documentDirectory);
    void FileSystem.getInfoAsync(path)
      .then((info) => {
        if (!cancelled) setAudioExists(info.exists === true);
      })
      .catch(() => {
        if (!cancelled) setAudioExists(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (!isFrozenQuoteStatus(quoteStatus) && validationError === FROZEN_QUOTE_WRITE_MESSAGE) {
      setValidationError('');
    }
  }, [quoteStatus, validationError]);

  // Subscribe to quote status (ai_failed → draft_local recovery) and rooms
  // written after this editor opened empty (voice result / hydrate).
  useEffect(() => {
    if (!quote) return;
    const sub = quote.observe().subscribe((updated) => {
      const live = liveDraftQuoteFields(updated);
      setQuoteStatus(live.status);
      setQuoteAiFailureStage(live.aiFailureStage);
      setRooms(live.rooms);
    });
    return () => sub.unsubscribe();
  }, [quote]);

  // Subscribe to draft changes
  useEffect(() => {
    if (!draft) return;
    const sub = draft.observe().subscribe((updated) => {
      setLineItems(parseLineItems(updated.lineItemsJson));
    });
    return () => sub.unsubscribe();
  }, [draft]);

  // SYNC-05: live needs_review flag for this draft
  useEffect(() => {
    if (!draft) return;
    const sub = database
      .get<SyncQueueItem>('sync_queue_items')
      .query()
      .observe()
      .subscribe((items) => {
        setNeedsReview(items.some((item) => isNeedsReviewForDraft(item, draft.id)));
      });
    return () => sub.unsubscribe();
  }, [draft]);

  // Load active catalog items for the picker
  useEffect(() => {
    const contractorId = useAuthStore.getState().contractor?.id ?? '';
    const sub = database
      .get<CatalogItem>('catalog_items')
      .query(Q.where('contractor_id', contractorId), Q.where('is_archived', false))
      .observe()
      .subscribe(setCatalogItems);
    return () => sub.unsubscribe();
  }, []);

  // Auto-scroll to first red (needs_input) item on draft load
  useEffect(() => {
    if (lineItems.length === 0) return;
    const firstRedIndex = lineItems.findIndex(
      (item) =>
        isUnknownUnitPrice(item.unitPriceCents) ||
        confidenceTier(item.confidence) === 'needs_input',
    );
    if (firstRedIndex > 0) {
      const rows = draftListRows(rooms, lineItems);
      const rowIndex = rowIndexForLineIndex(rows, firstRedIndex);
      const timer = setTimeout(() => {
        try {
          flatListRef.current?.scrollToIndex({
            index: rowIndex >= 0 ? rowIndex : firstRedIndex,
            animated: true,
            viewPosition: 0.3,
          });
        } catch {
          // FlatList may not have measured — fallback silently
        }
      }, 300);
      return () => clearTimeout(timer);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineItems.length]); // Only on initial load, not every edit

  // Flush debounced fields when leaving the foreground, and drop the draft
  // resume mark. Blur does not run on home or swipe-away, so without this
  // clear the next cold start prompts for a draft that was already saved.
  // Coming back marks it again; a crash never delivers either transition.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      const plan = draftResumeCheckpointPlan(next);
      if (plan !== 'clear') {
        if (plan === 'mark' && draftEditorFocusedRef.current) {
          const contractorId = useAuthStore.getState().contractor?.id ?? '';
          const quoteId = typeof id === 'string' ? id.trim() : '';
          if (!contractorId || !quoteId) return;
          draftResumeGenRef.current += 1;
          void upsertResumeCheckpoint({
            contractorId,
            kind: RESUME_KIND_DRAFT,
            quoteId,
          }).catch(() => {
            // FAIL-07 must not block editing.
          });
        }
        return;
      }
      const generation = ++draftResumeGenRef.current;
      void flushDraftFieldSyncs([phoneSync, noteSync, sentenceSync, nameSync, exclusionsSync, roomsSync])
        .finally(() => {
          if (!draftResumeWriteIsCurrent(generation, draftResumeGenRef.current)) return;
          if (!draftEditorFocusedRef.current) return;
          const contractorId = useAuthStore.getState().contractor?.id ?? '';
          if (!contractorId) return;
          void clearResumeCheckpoints(contractorId, RESUME_KIND_DRAFT).catch(() => {
            // A normal close must not throw.
          });
        })
        .catch(() => {
          // A failed field flush must not surface during a normal close.
        });
    });
    return () => {
      subscription.remove();
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
      }
      void flushDraftFieldSyncs([phoneSync, noteSync, sentenceSync, nameSync, exclusionsSync, roomsSync]);
    };
  }, [id, phoneSync, noteSync, sentenceSync, nameSync, exclusionsSync, roomsSync]);

  function rejectFrozenMoneyWrite(): boolean {
    const status = quote?.status ?? quoteStatus;
    if (!isFrozenQuoteStatus(status)) return false;
    setValidationError(FROZEN_QUOTE_WRITE_MESSAGE);
    return true;
  }

  /** Local + queued recovery so A-06 PUT can accept line items / send. */
  async function recoverFromAiFailed(): Promise<void> {
    const plan = recoverAiFailedPlan({
      quoteId: quote?.id,
      status: quote?.status,
    });
    if (!plan.ok || !quote) return;
    await database.write(async () => {
      await quote.update((r) => {
        r.status = plan.nextStatus;
        assignStoredAiFailureStage(r, plan.nextStatus);
      });
    });
    setQuoteStatus(plan.nextStatus);
    setQuoteAiFailureStage(null);
    await enqueue(plan.enqueue);
  }

  async function handleRetryVoice(): Promise<void> {
    if (!quote || retryingVoice) return;
    const filePath = localVoiceAudioPath(quote.id, FileSystem.documentDirectory);
    const plan = retryVoiceQuotePlan({
      quoteId: quote.id,
      status: quote.status,
      filePath,
      audioExists,
    });
    if (!plan.ok) {
      if (plan.reason === 'missing_audio') {
        Alert.alert('Retry unavailable', 'The original recording is no longer on this device.');
      }
      return;
    }
    setRetryingVoice(true);
    try {
      await database.write(async () => {
        await quote.update((r) => {
          r.status = plan.nextStatus;
          r.voiceJobId = null;
          assignStoredAiFailureStage(r, plan.nextStatus);
        });
      });
      await enqueue(plan.enqueue);
      router.back();
    } catch {
      setRetryingVoice(false);
      Alert.alert('Retry failed', 'Could not re-queue this recording. Try again or add items from your catalog.');
    }
  }

  async function persistLineItems(
    newItems: LineItem[],
    options?: { includeTotal?: boolean },
  ): Promise<void> {
    if (!draft || !quote) return;
    const includeTotal = options?.includeTotal !== false;
    const newTotal = recalculateTotal(newItems);
    const lineItemsJson = serializeLineItems(newItems);
    const quoteId = quote.id;
    const draftId = draft.id;
    const draftRow = draft;
    const quoteRow = quote;
    await commitDraftLineEdit({
      quoteId,
      writeLocal: async (token) => {
        await database.write(async () => {
          if (!isDirtyField(quoteId, 'lines')) return;
          await draftRow.update((r) => {
            r.lineItemsJson = lineItemsJson;
          });
          await quoteRow.update((r) => {
            if (includeTotal) {
              r.totalCents = newTotal;
            }
            r.localDirty = localDirtyWith(r.localDirty, 'lines', token);
          });
        });
      },
      enqueueEdit: async () => {
        await enqueue({
          entityType: 'draft',
          entityId: draftId,
          action: 'update',
          payload: includeTotal
            ? { lineItemsJson, totalCents: newTotal }
            : { lineItemsJson },
        });
      },
      clearDurable: (token) => clearDurableDirtyField(quoteId, 'lines', token),
    });
  }

  async function handleQuantitySet(index: number, quantity: number): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = setLineQuantity(lineItems, index, quantity);
    await persistLineItems(newItems);
  }

  async function handleNameCommit(index: number, name: string): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = updateLineName(lineItems, index, name);
    if (newItems === lineItems) return;
    await persistLineItems(newItems, { includeTotal: false });
  }

  async function handleUnitPriceCommit(index: number, cents: number | null): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = updatePrice(lineItems, index, cents);
    await persistLineItems(newItems);
  }

  async function handlePriceSave(result: PriceEditSave): Promise<void> {
    if (!draft || !quote || priceEditIndex === null) return;
    if (rejectFrozenMoneyWrite()) return;
    const pricedLine = lineItems[priceEditIndex];
    await recoverFromAiFailed();
    const newItems = updatePrice(lineItems, priceEditIndex, result.unitPriceCents, {
      priceSource: result.priceSource,
      materialCostCents: result.materialCostCents,
    });
    await persistLineItems(newItems);
    if (result.unitPriceCents != null && result.unitPriceCents > 0) {
      const learned = buildRateCardLearnPayload(
        {
          name: pricedLine.name,
          unitPriceCents: result.unitPriceCents,
          catalogItemId: pricedLine.catalogItemId,
          unit: pricedLine.unit ?? undefined,
          trade: useAuthStore.getState().contractor?.trade,
        },
        catalogItems,
      );
      if (learned) {
        await enqueue({
          entityType: 'rate_card',
          entityId: rateCardQueueEntityId(learned),
          action: 'update',
          payload: learned,
        });
      }
    }
    setPriceEditIndex(null);
  }

  async function handleDeleteItem(index: number): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const deleted = lineItems[index];
    setUndoItem({ item: deleted, index });
    const newItems = removeItem(lineItems, index);
    await persistLineItems(newItems);
    setShowUndo(true);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => {
      setShowUndo(false);
      setUndoItem(null);
    }, 4000);
  }

  async function handleUndoDelete(): Promise<void> {
    if (!undoItem || !draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const restored = [...lineItems];
    restored.splice(undoItem.index, 0, undoItem.item);
    await persistLineItems(restored);
    setShowUndo(false);
    setUndoItem(null);
  }

  async function handleAddItem(
    catalogItem: { id: string; name: string; unitPriceCents: number },
  ): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = addItem(lineItems, {
      id: catalogItem.id,
      name: catalogItem.name,
      unitPriceCents: catalogItem.unitPriceCents,
      unit: catalogItems.find((c) => c.id === catalogItem.id)?.unit,
    }, addToRoomId);
    await persistLineItems(newItems);
    setShowCatalogPicker(false);
    setAddToRoomId(null);
  }

  async function handleAddFreeText(line: FreeTextLineDraft): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = addFreeTextLine(
      lineItems,
      { ...line, clientId: newRoomId() },
      addToRoomId,
    );
    if (newItems === lineItems) return;
    await persistLineItems(newItems);
    setShowCatalogPicker(false);
    setAddToRoomId(null);
  }

  async function stampQuoteField(
    q: Quote,
    field: DirtyField,
    token: number,
    apply: (record: Quote) => void,
  ): Promise<void> {
    const gen = (fieldWriteGen.current[field] ?? 0) + 1;
    fieldWriteGen.current[field] = gen;
    await database.write(async () => {
      if (fieldWriteGen.current[field] !== gen) return;
      if (!isDirtyField(q.id, field)) return;
      await q.update((record) => {
        apply(record);
        record.localDirty = localDirtyWith(record.localDirty, field, token);
      });
    });
  }

  function handlePrivateNoteChange(text: string): void {
    setPrivateNote(text);
    const q = quoteRef.current;
    if (!q) return;
    const token = markDirtyField(q.id, 'privateNote');
    void stampQuoteField(q, 'privateNote', token, (record) => {
      record.privateNote = normalizePrivateNote(text);
    });
    noteSync.schedule({ quoteId: q.id, privateNote: normalizePrivateNote(text), dirtyToken: token });
  }

  function handlePrivateNoteBlur(): void {
    setPrivateNote(privateNoteFieldValue(privateNote));
    void noteSync.flush();
  }

  function handleClientSentenceChange(text: string): void {
    setClientSentence(text);
    const q = quoteRef.current;
    if (!q) return;
    const normalized = normalizeClientSentence(text);
    const token = markDirtyField(q.id, 'clientSentence');
    void stampQuoteField(q, 'clientSentence', token, (record) => {
      record.clientSentence = normalized;
    });
    sentenceSync.schedule({ quoteId: q.id, clientSentence: normalized, dirtyToken: token });
  }

  function handleCustomerNameChange(text: string): void {
    setCustomerName(text);
    const q = quoteRef.current;
    if (!q) return;
    const normalized = normalizeCustomerName(text);
    const token = markDirtyField(q.id, 'customerName');
    void stampQuoteField(q, 'customerName', token, (record) => {
      record.customerName = normalized;
    });
    nameSync.schedule({ quoteId: q.id, customerName: normalized, dirtyToken: token });
  }

  function handleExclusionsChange(text: string): void {
    setExclusions(text);
    const q = quoteRef.current;
    if (!q) return;
    const normalized = normalizeExclusions(text);
    const token = markDirtyField(q.id, 'exclusions');
    void stampQuoteField(q, 'exclusions', token, (record) => {
      record.exclusions = normalized;
    });
    exclusionsSync.schedule({ quoteId: q.id, exclusions: normalized, dirtyToken: token });
  }

  async function persistRooms(next: QuoteRoom[]): Promise<void> {
    if (!quote) return;
    const token = markDirtyField(quote.id, 'rooms');
    setRooms(next);
    roomsSync.schedule({ quoteId: quote.id, rooms: next, dirtyToken: token });
    await stampQuoteField(quote, 'rooms', token, (record) => {
      record.roomsJson = serializeRooms(next);
    });
  }

  async function persistPhotos(next: QuotePhoto[]): Promise<void> {
    if (!quote) return;
    setPhotos(next);
    await database.write(async () => {
      await quote.update((r) => {
        r.photosJson = serializePhotos(next);
      });
    });
  }

  function handleRemovePhoto(photo: QuotePhoto): void {
    if (!quote) return;
    if (rejectFrozenMoneyWrite()) return;
    Alert.alert(PHOTO_REMOVE_CONFIRM_TITLE, PHOTO_REMOVE_CONFIRM_MESSAGE, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: PHOTO_REMOVE_CONFIRM_ACTION,
        style: 'destructive',
        onPress: () => { void confirmRemovePhoto(photo.id); },
      },
    ]);
  }

  async function confirmRemovePhoto(photoId: string): Promise<void> {
    if (!quote) return;
    await recoverFromAiFailed();
    const next = removePhoto(photos, photoId);
    if (next === photos) return;
    await persistPhotos(next);
    const queued = await database
      .get<SyncQueueItem>('sync_queue_items')
      .query(Q.where('entity_id', quote.id))
      .fetch();
    const drop = queued.filter((item) =>
      shouldDropPhotoQueueItem(
        {
          entityType: item.entityType,
          status: item.status,
          payloadJson: item.payloadJson,
        },
        photoId,
      ),
    );
    if (drop.length === 0) return;
    await database.write(async () => {
      for (const item of drop) {
        await item.destroyPermanently();
      }
    });
  }

  async function handleAddPhoto(target: {
    roomId?: string | null;
    lineIndex?: number;
  }): Promise<void> {
    if (!quote || !draft) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();

    Alert.alert(ADD_PHOTO_LABEL, PHOTO_PRIVATE_HINT, [
      {
        text: PHOTO_CAMERA_LABEL,
        onPress: () => { void pickAndAttachPhoto('camera', target); },
      },
      {
        text: PHOTO_LIBRARY_LABEL,
        onPress: () => { void pickAndAttachPhoto('library', target); },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  async function handleImportFromPhoto(roomId?: string | null): Promise<void> {
    if (!quote || !draft) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();

    Alert.alert(
      IMPORT_FROM_PHOTO_LABEL,
      `${PHOTO_IMPORT_BLANK_PRICE_HINT} ${PHOTO_PRIVATE_HINT}`,
      [
        {
          text: PHOTO_CAMERA_LABEL,
          onPress: () => {
            void pickAndAttachPhoto('camera', { roomId, importAsLine: true });
          },
        },
        {
          text: PHOTO_LIBRARY_LABEL,
          onPress: () => {
            void pickAndAttachPhoto('library', { roomId, importAsLine: true });
          },
        },
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  }

  async function pickAndAttachPhoto(
    source: 'camera' | 'library',
    target: { roomId?: string | null; lineIndex?: number; importAsLine?: boolean },
  ): Promise<void> {
    if (!quote || !draft) return;
    try {
      const permission =
        source === 'camera'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Photo access needed',
          'Vela needs camera or library access to attach job photos.',
          [
            { text: 'Open Settings', onPress: () => { void Linking.openSettings(); } },
            { text: 'Cancel', style: 'cancel' },
          ],
        );
        return;
      }
      const result =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync({
              mediaTypes: ImagePicker.MediaTypeOptions.Images,
              quality: 0.7,
              exif: false,
            })
          : await ImagePicker.launchImageLibraryAsync({
              mediaTypes: ImagePicker.MediaTypeOptions.Images,
              quality: 0.7,
              exif: false,
            });
      if (result.canceled || !result.assets[0]?.uri) {
        return;
      }
      const asset = result.assets[0];
      const plan = persistStillPlan(
        { uri: asset.uri, mimeType: asset.mimeType },
        quote.id,
        FileSystem.documentDirectory,
      );
      await FileSystem.makeDirectoryAsync(plan.destDir, { intermediates: true });
      await FileSystem.copyAsync({ from: plan.sourceUri, to: plan.destUri });

      if (target.importAsLine) {
        const imported = importLineFromPhoto({
          items: lineItems,
          photos,
          localUri: plan.destUri,
          mime: plan.mime,
          photoId: plan.photoId,
          filename: asset.fileName ?? asset.uri,
          roomId: target.roomId ?? null,
        });
        await persistLineItems(imported.items);
        await persistPhotos(imported.photos);
      } else {
        let nextItems = lineItems;
        let lineClientId: string | null = null;
        if (target.lineIndex != null) {
          nextItems = ensureLineClientId(lineItems, target.lineIndex);
          lineClientId = nextItems[target.lineIndex]?.clientId ?? null;
          if (nextItems !== lineItems) {
            await persistLineItems(nextItems);
          }
        }
        const nextPhotos = addPhoto(photos, {
          id: plan.photoId,
          localUri: plan.destUri,
          mime: plan.mime,
          roomId: target.roomId ?? null,
          lineClientId,
        });
        await persistPhotos(nextPhotos);
      }
      await enqueue(photoQueuePayload({
        quoteLocalId: quote.id,
        photoId: plan.photoId,
        filePath: plan.destUri,
        mime: plan.mime,
      }));
    } catch {
      Alert.alert('Could not attach photo', 'The still was not saved. Try again.');
    }
  }

  async function handleAddRoom(): Promise<void> {
    if (!quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const next = addRoom(rooms, newRoomName);
    if (next === rooms) return;
    setNewRoomName('');
    await persistRooms(next);
  }

  async function handleRenameRoom(roomId: string, name: string): Promise<void> {
    if (!quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const next = renameRoom(rooms, roomId, name);
    setRoomRenameId(null);
    setRoomRenameDraft('');
    if (next === rooms) return;
    await persistRooms(next);
  }

  function handleDeleteRoom(roomId: string): void {
    if (!quote) return;
    if (rejectFrozenMoneyWrite()) return;
    Alert.alert(ROOM_DELETE_CONFIRM_TITLE, ROOM_DELETE_CONFIRM_MESSAGE, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: ROOM_DELETE_CONFIRM_ACTION,
        style: 'destructive',
        onPress: () => { void confirmDeleteRoom(roomId); },
      },
    ]);
  }

  async function confirmDeleteRoom(roomId: string): Promise<void> {
    if (!quote) return;
    await recoverFromAiFailed();
    const removed = removeRoom(rooms, lineItems, roomId);
    if (removed.rooms === rooms) return;
    await persistRooms(removed.rooms);
    if (removed.items !== lineItems) {
      await persistLineItems(removed.items);
    }
    const nextPhotos = sanitizeLineRooms(removed.rooms, photos);
    if (nextPhotos !== photos) {
      await persistPhotos(nextPhotos);
    }
    if (roomNoteId === roomId) setRoomNoteId(null);
    if (roomRenameId === roomId) {
      setRoomRenameId(null);
      setRoomRenameDraft('');
    }
    if (addToRoomId === roomId) setAddToRoomId(null);
  }

  async function handleAssignRoom(index: number, roomId: string | null): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = assignLineRoom(lineItems, index, roomId);
    if (newItems === lineItems) {
      setRoomPickerIndex(null);
      return;
    }
    await persistLineItems(newItems);
    setRoomPickerIndex(null);
  }

  async function handleRoomNoteSave(raw: string | null): Promise<void> {
    if (!quote || roomNoteId === null) return;
    if (rejectFrozenMoneyWrite()) return;
    const next = updateRoomPrivateNote(rooms, roomNoteId, normalizePrivateNote(raw));
    if (next === rooms) {
      setRoomNoteId(null);
      return;
    }
    await recoverFromAiFailed();
    await persistRooms(next);
    setRoomNoteId(null);
  }

  async function handleLineNoteSave(raw: string | null): Promise<void> {
    if (!draft || !quote || lineNoteIndex === null) return;
    if (rejectFrozenMoneyWrite()) return;
    const newItems = updatePrivateNote(
      lineItems,
      lineNoteIndex,
      normalizePrivateNote(raw),
    );
    if (newItems === lineItems) {
      setLineNoteIndex(null);
      return;
    }
    await recoverFromAiFailed();
    await persistLineItems(newItems, { includeTotal: false });
    setLineNoteIndex(null);
  }

  async function handleAddAlternate(raw: {
    name: string;
    unitPriceCents: number | null;
  }): Promise<void> {
    if (!draft || !quote || alternateForIndex === null) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = addAlternate(lineItems, alternateForIndex, {
      name: raw.name,
      unitPriceCents: raw.unitPriceCents,
      priceSource:
        raw.unitPriceCents == null || raw.unitPriceCents === 0
          ? 'unknown'
          : typedPriceSource(raw.unitPriceCents),
    });
    await persistLineItems(newItems);
    setAlternateForIndex(null);
  }

  async function handleSelectOption(index: number): Promise<void> {
    if (!draft || !quote) return;
    if (rejectFrozenMoneyWrite()) return;
    await recoverFromAiFailed();
    const newItems = selectOptionForTotal(lineItems, index);
    if (newItems === lineItems) return;
    await persistLineItems(newItems);
  }

  function handlePhoneChange(text: string): void {
    setPhone(text);
    setValidationError('');
    const q = quoteRef.current;
    if (!q) return;
    const token = markDirtyField(q.id, 'phone');
    void stampQuoteField(q, 'phone', token, (record) => {
      record.customerPhone = text;
    });
    phoneSync.schedule({ quoteId: q.id, customerPhone: text, dirtyToken: token });
  }

  function currentCustomerSource() {
    return {
      customerPhone: phone.trim() ? phone : null,
      customerName: normalizeCustomerName(customerName),
      totalCents: recalculateTotal(lineItems),
      clientSentence: normalizeClientSentence(clientSentence),
      exclusions: normalizeExclusions(exclusions),
      currencyCode: locale.currencyCode,
      vatPercent: locale.vatPercent,
      countryCode: locale.countryCode,
      privateNote: normalizePrivateNote(privateNote),
      rooms,
      photos,
      lineItems,
    };
  }

  async function flushDraftFields(): Promise<void> {
    await flushDraftFieldSyncs([phoneSync, noteSync, sentenceSync, nameSync, exclusionsSync, roomsSync]);
  }

  async function rememberApprovalUrl(url: string): Promise<void> {
    const record = quoteRef.current;
    if (!record || record.approvalUrl === url) return;
    await database.write(async () => {
      await record.update((row) => {
        row.approvalUrl = url;
      });
    });
  }

  async function ensureServerQuote(
    source: ReturnType<typeof currentCustomerSource>,
  ): Promise<string> {
    return syncDraftForApproval({
      flush: () => processQueue(),
      readServerId: async () => quoteRef.current?.serverId ?? null,
      create: async () => {
        const record = quoteRef.current;
        if (!record) throw new Error('missing quote');
        const pushed = buildApprovalPushBody(source);
        const created = await createQuoteOnServer({
          totalCents: pushed.totalCents,
          clientKey: record.id,
          customerPhone: pushed.customerPhone,
          customerName: pushed.customerName,
          clientSentence: pushed.clientSentence,
          exclusions: pushed.exclusions,
          privateNote: pushed.privateNote,
        });
        await database.write(async () => {
          await record.update((row) => {
            row.serverId = created.id;
            if (created.updatedAt) row.serverRevision = created.updatedAt;
          });
        });
        return created.id;
      },
      push: async (serverId) => {
        const updated = await updateQuoteOnServer(serverId, buildApprovalPushBody(source));
        const record = quoteRef.current;
        if (!record || !updated.updatedAt) return;
        await database.write(async () => {
          await record.update((row) => {
            row.serverRevision = updated.updatedAt;
          });
        });
      },
      ignorePushError: (error) =>
        isConflictError(error) && isFrozenQuoteStatus(quoteRef.current?.status ?? ''),
    });
  }

  async function prepareDraftHandoff(): Promise<
    | { ok: true; source: ReturnType<typeof currentCustomerSource>; record: Quote }
    | { ok: false }
  > {
    await flushDraftFields();
    const gate = sendQuoteGate({
      customerFacingLines: hasCustomerFacingLines(lineItems),
      needsReview,
    });
    if (!gate.ok) {
      if (needsReview) setValidationError(gate.message);
      else Alert.alert(SEND_QUOTE_ALERT, gate.message);
      return { ok: false };
    }
    const record = quoteRef.current;
    if (!record || !draft) {
      setValidationError('Draft not loaded — please go back and try again');
      return { ok: false };
    }
    if (isOnline() && record.serverId && !isFrozenQuoteStatus(record.status)) {
      const outcome = await fetchAndResolveDraftFork({
        quote: record,
        draft,
        localLines: comparableLineItems(lineItems),
      });
      if (outcome === 'conflict') {
        setNeedsReview(true);
        setValidationError(REVIEW_BEFORE_SENDING);
        return { ok: false };
      }
    }
    return { ok: true, source: currentCustomerSource(), record };
  }

  async function handleSendPress(): Promise<void> {
    if (handoff !== 'idle') return;
    const ready = await prepareDraftHandoff();
    if (!ready.ok) return;
    setHandoff('file');
    setCopyMessage(null);
    try {
      const issued = await issueApprovalLink({
        storedUrl: ready.record.approvalUrl,
        online: isOnline(),
        phone: ready.source.customerPhone,
        syncDraft: () => ensureServerQuote(ready.source),
      });
      if (!issued.ok) {
        const failure = sendFailureAlert(issued.message);
        Alert.alert(failure.title, failure.message);
        return;
      }
      await rememberApprovalUrl(issued.url);
      const contractor = useAuthStore.getState().contractor;
      const { share, marked } = await shareCustomerQuoteAndMarkSent(
        ready.source,
        ready.record,
        {
          displayName: contractor?.displayName,
          trade: contractor?.trade,
          phone: contractor?.phone,
          email: contractor?.email,
          quoteId: ready.record.id,
          issuedAt: ready.record.createdAt,
          approvalUrl: issued.url,
        },
      );
      if (!share.ok) {
        const failure = alertForFailedShare(share);
        Alert.alert(failure.title, failure.message);
        return;
      }
      if (marked === 'sent') {
        setQuoteStatus('sent');
      }
    } catch {
      Alert.alert(SHARE_QUOTE_ALERT_FAILED, SHARE_QUOTE_FAILED);
    } finally {
      setHandoff('idle');
    }
  }

  async function handleTextQuotePress(): Promise<void> {
    if (handoff !== 'idle' || textingRef.current) return;
    textingRef.current = true;
    try {
      const ready = await prepareDraftHandoff();
      if (!ready.ok) return;
      setHandoff('text');
      try {
        const result = await textCustomerQuote({
          source: ready.source,
          quote: ready.record,
          online: isOnline(),
          storedUrl: ready.record.approvalUrl,
          syncDraft: () => ensureServerQuote(ready.source),
          rememberUrl: rememberApprovalUrl,
        });
        if (!result.ok) {
          Alert.alert(result.title, result.message);
          return;
        }
        if (result.marked === 'sent') setQuoteStatus('sent');
      } catch {
        Alert.alert(TEXT_QUOTE_ALERT_CANNOT, TEXT_QUOTE_CANNOT_OPEN);
      } finally {
        setHandoff('idle');
      }
    } finally {
      textingRef.current = false;
    }
  }

  async function handleCopyApprovalLink(): Promise<void> {
    if (copyingLink || handoff !== 'idle') return;
    setCopyingLink(true);
    setCopyMessage(null);
    try {
      await flushDraftFields();
      const record = quoteRef.current;
      const plan = planCopyApprovalLink({
        storedUrl: record?.approvalUrl,
        serverId: record?.serverId,
        online: isOnline(),
      });
      if (plan.action === 'copy') {
        await Clipboard.setStringAsync(plan.url);
        setCopyMessage(copyApprovalMessage(plan));
        return;
      }
      const gate = sendQuoteGate({
        customerFacingLines: hasCustomerFacingLines(lineItems),
        needsReview,
      });
      if (!gate.ok) {
        setCopyMessage(gate.message);
        return;
      }
      if (plan.action !== 'request' && !(plan.action === 'need_sync' && isOnline())) {
        setCopyMessage(copyApprovalMessage(plan));
        return;
      }
      const source = currentCustomerSource();
      const issued = await issueApprovalLink({
        storedUrl: null,
        online: true,
        phone: source.customerPhone,
        syncDraft: () => ensureServerQuote(source),
      });
      if (!issued.ok) {
        setCopyMessage(issued.message);
        return;
      }
      await rememberApprovalUrl(issued.url);
      await Clipboard.setStringAsync(issued.url);
      setCopyMessage(COPY_APPROVAL_LINK_COPIED);
    } catch {
      setCopyMessage(copyApprovalMessage({ action: 'failed' }));
    } finally {
      setCopyingLink(false);
    }
  }

  const headerMenu = useQuoteScreenChrome({
    title: 'New Quote',
    status: quoteStatus,
    quoteId: quote?.serverId || (typeof id === 'string' ? id : undefined),
  });

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={colors.accent} />
        {headerMenu}
      </View>
    );
  }

  if (loadError || !quote) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorText}>{loadError || QUOTE_NOT_FOUND}</Text>
        {headerMenu}
      </View>
    );
  }

  async function startTypedQuote(): Promise<void> {
    if (typingQuoteRef.current) return;
    typingQuoteRef.current = true;
    try {
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      const quoteId = await createOfflineTypedQuote(contractorId);
      router.push(`/draft/${quoteId}` as Href);
    } finally {
      typingQuoteRef.current = false;
    }
  }

  if (showBuildingQuote({ status: quoteStatus, lineCount: lineItems.length })) {
    return (
      <>
        <BuildingQuoteState onTypeQuote={() => { void startTypedQuote(); }} />
        {headerMenu}
      </>
    );
  }

  const sendEnabled = canSend(lineItems.length)
    && hasCustomerFacingLines(lineItems)
    && !needsReview;
  const subtotalCents = recalculateTotal(lineItems);
  const vatTotals = quoteVatTotals(subtotalCents, locale.vatPercent);
  const subtotalDisplay = formatMoneyCents(subtotalCents, locale.currencyCode);
  const vatDisplay = vatTotals
    ? formatMoneyCents(vatTotals.vatCents, locale.currencyCode)
    : '—';
  const totalDisplay = formatMoneyCents(
    vatTotals?.totalCents ?? subtotalCents,
    locale.currencyCode,
  );
  const listRows = draftListRows(rooms, lineItems);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <FlatList
        ref={flatListRef}
        data={listRows}
        keyExtractor={(row, index) => draftListRowKey(row, index)}
        renderItem={({ item: row }) => {
          if (row.kind === 'room') {
            const renaming = roomRenameId === row.room.id;
            return (
              <View style={styles.roomHeader}>
                {renaming ? (
                  <TextInput
                    style={styles.roomHeaderTitle}
                    value={roomRenameDraft}
                    onChangeText={setRoomRenameDraft}
                    maxLength={ROOM_NAME_MAX_LENGTH}
                    autoFocus
                    returnKeyType="done"
                    onSubmitEditing={() => { void handleRenameRoom(row.room.id, roomRenameDraft); }}
                    onBlur={() => { void handleRenameRoom(row.room.id, roomRenameDraft); }}
                    accessibilityLabel={`${ROOM_RENAME_LABEL} ${row.room.name}`}
                  />
                ) : (
                  <Pressable
                    onPress={() => {
                      setRoomRenameId(row.room.id);
                      setRoomRenameDraft(row.room.name);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${ROOM_RENAME_LABEL} ${row.room.name}`}
                  >
                    <Text style={styles.roomHeaderTitle}>{row.room.name}</Text>
                  </Pressable>
                )}
                <View style={styles.roomHeaderActions}>
                  <Pressable
                    onPress={() => {
                      setAddToRoomId(row.room.id);
                      setShowCatalogPicker(true);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${ADD_LINE_LABEL} in ${row.room.name}`}
                    style={styles.roomHeaderButton}
                  >
                    <Text style={styles.roomHeaderButtonText}>{ADD_LINE_LABEL}</Text>
                  </Pressable>
                  {VISION_PHOTO_IMPORT_ENABLED ? (
                    <Pressable
                      onPress={() => { void handleImportFromPhoto(row.room.id); }}
                      accessibilityRole="button"
                      accessibilityLabel={`${IMPORT_FROM_PHOTO_LABEL} in ${row.room.name}. ${PHOTO_IMPORT_BLANK_PRICE_HINT}`}
                      style={styles.roomHeaderButton}
                    >
                      <Text style={styles.roomHeaderButtonText}>{IMPORT_FROM_PHOTO_LABEL}</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => setRoomNoteId(row.room.id)}
                    accessibilityRole="button"
                    accessibilityLabel={
                      hasPrivateNote(row.room.privateNote)
                        ? `Edit room note. ${PRIVATE_NOTE_INTERNAL_HINT}`
                        : `${ROOM_NOTE_ADD}. ${PRIVATE_NOTE_INTERNAL_HINT}`
                    }
                    style={styles.roomHeaderButton}
                  >
                    <Text style={styles.roomHeaderButtonText}>
                      {hasPrivateNote(row.room.privateNote) ? 'Room note' : ROOM_NOTE_ADD}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => handleDeleteRoom(row.room.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`${ROOM_DELETE_LABEL} ${row.room.name}`}
                    style={styles.roomHeaderButton}
                  >
                    <Text style={styles.roomHeaderButtonText}>{ROOM_DELETE_LABEL}</Text>
                  </Pressable>
                </View>
                {hasPrivateNote(row.room.privateNote) ? (
                  <Text style={styles.lineNoteHint}>{normalizePrivateNote(row.room.privateNote)}</Text>
                ) : null}
                <PhotoStrip
                  photos={photosForRoom(photos, row.room.id)}
                  onAdd={() => { void handleAddPhoto({ roomId: row.room.id }); }}
                  onRemove={handleRemovePhoto}
                />
              </View>
            );
          }
          if (row.kind === 'ungrouped') {
            return (
              <View style={styles.roomHeader}>
                <Text style={styles.roomHeaderTitle}>{UNGROUPED_ROOM_LABEL}</Text>
              </View>
            );
          }
          const item = row.item;
          const index = row.index;
          const priceUnknown = isUnknownUnitPrice(item.unitPriceCents);
          const tier = priceUnknown ? 'needs_input' : confidenceTier(item.confidence);
          const displayTier = tier === 'clean' ? undefined : tier;
          const chrome = optionLineChrome(lineItems, index);
          const isAlt = chrome.badgeIsAlt;
          const assignedRoom = rooms.find((room) => room.id === item.roomId);
          return (
            <View style={isAlt ? styles.altBlock : undefined}>
              <LineItemRow
                testID={index === lineItems.length - 1 ? 'draft-line-last' : undefined}
                name={item.name}
                quantity={item.quantity}
                unit={item.unit}
                unitPriceCents={item.unitPriceCents}
                confidence={displayTier}
                priceSource={item.priceSource}
                quantitySource={item.quantitySource}
                onNameCommit={(name) => { void handleNameCommit(index, name); }}
                onQuantityCommit={(quantity) => { void handleQuantitySet(index, quantity); }}
                onUnitPriceCommit={(cents) => { void handleUnitPriceCommit(index, cents); }}
                onPriceDetails={() => setPriceEditIndex(index)}
                onDelete={() => { void handleDeleteItem(index); }}
              />
              {rooms.length > 0 ? (
                <View style={styles.roomAssign}>
                  <Pressable
                    testID="line-move-room"
                    onPress={() =>
                      setRoomPickerIndex(roomPickerIndex === index ? null : index)
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`${ROOM_MOVE_LABEL} ${item.name}`}
                    style={styles.roomAssignButton}
                  >
                    <Text style={styles.roomAssignText}>
                      {`${ROOM_MOVE_LABEL}: ${assignedRoom?.name ?? ROOM_UNGROUPED_CHOICE}`}
                    </Text>
                  </Pressable>
                  {roomPickerIndex === index ? (
                    <View style={styles.roomPicker}>
                      <Pressable
                        onPress={() => { void handleAssignRoom(index, null); }}
                        accessibilityRole="button"
                        accessibilityLabel={ROOM_UNGROUPED_CHOICE}
                        style={styles.roomPickerChoice}
                      >
                        <Text style={styles.roomPickerChoiceText}>{ROOM_UNGROUPED_CHOICE}</Text>
                      </Pressable>
                      {rooms.map((room) => (
                        <Pressable
                          key={room.id}
                          testID={`room-choice-${room.name}`}
                          onPress={() => { void handleAssignRoom(index, room.id); }}
                          accessibilityRole="button"
                          accessibilityLabel={room.name}
                          style={styles.roomPickerChoice}
                        >
                          <Text style={styles.roomPickerChoiceText}>{room.name}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : null}
              {chrome.kind === 'pair' ? (
                <View style={styles.optionRow}>
                  <Text style={[styles.optionBadge, chrome.badgeIsAlt && styles.optionBadgeAlt]}>
                    {chrome.badge}
                  </Text>
                  {chrome.showSelect ? (
                    <Pressable
                      onPress={() => { void handleSelectOption(index); }}
                      accessibilityRole="button"
                      accessibilityLabel={chrome.accessibilityLabel}
                      style={styles.optionSelectButton}
                    >
                      <Text style={styles.optionSelectText}>{chrome.selectLabel}</Text>
                    </Pressable>
                  ) : chrome.selectedHint ? (
                    <Text style={styles.optionSelectedHint} accessibilityLabel={chrome.accessibilityLabel}>
                      {chrome.selectedHint}
                    </Text>
                  ) : null}
                </View>
              ) : chrome.kind === 'add' ? (
                <Pressable
                  style={styles.optionAddButton}
                  onPress={() => setAlternateForIndex(index)}
                  accessibilityRole="button"
                  accessibilityLabel={chrome.accessibilityLabel}
                >
                  <Text style={styles.optionAddText}>{chrome.addLabel}</Text>
                </Pressable>
              ) : null}
              <Pressable
                style={styles.lineNoteButton}
                onPress={() => setLineNoteIndex(index)}
                accessibilityRole="button"
                accessibilityLabel={
                  hasPrivateNote(item.privateNote)
                    ? `Edit private note. ${PRIVATE_NOTE_INTERNAL_HINT}`
                    : `${LINE_PRIVATE_NOTE_ADD}. ${PRIVATE_NOTE_INTERNAL_HINT}`
                }
              >
                <Text
                  style={[
                    styles.lineNoteText,
                    !hasPrivateNote(item.privateNote) && styles.lineNotePlaceholder,
                  ]}
                  numberOfLines={2}
                >
                  {normalizePrivateNote(item.privateNote) || LINE_PRIVATE_NOTE_ADD}
                </Text>
                <Text style={styles.lineNoteHint}>{PRIVATE_NOTE_INTERNAL_HINT}</Text>
              </Pressable>
              <PhotoStrip
                photos={item.clientId ? photosForLine(photos, item.clientId) : []}
                onAdd={() => { void handleAddPhoto({ lineIndex: index, roomId: item.roomId }); }}
                onRemove={handleRemovePhoto}
              />
            </View>
          );
        }}
        onScrollToIndexFailed={(info) => {
          const offset = info.averageItemLength * info.index;
          flatListRef.current?.scrollToOffset({ offset, animated: true });
        }}
        ListHeaderComponent={
          <>
            <SyncStatusLine
              onRetry={() => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                router.push('/sync-issues' as any);
              }}
            />
            {needsReview ? (
              <ReviewBeforeSendingBanner
                onAcknowledge={() => {
                  if (!draft) return;
                  void acknowledgeDraftReview(draft.id).then(() => {
                    setNeedsReview(false);
                    setValidationError('');
                  });
                }}
              />
            ) : null}
            {quoteStatus === 'ai_failed' ? (
              <AiFailedBanner
                view={aiFailedRecoveryView({
                  audioExists,
                  lineCount: lineItems.length,
                  lineItemsJson: draft?.lineItemsJson,
                  failureStage: parseAiFailureStage(quoteAiFailureStage),
                })}
                retryDisabled={retryingVoice}
                onRetry={() => {
                  void handleRetryVoice();
                }}
                onRecordAgain={() => {
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  router.push(`/voice-record?quoteId=${id}` as any);
                }}
                onAddItems={() => setShowCatalogPicker(true)}
              />
            ) : null}
            <ClientSentenceField
              value={clientSentence}
              onChangeText={handleClientSentenceChange}
              onBlur={() => { void sentenceSync.flush(); }}
            />
            <View style={styles.customerFields}>
              <Text style={styles.customerLabel}>{CUSTOMER_NAME_LABEL}</Text>
              <TextInput
                style={styles.customerInput}
                value={customerName}
                onChangeText={handleCustomerNameChange}
                onBlur={() => { void nameSync.flush(); }}
                placeholder="Customer name"
                placeholderTextColor={colors.mutedText}
                accessibilityLabel={CUSTOMER_NAME_LABEL}
              />
              <Text style={styles.customerLabel}>{EXCLUSIONS_LABEL}</Text>
              <Text style={styles.customerHint}>{EXCLUSIONS_HINT}</Text>
              <TextInput
                style={[styles.customerInput, styles.exclusionsInput]}
                value={exclusions}
                onChangeText={handleExclusionsChange}
                onBlur={() => { void exclusionsSync.flush(); }}
                placeholder={EXCLUSIONS_PLACEHOLDER}
                placeholderTextColor={colors.mutedText}
                multiline
                accessibilityLabel={`${EXCLUSIONS_LABEL}. ${EXCLUSIONS_HINT}`}
              />
            </View>
            <PhotoStrip
              photos={photosForQuote(photos)}
              onAdd={() => { void handleAddPhoto({}); }}
              onRemove={handleRemovePhoto}
            />
            <View style={styles.addRoomRow}>
              <TextInput
                testID="draft-room-name"
                style={styles.addRoomInput}
                value={newRoomName}
                onChangeText={setNewRoomName}
                placeholder={ADD_ROOM_PLACEHOLDER}
                placeholderTextColor={colors.mutedText}
                maxLength={80}
                returnKeyType="done"
                onSubmitEditing={() => { void handleAddRoom(); }}
                accessibilityLabel={ADD_ROOM_PLACEHOLDER}
              />
              <Pressable
                testID="draft-add-room"
                style={styles.addRoomButton}
                onPress={() => { void handleAddRoom(); }}
                accessibilityRole="button"
                accessibilityLabel={ADD_ROOM_LABEL}
              >
                <Text style={styles.addRoomButtonText}>{ADD_ROOM_LABEL}</Text>
              </Pressable>
            </View>
          </>
        }
        ListEmptyComponent={
          <View style={styles.emptyLines}>
            <Text style={styles.emptyLinesText}>No lines yet. Add a line with a name, quantity, and unit price.</Text>
          </View>
        }
        ListFooterComponent={
          <>
            <Pressable
              style={styles.addItemButton}
              onPress={() => {
                setAddToRoomId(null);
                setShowCatalogPicker(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={ADD_LINE_LABEL}
            >
              <Text style={styles.addItemText}>{ADD_LINE_LABEL}</Text>
            </Pressable>
            {VISION_PHOTO_IMPORT_ENABLED ? (
              <Pressable
                style={styles.addItemButton}
                onPress={() => { void handleImportFromPhoto(null); }}
                accessibilityRole="button"
                accessibilityLabel={`${IMPORT_FROM_PHOTO_LABEL}. ${PHOTO_IMPORT_BLANK_PRICE_HINT}`}
              >
                <Ionicons name="camera-outline" size={20} color={colors.accent} />
                <Text style={styles.addItemText}>{IMPORT_FROM_PHOTO_LABEL}</Text>
              </Pressable>
            ) : null}
            <PrivateNoteField
              value={privateNote}
              onChangeText={handlePrivateNoteChange}
              onBlur={handlePrivateNoteBlur}
            />
            <View style={styles.phoneBlock}>
              <TextInput
                style={[styles.phoneInput, styles.phoneInputDefault]}
                keyboardType="phone-pad"
                placeholder="Customer phone number"
                placeholderTextColor={colors.mutedText}
                value={phone}
                onChangeText={handlePhoneChange}
                onBlur={() => { void phoneSync.flush(); }}
                returnKeyType="done"
              />
              {validationError.length > 0 ? (
                <Text style={styles.validationError}>{validationError}</Text>
              ) : null}
            </View>
            <QuoteTotalsBlock
              subtotal={subtotalDisplay}
              taxLabel={`${taxLabelForCountry(locale.countryCode)} ${formatVatPercent(locale.vatPercent)}%`}
              taxAmount={vatDisplay}
              total={totalDisplay}
            />
          </>
        }
        style={styles.list}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: quoteScrollPadding(insets.bottom) }}
      />

      {copyMessage ? (
        <Text style={styles.copyMessage} accessibilityLiveRegion="polite">
          {copyMessage}
        </Text>
      ) : null}
      <QuoteActionBar bottomInset={insets.bottom}>
        <FilledAction
          testID="draft-send"
          slot="primary"
          label={handoff === 'file' ? SEND_QUOTE_BUSY : SEND_QUOTE_LABEL}
          accessibilityLabel={SEND_QUOTE_A11Y}
          onPress={() => { void handleSendPress(); }}
          disabled={handoff !== 'idle' || !sendEnabled}
        />
        <TextAction
          testID="draft-copy-approval"
          slot="copyApprovalLink"
          label={copyingLink ? 'Copying…' : COPY_APPROVAL_LINK_LABEL}
          accessibilityLabel={COPY_APPROVAL_LINK_LABEL}
          onPress={() => { void handleCopyApprovalLink(); }}
          disabled={copyingLink || handoff !== 'idle'}
        />
        <TextAction
          testID="draft-text-quote"
          slot="textQuote"
          label={handoff === 'text' ? TEXT_QUOTE_BUSY : TEXT_QUOTE_LABEL}
          accessibilityLabel={TEXT_QUOTE_A11Y}
          onPress={() => { void handleTextQuotePress(); }}
          disabled={handoff !== 'idle' || copyingLink || !sendEnabled}
        />
      </QuoteActionBar>

      <PriceEditSheet
        visible={priceEditIndex !== null}
        currentPriceCents={
          priceEditIndex !== null ? lineItems[priceEditIndex].unitPriceCents : null
        }
        currentPriceSource={
          priceEditIndex !== null ? lineItems[priceEditIndex].priceSource : null
        }
        currentMaterialCostCents={
          priceEditIndex !== null
            ? lineItems[priceEditIndex].materialCostCents ?? null
            : null
        }
        markupPercent={markupPercent}
        unit={priceEditIndex !== null ? lineItems[priceEditIndex].unit : null}
        onSave={(result) => { void handlePriceSave(result); }}
        onDismiss={() => setPriceEditIndex(null)}
      />

      <PrivateNoteSheet
        visible={lineNoteIndex !== null}
        lineName={lineNoteIndex !== null ? lineItems[lineNoteIndex]?.name ?? '' : ''}
        currentNote={
          lineNoteIndex !== null
            ? normalizePrivateNote(lineItems[lineNoteIndex]?.privateNote)
            : null
        }
        onSave={(note) => { void handleLineNoteSave(normalizePrivateNote(note)); }}
        onDismiss={() => setLineNoteIndex(null)}
      />

      <PrivateNoteSheet
        visible={roomNoteId !== null}
        lineName={rooms.find((room) => room.id === roomNoteId)?.name ?? ''}
        currentNote={normalizePrivateNote(
          rooms.find((room) => room.id === roomNoteId)?.privateNote,
        )}
        onSave={(note) => { void handleRoomNoteSave(normalizePrivateNote(note)); }}
        onDismiss={() => setRoomNoteId(null)}
      />

      <AlternateOptionSheet
        visible={alternateForIndex !== null}
        baseName={alternateForIndex !== null ? lineItems[alternateForIndex]?.name ?? '' : ''}
        onSave={(value) => { void handleAddAlternate(value); }}
        onDismiss={() => setAlternateForIndex(null)}
      />

      <AddLineSheet
        visible={showCatalogPicker}
        suggestions={catalogItems.map((c) => ({
          id: c.id,
          name: c.name,
          unitPriceCents: c.unitPriceCents,
          unit: c.unit,
        }))}
        onFreeText={(line) => { void handleAddFreeText(line); }}
        onSelectSuggestion={(item) => { void handleAddItem(item); }}
        onDismiss={() => {
          setShowCatalogPicker(false);
          setAddToRoomId(null);
        }}
      />

      <UndoToast
        visible={showUndo}
        onUndo={() => { void handleUndoDelete(); }}
        onDismiss={() => {
          setShowUndo(false);
          setUndoItem(null);
        }}
      />
      {headerMenu}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.dominant,
  },
  list: {
    flex: 1,
  },
  phoneBlock: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.dominant,
  },
  addItemButton: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  addItemText: {
    fontSize: typography.body.fontSize,
    fontWeight: typography.body.fontWeight,
    lineHeight: typography.body.lineHeight,
    color: colors.text,
  },
  addRoomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  addRoomInput: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    paddingHorizontal: spacing.md,
    fontSize: typography.body.fontSize,
    color: colors.text,
    backgroundColor: colors.dominant,
  },
  addRoomButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  addRoomButtonText: {
    fontSize: typography.label.fontSize,
    fontWeight: '700',
    color: colors.text,
  },
  roomHeader: {
    backgroundColor: colors.secondary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  roomHeaderTitle: {
    fontSize: typography.body.fontSize,
    fontWeight: '700',
    lineHeight: typography.body.lineHeight,
    color: colors.text,
  },
  roomHeaderActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  roomHeaderButton: {
    minHeight: 44,
    justifyContent: 'center',
  },
  roomHeaderButtonText: {
    fontSize: typography.label.fontSize,
    fontWeight: '700',
    color: colors.text,
  },
  roomAssign: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.dominant,
  },
  roomAssignButton: {
    minHeight: 44,
    justifyContent: 'center',
  },
  roomAssignText: {
    fontSize: typography.label.fontSize,
    fontWeight: '700',
    color: colors.text,
  },
  roomPicker: {
    gap: 0,
  },
  roomPickerChoice: {
    minHeight: 44,
    justifyContent: 'center',
  },
  roomPickerChoiceText: {
    fontSize: typography.label.fontSize,
    color: colors.text,
  },
  lineNoteButton: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.secondary,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: 2,
  },
  lineNoteText: {
    fontSize: typography.label.fontSize,
    fontWeight: typography.label.fontWeight,
    lineHeight: typography.label.lineHeight,
    color: colors.text,
  },
  lineNotePlaceholder: {
    color: colors.text,
  },
  lineNoteHint: {
    fontSize: 12,
    lineHeight: 16,
    color: colors.mutedText,
  },
  altBlock: {
    backgroundColor: colors.secondary,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
    backgroundColor: colors.secondary,
  },
  optionBadge: {
    fontSize: typography.label.fontSize,
    fontWeight: '700',
    lineHeight: typography.label.lineHeight,
    color: colors.text,
  },
  optionBadgeAlt: {
    color: colors.mutedText,
  },
  optionSelectButton: {
    minHeight: 44,
    justifyContent: 'center',
  },
  optionSelectText: {
    fontSize: typography.label.fontSize,
    fontWeight: '700',
    color: colors.text,
  },
  optionSelectedHint: {
    fontSize: typography.label.fontSize,
    fontWeight: typography.label.fontWeight,
    lineHeight: typography.label.lineHeight,
    color: colors.mutedText,
  },
  optionAddButton: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    backgroundColor: colors.dominant,
  },
  optionAddText: {
    fontSize: typography.label.fontSize,
    fontWeight: '700',
    color: colors.text,
  },
  emptyLines: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.lg,
  },
  emptyLinesText: {
    fontSize: typography.body.fontSize,
    lineHeight: typography.body.lineHeight,
    color: colors.mutedText,
  },
  customerFields: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.xs,
    backgroundColor: colors.dominant,
  },
  customerLabel: {
    color: colors.text,
    fontSize: typography.body.fontSize,
    fontWeight: '700',
    marginTop: spacing.sm,
  },
  customerHint: {
    color: colors.mutedText,
    fontSize: typography.label.fontSize,
  },
  customerInput: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: spacing.sm,
    color: colors.text,
    backgroundColor: colors.secondary,
    fontSize: typography.body.fontSize,
  },
  exclusionsInput: {
    minHeight: 88,
    paddingVertical: spacing.sm,
    textAlignVertical: 'top',
  },
  phoneInput: {
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: spacing.md,
    minHeight: 48,
    fontSize: typography.body.fontSize,
    color: colors.text,
    backgroundColor: colors.secondary,
  },
  phoneInputDefault: {
    borderColor: colors.border,
  },
  errorText: {
    fontSize: typography.body.fontSize,
    fontWeight: typography.body.fontWeight,
    lineHeight: typography.body.lineHeight,
    color: colors.mutedText,
    textAlign: 'center',
    paddingHorizontal: spacing.xl,
  },
  validationError: {
    fontSize: typography.label.fontSize,
    fontWeight: typography.label.fontWeight,
    lineHeight: typography.label.lineHeight,
    color: colors.errorText,
  },
  copyMessage: {
    fontSize: typography.label.fontSize,
    lineHeight: typography.label.lineHeight,
    color: colors.mutedText,
    textAlign: 'center',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
  },
});

export default function DraftScreenRoute(): JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <DraftScreen key={draftEditorKey(id)} />;
}
