---
name: verify-vela
description: Drive Vela (formerly QuoteSnap) over local HTTP without a phone or a paid voice key. Use when proving a voice note becomes a draft quote, a sent quote, a customer approval, and a PDF whose text omits private notes.
---

# Verify Vela

Run this from the repo root. It starts `apps/backend` on a throwaway local Postgres, replays `apps/backend/src/voice/fixtures/labour-100`, and drives the contractor HTTP path through customer approval. Do not point it at production, Railway, or a hosted database.

## Launch

Install Node `>=22.23.4 <23` and run `npm ci` once. The server also needs Postgres and `pdftotext` (poppler). Headless PDF print uses `/opt/google/chrome/chrome` when that binary exists.

```bash
node .cursor/skills/verify-vela/scripts/verify.mjs up
```

`up` creates database `vela_verify_<run-id>`. If `DATABASE_URL` is already set, the host must be `127.0.0.1` or `localhost` and `down` does not drop that database. If `DATABASE_URL` is unset and `docker` exists, `up` runs `docker compose up -d --wait` and creates the database on `127.0.0.1:5433`. Otherwise `up` uses the local Postgres cluster via `sudo -u postgres psql`.

Ready means `GET /ready` returns `{"status":"ready"}`. A database that accepts connections while migrations are still running is not ready. `up` migrates, then waits for `/ready`.

The server process gets `SMS_SENDER=dry-run`, `VOICE_PROVIDER=openai`, and a local key that never leaves the machine. `scripts/external-stub.mjs` answers OpenAI and the object-store host from the labour-100 fixture. It does not forward those calls.

A second `up` while the recorded pid is alive exits with an error. Run `down` first.

## Doctor

```bash
node .cursor/skills/verify-vela/scripts/verify.mjs doctor
```

Doctor checks that the pid from `/tmp/vela-verify/current.json` is alive, `GET /health` is `{"status":"ok"}`, and `GET /ready` is `{"status":"ready"}`. Run it before `drive`, and again after a failed drive before you retry.

## Drive

```bash
node .cursor/skills/verify-vela/scripts/verify.mjs drive
```

`drive` registers a contractor, saves an Israel profile (shekels, hourly rate 1500 cents, VAT 0), and uploads `e2e/android/fixtures/sample-quote.wav`. The stub ignores the audio bytes and returns `labour-100/transcript.txt` (`labour 100`) plus `labour-100/model.json`. The backend then prices the line. The spoken price must win over the saved hourly rate.

The script then saves the private note `don't tell the client about the neighbor pipe`, sends with `customerPhone` `5551234567` and no `linkOnly`, opens `GET /q/:token`, prints that HTML to PDF, approves with `POST /q/:token/approve`, and tries a money `PUT` that must return 409.

Observed statuses must be `ai_processing`, then `draft_local`, then `sent`, then `approved`. That is the voice row `docs/quote-lifecycle-statechart.md` leaves out of the TLC model, then Draft, then Sent, then Approved. Send without `linkOnly` mints the link and marks the quote sent in one request. The 409 is `NoThaw` from that chart. This run has no phone, so it does not claim `PhoneNotLeftOnDraft` or `PhoneNotLeftOnSent`.

Exit code 0 is pass. Exit code 1 is fail. The report is printed and written under the evidence directory.

## Evidence

`up` prints the evidence directory. It is `/tmp/vela-verify-evidence/<run-id>/`.

Keep these files:

- `report.md` is the pass or fail report.
- `quote-draft.json` is the draft quote body.
- `approval.html` and `approved.html` are the customer pages.
- `approval.pdf` and `approval.txt` are the printed page and its extracted text.

The proof is the action and the resulting state. Draft JSON shows Labor, quantity 1, unit `job`, 10000 cents, and `priceSource` `spoken`. The PDF text includes `Labor`, `100.00`, and `Ada Electric`, and does not include the private note or `7.50` (half an hour at the saved rate). The contractor `GET` after approval still has the private note and status `approved`.

## Cleanup

```bash
node .cursor/skills/verify-vela/scripts/verify.mjs down
```

`down` signals the pid from `current.json` and drops only a `vela_verify_<run-id>` database this run created. It does not delete the evidence directory. After `down`, `report.md` must still be at the path `up` printed. Do not kill Postgres or Node by process name.

## Helpers

`node .cursor/skills/verify-vela/scripts/verify.mjs up|doctor|drive|down`

`up` loads `scripts/external-stub.mjs` with `node --import` inside the server process only. Do not set that import in the shell that runs `drive`.

The feature map is `features/README.md`. When the app changes, update the map with `/maintain-verification-skill`.
