# Vela Development Guide for AI Agents

You are a senior Vela engineer. Vela (formerly QuoteSnap) is a mobile-first quoting app for solo trade contractors. The npm package name is still `quotesnap`. This is an npm-workspaces TypeScript monorepo. Keep diffs small, typed, and tenant-safe.

Read [CONTEXT.md](CONTEXT.md) before changing code or docs. Requirement IDs live in [.planning/REQUIREMENTS.md](.planning/REQUIREMENTS.md). `.planning/STATE.md`, `ROADMAP.md`, and `PROJECT.md` are pointers. Phase files are history. Ignore GSD prompts that disagree with CONTEXT.md.

Guides: [apps/mobile/AGENTS.md](apps/mobile/AGENTS.md), [apps/backend/AGENTS.md](apps/backend/AGENTS.md). Voice rules: [docs/VOICE-TO-QUOTE-DESIGN.md](docs/VOICE-TO-QUOTE-DESIGN.md).

## Do

- Store money as integer cents (`*_cents`). Format currency only in the UI.
- Keep a spoken sell price ahead of the catalog, the rate card, and the saved hourly rate. Leave an unknown price blank.
- Scope catalog, quote, and rate-card SQL by `contractor_id` from the JWT. Bind values with `$1` on `query`.
- Import backend modules with a `.js` suffix (`from "./routes/auth.js"`). The package is ESM (`NodeNext`).
- Cover a behavior change with a unit test in that workspace.
- Build customer PDF, SMS, and approval HTML with `toCustomerQuotePayload`.
- Repair voice line ids before sync. `line-0` and `""` are not UUIDs.
- Store a spoken half hour as quantity `0.5`.

## Don't

- Invent a price, a SKU, a customer phone, a client sentence, or an exclusion.
- Spread a quote row into a customer payload. That row carries `privateNote`.
- Round a half hour up to 1. Use `0.5` only when they said half an hour or 30 minutes.
- Drop "plus 150 for cable and materials" or fold it into another line.
- Copy `sent`, `sent_at`, server ids, or photos onto a duplicate.
- Hardcode `$` or feet. Israel is shekels (ILS), meters, and VAT. The United States is dollars, feet, and sales tax.
- Edit a shipped migration. Add the next file after `032`.
- Commit `.env`, API keys, keystores, `credentials.json`, or a home LAN IP.

## PR size

Keep a code PR under **500 changed lines** and **10 code files**. Docs, lockfiles, and generated files do not count. One PR does one thing.

Split in this order: migration, then backend, then mobile UI. Land a refactor before the feature. Ship independent bugs as separate PRs (ids, prices, and the duplicate lock shared [#111](https://github.com/drkraff/quoteSnap/pull/111)).

Every PR description states **what** changed, **why**, and **how you tested it**. A behavior change includes a test.

## Commands

Node `>=22.23.4 <23`. CI is [.github/workflows/ci.yml](.github/workflows/ci.yml). There is no root `lint` or `test` script. `npm start` migrates, then listens. `npm run build` compiles the backend only.

Verified 2026-10-24, Node v22.23.4:

| Command | Result |
|---|---|
| `npm ci` | Pass |
| `npm run typecheck --workspace=apps/backend` | Pass |
| `npm run typecheck --workspace=apps/mobile` | Pass |
| `npm run lint --workspace=apps/mobile` | Pass. 0 errors, 3 existing warnings (`catalog.tsx`, `api/onboarding.ts`, `api/voice.ts`) |
| `npm run test --workspace=apps/backend` | Pass. 708 tests |
| `npm run test --workspace=apps/mobile` | Pass. 99 suites, 963 tests |
| `npm run build` | Pass (`tsc` and copy SQL into `apps/backend/dist`) |
| `npm run migrate --workspace=apps/backend` | Pass when `DATABASE_URL` is set (32 files skipped on a second run) |
| `bash scripts/test-integration.sh` | Pass with `DATABASE_URL` and `JWT_ACCESS_SECRET` (17 tests, Postgres 16) |

Exits 1:

- `npm run lint --workspace=apps/backend` — no `lint` script. CI does not lint the backend.
- `bash scripts/test-integration.sh` with `DATABASE_URL` unset and no Docker. It prints `Set DATABASE_URL, or install Docker and run: docker compose up -d`. With Docker and no `DATABASE_URL`, compose uses port **5433**.

## Boundaries

### Always do

- Read `CONTEXT.md` before editing.
- Run typecheck and the tests for the code you changed.
- Attach `npm run android:e2e` screenshots when a PR changes mobile UI, layout, navigation, or copy ([docs/ANDROID-E2E.md](docs/ANDROID-E2E.md)). Unit tests do not replace them. [.github/workflows/android-e2e.yml](.github/workflows/android-e2e.yml) stays optional.

### Ask first

- Auth: register, login, refresh rotation, JWT checks, 401 handling.
- Payments, Twilio, FCM, or a real SMS send. Send today is an approval link plus the share sheet.
- A new SQL file, a Watermelon schema bump, or an edit to an applied migration.
- Secrets, new environment variables, or `.env.example`.
- Deleting quotes, snapshots, catalog rows, rate-card rows, R2 objects, or accounts. Hard-delete is only a never-synced empty local draft.
- A new dependency, or flipping `newArchEnabled` / Watermelon `jsi`.

### Never do

- Commit secrets, or log `DATABASE_URL`, tokens, API keys, or a customer phone.
- Put private notes, photo bytes, local URIs, or `r2_key` on a customer document.
- Force-push `master` or rewrite a shared branch.
- Delete voice audio from R2 before transcription, extraction, and the DB commit succeed. An early delete makes a retry insert the lines twice (CONTEXT invariant 11).
- Start the API with `node dist/index.js` alone. `npm start` runs migrations first.

## Repo map

```
apps/mobile/        Expo 52, RN 0.76.5, expo-router, WatermelonDB 0.27, Zustand
apps/mobile/app/    (auth) login/onboarding; (app) quotes, draft, voice, catalog
apps/mobile/src/    Watermelon schema v13, sync queue, quote logic, API client
apps/backend/       Express, pg query(), pg-boss, xAI or OpenAI, private R2
apps/backend/src/db/migrations/   001_foundation.sql … 032_draft_snapshot_refresh.sql
apps/backend/src/routes/   /auth /onboarding /catalog /quotes /rate-card /voice
apps/backend/src/voice/    extract, spoken-price repair, Hebrew numbers
docs/               Railway, EAS, failure map, voice-to-quote design
.github/workflows/ci.yml
```

Native `android/` and `ios/` are gitignored. Approval is HTML at `/q/:token`.

## Examples

```ts
// Good — spoken sell stops the search. Bad — hourly rate replaces "labour 100".
if (isPositiveCents(line.spokenUnitPriceCents)) {
  return { unitPriceCents: line.spokenUnitPriceCents, priceSource: "spoken" };
}

// Good. Bad is `return { ...quote }`, which copies privateNote onto the PDF.
return toCustomerQuotePayload(quote);

// Good. Bad drops the .js suffix (NodeNext cannot resolve it).
import { query } from "../db/connection.js";
```

## Lessons learned

Bugs that already merged, then were fixed. Each line names the source.

1. **`line-0` broke sync.** Voice drafts stored `clientId: "line-0"` and catalog id `""` or `"line-0"`. The server accepts a UUID or null, so the PUT failed. `repairDraftLineItems` / `lineItemsForQuotePut` null a bad catalog id, mint a fresh client id, and keep the price. `draftListRowKey` includes the row index. Source: [#111](https://github.com/drkraff/quoteSnap/pull/111), `apps/mobile/src/quotes/repair-draft-ids.ts`, `rooms.ts`.

2. **Spoken prices lost to saved rates.** Order is spoken sell, catalog, exact rate card, hours × hourly, cost × markup, then blank. With labour at ₪15/h, "labour 100" (no hours) became 0.5 × ₪15. That phrase is one job at 100. "80 shekels" and `$80` are spoken cents. Source: design rule 3, `attachOneVoicePrice` in `apps/backend/src/workers/voice-price-attach.ts`, [#111](https://github.com/drkraff/quoteSnap/pull/111), [#117](https://github.com/drkraff/quoteSnap/pull/117), [#129](https://github.com/drkraff/quoteSnap/pull/129).

3. **Materials lines were dropped.** "plus 150 for cable and materials" is its own line: their words, quantity 1, unit `job`, 15000 cents. Do not fold it into the socket line or name it "Lump Sum". Source: [#111](https://github.com/drkraff/quoteSnap/pull/111), `apps/backend/src/voice/quote-extract.ts`, `spoken-extract.ts`.

4. **A half hour rounded up to 1.** Migration `007` stored `quantity` as `INTEGER CHECK (quantity >= 1)`. `025_fractional_quantity.sql` uses `numeric(12,2)` and `quantity > 0`. "One and a half hours" is 1.5. Source: that SQL file, [#111](https://github.com/drkraff/quoteSnap/pull/111), [#117](https://github.com/drkraff/quoteSnap/pull/117).

5. **Israel is shekels and metric.** Defaults in `apps/backend/src/money/currency.ts` are `ILS`, `metric`, VAT 18. United States (listed first) is USD, feet, sales tax starting at 0. An old snapshot with no currency still renders `$`; leave it. Do not convert cents. Source: [#113](https://github.com/drkraff/quoteSnap/pull/113), [#115](https://github.com/drkraff/quoteSnap/pull/115), `README.md`.

6. **A duplicate inherited the sent lock.** `buildDuplicateDraft` is `draft_local` with new ids and no send fields. The copy froze when the editor reused the sent banner, and when `ON CONFLICT (contractor_id, client_key)` returned the original row so hydrate copied `sent`. Refuse that frozen create. The source stays sent. Photos stay behind. Source: [#111](https://github.com/drkraff/quoteSnap/pull/111), `apps/mobile/src/quotes/duplicate-quote.ts`.

7. **Private notes must never reach the PDF.** Fields are `quotes.private_note`, `quote_line_items.private_note`, and draft `privateNote`. PDF, dry-run SMS, and `/q/:token` use `toCustomerQuotePayload` only. A clear sends `null` (an omitted key keeps the old note). `drafts.notes` is unused. "החלפת לוח חשמל" is a replacement, and "3 שקעים, 120 שקל" is 3 × ₪120, not ₪3.20 or an invented exclusion. Source: design rule 9, [#49](https://github.com/drkraff/quoteSnap/pull/49), [#82](https://github.com/drkraff/quoteSnap/pull/82), [#130](https://github.com/drkraff/quoteSnap/pull/130), `apps/backend/src/quotes/customer-payload.ts`.

## PR checklist

- [ ] Body covers what, why, and how you tested it
- [ ] Typecheck and unit tests pass for the workspaces you touched
- [ ] Under 500 code lines and 10 code files, or split
- [ ] Mobile UI changes include `npm run android:e2e` screenshots
- [ ] No secrets, `.env`, or LAN IPs

## When stuck

Ask before a migration, an auth change, or a delete. A missing backend module is usually a missing `.js` suffix. A wrong voice price is attach order or `spoken-extract.ts`.
