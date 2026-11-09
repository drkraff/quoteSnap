# Vela verification map

Read this index, then the feature file. `verify.mjs drive` runs the HTTP features in one journey because send and approval need the voice draft.

## Baseline preconditions

- Run `node .cursor/skills/verify-vela/scripts/verify.mjs up` from the repo root.
- Run `node .cursor/skills/verify-vela/scripts/verify.mjs doctor` and require the printed base URL.
- Drive only the instance this run started. A second `up` is refused while that pid is alive.
- Postgres, the object store, and the voice vendor stay on localhost. The voice reply is `apps/backend/src/voice/fixtures/labour-100`.

## Driving conventions

- The harness is `verify.mjs`. Commands below are the script and the check ids in `report.md`.
- Do not call an internal setter or a test-only route. `drive` uses `/auth`, `/onboarding`, `/voice`, `/quotes`, and `/q`.
- A failed check stays a failure. Do not drop a private-note or total assertion to make the report pass.

## Proof and skip reporting

- `report.md` lists each check as pass or fail with the HTTP status or the status path.
- Quote JSON, approval HTML, the PDF, and `pdftotext` output stay in the evidence directory.
- A phone-only entry is not verified by the HTTP journey. Say which file needs the device.

## Features

- [Voice quote](./voice-quote.md) uploads the sample recording and checks the labour-100 draft.
- [Send quote](./send-quote.md) saves a private note and sends the approval link.
- [Customer approval](./customer-approval.md) opens the page, checks the PDF, and approves.
- [Phone only](./phone-only.md) lists mic capture, the share sheet, and push.
