import fs from 'fs';
import path from 'path';
import { shouldFlushDraftFieldsOnAppState } from '../sync/draft-field-flush';
import {
  RESUME_KIND_DRAFT,
  RESUME_KIND_VOICE,
  RESUME_PROMPT_DISMISS,
  RESUME_PROMPT_RESUME,
  RESUME_PROMPT_TITLE,
  beginResumePromptIfNeeded,
  canResumeDraftQuote,
  checkpointAfterDraftResumePlan,
  draftResumeCheckpointPlan,
  draftResumeWriteIsCurrent,
  parseResumeCheckpointRow,
  pendingVoiceUploadFromCheckpoint,
  pickResumeTarget,
  releaseResumePromptSlot,
  resetResumePromptSlotForTests,
  resumeHref,
  resumePromptBody,
  voiceStopAlreadyPersisted,
  voiceUploadQueuedForResume,
  type ResumeCheckpointFields,
} from './resume-checkpoint';

describe('parseResumeCheckpointRow', () => {
  it('accepts voice and draft kinds and trims ids', () => {
    expect(
      parseResumeCheckpointRow({
        kind: RESUME_KIND_VOICE,
        quoteId: '  q1  ',
        audioUri: ' file:///cache/rec.m4a ',
      }),
    ).toEqual({
      kind: RESUME_KIND_VOICE,
      quoteId: 'q1',
      audioUri: 'file:///cache/rec.m4a',
    });
    expect(
      parseResumeCheckpointRow({
        kind: RESUME_KIND_DRAFT,
        quoteId: 'draft-1',
        audioUri: null,
      }),
    ).toEqual({
      kind: RESUME_KIND_DRAFT,
      quoteId: 'draft-1',
      audioUri: null,
    });
  });

  it('rejects unknown kinds and empty quote ids', () => {
    expect(parseResumeCheckpointRow({ kind: 'catalog', quoteId: 'q1' })).toBeNull();
    expect(
      parseResumeCheckpointRow({
        kind: RESUME_KIND_DRAFT,
        quoteId: '   ',
        audioUri: '',
      }),
    ).toEqual({
      kind: RESUME_KIND_DRAFT,
      quoteId: null,
      audioUri: null,
    });
  });
});

describe('resumeHref', () => {
  it('routes a draft edit to the editor and a recording to the mic', () => {
    expect(resumeHref({ kind: RESUME_KIND_DRAFT, quoteId: 'q1' })).toBe('/draft/q1');
    expect(resumeHref({ kind: RESUME_KIND_DRAFT, quoteId: null })).toBeNull();
    expect(resumeHref({ kind: RESUME_KIND_VOICE, quoteId: null })).toBe('/voice-record');
    expect(resumeHref({ kind: RESUME_KIND_VOICE, quoteId: 'q1' })).toBe(
      '/voice-record?quoteId=q1',
    );
  });
});

describe('pickResumeTarget', () => {
  const draftCheckpoint = {
    kind: RESUME_KIND_DRAFT,
    quoteId: 'q1',
    audioUri: null,
  } as const;
  const voiceCheckpoint = {
    kind: RESUME_KIND_VOICE,
    quoteId: null,
    audioUri: 'file:///cache/rec.m4a',
  } as const;
  const retryVoiceCheckpoint = {
    kind: RESUME_KIND_VOICE,
    quoteId: 'failed-q',
    audioUri: null,
  } as const;

  it('does not prompt when there is no checkpoint', () => {
    expect(pickResumeTarget({ checkpoint: null })).toBeNull();
  });

  it('resumes a local or ai_failed draft after auth restore', () => {
    expect(
      pickResumeTarget({
        checkpoint: draftCheckpoint,
        quote: { status: 'draft_local', isArchived: false },
      }),
    ).toEqual({
      kind: RESUME_KIND_DRAFT,
      href: '/draft/q1',
      quoteId: 'q1',
    });
    expect(
      pickResumeTarget({
        checkpoint: draftCheckpoint,
        quote: { status: 'ai_failed', isArchived: null },
      }),
    ).toEqual({
      kind: RESUME_KIND_DRAFT,
      href: '/draft/q1',
      quoteId: 'q1',
    });
  });

  it('does not resume archived, missing, sent, or processing drafts', () => {
    expect(
      pickResumeTarget({
        checkpoint: draftCheckpoint,
        quote: { status: 'draft_local', isArchived: true },
      }),
    ).toBeNull();
    expect(pickResumeTarget({ checkpoint: draftCheckpoint, quote: null })).toBeNull();
    expect(
      pickResumeTarget({
        checkpoint: { ...draftCheckpoint, quoteId: null },
        quote: { status: 'draft_local' },
      }),
    ).toBeNull();
    expect(
      pickResumeTarget({
        checkpoint: draftCheckpoint,
        quote: { status: 'sent' },
      }),
    ).toBeNull();
    expect(
      pickResumeTarget({
        checkpoint: draftCheckpoint,
        quote: { status: 'draft_queued' },
      }),
    ).toBeNull();
    expect(
      pickResumeTarget({
        checkpoint: draftCheckpoint,
        quote: { status: 'failed_send' },
      }),
    ).toBeNull();
  });

  it('reopens the recorder after a mid-take crash', () => {
    expect(pickResumeTarget({ checkpoint: voiceCheckpoint })).toEqual({
      kind: RESUME_KIND_VOICE,
      href: '/voice-record',
      quoteId: null,
    });
  });

  it('keeps FAIL-04 retry quoteId when the crashed take was a re-record', () => {
    expect(
      pickResumeTarget({
        checkpoint: retryVoiceCheckpoint,
        quote: { status: 'ai_failed' },
      }),
    ).toEqual({
      kind: RESUME_KIND_VOICE,
      href: '/voice-record?quoteId=failed-q',
      quoteId: 'failed-q',
    });
  });

  it('does not reopen the mic after Stop already persisted ai_processing (FAIL-03)', () => {
    expect(
      pickResumeTarget({
        checkpoint: { ...voiceCheckpoint, quoteId: 'q-new' },
        quote: { status: 'ai_processing' },
      }),
    ).toBeNull();
    expect(
      pickResumeTarget({
        checkpoint: retryVoiceCheckpoint,
        quote: { status: 'ai_processing' },
      }),
    ).toBeNull();
    expect(
      pickResumeTarget({
        checkpoint: {
          kind: RESUME_KIND_VOICE,
          quoteId: 'q-new',
          audioUri: 'file:///docs/q-new.m4a',
        },
        quote: { status: 'ai_processing' },
        voiceUploadQueued: true,
      }),
    ).toBeNull();
  });

  it('reopens an ai_processing take that never joined the upload queue', () => {
    expect(
      pickResumeTarget({
        checkpoint: {
          kind: RESUME_KIND_VOICE,
          quoteId: 'q-new',
          audioUri: 'file:///docs/q-new.m4a',
        },
        quote: { status: 'ai_processing' },
        voiceUploadQueued: false,
      }),
    ).toEqual({
      kind: RESUME_KIND_VOICE,
      href: '/voice-record?quoteId=q-new',
      quoteId: 'q-new',
    });
    expect(
      pendingVoiceUploadFromCheckpoint({
        checkpoint: {
          kind: RESUME_KIND_VOICE,
          quoteId: 'q-new',
          audioUri: 'file:///docs/q-new.m4a',
        },
        routeQuoteId: 'q-new',
        quoteStatus: 'ai_processing',
      }),
    ).toEqual({ quoteId: 'q-new', filePath: 'file:///docs/q-new.m4a' });
    expect(
      pendingVoiceUploadFromCheckpoint({
        checkpoint: {
          kind: RESUME_KIND_VOICE,
          quoteId: 'q-new',
          audioUri: 'file:///docs/q-new.m4a',
        },
        routeQuoteId: 'q-new',
        quoteStatus: 'ai_failed',
      }),
    ).toBeNull();
    expect(
      voiceUploadQueuedForResume(
        [{ entityType: 'audio', entityId: 'q-new', action: 'create', status: 'pending' }],
        'q-new',
      ),
    ).toBe(true);
    expect(voiceUploadQueuedForResume([], 'q-new')).toBe(false);
  });

  it('drops a stale retry id when the quote row is gone', () => {
    expect(
      pickResumeTarget({
        checkpoint: retryVoiceCheckpoint,
        quote: null,
      }),
    ).toEqual({
      kind: RESUME_KIND_VOICE,
      href: '/voice-record',
      quoteId: null,
    });
  });
});

describe('canResumeDraftQuote / voiceStopAlreadyPersisted', () => {
  it('allows FAIL-05 manual fallback drafts and not frozen quotes', () => {
    expect(canResumeDraftQuote({ status: 'ai_failed' })).toBe(true);
    expect(canResumeDraftQuote({ status: 'draft_local' })).toBe(true);
    expect(canResumeDraftQuote({ status: 'sent' })).toBe(false);
    expect(canResumeDraftQuote({ status: 'draft_local', isArchived: true })).toBe(false);
  });

  it('treats only ai_processing as an already-stopped take', () => {
    expect(voiceStopAlreadyPersisted({ status: 'ai_processing' })).toBe(true);
    expect(voiceStopAlreadyPersisted({ status: 'ai_failed' })).toBe(false);
    expect(voiceStopAlreadyPersisted(null)).toBe(false);
  });
});

describe('resume prompt copy', () => {
  it('uses the FAIL-07 title and dismissable actions', () => {
    expect(RESUME_PROMPT_TITLE).toBe('Resume where you left off');
    expect(RESUME_PROMPT_RESUME).toBe('Resume');
    expect(RESUME_PROMPT_DISMISS).toBe('Not now');
    expect(resumePromptBody(RESUME_KIND_VOICE)).toContain('recording');
    expect(resumePromptBody(RESUME_KIND_DRAFT)).toContain('draft');
  });
});

describe('beginResumePromptIfNeeded', () => {
  beforeEach(() => {
    resetResumePromptSlotForTests();
  });

  it('fires once per cold start so Quotes remounts do not re-Alert', () => {
    expect(beginResumePromptIfNeeded()).toBe(true);
    expect(beginResumePromptIfNeeded()).toBe(false);
    resetResumePromptSlotForTests();
    expect(beginResumePromptIfNeeded()).toBe(true);
  });

  it('can release a cancelled first pass so Strict Mode still prompts', () => {
    expect(beginResumePromptIfNeeded()).toBe(true);
    releaseResumePromptSlot();
    expect(beginResumePromptIfNeeded()).toBe(true);
  });
});

const draftMark: ResumeCheckpointFields = {
  kind: RESUME_KIND_DRAFT,
  quoteId: 'q1',
  audioUri: null,
};

/**
 * The draft screen's foreground transitions, with the flush allowed to finish.
 * A crash is the absence of a transition: the row is left as it was.
 */
function draftCheckpointAfterClose(events: string[]): ResumeCheckpointFields | null {
  let generation = 0;
  let focused = true;
  let checkpoint: ResumeCheckpointFields | null = draftMark;
  let pendingClear: number | null = null;

  function settleClear(): void {
    if (pendingClear == null) return;
    const writeGeneration = pendingClear;
    pendingClear = null;
    if (!draftResumeWriteIsCurrent(writeGeneration, generation)) return;
    if (!focused) return;
    checkpoint = checkpointAfterDraftResumePlan({
      plan: 'clear',
      checkpoint,
      mark: null,
    });
  }

  for (const appState of events) {
    const plan = draftResumeCheckpointPlan(appState);
    if (plan === 'clear') {
      generation += 1;
      pendingClear = generation;
      settleClear();
      continue;
    }
    if (plan === 'mark' && focused) {
      generation += 1;
      checkpoint = checkpointAfterDraftResumePlan({
        plan: 'mark',
        checkpoint,
        mark: draftMark,
      });
    }
  }
  return checkpoint;
}

function promptFor(checkpoint: ResumeCheckpointFields | null, status: 'draft_local' | 'ai_failed') {
  return pickResumeTarget({
    checkpoint,
    quote: { status, isArchived: false },
  });
}

describe('draft resume after a normal close', () => {
  it('leaves no prompt after background or swipe-away, and still prompts after a crash', () => {
    expect(shouldFlushDraftFieldsOnAppState('background')).toBe(true);
    expect(shouldFlushDraftFieldsOnAppState('inactive')).toBe(true);
    expect(draftResumeCheckpointPlan('background')).toBe('clear');
    expect(draftResumeCheckpointPlan('inactive')).toBe('clear');
    expect(draftResumeCheckpointPlan('active')).toBe('mark');
    expect(draftResumeCheckpointPlan('unknown')).toBe('keep');

    for (const status of ['draft_local', 'ai_failed'] as const) {
      expect(promptFor(draftCheckpointAfterClose(['background']), status)).toBeNull();
      expect(promptFor(draftCheckpointAfterClose(['inactive']), status)).toBeNull();

      const crashed = promptFor(draftCheckpointAfterClose([]), status);
      expect(crashed).toEqual({
        kind: RESUME_KIND_DRAFT,
        href: '/draft/q1',
        quoteId: 'q1',
      });
      expect(RESUME_PROMPT_TITLE).toBe('Resume where you left off');
      expect(crashed && resumePromptBody(crashed.kind)).toBe(
        'You were editing a quote draft when the app closed.',
      );
    }
  });

  it('re-arms the mark when the editor returns, so a later crash still prompts', () => {
    const returned = draftCheckpointAfterClose(['background', 'active']);
    expect(promptFor(returned, 'draft_local')).toEqual({
      kind: RESUME_KIND_DRAFT,
      href: '/draft/q1',
      quoteId: 'q1',
    });
    expect(
      promptFor(draftCheckpointAfterClose(['inactive', 'active', 'background']), 'ai_failed'),
    ).toBeNull();
  });

  it('does not let a background clear that lost the race wipe the re-armed mark', () => {
    const clearGeneration = 1;
    let generation = clearGeneration;
    let checkpoint: ResumeCheckpointFields | null = null;
    generation += 1;
    checkpoint = checkpointAfterDraftResumePlan({
      plan: 'mark',
      checkpoint,
      mark: draftMark,
    });
    if (draftResumeWriteIsCurrent(clearGeneration, generation)) {
      checkpoint = checkpointAfterDraftResumePlan({
        plan: 'clear',
        checkpoint,
        mark: null,
      });
    }
    expect(promptFor(checkpoint, 'draft_local')).toEqual({
      kind: RESUME_KIND_DRAFT,
      href: '/draft/q1',
      quoteId: 'q1',
    });
  });

  it('does not clear a voice take when the draft plan is clear', () => {
    const voice = {
      kind: RESUME_KIND_VOICE,
      quoteId: 'q-voice',
      audioUri: 'file:///cache/rec.m4a',
    } as const;
    expect(
      checkpointAfterDraftResumePlan({
        plan: 'clear',
        checkpoint: voice,
        mark: null,
      }),
    ).toEqual(voice);
    expect(
      pickResumeTarget({ checkpoint: voice, quote: null })?.kind,
    ).toBe(RESUME_KIND_VOICE);
  });
});

describe('draft editor AppState wiring', () => {
  const draftScreen = fs.readFileSync(
    path.join(__dirname, '../../app/(app)/draft/[id].tsx'),
    'utf8',
  );

  it('clears the draft mark from the background handler and marks it again when active', () => {
    const handler = draftScreen.slice(
      draftScreen.indexOf("AppState.addEventListener('change'"),
      draftScreen.indexOf('subscription.remove()'),
    );
    expect(handler).toContain('draftResumeCheckpointPlan(next)');
    expect(handler).toContain("plan === 'mark'");
    expect(handler).toContain('draftResumeWriteIsCurrent');
    expect(handler).toContain('clearResumeCheckpoints(contractorId, RESUME_KIND_DRAFT)');
    expect(handler).toContain('flushDraftFieldSyncs');
    expect(handler.indexOf('flushDraftFieldSyncs')).toBeLessThan(
      handler.indexOf('clearResumeCheckpoints(contractorId, RESUME_KIND_DRAFT)'),
    );
  });
});
