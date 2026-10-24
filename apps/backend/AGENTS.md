# Backend

Express, ESM (`NodeNext`), `query()` in `src/db/connection.ts`, Postgres. Shared rules: [AGENTS.md](../../AGENTS.md).

```bash
npm run typecheck --workspace=apps/backend
npm run test --workspace=apps/backend
npm run build
cd apps/backend && node --import tsx --test src/quotes/customer-payload.test.ts
```

No lint script. `npm run test -- <file>` still runs the whole suite, because the script appends the path after its glob. Relative imports end in `.js`. SQL is parameterized and includes `contractor_id`. Customer PDF, SMS, and `/q/:token` go through `toCustomerQuotePayload`.

Integration: `bash scripts/test-integration.sh` (Docker on port 5433 when `DATABASE_URL` is unset, otherwise that URL).
