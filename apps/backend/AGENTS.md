# Backend agent guide

Express on Node 22, ESM (`"type": "module"`, `NodeNext`), raw `pg` through `query` in `src/db/connection.ts`, pg-boss, Postgres. Read the root [AGENTS.md](../../AGENTS.md) for PR limits, boundaries, and lessons. There is no backend ESLint script.

## Conventions

- Relative imports end in `.js`, including imports of `.ts` files: `from "./routes/auth.js"`.
- Unit tests are `node:test` files named `*.test.ts`. Run them with `node --import tsx --test`. Integration tests are `*.integration.ts` under `src/integration/` and need Postgres.
- Write SQL as a parameterized string. Catalog, quote, and rate-card statements include `contractor_id` from the JWT.
- Money columns are integer cents. Quantity is `numeric(12,2)` and must be `> 0`. Half an hour is `0.5` (`025_fractional_quantity.sql`).
- Price a voice line in `attachOneVoicePrice`: spoken sell, then catalog, then exact rate card, then hours × hourly, then cost × markup, then blank. Never invent a SKU price.
- Customer PDF, dry-run SMS, and `/q/:token` call `toCustomerQuotePayload`. Do not spread the quote row. Private notes, photos, and `r2_key` stay off that object.
- Migrations in `src/db/migrations/` are append-only and numbered. The latest file is `032_draft_snapshot_refresh.sql`. Add `033_….sql`. Do not edit a file CI has already applied.
- Root `npm start` runs `node dist/db/migrate.js` and then the API. Boot refuses a missing or placeholder `JWT_ACCESS_SECRET`.
- Voice audio stays in R2 until transcription, extraction, and the line-item commit have succeeded.
- Leave Twilio and FCM unimplemented unless the task asks for them. `SMS_SENDER` is unset, `dry-run`, or `log`.

## Commands

From the repo root:

```bash
npm run typecheck --workspace=apps/backend
npm run test --workspace=apps/backend
npm run build
npm run migrate --workspace=apps/backend
bash scripts/test-integration.sh
```

One file (the `npm run test` script always appends your path after the full glob, so it does not narrow the run):

```bash
cd apps/backend && node --import tsx --test src/quotes/customer-payload.test.ts
```

`npm run dev` here is `tsx watch` (root `npm run backend`). `npm run lint --workspace=apps/backend` exits 1 because the script does not exist.

Verified 2026-10-24: typecheck passed, 708 unit tests passed, `npm run build` passed. `bash scripts/test-integration.sh` passed (17 tests) with `DATABASE_URL` pointing at Postgres 16 and `JWT_ACCESS_SECRET` set. The same script exits 1 when `DATABASE_URL` is unset and Docker is missing.

## Examples

```ts
// Good
import { toCustomerQuotePayload } from "./customer-payload.js";
await query(
  "SELECT id FROM quotes WHERE id = $1 AND contractor_id = $2",
  [quoteId, contractorId],
);

// Bad — drops the tenant filter and will not resolve under NodeNext
import { toCustomerQuotePayload } from "./customer-payload";
await query(`SELECT id FROM quotes WHERE id = '${quoteId}'`);
```
