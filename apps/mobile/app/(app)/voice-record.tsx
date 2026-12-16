import { useState, useRef, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Alert,
  Linking,
  SafeAreaView,
  AppState,
} from 'react-native';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { database } from '../../src/db';
import { Quote } from '../../src/db/models/quote';
import { Draft } from '../../src/db/models/draft';
import { enqueue } from '../../src/sync/sync-queue';
import { useAuthStore } from '../../src/store/auth-store';
import { RecordingWaveform } from '../../src/components/voice/recording-waveform';
import { colors, spacing, typography, MIN_TOUCH_TARGET } from '../../src/theme/tokens';
import {
  MIC_PERMISSION_BODY,
  MIC_PERMISSION_CANCEL,
  MIC_PERMISSION_OPEN_SETTINGS,
  MIC_PERMISSION_TITLE,
} from '../../src/quotes/mic-permission';
import { localVoiceAudioPath } from '../../src/quotes/voice-audio';
import { findQuoteRecord } from '../../src/quotes/find-quote';
import { parseReuseQuoteId } from '../../src/quotes/retry-voice-quote';
import { assignStoredAiFailureStage } from '../../src/quotes/ai-failed-recovery';
import {
  voiceUploadEnqueueParams,
} from '../../src/quotes/voice-upload-queue';
import {
  MIC_CONTINUE_LABEL,
  MIC_FINISH_LABEL,
  MIC_STOPPED_BODY,
  VOICE_UPLOAD_RETRY_BODY,
  VOICE_UPLOAD_RETRY_LABEL,
  decideTake,
  durationSecondsFromMillis,
  isVoiceHoldPath,
  memoSeconds,
  savedHoldUri,
  shouldClearVoiceCheckpointOnLeave,
  voiceAfterStopHref,
  E2E_VOICE_SAMPLE_NAME,
  selectPersistedVoiceUri,
  shouldAutoStartVoiceRecording,
  voiceEnqueueFailureUx,
  voiceStopFailureUx,
} from '../../src/quotes/voice-recording-session';
import {
  concatVoiceM4a,
  listenForMicCut,
  startRecordingForeground,
  stopRecordingForeground,
  voiceFileDurationSeconds,
} from '../../modules/recording-foreground';
import {
  RESUME_KIND_VOICE,
  pendingVoiceUploadFromCheckpoint,
} from '../../src/quotes/resume-checkpoint';
import {
  clearResumeCheckpoints,
  loadResumeCheckpoint,
  upsertResumeCheckpoint,
} from '../../src/quotes/resume-checkpoint-store';

type RecordingState = 'idle' | 'recording' | 'held' | 'stopped';

const PROOF_SEGMENT_FILES = ['vela-segment-before.m4a', 'vela-segment-after.m4a'];
const backgroundProof = process.env.EXPO_PUBLIC_E2E_BACKGROUND_PROOF === '1';
const DURATION_TICK_MS = backgroundProof ? 2000 : 500;

async function stampProofSegment(uri: string, index: number): Promise<void> {
  if (process.env.EXPO_PUBLIC_E2E_BACKGROUND_PROOF !== '1') return;
  const name = PROOF_SEGMENT_FILES[index];
  if (!name) return;
  const from = `${FileSystem.documentDirectory ?? ''}${name}`;
  const info = await FileSystem.getInfoAsync(from);
  if (!info.exists || info.isDirectory) {
    throw new Error(`Missing background proof clip ${name}`);
  }
  await FileSystem.copyAsync({ from, to: uri });
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function VoiceRecordScreen(): JSX.Element {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { quoteId: reuseQuoteId, start: startParam } = useLocalSearchParams<{
    quoteId?: string;
    start?: string;
  }>();
  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [durationSeconds, setDurationSeconds] = useState(0);
  const recordingRef = useRef<Audio.Recording | null>(null);
  const phaseRef = useRef<RecordingState>('idle');
  const segmentsRef = useRef<string[]>([]);
  const heldSecondsRef = useRef(0);
  const startLockRef = useRef(false);
  const autoStartAttemptedRef = useRef(false);
  const visitRef = useRef(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stoppingRef = useRef(false);
  const pendingUploadRef = useRef<{ quoteId: string; filePath: string } | null>(null);
  const keepVoiceCheckpointRef = useRef(false);
  const [pendingUpload, setPendingUpload] = useState<{ quoteId: string; filePath: string } | null>(
    null,
  );

  const rememberPending = useCallback((next: { quoteId: string; filePath: string } | null) => {
    pendingUploadRef.current = next;
    setPendingUpload(next);
  }, []);

  const setPhase = useCallback((next: RecordingState) => {
    phaseRef.current = next;
    setRecordingState(next);
  }, []);

  useEffect(() => {
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!recordingRef.current && !startLockRef.current && segmentsRef.current.length === 0) {
        setPhase('idle');
        setDurationSeconds(0);
      }
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      const reuseId = parseReuseQuoteId(reuseQuoteId);
      let cancelled = false;
      if (contractorId) {
        if (reuseId) keepVoiceCheckpointRef.current = true;
        void (async () => {
          try {
            const checkpoint = await loadResumeCheckpoint(contractorId);
            let quoteStatus: string | null = null;
            let pending: { quoteId: string; filePath: string } | null = null;
            if (reuseId) {
              const found = await findQuoteRecord(() =>
                database.get<Quote>('quotes').find(reuseId),
              );
              quoteStatus = found.ok ? found.record.status : null;
              pending = pendingVoiceUploadFromCheckpoint({
                checkpoint,
                routeQuoteId: reuseId,
                quoteStatus,
              });
            }
            if (cancelled) {
              keepVoiceCheckpointRef.current = pending != null || segmentsRef.current.length > 0;
              return;
            }
            if (pending) {
              keepVoiceCheckpointRef.current = true;
              rememberPending(pending);
              setPhase('stopped');
              return;
            }
            const holdUri = savedHoldUri({
              checkpoint,
              quoteStatus,
              uploadQueued: false,
            });
            if (holdUri && !recordingRef.current && phaseRef.current !== 'recording') {
              const info = await FileSystem.getInfoAsync(holdUri);
              if (!cancelled && info.exists && !info.isDirectory && !recordingRef.current) {
                segmentsRef.current = [holdUri];
                keepVoiceCheckpointRef.current = true;
                const seconds = await voiceFileDurationSeconds(holdUri);
                heldSecondsRef.current = seconds;
                setDurationSeconds(seconds);
                setPhase('held');
                return;
              }
            }
            if (reuseId) keepVoiceCheckpointRef.current = false;
          } catch {
            if (reuseId) keepVoiceCheckpointRef.current = true;
          }
        })();
      }
      return () => {
        cancelled = true;
        visitRef.current += 1;
        autoStartAttemptedRef.current = false;
        startLockRef.current = false;
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        const recording = recordingRef.current;
        recordingRef.current = null;
        if (recording) {
          void recording.stopAndUnloadAsync().catch(() => {
            // Intentional leave — discard the in-progress cache take.
          });
        }
        void stopRecordingForeground();
        const keep = pendingUploadRef.current != null
          || keepVoiceCheckpointRef.current
          || segmentsRef.current.length > 0;
        if (
          contractorId
          && shouldClearVoiceCheckpointOnLeave(keep)
        ) {
          void clearResumeCheckpoints(contractorId, RESUME_KIND_VOICE).catch(() => {
            // Leaving the recorder must not throw.
          });
        }
      };
    }, [rememberPending, reuseQuoteId, setPhase]),
  );

  const handleStartRecording = useCallback(async (continueHold = false) => {
    if (startLockRef.current || recordingRef.current) return;
    if (!continueHold && phaseRef.current === 'held') return;
    const visit = visitRef.current;
    startLockRef.current = true;
    if (!continueHold) {
      segmentsRef.current = [];
      heldSecondsRef.current = 0;
      keepVoiceCheckpointRef.current = false;
    } else {
      keepVoiceCheckpointRef.current = true;
    }
    try {
      const { granted } = await Audio.requestPermissionsAsync();
      if (visit !== visitRef.current) {
        startLockRef.current = false;
        return;
      }
      if (!granted) {
        startLockRef.current = false;
        Alert.alert(
          MIC_PERMISSION_TITLE,
          MIC_PERMISSION_BODY,
          [
            { text: MIC_PERMISSION_CANCEL, style: 'cancel' },
            { text: MIC_PERMISSION_OPEN_SETTINGS, onPress: () => { void Linking.openSettings(); } },
          ],
        );
        return;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
        staysActiveInBackground: true,
      });
      await startRecordingForeground();
      if (visit !== visitRef.current) {
        startLockRef.current = false;
        await stopRecordingForeground();
        return;
      }

      const { recording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY,
      );

      if (visit !== visitRef.current) {
        startLockRef.current = false;
        await recording.stopAndUnloadAsync().catch(() => {
          // Left the screen before the take attached.
        });
        await stopRecordingForeground();
        return;
      }

      recordingRef.current = recording;
      setPhase('recording');
      setDurationSeconds(heldSecondsRef.current);

      intervalRef.current = setInterval(() => {
        const live = recordingRef.current;
        if (!live) return;
        void live.getStatusAsync().then((status) => {
          if (recordingRef.current !== live) return;
          const segment = durationSecondsFromMillis(status.durationMillis ?? 0);
          setDurationSeconds(memoSeconds(heldSecondsRef.current, segment));
        }).catch(() => undefined);
      }, DURATION_TICK_MS);

      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      const reuseId = parseReuseQuoteId(reuseQuoteId);
      const heldUri = segmentsRef.current.find((uri) => isVoiceHoldPath(uri)) ?? null;
      void upsertResumeCheckpoint({
        contractorId,
        kind: RESUME_KIND_VOICE,
        quoteId: reuseId || null,
        audioUri: heldUri ?? recording.getURI(),
      }).catch(() => {
        // FAIL-07 must not block or Alert during a take.
      });
    } catch {
      await stopRecordingForeground();
      if (visit !== visitRef.current) return;
      startLockRef.current = false;
      Alert.alert('Recording Error', 'Failed to start recording. Please try again.');
    }
  }, [reuseQuoteId, setPhase]);

  useFocusEffect(
    useCallback(() => {
      if (
        !shouldAutoStartVoiceRecording({
          start: startParam,
          reuseQuoteId: parseReuseQuoteId(reuseQuoteId),
          pendingUpload: pendingUploadRef.current != null,
          phase: 'idle',
          alreadyAttempted: autoStartAttemptedRef.current,
        })
      ) {
        return undefined;
      }
      autoStartAttemptedRef.current = true;
      void handleStartRecording();
      return undefined;
    }, [handleStartRecording, reuseQuoteId, startParam]),
  );

  const finalizeLive = useCallback(async (): Promise<{ uri: string; seconds: number } | null> => {
    const recording = recordingRef.current;
    if (!recording) return null;
    recordingRef.current = null;
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    let seconds = 0;
    try {
      const status = await recording.getStatusAsync();
      seconds = durationSecondsFromMillis(status.durationMillis ?? 0);
    } catch {
      seconds = 0;
    }
    let uri: string | null = null;
    try {
      await recording.stopAndUnloadAsync();
      uri = recording.getURI();
    } catch {
      try {
        uri = recording.getURI();
      } catch {
        uri = null;
      }
    }
    await stopRecordingForeground();
    if (!uri) return null;
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists || info.isDirectory || info.size <= 0) return null;
    const dest = `${FileSystem.documentDirectory ?? ''}voice-hold-${Date.now()}.m4a`;
    const existing = await FileSystem.getInfoAsync(dest);
    if (existing.exists) await FileSystem.deleteAsync(dest, { idempotent: true });
    await FileSystem.moveAsync({ from: uri, to: dest });
    return { uri: dest, seconds };
  }, []);

  const commitTake = useCallback(async (sources: string[]) => {
    const usable = sources.map((path) => path.trim()).filter((path) => path !== '');
    let persisted = false;
    try {
      if (usable.length === 0) {
        throw new Error('No recording URI available');
      }
      await stopRecordingForeground();
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      let newQuoteId = '';
      const reuseId = parseReuseQuoteId(reuseQuoteId);
      if (reuseId) {
        const found = await findQuoteRecord(() =>
          database.get<Quote>('quotes').find(reuseId),
        );
        if (found.ok) {
          newQuoteId = found.record.id;
          await database.write(async () => {
            await found.record.update((r) => {
              r.status = 'ai_processing';
              r.voiceJobId = null;
              assignStoredAiFailureStage(r, 'ai_processing');
            });
          });
        }
      }
      if (!newQuoteId) {
        await database.write(async () => {
          const newQuote = await database.get<Quote>('quotes').create((r) => {
            r.contractorId = contractorId;
            r.status = 'ai_processing';
            r.totalCents = 0;
            r.isArchived = false;
          });
          newQuoteId = newQuote.id;
          await database.get<Draft>('drafts').create((r) => {
            r.quoteId = newQuote.id;
            r.lineItemsJson = '[]';
          });
        });
      }

      const dest = localVoiceAudioPath(newQuoteId, FileSystem.documentDirectory);
      let files = usable;
      if (usable.length === 1) {
        const chosen = await selectPersistedVoiceUri({
          recordingUri: usable[0],
          sampleFlag: process.env.EXPO_PUBLIC_E2E_VOICE_SAMPLE,
          readSampleUri: async () => {
            const candidate = `${FileSystem.documentDirectory ?? ''}${E2E_VOICE_SAMPLE_NAME}`;
            const info = await FileSystem.getInfoAsync(candidate);
            return info.exists ? candidate : null;
          },
        });
        files = [chosen];
      }
      if (files.length === 1 && files[0] === dest) {
        persisted = true;
      } else if (files.length === 1) {
        const existing = await FileSystem.getInfoAsync(dest);
        if (existing.exists) {
          await FileSystem.deleteAsync(dest, { idempotent: true });
        }
        if (files[0] === usable[0]) {
          await FileSystem.moveAsync({ from: files[0], to: dest });
        } else {
          try {
            await FileSystem.copyAsync({ from: files[0], to: dest });
          } catch {
            await FileSystem.moveAsync({ from: usable[0], to: dest });
          }
        }
        persisted = true;
      } else {
        const existing = await FileSystem.getInfoAsync(dest);
        if (existing.exists) {
          await FileSystem.deleteAsync(dest, { idempotent: true });
        }
        await concatVoiceM4a(usable, dest);
        persisted = true;
        for (const source of usable) {
          if (source !== dest) {
            await FileSystem.deleteAsync(source, { idempotent: true }).catch(() => {});
          }
        }
      }
      segmentsRef.current = [];
      heldSecondsRef.current = 0;

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        staysActiveInBackground: false,
      });

      // Point the checkpoint at the saved file until the queue row exists.
      try {
        await upsertResumeCheckpoint({
          contractorId,
          kind: RESUME_KIND_VOICE,
          quoteId: newQuoteId,
          audioUri: dest,
        });
      } catch {
        // Local quote + m4a already exist.
      }

      // FAIL-03: local m4a + quote are already durable. Enqueue the voice
      // job. If the queue write fails, stay here so the contractor can retry
      // — do not Alert, and do not leave with no queue row.
      let queued = false;
      try {
        await enqueue(voiceUploadEnqueueParams(newQuoteId, dest));
        queued = true;
      } catch {
        queued = false;
      }

      const href = voiceAfterStopHref({ queued, quoteId: newQuoteId });
      if (href == null || voiceEnqueueFailureUx(queued) === 'retry_on_screen') {
        rememberPending({ quoteId: newQuoteId, filePath: dest });
        setPhase('stopped');
        return;
      }

      try {
        await clearResumeCheckpoints(contractorId, RESUME_KIND_VOICE);
      } catch {
        // Upload is already queued.
      }

      rememberPending(null);
      setPhase('stopped');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      router.replace(href as any);
    } catch {
      let granted = false;
      try {
        const permission = await Audio.getPermissionsAsync();
        granted = permission.granted;
      } catch {
        granted = false;
      }
      const ux = voiceStopFailureUx({ persisted, permissionGranted: granted });
      if (ux === 'mic_settings') {
        Alert.alert(
          MIC_PERMISSION_TITLE,
          MIC_PERMISSION_BODY,
          [
            { text: MIC_PERMISSION_CANCEL, style: 'cancel' },
            { text: MIC_PERMISSION_OPEN_SETTINGS, onPress: () => { void Linking.openSettings(); } },
          ],
        );
      } else if (ux === 'save_alert') {
        Alert.alert('Recording Error', 'Failed to save recording. Please try again.');
      }
      if (!persisted && segmentsRef.current.length > 0) {
        setPhase('held');
        return;
      }
      setPhase('idle');
    }
  }, [rememberPending, reuseQuoteId, router, setPhase]);

  const holdLiveTake = useCallback(async () => {
    if (stoppingRef.current) return;
    if (decideTake(phaseRef.current, { type: 'audio_focus', focus: 'loss' }).effect !== 'hold') {
      return;
    }
    stoppingRef.current = true;
    startLockRef.current = false;
    try {
      const saved = await finalizeLive();
      if (!saved) {
        setPhase(segmentsRef.current.length > 0 ? 'held' : 'idle');
        return;
      }
      await stampProofSegment(saved.uri, segmentsRef.current.length);
      heldSecondsRef.current += saved.seconds;
      const sources = [...segmentsRef.current, saved.uri];
      segmentsRef.current = sources;
      let holdUri = sources[0] ?? saved.uri;
      if (sources.length > 1) {
        const joined = `${FileSystem.documentDirectory ?? ''}voice-hold-${Date.now()}.m4a`;
        try {
          await concatVoiceM4a(sources, joined);
          segmentsRef.current = [joined];
          holdUri = joined;
          for (const source of sources) {
            if (source !== joined) {
              await FileSystem.deleteAsync(source, { idempotent: true }).catch(() => {});
            }
          }
        } catch {
          holdUri = sources[0] ?? saved.uri;
        }
      }
      setDurationSeconds(heldSecondsRef.current);
      keepVoiceCheckpointRef.current = true;
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      await upsertResumeCheckpoint({
        contractorId,
        kind: RESUME_KIND_VOICE,
        quoteId: parseReuseQuoteId(reuseQuoteId) || null,
        audioUri: holdUri,
      }).catch(() => {});
      setPhase('held');
    } catch {
      setPhase(segmentsRef.current.length > 0 ? 'held' : 'idle');
    } finally {
      stoppingRef.current = false;
    }
  }, [finalizeLive, reuseQuoteId, setPhase]);

  const handleStopRecording = useCallback(async () => {
    if (stoppingRef.current) return;
    const decision = decideTake(phaseRef.current, { type: 'stop' });
    if (decision.effect !== 'enqueue') return;
    if (!recordingRef.current && segmentsRef.current.length === 0) return;
    stoppingRef.current = true;
    startLockRef.current = false;
    try {
      const sources = [...segmentsRef.current];
      if (recordingRef.current) {
        const saved = await finalizeLive();
        if (saved) {
          await stampProofSegment(saved.uri, sources.length);
          heldSecondsRef.current += saved.seconds;
          sources.push(saved.uri);
        }
      }
      segmentsRef.current = sources;
      await commitTake(sources);
    } catch {
      if (segmentsRef.current.length > 0) setPhase('held');
      else setPhase('idle');
      Alert.alert('Recording Error', 'Failed to save recording. Please try again.');
    } finally {
      stoppingRef.current = false;
    }
  }, [commitTake, finalizeLive, setPhase]);

  const retryPendingUpload = useCallback(async () => {
    const pending = pendingUploadRef.current;
    if (!pending) return;
    try {
      await enqueue(voiceUploadEnqueueParams(pending.quoteId, pending.filePath));
      const contractorId = useAuthStore.getState().contractor?.id ?? '';
      if (contractorId) {
        await clearResumeCheckpoints(contractorId, RESUME_KIND_VOICE).catch(() => {});
      }
      rememberPending(null);
      const href = voiceAfterStopHref({ queued: true, quoteId: pending.quoteId });
      if (href) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        router.replace(href as any);
      } else {
        router.back();
      }
    } catch {
      // Stay on this screen so Try again is still there.
    }
  }, [rememberPending, router]);

  useEffect(() => {
    return listenForMicCut((focus) => {
      const decision = decideTake(phaseRef.current, { type: 'audio_focus', focus });
      if (decision.effect === 'hold') void holdLiveTake();
    });
  }, [holdLiveTake]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      const decision = decideTake(phaseRef.current, { type: 'app_state', state: next });
      if (decision.effect !== 'keep_recording' || next !== 'active') return;
      const live = recordingRef.current;
      if (!live) return;
      void live.getStatusAsync().then((status) => {
        if (recordingRef.current !== live) return;
        const segment = durationSecondsFromMillis(status.durationMillis ?? 0);
        setDurationSeconds(memoSeconds(heldSecondsRef.current, segment));
      }).catch(() => {});
    });
    return () => subscription.remove();
  }, []);

  const handleMicPress = useCallback(() => {
    if (
      recordingState === 'recording'
      && decideTake('recording', { type: 'stop' }).effect === 'enqueue'
    ) {
      void handleStopRecording();
      return;
    }
    if (recordingState === 'idle') {
      void handleStartRecording(false);
    }
  }, [recordingState, handleStartRecording, handleStopRecording]);

  const handleContinue = useCallback(() => {
    if (decideTake(phaseRef.current, { type: 'continue' }).effect !== 'record_next') return;
    void handleStartRecording(true);
  }, [handleStartRecording]);

  const handleFinish = useCallback(() => {
    if (decideTake(phaseRef.current, { type: 'finish' }).effect !== 'enqueue') return;
    void handleStopRecording();
  }, [handleStopRecording]);

  const isRecording = recordingState === 'recording';

  return (
    <SafeAreaView style={[styles.container, { paddingTop: insets.top }]}>
      {/* Close button */}
      <Pressable
        testID="voice-close"
        style={styles.closeButton}
        onPress={() => router.back()}
        accessibilityLabel="Close recording screen"
        accessibilityRole="button"
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <Ionicons name="close-outline" size={24} color={colors.mutedText} />
      </Pressable>

      {/* Title */}
      <Text style={styles.title}>Describe the job</Text>

      {/* Content area */}
      <View style={styles.content}>
        {pendingUpload ? (
          <View style={styles.retryBlock}>
            <Text style={styles.hint}>{VOICE_UPLOAD_RETRY_BODY}</Text>
            <Pressable
              style={styles.retryButton}
              onPress={() => {
                void retryPendingUpload();
              }}
              accessibilityRole="button"
              accessibilityLabel={VOICE_UPLOAD_RETRY_LABEL}
            >
              <Text style={styles.retryButtonText}>{VOICE_UPLOAD_RETRY_LABEL}</Text>
            </Pressable>
          </View>
        ) : null}
        {isRecording && !backgroundProof && (
          <View style={styles.waveformContainer}>
            <RecordingWaveform isRecording={isRecording} />
          </View>
        )}

        {recordingState === 'held' ? (
          <View style={styles.retryBlock}>
            <Text style={styles.hint}>{MIC_STOPPED_BODY}</Text>
            <Pressable
              testID="voice-continue"
              style={styles.retryButton}
              onPress={handleContinue}
              accessibilityRole="button"
              accessibilityLabel={MIC_CONTINUE_LABEL}
            >
              <Text style={styles.retryButtonText}>{MIC_CONTINUE_LABEL}</Text>
            </Pressable>
            <Pressable
              testID="voice-finish"
              style={styles.retryButton}
              onPress={handleFinish}
              accessibilityRole="button"
              accessibilityLabel={MIC_FINISH_LABEL}
            >
              <Text style={styles.retryButtonText}>{MIC_FINISH_LABEL}</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            testID="voice-mic"
            style={[
              styles.micButton,
              isRecording && styles.micButtonRecording,
            ]}
            onPress={handleMicPress}
            accessibilityLabel={isRecording ? 'Stop recording' : 'Start recording'}
            accessibilityRole="button"
            disabled={pendingUpload != null}
          >
            <Ionicons
              name={isRecording ? 'stop-outline' : 'mic-outline'}
              size={32}
              color={colors.text}
            />
          </Pressable>
        )}

        <Text testID="voice-duration" style={styles.duration}>
          {formatDuration(durationSeconds)}
        </Text>

        {recordingState === 'held' ? null : (
          <Text style={styles.hint}>
            {isRecording ? 'Tap to stop' : 'Tap to record'}
          </Text>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.dominant,
  },
  closeButton: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.md,
    width: MIN_TOUCH_TARGET,
    height: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  title: {
    fontSize: typography.heading.fontSize,
    fontWeight: typography.heading.fontWeight,
    lineHeight: typography.heading.lineHeight,
    color: colors.text,
    textAlign: 'center',
    marginTop: MIN_TOUCH_TARGET + spacing.md,
    marginHorizontal: spacing.xl,
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  waveformContainer: {
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  micButton: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  micButtonRecording: {
    backgroundColor: colors.destructive,
  },
  duration: {
    fontSize: typography.body.fontSize,
    fontWeight: typography.body.fontWeight,
    lineHeight: typography.body.lineHeight,
    color: colors.mutedText,
    textAlign: 'center',
  },
  hint: {
    fontSize: typography.label.fontSize,
    fontWeight: typography.label.fontWeight,
    lineHeight: typography.label.lineHeight,
    color: colors.mutedText,
    textAlign: 'center',
  },
  retryBlock: {
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  retryButton: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: 160,
    paddingHorizontal: spacing.lg,
    borderRadius: 8,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryButtonText: {
    color: colors.text,
    fontSize: typography.body.fontSize,
    fontWeight: '600',
  },
});
