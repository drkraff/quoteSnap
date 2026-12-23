import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const BEFORE_LINE = 'Before the call';
export const AFTER_LINE = 'After the call';

export function speechSlice(bytes) {
  const at = bytes.indexOf(Buffer.from('mdat'));
  if (at < 4) return null;
  const size = bytes.readUInt32BE(at - 4);
  const end = at - 4 + size;
  if (end > bytes.length || end - (at + 4) < 32) return null;
  const payload = bytes.subarray(at + 4, end);
  const mid = Math.floor(payload.length / 2);
  return Buffer.from(payload.subarray(mid, mid + 16));
}

export function loadSpeechClips(dir = path.join(here, 'fixtures')) {
  return {
    before: speechSlice(readFileSync(path.join(dir, 'segment-before.m4a'))),
    after: speechSlice(readFileSync(path.join(dir, 'segment-after.m4a'))),
  };
}

export function speechLinesInUpload(upload, clips = loadSpeechClips()) {
  const body = Buffer.isBuffer(upload) ? upload : Buffer.from(upload);
  const lines = [];
  if (clips.before && body.includes(clips.before)) lines.push(BEFORE_LINE);
  if (clips.after && body.includes(clips.after)) lines.push(AFTER_LINE);
  return lines;
}
