# Voice quote

A contractor uploads a voice note and gets a draft whose spoken price beats the saved hourly rate.

## Sub-features

- `voice-upload` accepts `e2e/android/fixtures/sample-quote.wav` and returns 202.
- `status-ai-processing` shows `ai_processing` before the worker finishes.
- `draft-lines` shows one Labor line, quantity 1, unit `job`, 10000 cents, source `spoken`, total 10000.

## How to get to it (user POV)

- Record on the phone, then stop. The app posts the file to `POST /voice/upload`.
- This harness uploads the repo wav instead of using the microphone.

## Driving it with verify-vela

Preconditions:

- `verify.mjs doctor` printed a base URL.
- labour-100 is the fixture directory the server stub is reading.

- **Upload.** Run `node .cursor/skills/verify-vela/scripts/verify.mjs drive`. Check `voice-upload` is pass and the status is HTTP 202.
- **Processing.** Check `status-ai-processing` is pass. The quote status is `ai_processing`.
- **Draft.** Check `draft-lines` is pass. `quote-draft.json` has Labor at 10000 cents, not half an hour at 1500 cents.
- **Proof.** The same `drive` continues into send and approval. Those checks are in the other feature files. A pass on `draft-lines` is this feature.

## Gotchas

- The stub returns the labour-100 transcript and model. It does not transcribe `sample-quote.wav`. A real vendor key would price whatever was said.
- `ai_processing` is the voice row `docs/quote-lifecycle-statechart.md` leaves out of the TLC model. The next status is `draft_local` (Draft).
- `drive` also sends the quote. You cannot leave the row as a draft after a full drive.
