import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AFTER_LINE,
  BEFORE_LINE,
  loadSpeechClips,
  speechLinesInUpload,
} from './segment-speech.mjs';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const before = readFileSync(path.join(fixtures, 'segment-before.m4a'));
const after = readFileSync(path.join(fixtures, 'segment-after.m4a'));

test('a joined memo names speech from both sides, and the first clip alone does not', () => {
  const clips = loadSpeechClips(fixtures);
  assert.ok(clips.before);
  assert.ok(clips.after);
  assert.equal(clips.before.equals(clips.after), false);
  assert.deepEqual(speechLinesInUpload(before, clips), [BEFORE_LINE]);
  assert.deepEqual(speechLinesInUpload(after, clips), [AFTER_LINE]);
  assert.deepEqual(speechLinesInUpload(Buffer.concat([before, after]), clips), [
    BEFORE_LINE,
    AFTER_LINE,
  ]);
  assert.deepEqual(speechLinesInUpload(Buffer.alloc(0), clips), []);
});
