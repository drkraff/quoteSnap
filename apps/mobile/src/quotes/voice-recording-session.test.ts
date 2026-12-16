import {
  E2E_VOICE_SAMPLE_NAME,
  MIC_CONTINUE_LABEL,
  MIC_FINISH_LABEL,
  MIC_STOPPED_BODY,
  VOICE_UPLOAD_RETRY_BODY,
  VOICE_UPLOAD_RETRY_LABEL,
  decideTake,
  durationSecondsFromMillis,
  e2eVoiceSampleEnabled,
  memoSeconds,
  parseVoiceAutoStart,
  persistedVoiceUri,
  savedHoldUri,
  selectPersistedVoiceUri,
  shouldAutoStartVoiceRecording,
  shouldClearVoiceCheckpointOnLeave,
  voiceAfterStopHref,
  voiceEnqueueFailureUx,
  voiceStopFailureUx,
} from './voice-recording-session';

describe('decideTake', () => {
  it('keeps the memo running through home, lock, and the notification shade', () => {
    for (const state of ['background', 'inactive', 'active']) {
      expect(decideTake('recording', { type: 'app_state', state }).effect).toBe('keep_recording');
    }
    expect(decideTake('idle', { type: 'app_state', state: 'background' }).effect).toBe('none');
    expect(decideTake('held', { type: 'app_state', state: 'background' }).effect).toBe('none');
  });

  it('holds the partial when the mic is taken and still lets him continue or finish', () => {
    expect(decideTake('recording', { type: 'audio_focus', focus: 'loss' }).effect).toBe('hold');
    expect(decideTake('recording', { type: 'audio_focus', focus: 'loss_transient' }).effect).toBe('hold');
    expect(
      decideTake('recording', { type: 'audio_focus', focus: 'loss_transient_can_duck' }).effect,
    ).toBe('none');
    expect(decideTake('held', { type: 'audio_focus', focus: 'loss' }).effect).toBe('none');
    expect(decideTake('held', { type: 'continue' }).effect).toBe('record_next');
    expect(decideTake('recording', { type: 'continue' }).effect).toBe('none');
    expect(decideTake('held', { type: 'finish' }).effect).toBe('enqueue');
    expect(decideTake('recording', { type: 'stop' }).effect).toBe('enqueue');
    expect(decideTake('idle', { type: 'finish' }).effect).toBe('none');
    expect(decideTake('stopped', { type: 'stop' }).effect).toBe('none');
    expect(MIC_STOPPED_BODY.toLowerCase()).toContain('saved');
    expect(MIC_CONTINUE_LABEL).toBe('Continue');
    expect(MIC_FINISH_LABEL).toBe('Finish');
  });
});

describe('memo duration', () => {
  it('adds the saved part to the segment that is still recording', () => {
    expect(durationSecondsFromMillis(1500)).toBe(1);
    expect(durationSecondsFromMillis(0)).toBe(0);
    expect(durationSecondsFromMillis(Number.NaN)).toBe(0);
    expect(memoSeconds(10, 3)).toBe(13);
    expect(memoSeconds(-1, Number.NaN)).toBe(0);
  });
});

describe('savedHoldUri', () => {
  const hold = {
    kind: 'voice_recording',
    audioUri: 'file:///docs/voice-hold-1.m4a',
  };

  it('reopens a saved partial and ignores a live cache file or a queued upload', () => {
    expect(savedHoldUri({ checkpoint: hold, quoteStatus: null, uploadQueued: false })).toBe(
      hold.audioUri,
    );
    expect(
      savedHoldUri({
        checkpoint: { kind: 'voice_recording', audioUri: 'file:///cache/Audio/recording-1.m4a' },
        quoteStatus: null,
        uploadQueued: false,
      }),
    ).toBeNull();
    expect(savedHoldUri({ checkpoint: hold, quoteStatus: 'ai_processing', uploadQueued: false })).toBeNull();
    expect(savedHoldUri({ checkpoint: hold, quoteStatus: null, uploadQueued: true })).toBeNull();
    expect(savedHoldUri({ checkpoint: null, quoteStatus: null, uploadQueued: false })).toBeNull();
  });
});

describe('e2eVoiceSampleEnabled', () => {
  it('is on only for the emulator flag value', () => {
    expect(e2eVoiceSampleEnabled('1')).toBe(true);
    expect(e2eVoiceSampleEnabled(undefined)).toBe(false);
    expect(e2eVoiceSampleEnabled('')).toBe(false);
    expect(e2eVoiceSampleEnabled('true')).toBe(false);
  });
});

describe('persistedVoiceUri', () => {
  it('keeps the mic take unless sample mode is on and a sample uri is set', () => {
    const mic = 'file:///cache/recording.m4a';
    const sample = `file:///files/${E2E_VOICE_SAMPLE_NAME}`;
    expect(persistedVoiceUri({ sampleMode: false, sampleUri: sample, recordingUri: mic })).toBe(mic);
    expect(persistedVoiceUri({ sampleMode: true, sampleUri: null, recordingUri: mic })).toBe(mic);
    expect(persistedVoiceUri({ sampleMode: true, sampleUri: sample, recordingUri: mic })).toBe(sample);
  });
});

describe('selectPersistedVoiceUri', () => {
  const mic = 'file:///cache/recording.m4a';
  const sample = `file:///files/${E2E_VOICE_SAMPLE_NAME}`;

  it('uploads the mic take when the e2e flag is off even if the sample file exists', async () => {
    const readSampleUri = jest.fn(async () => sample);
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      sampleFlag: undefined,
      readSampleUri,
    })).resolves.toBe(mic);
    expect(readSampleUri).not.toHaveBeenCalled();
  });

  it('uses the sample file only when the e2e flag is on and the lookup finds it', async () => {
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      sampleFlag: '1',
      readSampleUri: async () => sample,
    })).resolves.toBe(sample);
  });

  it('keeps the mic take when the sample file is missing or the lookup throws', async () => {
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      sampleFlag: '1',
      readSampleUri: async () => null,
    })).resolves.toBe(mic);
    await expect(selectPersistedVoiceUri({
      recordingUri: mic,
      sampleFlag: '1',
      readSampleUri: async () => {
        throw new Error('unreadable');
      },
    })).resolves.toBe(mic);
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
