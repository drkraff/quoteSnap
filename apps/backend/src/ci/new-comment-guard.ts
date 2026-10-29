import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { findRepoRoot, resolveBaseRef } from "../db/migration-audit.js";

export type ChangedSource = {
  path: string;
  text: string;
  addedLines: readonly number[];
};

export type CommentFinding = {
  path: string;
  line: number;
  text: string;
};

type Span = {
  pos: number;
  end: number;
};

const DIRECTIVE_PREFIXES = [
  "eslint-disable",
  "eslint-enable",
  "@ts-expect-error",
  "@ts-ignore",
  "@ts-nocheck",
  "@ts-check",
  "prettier-ignore",
  "istanbul ignore",
  "c8 ignore",
  "v8 ignore",
  "coverage ignore",
  "node:coverage ignore",
] as const;

const LEGAL_HEADER_PATTERNS = [
  /spdx-license-identifier/i,
  /all rights reserved/i,
  /licensed under/i,
] as const;

const ISSUE_PATH = /\/(?:issues|pulls|pull|merge_requests|pull-requests|bugs|bug)\/\d+(?:\/|$)/;
const RFC_PATH = /rfc\d+/;
const CVE_HREF = /CVE-\d{4}-\d+/;
const BROWSE_PATH = /\/browse\/[A-Za-z0-9]+-\d+(?:\/|$)/;
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/;
const PREAMBLE = /^[ \t\r\n]*(?:#![^\n]*\n)?[ \t\r\n]*$/;

function reject(message: string): never {
  throw new Error(message);
}

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  let count = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  if (text.charCodeAt(text.length - 1) === 10) count -= 1;
  return count;
}

function lineStarts(text: string): number[] {
  const count = lineCount(text);
  const starts: number[] = [];
  if (count === 0) return starts;
  starts.push(0);
  for (let index = 0; index < text.length && starts.length < count; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function lineContentEnd(text: string, starts: readonly number[], line: number): number {
  const next = starts[line];
  if (next !== undefined) return next - 1;
  return text.endsWith("\n") ? text.length - 1 : text.length;
}

function validatePath(filePath: string): void {
  if (filePath.includes("\\")) reject(`${filePath} contains a backslash`);
  if (filePath.startsWith("/") || /^[A-Za-z]:/.test(filePath)) reject(`${filePath} is absolute`);
  if (filePath.includes("/node_modules/")) reject(`${filePath} contains /node_modules/`);
  const segments = filePath.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    reject(`${filePath} contains an empty segment`);
  }
  if (segments.some((segment) => segment === "." || segment === "..")) {
    reject(`${filePath} contains a '.' or '..' segment`);
  }
  const underApp = filePath.startsWith("apps/mobile/") || filePath.startsWith("apps/backend/");
  const typescriptFile = filePath.endsWith(".ts") || filePath.endsWith(".tsx");
  if (!underApp || !typescriptFile) {
    reject(`${filePath} is not a TypeScript file under apps/mobile or apps/backend`);
  }
}

function validateAddedLines(filePath: string, text: string, addedLines: readonly number[]): void {
  const count = lineCount(text);
  for (const line of addedLines) {
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1) {
      reject(`${filePath} added line ${String(line)} is not an integer >= 1`);
    }
    if (line > count) reject(`${filePath} added line ${line} is past the end of the file`);
  }
}

function addRange(spans: Span[], seen: Set<number>, range: ts.CommentRange | undefined): void {
  if (!range || seen.has(range.pos) || range.end <= range.pos) return;
  seen.add(range.pos);
  spans.push({ pos: range.pos, end: range.end });
}

function addRanges(spans: Span[], seen: Set<number>, ranges: readonly ts.CommentRange[] | undefined): void {
  if (!ranges) return;
  for (const range of ranges) addRange(spans, seen, range);
}

function addJsxExpressionComments(
  text: string,
  sourceFile: ts.SourceFile,
  node: ts.JsxExpression,
  spans: Span[],
  seen: Set<number>,
): void {
  if (node.expression) return;
  const open = node.getStart(sourceFile);
  const close = node.end;
  let cursor = open + 1;
  while (cursor < close) {
    const ranges = ts.getTrailingCommentRanges(text, cursor);
    if (!ranges || ranges.length === 0) return;
    let next = cursor;
    for (const range of ranges) {
      if (range.pos < open || range.end > close) continue;
      addRange(spans, seen, range);
      if (range.end > next) next = range.end;
    }
    if (next <= cursor) return;
    cursor = next;
    if (text.charCodeAt(cursor) === 13) cursor += 1;
    if (text.charCodeAt(cursor) === 10) cursor += 1;
  }
}

function commentSpans(filePath: string, text: string): Span[] {
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
  const spans: Span[] = [];
  const seen = new Set<number>();
  const visit = (node: ts.Node): void => {
    addRanges(spans, seen, ts.getLeadingCommentRanges(text, node.pos));
    addRanges(spans, seen, ts.getTrailingCommentRanges(text, node.end));
    if (ts.isJsxExpression(node)) addJsxExpressionComments(text, sourceFile, node, spans, seen);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const last = sourceFile.statements[sourceFile.statements.length - 1];
  if (last) addRanges(spans, seen, ts.getLeadingCommentRanges(text, last.end));
  spans.sort((left, right) => left.pos - right.pos);
  return spans;
}

function isLegalHeader(text: string, pos: number, raw: string): boolean {
  const before = text.slice(0, pos).replace(/^\uFEFF/, "");
  if (!PREAMBLE.test(before)) return false;
  if (LEGAL_HEADER_PATTERNS.some((pattern) => pattern.test(raw))) return true;
  return /copyright/i.test(raw) && YEAR.test(raw);
}

function directiveLines(raw: string): string[] {
  const stripped = raw.replaceAll("/*", "").replaceAll("*/", "").replaceAll("//", "");
  const lines: string[] = [];
  for (const line of stripped.split("\n")) {
    const trimmed = line.replace(/^\s*\*/, "").trim();
    if (trimmed.length > 0) lines.push(trimmed);
  }
  return lines;
}

function isTripleSlashReference(raw: string): boolean {
  return raw.split("\n").some((line) => /^[ \t]*\/\/\/\s*<reference\b/.test(line));
}

function isDirective(raw: string): boolean {
  if (isTripleSlashReference(raw)) return true;
  const lines = directiveLines(raw);
  if (lines.length === 0) return false;
  return lines.every((line) => DIRECTIVE_PREFIXES.some((prefix) => line.startsWith(prefix)));
}

function hostIs(hostname: string, apex: string): boolean {
  return hostname === apex || hostname.endsWith(`.${apex}`);
}

function urlQualifies(url: URL): boolean {
  const host = url.hostname;
  const pathname = url.pathname;
  if ((hostIs(host, "rfc-editor.org") || hostIs(host, "ietf.org")) && RFC_PATH.test(pathname)) {
    return true;
  }
  if (host.startsWith("bugs.") || host.includes("bugzilla")) return true;
  if (ISSUE_PATH.test(pathname)) return true;
  if (pathname.includes("/advisories/")) return true;
  if (CVE_HREF.test(url.href)) return true;
  if (BROWSE_PATH.test(pathname)) return true;
  return false;
}

function isCitation(raw: string): boolean {
  for (const match of raw.matchAll(/https?:\/\/\S+/g)) {
    const token = match[0].replace(/[.,;:)\]>]+$/, "");
    let url: URL;
    try {
      url = new URL(token);
    } catch {
      continue;
    }
    if (urlQualifies(url)) return true;
  }
  return false;
}

function isAllowed(text: string, span: Span): boolean {
  const raw = text.slice(span.pos, span.end);
  if (isLegalHeader(text, span.pos, raw)) return true;
  if (isDirective(raw)) return true;
  return isCitation(raw);
}

function firstAddedLine(
  text: string,
  starts: readonly number[],
  span: Span,
  added: ReadonlySet<number>,
): number | null {
  let found: number | null = null;
  for (const line of added) {
    const start = starts[line - 1];
    if (start === undefined) continue;
    const end = lineContentEnd(text, starts, line);
    if (span.pos < end && span.end > start && (found === null || line < found)) found = line;
  }
  return found;
}

function sliceOnLine(text: string, starts: readonly number[], span: Span, line: number): string {
  const start = starts[line - 1] ?? 0;
  const end = lineContentEnd(text, starts, line);
  const from = Math.max(span.pos, start);
  const to = Math.min(span.end, end);
  const slice = from < to ? text.slice(from, to) : "";
  return slice.trim().slice(0, 200);
}

export function findNewCommentViolations(files: readonly ChangedSource[]): CommentFinding[] {
  const findings: CommentFinding[] = [];
  for (const file of files) {
    validatePath(file.path);
    validateAddedLines(file.path, file.text, file.addedLines);
    const starts = lineStarts(file.text);
    const added = new Set(file.addedLines);
    for (const span of commentSpans(file.path, file.text)) {
      const line = firstAddedLine(file.text, starts, span, added);
      if (line === null || isAllowed(file.text, span)) continue;
      findings.push({
        path: file.path,
        line,
        text: sliceOnLine(file.text, starts, span, line),
      });
    }
  }
  findings.sort((left, right) => left.path.localeCompare(right.path) || left.line - right.line);
  return findings;
}

function git(repoRoot: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function plusPath(line: string): string | null {
  let raw = line.slice(4);
  const tab = raw.indexOf("\t");
  if (tab !== -1) raw = raw.slice(0, tab);
  if (raw.startsWith('"')) reject(`quoted +++ path: ${raw}`);
  if (raw === "/dev/null") return null;
  if (raw.startsWith("b/")) return raw.slice(2);
  return raw;
}

function addedLinesByPath(diff: string): Map<string, number[]> {
  const files = new Map<string, number[]>();
  let filePath: string | null = null;
  let inHunk = false;
  let newLine = 1;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      filePath = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith("+++ ")) {
      filePath = plusPath(line);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = filePath !== null;
      newLine = Number(hunk[1]);
      continue;
    }
    if (!inHunk || filePath === null || line.length === 0) continue;
    if (line.startsWith("+")) {
      const added = files.get(filePath);
      if (added) added.push(newLine);
      else files.set(filePath, [newLine]);
      newLine += 1;
      continue;
    }
    if (line.startsWith("-") || line.startsWith("\\")) continue;
    if (line.startsWith(" ")) {
      newLine += 1;
      continue;
    }
    inHunk = false;
  }
  return files;
}

function changedSources(repoRoot: string, diff: string): ChangedSource[] {
  const sources: ChangedSource[] = [];
  for (const [filePath, addedLines] of addedLinesByPath(diff)) {
    if (!filePath.endsWith(".ts") && !filePath.endsWith(".tsx")) continue;
    sources.push({
      path: filePath,
      text: readFileSync(path.join(repoRoot, filePath), "utf8"),
      addedLines,
    });
  }
  return sources;
}

const COMPARE_FAILURE =
  "Cannot compare comments to origin/master. Fetch it with: git fetch origin master";

function failCompare(): never {
  console.error(COMPARE_FAILURE);
  process.exit(1);
}

function checkWorkingTree(): void {
  const repoRoot = findRepoRoot(process.cwd());
  let baseRef: string;
  try {
    baseRef = resolveBaseRef(repoRoot);
  } catch {
    failCompare();
  }
  let mergeBase: string;
  try {
    mergeBase = git(repoRoot, ["merge-base", baseRef, "HEAD"]).trim();
  } catch {
    failCompare();
  }
  const diff = git(repoRoot, [
    "diff",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "-M",
    mergeBase,
    "--",
    "apps/mobile",
    "apps/backend",
  ]);
  const findings = findNewCommentViolations(changedSources(repoRoot, diff));
  if (findings.length === 0) return;
  for (const finding of findings) {
    console.error(`${finding.path}:${finding.line}:${finding.text}`);
  }
  process.exit(1);
}

const isMain =
  process.argv[1] != null &&
  (process.argv[1] === fileURLToPath(import.meta.url) ||
    process.argv[1].endsWith("new-comment-guard.ts") ||
    process.argv[1].endsWith("new-comment-guard.js"));

if (isMain) {
  try {
    checkWorkingTree();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  }
}
