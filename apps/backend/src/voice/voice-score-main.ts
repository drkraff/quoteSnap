import "dotenv/config";
import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { VoiceFetch } from "./voice-client.js";
import {
  scoreVoiceDirectory,
  VOICE_SCORE_JSON,
  VOICE_SCORE_MARKDOWN,
} from "./voice-score.js";

export type VoiceScoreCliOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: VoiceFetch;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
};

export async function runVoiceScoreCli(
  argv: readonly string[],
  options?: VoiceScoreCliOptions,
): Promise<number> {
  const stdout = options?.stdout ?? writeStdout;
  const stderr = options?.stderr ?? writeStderr;
  const directory = argv[0];
  if (argv.length !== 1 || directory === undefined || directory.trim() === "") {
    stderr("usage: npm run voice:score --workspace=apps/backend -- <dir>\n");
    return 1;
  }
  try {
    const run = await scoreVoiceDirectory(directory, {
      env: options?.env,
      fetchImpl: options?.fetchImpl ?? fetch,
    });
    await publish(directory, VOICE_SCORE_JSON, run.json);
    await publish(directory, VOICE_SCORE_MARKDOWN, run.markdown);
    stdout(`${String(run.summary.linesCorrectPercent)}\n`);
    if (run.summary.failed.length === 0) return 0;
    for (const failed of run.summary.failed) {
      stderr(`${failed.id}: ${failed.error}\n`);
    }
    return 1;
  } catch (error) {
    stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function publish(dir: string, name: string, body: string): Promise<void> {
  const temp = path.join(dir, `${name}.tmp`);
  await writeFile(temp, body);
  await rename(temp, path.join(dir, name));
}

function writeStdout(text: string): void {
  process.stdout.write(text);
}

function writeStderr(text: string): void {
  process.stderr.write(text);
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  (entry.endsWith("voice-score-main.ts") || entry.endsWith("voice-score-main.js"))
) {
  runVoiceScoreCli(process.argv.slice(2))
    .then((code) => {
      process.exit(code);
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
