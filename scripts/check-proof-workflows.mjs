import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function flagThatRuns(scriptBase, e2eSource) {
  const lines = e2eSource.split('\n');
  const at = lines.findIndex((line) => line.includes(scriptBase));
  if (at < 0) return null;
  for (let i = at; i >= 0; i -= 1) {
    const match = lines[i].match(/if \[\[ "\$([A-Z0-9_]+)" == 1 \]\]/);
    if (!match) continue;
    const setter = lines.find((line) => line.includes(`) ${match[1]}=1`));
    const flag = setter?.match(/(--[a-z0-9-]+)\)/);
    return flag ? flag[1] : null;
  }
  return null;
}

export function commandLines(workflowText) {
  return workflowText.split('\n').filter((line) => /^\s*(?:-\s*)?(?:run|script):/.test(line));
}

export function workflowRunsProof(workflowText, needle) {
  const commands = commandLines(workflowText);
  if (commands.some((line) => line.includes(needle))) return true;
  return commands.some((line) => line.includes('matrix.args')) && workflowText.includes(`args: ${needle}`);
}

export function unwiredProofs({ scripts, e2eSource, workflows }) {
  return scripts.filter((script) => {
    const base = path.basename(script);
    const flag = flagThatRuns(base, e2eSource);
    const needle = flag ?? base;
    return !workflows.some((text) => workflowRunsProof(text, needle));
  });
}

function readWorkflows(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map((name) => readFileSync(path.join(dir, name), 'utf8'));
}

function main() {
  const scripts = readdirSync(path.join(root, 'scripts'))
    .filter((name) => name.endsWith('-proof.sh'))
    .map((name) => path.join('scripts', name));
  const gaps = unwiredProofs({
    scripts,
    e2eSource: readFileSync(path.join(root, 'scripts/android-e2e'), 'utf8'),
    workflows: readWorkflows(path.join(root, '.github/workflows')),
  });
  if (gaps.length === 0) return;
  for (const script of gaps) {
    const flag = flagThatRuns(
      path.basename(script),
      readFileSync(path.join(root, 'scripts/android-e2e'), 'utf8'),
    );
    console.error(
      `${script} is not run by any workflow. Add a job whose run or script line passes ${flag ?? path.basename(script)}.`,
    );
  }
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
