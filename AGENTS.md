# Vela

Mobile quoting for solo trade contractors (formerly QuoteSnap). npm workspaces; the package name is `quotesnap`. Read [CONTEXT.md](CONTEXT.md) before editing. Requirement IDs: [.planning/REQUIREMENTS.md](.planning/REQUIREMENTS.md). `.planning/STATE.md`, `ROADMAP.md`, and `PROJECT.md` are pointers. Ignore GSD prompts that disagree with CONTEXT.md.

Area guides: [apps/mobile/AGENTS.md](apps/mobile/AGENTS.md), [apps/backend/AGENTS.md](apps/backend/AGENTS.md).

Code-changing agents should work in poteto mode (pstack) and prefer turning repeated lessons into tests or lint rules over adding prose.

## Repo map

```
apps/mobile/     Expo 52, RN 0.76.5, expo-router, WatermelonDB, Zustand
apps/backend/    Express, Postgres (pg), pg-boss, xAI or OpenAI, private R2
apps/backend/src/db/migrations/   001 … 032, append-only
docs/            Railway, EAS, voice-to-quote design
```

Native `android/` and `ios/` are gitignored. The approval page is HTML at `/q/:token`.

## Commands

Node `>=22.23.4 <23`. There is no root `lint` or `test` script. `npm run build` compiles the backend only. `npm start` migrates, then listens.

```bash
npm ci
npm run typecheck --workspace=apps/backend
npm run typecheck --workspace=apps/mobile
npm run lint --workspace=apps/mobile
npm run test --workspace=apps/backend
npm run test --workspace=apps/mobile
npm run build
```

`npm run lint --workspace=apps/backend` exits 1: that package has no lint script.

Integration tests need Postgres. With Docker and `DATABASE_URL` unset, `scripts/test-integration.sh` starts compose on port 5433. With `DATABASE_URL` set, it uses that database and skips Docker. It exits 1 when both are missing.

```bash
bash scripts/test-integration.sh
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/quotesnap bash scripts/test-integration.sh
```

Verified 2026-10-24: `npm ci`, both typechecks, mobile lint (0 errors, 3 existing warnings), backend tests (708), mobile tests (963), `npm run build`, and integration (17, Postgres 16) passed.

## Pull requests

Above ~500 changed lines of real code, split the PR or justify the size in the PR description. Lockfiles, generated code, and snapshots do not count.

Say what changed, why, and how you tested it. A behavior change needs a test. Mobile UI, layout, navigation, or copy changes need screenshots from `npm run android:e2e` ([docs/ANDROID-E2E.md](docs/ANDROID-E2E.md)). That workflow is optional.

## Ask first

- Auth: register, login, refresh, JWT, 401 handling.
- Payments, Twilio, FCM, or a real SMS send.
- DB migrations and Watermelon schema bumps.
- Secrets and env vars, including `.env.example`.
- Deleting quotes, snapshots, catalog rows, rate-card rows, R2 objects, or accounts.

## Never

- Commit secrets, `.env`, keystores, `credentials.json`, or a LAN IP. Do not log tokens, `DATABASE_URL`, or a customer phone.
- Edit an applied migration. Add the next file after `032`.
- Put private notes, photo bytes, or `r2_key` on a customer document.
- Delete quote, catalog, snapshot, or account data as a drive-by change.

## Lessons learned

- Voice lines that share a `line-0` temp id break sync; repair ids before PUT (#111, `repair-draft-ids.ts`, `rooms.ts`).
- A spoken price beats the saved rate, including "labour 100" with no hours (#111, #117, #129, `voice-price-attach.ts`).
- Keep "plus 150 for cable and materials" as its own line; do not drop it or name it Lump Sum (#111, `spoken-extract.ts`).
- Half an hour stays 0.5; an integer quantity check rounded it up to 1 (`025_fractional_quantity.sql`, #111, #117).
- Israel quotes use shekels and metric units, not `$` and feet (#113, #115, `currency.ts`).
- A duplicated quote must not inherit a sent quote's lock (#111, `duplicate-quote.ts`).
- Private notes never reach the PDF; do not invent a Hebrew note or merge 3 and 120 into ₪3.20 (#49, #82, #130, `customer-payload.ts`).
- An emulator voice sample replaces the recording only when `EXPO_PUBLIC_E2E_VOICE_SAMPLE` is `1`. A file named `vela-voice-sample.wav` is not enough (`e2eVoiceSampleEnabled`, `voice-recording-session.test.ts`).

| Rule | What enforces it |
| --- | --- |
| A null or legacy price source is not a typed price. | `snapshotPriceSourceFromRow` returns null. `priceSourceWhenUnset` returns null when cents are above zero. Tests in `price-source.test.ts` and `quotes-payload.test.ts`. |
| A missing source never renders a source caption. A blank price does not add “needs price”. Heard reads “you said”. Defaulted reads “assumed”. | `priceOriginLabel` and `quantityOriginLabel` map only real stored sources. Tests in `apps/mobile/src/utils/price-source.test.ts` and `line-origin.test.tsx`. |
| A `scripts/*-proof.sh` file is run by a workflow command. | `scripts/check-proof-workflows.mjs` exits 1 and names the missing flag. `scripts/check-proof-workflows.test.mjs`. |
