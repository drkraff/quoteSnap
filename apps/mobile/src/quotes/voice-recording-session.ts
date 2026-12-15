export const VOICE_UPLOAD_RETRY_BODY =
  'The recording is saved on this phone, but it did not join the upload queue. Try again.';

export const VOICE_UPLOAD_RETRY_LABEL = 'Try again';

/** Background ends the take. Inactive (notification shade) does not. */
export function shouldPersistRecordingOnBackground(
  appState: string,
  isRecording: boolean,
): boolean {
  return isRecording && appState === 'background';
}

export type VoiceStopFailureUx = 'quiet' | 'mic_settings' | 'save_alert';

export function voiceStopFailureUx(input: {
  persisted: boolean;
  permissionGranted: boolean;
}): VoiceStopFailureUx {
  if (input.persisted) return 'quiet';
  if (!input.permissionGranted) return 'mic_settings';
  return 'save_alert';
}

export function voiceEnqueueFailureUx(queued: boolean): 'leave' | 'retry_on_screen' {
  return queued ? 'leave' : 'retry_on_screen';
}

/**
 * After Stop, go straight to the draft when the m4a is in the offline queue.
 * A failed queue write stays on the recorder so Try again can enqueue it.
 * Null means stay. The href never carries audio bytes or a price.
 */
export function voiceAfterStopHref(input: { queued: boolean; quoteId: string }): string | null {
  if (!input.queued) return null;
  const quoteId = input.quoteId.trim();
  if (!quoteId) return null;
  return `/draft/${quoteId}`;
}

/**
 * A failed queue write leaves the m4a and the resume checkpoint. Closing the
 * recorder must keep that checkpoint. An in-progress cache take, or a take
 * that already joined the queue, is cleared on leave.
 */
export function shouldClearVoiceCheckpointOnLeave(keepForRecovery: boolean): boolean {
  return !keepForRecovery;
}

export type VoiceRecordingPhase = 'idle' | 'recording' | 'stopped';

/** Quotes passes start=1. Anything else, including a missing param, stays manual. */
export function parseVoiceAutoStart(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === '1';
}

/**
 * One tap on Quotes starts the take when this screen opens.
 * Record again (a quote id, no start flag) stays idle so a saved retry is
 * not overwritten. A pending upload or a take already underway is left alone.
 */
export function shouldAutoStartVoiceRecording(input: {
  start: unknown;
  reuseQuoteId: string;
  pendingUpload: boolean;
  phase: VoiceRecordingPhase;
  alreadyAttempted: boolean;
}): boolean {
  if (input.alreadyAttempted || input.pendingUpload) return false;
  if (input.phase !== 'idle') return false;
  if (input.reuseQuoteId.trim() !== '') return false;
  return parseVoiceAutoStart(input.start);
}

export const E2E_VOICE_SAMPLE_NAME = 'vela-voice-sample.wav';

export function e2eVoiceSampleEnabled(flag: string | undefined): boolean {
  return flag === '1';
}

export function persistedVoiceUri(input: {
  sampleMode: boolean;
  sampleUri: string | null;
  recordingUri: string;
}): string {
  if (input.sampleMode && input.sampleUri) return input.sampleUri;
  return input.recordingUri;
}

export async function selectPersistedVoiceUri(input: {
  recordingUri: string;
  sampleFlag: string | undefined;
  readSampleUri: () => Promise<string | null>;
}): Promise<string> {
  if (!e2eVoiceSampleEnabled(input.sampleFlag)) return input.recordingUri;
  try {
    const sampleUri = await input.readSampleUri();
    return persistedVoiceUri({
      sampleMode: true,
      sampleUri,
      recordingUri: input.recordingUri,
    });
  } catch {
    return input.recordingUri;
  }
}
