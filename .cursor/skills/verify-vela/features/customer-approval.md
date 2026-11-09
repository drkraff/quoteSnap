# Customer approval

The customer opens the approval page, sees the same total the contractor sent, and approves. The page prints to a PDF whose text has the line and the total.

## Sub-features

- `approval-page` is HTML with Ada Electric, Labor, `₪100.00`, and Approve, and without the private note.
- `approval-pdf` is a `%PDF` file whose `pdftotext` output has Labor, `100.00`, and Ada Electric, and not the private note or `7.50`.
- `approve` posts the form and the quote becomes `approved` with the same total and the private note still on the contractor GET.
- `no-thaw` is a money PUT after approval. It returns 409 and the total stays 10000.
- `status-path` is `ai_processing -> draft_local -> sent -> approved`.

## How to get to it (user POV)

- Open the link from the quote. Read the total. Tap Approve.
- The contractor can also print or share a PDF. The share sheet needs a phone. This page is the customer document the server renders, printed with headless Chrome.

## Driving it with verify-vela

Preconditions:

- `verify.mjs doctor` printed a base URL.
- `drive` has sent the quote in this same command.

- **Open the page.** Run `node .cursor/skills/verify-vela/scripts/verify.mjs drive`. Check `approval-page` is pass. Read `approval.html`.
- **Print.** Check `approval-pdf` is pass. Read `approval.txt`.
- **Approve.** Check `approve` is pass. `approved.html` says `You approved this quote` and still shows `₪100.00`.
- **Frozen money.** Check `no-thaw` is pass.
- **Chart.** Check `status-path` is pass. Names match `docs/quote-lifecycle-statechart.md` as Draft, Sent, and Approved after the voice row.

## Gotchas

- Fetch the approval POST without an `Origin` header. A cross-site `Origin` is rejected.
- Chrome must be `/opt/google/chrome/chrome` when that file exists. The `google-chrome` wrapper on this image adds a debugger port and does not exit.
- Do not treat the PDF pass as a share-sheet pass. The phone still builds its own file in `apps/mobile/src/quotes/share-customer-quote.ts`.
