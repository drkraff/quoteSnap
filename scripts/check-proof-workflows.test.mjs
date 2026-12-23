import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { unwiredProofs } from './check-proof-workflows.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = 'scripts/android-recording-background-proof.sh';
const e2eSource = readFileSync(path.join(root, 'scripts/android-e2e'), 'utf8');
const voiceSampleOnly = `
jobs:
  emulator:
    steps:
      - name: Boot emulator and run the voice sample
        with:
          script: npm run android:e2e -- --assume-emulator --skip-build --voice-sample
`;

test('the voice-sample-only job leaves the background proof unwired', () => {
  assert.deepEqual(
    unwiredProofs({ scripts: [script], e2eSource, workflows: [voiceSampleOnly] }),
    [script],
  );
});

test('a workflow command that passes --background-proof wires the proof', () => {
  const wired = voiceSampleOnly.replace('--voice-sample', '--background-proof');
  assert.deepEqual(
    unwiredProofs({ scripts: [script], e2eSource, workflows: [wired] }),
    [],
  );
});

test('the workflows in this tree run every proof script', () => {
  const workflows = ['android-voice-sample.yml', 'android-e2e.yml', 'ci.yml', 'quote-lifecycle.yml']
    .map((name) => readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
  assert.deepEqual(
    unwiredProofs({ scripts: [script], e2eSource, workflows }),
    [],
  );
});
