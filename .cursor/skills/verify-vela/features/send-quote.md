# Send quote

The contractor keeps a private note on the draft, then sends an approval link. The note stays on the contractor quote and stays off the customer page.

## Sub-features

- `private-note-saved` stores `don't tell the client about the neighbor pipe` and leaves status `draft_local`.
- `send` returns 201, status `sent`, `sms.mode` `dry-run`, and an approval URL on this server.

## How to get to it (user POV)

- Open the draft, type a private note, and send the quote to the customer phone.
- The phone share sheet is a different step. See [Phone only](./phone-only.md).

## Driving it with verify-vela

Preconditions:

- `verify.mjs doctor` printed a base URL.
- `drive` creates the voice draft before this step. There is no separate command.

- **Save the note.** Run `node .cursor/skills/verify-vela/scripts/verify.mjs drive`. Check `private-note-saved` is pass.
- **Send.** Check `send` is pass. The body has no `linkOnly`, so the server marks `sent` and returns the `/q/<token>` URL in one response.
- **Proof.** The contractor GET still has the private note. The approval HTML written beside the report does not.

## Gotchas

- `linkOnly` would leave the row a draft. This drive does not send `linkOnly`.
- SMS is `dry-run`. The log redacts the phone. Do not copy a customer phone into the report.
- The note string is the one in `apps/backend/src/quotes/customer-payload.test.ts`. Assert that string is absent. Do not invent a second note.
