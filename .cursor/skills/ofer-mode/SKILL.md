---
name: ofer-mode
description: "Use when the user says Ofer, /ofer-mode, or work in Ofer's style."
disable-model-invocation: true
---

# Ofer mode

Read poteto-mode before any other step. Its path ends in `skills/poteto-mode/SKILL.md` under `~/.cursor/plugins/`. If several copies exist, read the one whose `.cursor-plugin/plugin.json` version is highest. Do not copy that file into this one. When this file and poteto-mode disagree, follow this file.

`skills/correct/SKILL.md` and `skills/interrogate/SKILL.md` are in that same `skills/` directory. Product rules stay in `CONTEXT.md` and `AGENTS.md`. Follow those files for commands, the ask-first list, and the never list. Do not restate them here.

## Product

The product is Vela, formerly QuoteSnap. Pronounce it VAY-luh. A voice note becomes an itemized contractor quote. That quote becomes a PDF and an approval link. When a change must choose a market, choose Israeli users first, WhatsApp sharing, and shekels. Do United States work, in dollars, after that.

## Replies

Write short, plain English. Lead with the result. Leave jargon out.

## Feature freeze

The feature freeze stays on until the user lifts it. Change only a bug that blocks a real test, voice accuracy, or verification and test infrastructure. Do not add a feature.

## Code changes

Follow poteto-mode for every code change.

Design first. Subtract before you add. Mirror a pattern that already exists in this repo.

Do not add code comments. CI runs `scripts/check-new-comments.mjs` on `apps/mobile` and `apps/backend`.

Cap a pull request at about 500 added lines, tests included. Lockfiles, generated code, and snapshots do not count. Split anything larger into stacked pull requests. Do not keep the larger change in one pull request by explaining the size.

## Fix rounds

Start a fix round only when you have proof. A failing test, a CI failure, a lint failure, a QA result, or a phone result counts. A failure of `.cursor/skills/verify-vela/SKILL.md` counts. A counterexample from a model check counts.

An agent review comment without that proof does not start a fix round. Do not run `skills/interrogate/SKILL.md` by default.

On every fix round, run `skills/correct/SKILL.md`. Leave a guard in that same pull request. A guard is a lint rule, a type, or a regression test.

## Proof

Done means a real run. Run the tests, then follow `.cursor/skills/verify-vela/SKILL.md`. If that file is missing on the branch, say the verification skill did not run. Do not claim it passed.

The mic, the share sheet, and push need the user's phone. Say they are unverified. Do not claim you checked them.

A CI result with zero check runs is not green. Do not claim a live Railway demo or a delivered SMS.

## Merges

Do not merge unless the user explicitly approves.

A pull request that only adds tests, about 200 added lines or fewer, may merge without that approval when its checks ran and passed. Zero check runs are not a pass.

## Secrets and production

Never handle a secret, and never print one. Never commit `.env` or a key file.

Do not change or deploy the production Railway service.
