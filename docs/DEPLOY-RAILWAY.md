# Railway — migrate on deploy

The API does **not** apply SQL from request handlers. Pending files in `apps/backend/src/db/migrations/` (`001_foundation.sql` through `024_catalog_client_key.sql`, including `023_quote_snapshot_delete.sql`) run in a **separate process** before the HTTP server starts.

## What to set on the API service

Use the **repo root** as the Railway service root (this repo’s `package.json`).

| Field | Set this |
| --- | --- |
| **Build Command** | Leave empty, or `npm run build` |
| **Start Command** | Leave empty, or `npm start` |
| **Root Directory** | Empty (repo root) |

`npm start` is `migrate then API`:

```bash
npm run start --workspace=apps/backend
# → node dist/db/migrate.js && node dist/index.js
```

If you set a **custom** Start Command, it must still run migrations first, for example:

```bash
npm start
```

or, equivalent:

```bash
node apps/backend/dist/db/migrate.js && node apps/backend/dist/index.js
```

(that second form assumes the process working directory is the **repo root** after a successful build).

**Do not** set Start Command to only `node dist/index.js` / `node apps/backend/dist/index.js`. That boots the API without `009` (`quotes.is_archived`) and any later files.

If **Root Directory** is `apps/backend` instead of the repo root, Start Command is still `npm start` (same `migrate.js && index.js` script).

## Safe to run on every boot?

Yes, for this runner:

- Already-applied files are rows in `_migrations` and are skipped, including `023_quote_snapshot_delete.sql` and `024_catalog_client_key.sql`.
- A Postgres advisory lock serializes two replicas so they cannot both `ADD COLUMN` the same pending file.
- If a file fails, that process exits **non-zero** and the shell does not start `index.js`. The API is not listening.
- If migrations succeed and the process then fails while closing its pool, it still exits non-zero and `index.js` does not start.
- If `index.js` throws before `listen` (bad `DATABASE_URL`, bad `JWT_ACCESS_SECRET`, or pg-boss cannot start), it exits non-zero and does not accept traffic.
- One JSON line, `migrations_complete`, reports `applied` and `skipped` counts. After listen, one JSON line `server_listening` reports `port`. Neither line includes `DATABASE_URL` or a password.
- A second SIGTERM or SIGINT during the 20s pg-boss stop exits the process. It does not start a second pool shutdown.

GitHub Actions job `postgres` (Postgres 16) applies every SQL file on an empty database and re-runs the runner. The second run must skip every file, including 023 and 024, then the integration tests run. That job is not a live Railway service.

Local first-time / laptop (no `dist/` needed):

```bash
cd apps/backend && npm run migrate
```

Production one-off (after `npm run build`):

```bash
cd apps/backend && node dist/db/migrate.js
```

`DATABASE_URL` must be a `postgres://` or `postgresql://` URL with a host, or a keyword string with `host=` / `hostaddr=` (Railway Postgres plugin). Missing, blank, and invalid values throw before the pool is used and before listen. The error text does not include the URL. Optional voice and R2 keys still only warn; they do not block boot.

## Approval links

`PUBLIC_BASE_URL` must be set on the production API to the public origin customers open, such as `https://<your-railway-host>`. No path. A trailing slash is optional. `POST /quotes/:id/send` builds `<that-origin>/q/<token>` from it.

When `NODE_ENV` is `production` and `PUBLIC_BASE_URL` is unset or blank, startup logs one error line `public_base_url_missing`. Send then refuses to build an `http://localhost:3000` link. The process still listens so auth and quotes stay up. Local development and tests still use `http://localhost:3000` when the variable is unset. Do not commit the production value.

## Voice provider

Voice stays off until the R2 keys are set and the selected provider has its key. `VOICE_PROVIDER` is `xai` or `openai`. When it is unset, xAI is used if `XAI_API_KEY` is set, and OpenAI otherwise.

| Variable | Set this |
| --- | --- |
| `XAI_API_KEY` | xAI API key. Required while the provider is `xai`. |
| `VOICE_PROVIDER` | `xai` or `openai`. Optional. Unset means `xai` when `XAI_API_KEY` is set, otherwise `openai`. |
| `VOICE_LLM_MODEL` | Optional extraction model. Default `grok-4.3`. Ignored when the provider is `openai` (that path stays `gpt-4o`). |
| `OPENAI_API_KEY` | Required only when the provider is `openai` (`whisper-1` and `gpt-4o`). Not required while the provider is `xai`. Keep it if you want the Hebrew transcription fallback below. |

Hebrew is not in xAI's published speech-to-text language list. A Hebrew job still calls xAI with `language=he` and without `format`. If xAI rejects that request (a 4xx other than 401, 403, or 429) and `OPENAI_API_KEY` is set, that job's transcription uses Whisper and extraction stays on xAI. The cost line names `whisper-1` when that happens. With no OpenAI key, the xAI error stands.

Rollback without a code change: set `VOICE_PROVIDER=openai` and keep `OPENAI_API_KEY`. `XAI_API_KEY` can stay or be removed. Speech-to-text then uses Whisper again, and extraction uses `gpt-4o`.

## Probes

| Path | Meaning |
| --- | --- |
| `GET /health` | Liveness. Always `{ "status": "ok" }` once the process is listening. It does not query Postgres and does not hang when the database is down. |
| `GET /ready` | Readiness. `SELECT 1` on the app pool. `200` `{ "status": "ready" }` or `503` `{ "status": "not_ready" }`. No error text, host, or URL. |

Neither route is served while migrations are still running, because the API process has not started. Use `/health` for a process liveness check. Use `/ready` when the caller needs to know the pool can run a query.

## Cold start

A sleeping Railway service does not answer until the container is up, Postgres accepts connections, and `npm start` finishes migrations and `listen`. `/health` does not query the database, and it is also not served during that window. The phone must not hold its first screen on refresh or hydrate. Cached quotes in WatermelonDB paint first. The first API call after idle can still take several seconds. That wait is the service waking up, not a missing SQL index.

This is not a claim that a live demo is deployed. These paths are covered by unit tests. They have not been exercised against a live Railway service.

Android preview APKs that should hit this API use `EXPO_PUBLIC_API_URL=https://<your-railway-host>` at EAS build time — [EAS-ANDROID.md](EAS-ANDROID.md).
