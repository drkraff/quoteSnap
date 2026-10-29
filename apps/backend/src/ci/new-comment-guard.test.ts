import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { findNewCommentViolations, type ChangedSource } from "./new-comment-guard.js";

const require = createRequire(import.meta.url);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SAMPLE = "apps/backend/src/example.ts";
const TSX = "apps/mobile/src/Example.tsx";

function allLines(text: string): number[] {
  if (text.length === 0) return [];
  let count = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  if (text.charCodeAt(text.length - 1) === 10) count -= 1;
  return Array.from({ length: count }, (_, index) => index + 1);
}

function source(text: string, addedLines = allLines(text), filePath = SAMPLE): ChangedSource {
  return { path: filePath, text, addedLines };
}

function expectNone(text: string, addedLines = allLines(text), filePath = SAMPLE): void {
  assert.deepEqual(findNewCommentViolations([source(text, addedLines, filePath)]), [], text);
}

function expectOne(
  text: string,
  finding: { line: number; text: string },
  addedLines = allLines(text),
  filePath = SAMPLE,
): void {
  assert.deepEqual(findNewCommentViolations([source(text, addedLines, filePath)]), [
    { path: filePath, line: finding.line, text: finding.text },
  ]);
}

describe("new comment guard", () => {
  it("allows comment markers inside strings and a regex literal", () => {
    const text = [
      'const doubleQuoted = "//";',
      "const singleQuoted = '//';",
      "const templated = `//`;",
      "const pattern = /foo\\/\\//;",
      "",
    ].join("\n");
    expectNone(text);
  });

  it("allows citations, tooling directives, and legal headers", () => {
    const lines = [
      "// https://github.com/acme/lib/issues/15",
      "// https://github.com/acme/lib/pull/4",
      "// https://gitlab.com/group/proj/-/issues/9",
      "// https://example.com/issues/15",
      "// https://www.rfc-editor.org/rfc/rfc9110",
      "// https://datatracker.ietf.org/doc/html/rfc9110",
      "// https://bugs.chromium.org/p/v8/issues/detail?id=100",
      "// https://bugzilla.mozilla.org/show_bug.cgi?id=123",
      "// https://github.com/advisories/GHSA-xxxx-xxxx-xxxx",
      "// https://nvd.nist.gov/vuln/detail/CVE-2024-12345",
      "// https://acme.atlassian.net/browse/QT-14",
      "// eslint-disable no-console",
      "// eslint-enable no-console",
      "// eslint-disable-next-line @typescript-eslint/no-explicit-any",
      "code(); // eslint-disable-line react-hooks/exhaustive-deps -- navigate is a ref",
      "// @ts-expect-error schema drift",
      "// @ts-ignore",
      "// @ts-nocheck",
      "// @ts-check",
      "// prettier-ignore",
      "/* istanbul ignore next */",
      "// c8 ignore next",
      "// v8 ignore next",
      "// coverage ignore next",
      "// node:coverage ignore next",
      '/// <reference path="./types.d.ts" />',
      '///<reference path="./types.d.ts" />',
      "// (https://github.com/acme/lib/issues/15).",
      "// SPDX-License-Identifier: MIT",
      "// Copyright 2024 Acme",
      "// All rights reserved",
      "// Licensed under the MIT License",
    ];
    for (const line of lines) expectNone(`${line}\n`);
  });

  it("allows a citation on the second line of a block comment", () => {
    expectNone("/*\ntracked at https://github.com/acme/lib/issues/15\n*/\n");
  });

  it("allows a jsx comment that cites an upstream issue", () => {
    expectNone(
      "export const box = <div>{/* https://github.com/expo/expo/issues/1 */}</div>;\n",
      [1],
      TSX,
    );
  });

  it("allows a prose comment on a line that was not added", () => {
    expectNone("export const n = 1;\n// keyed by quote id\n", [1]);
  });

  it("allows a license header after a shebang", () => {
    expectNone("#!/usr/bin/env node\n// SPDX-License-Identifier: MIT\n");
  });

  it("rejects prose and links that do not cite an upstream issue", () => {
    expectOne("// TODO: tidy\n", { line: 1, text: "// TODO: tidy" });
    expectOne("// keyed by quote id\n", { line: 1, text: "// keyed by quote id" });
    expectOne("/*\nexplain the cache\n*/\n", { line: 1, text: "/*" });
    expectOne("// see https://example.com/why-this-works\n", {
      line: 1,
      text: "// see https://example.com/why-this-works",
    });
    expectOne("// https://github.com/acme/lib/commit/abcdef\n", {
      line: 1,
      text: "// https://github.com/acme/lib/commit/abcdef",
    });
    expectOne("// Copyright the reason\n", { line: 1, text: "// Copyright the reason" });
    expectOne("export const n = 1;\n// Copyright 2026 Acme\n", {
      line: 2,
      text: "// Copyright 2026 Acme",
    });
    expectOne("/*\neslint-disable no-console\nthis is prose\n*/\n", { line: 1, text: "/*" });
  });

  it("rejects a jsx spacing comment", () => {
    expectOne("export const box = <div>{/* spacing */}</div>;\n", { line: 1, text: "/* spacing */" }, [1], TSX);
  });

  it("rejects a comment beside a url that is only a string", () => {
    expectOne('const label = "https://github.com/acme/lib/issues/111"; // because\n', {
      line: 1,
      text: "// because",
    });
  });

  it("rejects a sql path", () => {
    assert.throws(
      () =>
        findNewCommentViolations([
          {
            path: "apps/backend/src/db/migrations/033_new.sql",
            text: "select 1;\n",
            addedLines: [1],
          },
        ]),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /apps\/backend\/src\/db\/migrations\/033_new\.sql/);
        return true;
      },
    );
  });

  it("returns the same findings for the same input", () => {
    const file = source("// TODO: tidy\n");
    const before = structuredClone(file);
    const first = findNewCommentViolations([file]);
    const second = findNewCommentViolations([file]);
    assert.deepEqual(file, before);
    assert.notEqual(first, second);
    assert.deepEqual(first, second);
    assert.deepEqual(first, [{ path: SAMPLE, line: 1, text: "// TODO: tidy" }]);
  });

  it("reports only comments added since the merge base", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "comment-guard-"));
    const note = path.join(dir, "apps/backend/src/note.ts");
    const tsx = require.resolve("tsx");
    const guard = path.join(repoRoot, "apps/backend/src/ci/new-comment-guard.ts");
    const run = (args: readonly string[]) => {
      const result = spawnSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Comment Guard",
          GIT_AUTHOR_EMAIL: "guard@example.com",
          GIT_COMMITTER_NAME: "Comment Guard",
          GIT_COMMITTER_EMAIL: "guard@example.com",
        },
      });
      assert.equal(result.status, 0, result.stderr);
    };
    const check = () =>
      spawnSync(process.execPath, ["--import", tsx, guard], {
        cwd: dir,
        encoding: "utf8",
      });
    try {
      run(["init", "-b", "master"]);
      mkdirSync(path.dirname(note), { recursive: true });
      writeFileSync(note, "export const n = 1;\n// already here\n");
      run(["add", "."]);
      run(["-c", "commit.gpgsign=false", "commit", "-m", "base"]);
      writeFileSync(note, "export const n = 2;\n// already here\n");
      const kept = check();
      assert.equal(kept.status, 0, kept.stderr);
      assert.equal(kept.stderr, "");
      writeFileSync(note, "export const n = 2;\n// already here\n// TODO: tidy\n");
      const added = check();
      assert.equal(added.status, 1);
      assert.match(added.stderr, /apps\/backend\/src\/note\.ts:3:\/\/ TODO: tidy/);
      writeFileSync(note, "export const n = 2;\n// already here\n// https://github.com/acme/lib/issues/15\n");
      const cited = check();
      assert.equal(cited.status, 0, cited.stderr);
      assert.equal(cited.stderr, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts this branch", () => {
    const result = spawnSync(process.execPath, ["scripts/check-new-comments.mjs"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  });
});
