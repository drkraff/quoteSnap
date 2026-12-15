import {
  E2E_VOICE_SAMPLE_NAME,
  VOICE_UPLOAD_RETRY_BODY,
  VOICE_UPLOAD_RETRY_LABEL,
  parseVoiceAutoStart,
  persistedVoiceUri,
  selectPersistedVoiceUri,
  shouldAutoStartVoiceRecording,
  shouldClearVoiceCheckpointOnLeave,
  shouldPersistRecordingOnBackground,
  voiceAfterStopHref,
  voiceEnqueueFailureUx,
  voiceStopFailureUx,
} from './voice-recording-session';

describe('persistedVoiceUri', () => {
  it('keeps the mic take unless the voice-sample file is present', () => {
    const mic = 'file:///cache/recording.m4a';
    const sample = `file:///files/${E2E_VOICE_SAMPLE_NAME}`;
    expect(persistedVoiceUri({ sampleMode: false, sampleUri: sample, recordingUri: mic })).toBe(mic);
    expect(persistedVoiceUri({ sampleMode: true, sampleUri: null, recordingUri: mic })).toBe(mic);
    expect(persistedVoiceUri({ sampleMode: true, sampleUri: sample, recordingUri: mic })).toBe(sample);
  });
});

describe('selectPersistedVoiceUri', () => {
  const mic = 'file:///cache/recording.m4a';

  it('uses the sample file when the lookup finds it', async () => {
    const sample = `file:///files/${E2E_VOICE_SAMPLE_NAME}`;
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      readSampleUri: async () => sample,
    })).resolves.toBe(sample);
  });

  it('keeps the mic take when the sample file is missing or the lookup throws', async () => {
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      readSampleUri: async () => null,
    })).resolves.toBe(mic);
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      readSampleUri: async () => {
        throw new Error('unreadable');
      },
    })).resolves.toBe(mic);
  });
});

describe('shouldPersistRecordingOnBackground', () => {
  it('saves an in-progress take when the app is backgrounded', () => {
    expect(shouldPersistRecordingOnBackground('background', true)).toBe(true);
    expect(shouldPersistRecordingOnBackground('inactive', true)).toBe(false);
    expect(shouldPersistRecordingOnBackground('background', false)).toBe(false);
    expect(shouldPersistRecordingOnBackground('active', true)).toBe(false);
  });
});

describe('voiceStopFailureUx', () => {
  it('points at Settings when the mic is denied mid-take and stays quiet after the file is saved', () => {
    expect(voiceStopFailureUx({ persisted: false, permissionGranted: false })).toBe('mic_settings');
    expect(voiceStopFailureUx({ persisted: false, permissionGranted: true })).toBe('save_alert');
    expect(voiceStopFailureUx({ persisted: true, permissionGranted: false })).toBe('quiet');
  });
});

describe('voiceEnqueueFailureUx', () => {
  it('keeps a retry on screen when the upload queue write fails', () => {
    expect(voiceEnqueueFailureUx(false)).toBe('retry_on_screen');
    expect(voiceEnqueueFailureUx(true)).toBe('leave');
    expect(VOICE_UPLOAD_RETRY_BODY.toLowerCase()).toContain('try again');
    expect(VOICE_UPLOAD_RETRY_LABEL).toBe('Try again');
    expect(VOICE_UPLOAD_RETRY_BODY.toLowerCase()).not.toContain('stack');
  });
});

describe('voiceAfterStopHref', () => {
  it('opens the draft as soon as the recording is queued and stays put when it is not', () => {
    expect(voiceAfterStopHref({ queued: true, quoteId: 'q-1' })).toBe('/draft/q-1');
    expect(voiceAfterStopHref({ queued: false, quoteId: 'q-1' })).toBeNull();
    expect(voiceAfterStopHref({ queued: true, quoteId: '  ' })).toBeNull();
  });
});

describe('shouldClearVoiceCheckpointOnLeave', () => {
  it('keeps the checkpoint after a failed queue write so the take can be resumed', () => {
    expect(shouldClearVoiceCheckpointOnLeave(true)).toBe(false);
    expect(shouldClearVoiceCheckpointOnLeave(false)).toBe(true);
  });
});

describe('shouldAutoStartVoiceRecording', () => {
  const ready = {
    start: '1',
    reuseQuoteId: '',
    pendingUpload: false,
    phase: 'idle' as const,
    alreadyAttempted: false,
  };

  it('starts once when Quotes opens the recorder with start=1', () => {
    expect(parseVoiceAutoStart('1')).toBe(true);
    expect(parseVoiceAutoStart(['1'])).toBe(true);
    expect(parseVoiceAutoStart(undefined)).toBe(false);
    expect(parseVoiceAutoStart('true')).toBe(false);
    expect(shouldAutoStartVoiceRecording(ready)).toBe(true);
  });

  it('leaves Record again and a saved retry on the manual mic', () => {
    expect(shouldAutoStartVoiceRecording({ ...ready, start: undefined })).toBe(false);
    expect(shouldAutoStartVoiceRecording({ ...ready, reuseQuoteId: 'q-1' })).toBe(false);
    expect(shouldAutoStartVoiceRecording({ ...ready, pendingUpload: true })).toBe(false);
    expect(shouldAutoStartVoiceRecording({ ...ready, phase: 'recording' })).toBe(false);
    expect(shouldAutoStartVoiceRecording({ ...ready, phase: 'stopped' })).toBe(false);
    expect(shouldAutoStartVoiceRecording({ ...ready, alreadyAttempted: true })).toBe(false);
  });
});
