import fs from 'fs';
import path from 'path';
import { liveDraftQuoteFields } from './live-draft-quote';

const KITCHEN_ID = '11111111-1111-4111-8111-111111111111';
const draftScreen = fs.readFileSync(
  path.join(__dirname, '../../app/(app)/draft/[id].tsx'),
  'utf8',
);
const voiceFlow = fs.readFileSync(
  path.join(__dirname, '../../../../e2e/android/flows/02-voice-quote.yaml'),
  'utf8',
);

describe('liveDraftQuoteFields', () => {
  it('starts empty when the editor opens while voice is still processing', () => {
    expect(
      liveDraftQuoteFields({
        status: 'ai_processing',
        aiFailureStage: null,
        roomsJson: null,
      }),
    ).toEqual({
      status: 'ai_processing',
      aiFailureStage: null,
      rooms: [],
    });
  });

  it('picks up Kitchen rooms written after that empty open', () => {
    const opened = liveDraftQuoteFields({
      status: 'ai_processing',
      roomsJson: null,
    });
    expect(opened.rooms).toEqual([]);

    const afterVoice = liveDraftQuoteFields({
      status: 'draft_local',
      roomsJson: JSON.stringify([{ id: KITCHEN_ID, name: 'Kitchen' }]),
    });
    expect(afterVoice.status).toBe('draft_local');
    expect(afterVoice.rooms.map((room) => room.name)).toEqual(['Kitchen']);
    expect(JSON.stringify(afterVoice)).not.toMatch(/\$/);
  });
});

describe('DraftScreen live quote observe', () => {
  it('applies liveDraftQuoteFields from both quote observers, not only on mount', () => {
    expect(draftScreen).toContain('liveDraftQuoteFields');
    expect(draftScreen).toMatch(
      /findAndObserve\(id\)[\s\S]*liveDraftQuoteFields\(record\)/,
    );
    expect(draftScreen).toMatch(
      /quote\.observe\(\)\.subscribe[\s\S]*liveDraftQuoteFields\(updated\)/,
    );
    const uses = draftScreen.split('liveDraftQuoteFields').length - 1;
    expect(uses).toBeGreaterThanOrEqual(3);
  });

  it('does not keep the empty room list until remount after a voice write', () => {
    expect(draftScreen).not.toMatch(/launchApp/);
    const mountOnlyRooms = draftScreen.match(/setRooms\(parseRoomsJson/g) ?? [];
    expect(mountOnlyRooms.length).toBe(1);
  });
});

describe('Maestro voice flow', () => {
  it('asserts Kitchen and $255.00 on the open draft without relaunching', () => {
    expect(voiceFlow.split('launchApp:').length - 1).toBe(1);
    expect(voiceFlow).toContain('Move to: Kitchen');
    expect(voiceFlow).toMatch(/\$255/);
    expect(voiceFlow).toContain('Kitchen faucet');
    expect(voiceFlow).not.toMatch(/Relaunch so the saved Kitchen/);
    expect(voiceFlow).toContain('notVisible');
    expect(voiceFlow).toContain('building-quote');
  });
});
