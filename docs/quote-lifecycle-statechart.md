# Quote lifecycle statechart

The chart below is the #154 drawing of master, from before the four switches. Pink states in that drawing are the findings. `bash scripts/check-quote-lifecycle.sh` sets the switches from the code and runs TLC 1.7.4 on `docs/quote-lifecycle/QuoteLifecycle.tla`. #156, #158, and #159 turn the four switches on in the code. `--spec` also turns them on and checks the fixed spec. The sentences and the chart to confirm are in `.cursor/skills/verify-quote-lifecycle/SKILL.md`. `PhoneNotLeftOnDraft` and `PhoneNotLeftOnSent` stay in the module and stay out of the config. The phone-stays-sent, open-page, and quote-screen findings are fixed in the product, and those repros run in CI.

## Chart

The chart draws 14 states and 20 arrows. Pink states break an invariant. Orange states are waiting on the customer or on the queued sent mark. Teal states match on both sides.

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: Draft
    lg1: Waiting
    lg2: Decided
    lg3: Broken
    lg4: Breaks CustomerSawTheTotal or PhoneNotLeftOnDraft or PhoneNotLeftOnSent
    lg5: Path to the CustomerSawTheTotal or PhoneNotLeftOnDraft or PhoneNotLeftOnSent bug
  }
  class lg0 blue
  class lg1 orange
  class lg2 teal
  class lg3 pink
  class lg4 breaks
  class lg5 bugPath
  s0: Draft
  s1: Approval link is out
  s2: Sent on the phone, not on the server yet
  s3: Customer decided, phone still shows a draft
  s4: Customer has the page open
  s5: Sent
  s6: Sent on the phone, approval link is out
  s7: Approved
  s8: Declined
  s9: Customer is looking at an old total
  s10: Customer decided, phone still says sent
  s11: Customer answered a total they were not shown
  s12: Link expired, phone still says sent
  s13: Expired
  [*] --> s0
  s0 --> s1: you create the approval link
  s0 --> s2: you confirm the share
  s1 --> s3: the customer answers
  s1 --> s4: the customer opens the link
  s1 --> s6: you confirm the share
  s2 --> s5: the sent mark reaches the server
  s2 --> s6: you create the approval link
  s3 --> s7: you sign in again [approved on the server]
  s3 --> s10: you confirm the share [after the customer decided]
  s3 --> s8: you sign in again [declined on the server]
  s4 --> s3: the customer answers
  s4 --> s9: you send again with a new total
  s6 --> s5: the sent mark reaches the server
  s6 --> s10: the customer answers while the phone says sent
  s9 --> s11: the customer answers the old total
  s5 --> s10: the customer answers while the phone says sent
  s5 --> s12: the approval link expires
  s10 --> s7: you sign in again [approved on the server]
  s10 --> s8: you sign in again [declined on the server]
  s12 --> s13: you sign in again [expired on the server]
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 blue
  class s0 bugPath
  class s1 blue
  class s1 bugPath
  class s2 orange
  class s2 bugPath
  class s3 pink
  class s3 breaks
  class s3 bugPath
  class s4 blue
  class s4 bugPath
  class s5 orange
  class s6 orange
  class s6 bugPath
  class s7 teal
  class s8 teal
  class s9 blue
  class s9 bugPath
  class s10 pink
  class s10 breaks
  class s10 bugPath
  class s11 pink
  class s11 breaks
  class s11 bugPath
  class s12 pink
  class s12 breaks
  class s13 teal
```

Forty-two TLC steps stay inside one drawn state. The view hides 244 steps. See [Hidden steps](#hidden-steps).

The legend names every broken rule on one line. Each pink state breaks only the rule named in its section below.

## Invariants

- `PhoneNotLeftOnDraft`. After the server is approved, declined, or expired, the phone is no longer a draft.
- `PhoneNotLeftOnSent`. A decided server quote is no longer `sent` on the phone, so follow-up stops.
- `CustomerSawTheTotal`. Approve and decline commit the total on the page the customer has open.
- `NoThaw`. A quote that has left draft does not return to draft.
- `DuplicateDoesNotShareId`. A duplicate uses a new id. The source row stays put.
- A sent snapshot stays write-once. The model has no action that rewrites a snapshot after the server leaves draft.
- `NoDeadlock`. Every state can stutter.

## The phone list stays a draft after the customer decides

Fixed. Opening the quote writes an `approved`, `declined`, or `expired` server status onto the local row. A server draft or `sent` status is left as stored, so an outstanding sent mark is not walked back to draft. The repro in this section runs in CI. The paragraphs below are the failure TLC found.

Severity was medium. A same-session phone test that looks at the quote list failed. Force-quit and sign-in copy the server status, so a relaunch can miss it.

Shortest path, 2 steps. This state breaks `PhoneNotLeftOnDraft` only.

0. Draft.
1. You create the approval link. The chart says Approval link is out.
2. The customer answers. The chart says Customer decided, phone still shows a draft.

`linkOnly` on `POST /quotes/:id/send` writes the snapshot and token and leaves the draft status in place (`apps/backend/src/quotes/send-quote.ts` 315-335). Approve and decline accept every status except approved, declined, and expired (`apps/backend/src/quotes/approval-page.ts` 79-85 and 91-97). Opening the quote puts the server status in memory (`apps/mobile/src/quotes/load-quote-detail.ts` 162-167). `persistRemoteQuote` wrote notes, rooms, and photos and left `record.status` unchanged. The list and reminders read that local row. Follow-up stayed quiet because the local status was still a draft (`apps/mobile/src/quotes/follow-up.ts` 75). A later line sync can repair it through `fetchAndResolveDraftFork`. Login hydrate copies the server status (`apps/mobile/src/sync/hydrate.ts` 398-408).

Repro. `writes the server status onto the local quote when detail loads` in `apps/mobile/src/quotes/quote-lifecycle-findings.test.ts` runs in CI. The `persistRemoteQuote` slice contains `remoteQuote.privateNote`, `shouldCopyDecidedServerStatus(remoteQuote.status)`, and `record.status = remoteQuote.status`.

## The phone stays sent after the customer decides

Fixed. A share mark reads the server quote before the PUT. When that quote is already `approved`, `declined`, `expired`, `sent`, or `failed_send`, the phone copies that status and does not PUT. A 409 from the PUT does the same read, then drops the queued mark. A stored approval link is not treated as success when the server says the quote cannot be sent. Both repros in this section run in CI. The paragraphs below are the failure TLC found.

Severity was high. A phone test that stayed in the session failed. Three days later the Quotes list still included it (`apps/mobile/app/(app)/quotes.tsx` 139). `quoteNeedsFollowUp` keys off local status `sent` (`apps/mobile/src/quotes/follow-up.ts` 67-75). No notification is scheduled. The scheduler is a no-op (`apps/mobile/src/quotes/follow-up-notification.ts` 128-136).

Shortest path, 3 steps. This state breaks `PhoneNotLeftOnSent` only.

0. Draft.
1. You confirm the share. The chart says Sent on the phone, not on the server yet. PDF share, Text quote, and WhatsApp are this one step.
2. You create the approval link. The chart says Sent on the phone, approval link is out.
3. The customer answers while the phone says sent. The chart says Customer decided, phone still says sent.

`markQuoteSentAfterShare` sets the local row to `sent` and enqueues `{ status: 'sent', lineItems, totalCents }` before the PUT (`apps/mobile/src/quotes/mark-quote-sent.ts` 78-105). `isShareSentSnapshotPayload` is true when `payload.status === 'sent'` (`apps/mobile/src/sync/frozen-quote.ts` 104-106), so the queue skips the GET that would see approved (`apps/mobile/src/sync/sync-queue.ts` 442-446). The server answers 409. `parkDeadLetter` keeps the error and does not copy the server status (`apps/mobile/src/sync/sync-queue.ts` 842-847).

The chart also has an equal-length path. Create the link, the customer answers, then confirm the share after the customer decided. `issueApprovalLink` treats a 409 with a stored URL as success (`apps/mobile/src/quotes/send-customer-quote.ts` 137-139). That 409 is `Quote cannot be sent in its current status`. The phone is still a draft locally, so mark-sent runs.

Login does copy a frozen server status. `shouldHoldLocalSentQuote` keeps the local `sent` row only while the sent mark is outstanding and the server is still a draft (`apps/mobile/src/sync/sent-mark-hold.ts` 37-42). The dead-letter row can remain.

A longer path is on the chart and breaks the same rule. From Sent, the approval link expires (`apps/backend/src/quotes/approval-expiry.ts` 19-28) into Link expired, phone still says sent. Sign-in then shows Expired.

Repros, both running.

- `adopts an approved server quote instead of putting the share mark` in `apps/mobile/src/sync/sync-queue.test.ts`. The share mark does not call `updateQuote`. The local status becomes `approved`.
- `does not hand a stored link back when the quote can no longer be sent` in `apps/mobile/src/quotes/quote-lifecycle-findings.test.ts`. `issueApprovalLink` returns `{ ok: false, reason: 'failed' }`.

## The open page approves a total it did not show

Fixed. Approve and decline forms post the total and lines the page showed. If that no longer matches the snapshot, the decision is refused with "This quote was updated, ask your contractor for the latest version" and the quote stays unchanged. A page opened after the resend can still approve the new total. The repro in this section runs in CI. The paragraphs below are the failure TLC found.

Severity was medium. A phone plus a browser tab left open failed. Sign-in does not undo the decision.

Shortest path, 4 steps. This state breaks `CustomerSawTheTotal`. Some TLC states under the same label also still have the phone on draft or on sent. Login does not clear the page, so the label stays broken after sign-in. That matches the product. Sign-in does not reverse an approval.

0. Draft.
1. You create the approval link. Approval link is out.
2. The customer opens the link. Customer has the page open.
3. You send again with a new total. Customer is looking at an old total.
4. The customer answers the old total. Customer answered a total they were not shown.

`UPDATE_DRAFT_SNAPSHOT_SQL` replaces the payload while the quote is still `draft_local`, `draft_queued`, or `ai_failed` (`apps/backend/src/quotes/send-quote.ts` 82-88 and 261-291). Migration `032_draft_snapshot_refresh.sql` lines 31-33 allow that refresh and no later one. The same token comes back. The form posts only the token (`apps/backend/src/quotes/approval-page.ts` 525-530). `decideApproval` re-reads the current snapshot (`apps/backend/src/quotes/approval-page.ts` 673-691). After the refresh, live lines match, so `draftSnapshotIsStale` is false (`apps/backend/src/quotes/approval-page.ts` 598-624) and the new total is approved. Decline does the same.

Repro. `does not approve a total the open page did not show` in `apps/backend/src/quotes/quote-lifecycle-findings.test.ts` runs. The open page shows `$100.00`. Approving with that page's posted total after the quote becomes `$200.00` returns 409 and leaves the status `draft_local`. Approving with the total on the refreshed page returns 200.

## Rules that hold

`TypeOK`, `NoThaw`, `DuplicateDoesNotShareId`, and `NoDeadlock` hold.

Migration `031_quote_lifecycle_guard.sql` lines 19-21 reject a frozen status moving back to `ai_processing`, `ai_failed`, `draft_local`, or `draft_queued`. `isQuoteEditable` is true only for a draft or `ai_failed` (`apps/backend/src/quotes/quote-write.ts` 145-147).

`duplicateQuoteEnqueuePlan` throws when the new quote id or draft id equals the source id (`apps/mobile/src/quotes/duplicate-quote.ts` 375-377). The copy is a new `draft_local` with a null `serverId`. The chart hides that step because the label does not change.

Sent and later snapshots stay write-once (`032_draft_snapshot_refresh.sql` 31-35).

Direct SQL can still set an approved row to `sent`. Migration 031 blocks a return to draft or voice. No app route writes approved back to `sent`. That is not a phone-test failure.

Resume reopens `draft_local` or `ai_failed` and does not write status (`apps/mobile/src/quotes/resume-checkpoint.ts` 89-92).

## Left out of the model

`draft_local`, `draft_queued`, and `ai_failed` are one draft. `failed_send` and `ai_processing` are absent. Follow-up snooze is not its own state. PDF share, Text quote, and WhatsApp are one confirm-share step. WhatsApp is the OS share sheet. A share that never minted a token does not expire, because expiry requires a token. That matches `approval-expiry.ts` 19-28.

A sent quote's approval page shows the snapshot and skips the stale check (`apps/backend/src/quotes/approval-page.ts` 633-634). An offline price edit after the link, followed by the share PUT, can store the newer lines on the quote row (`apps/backend/src/quotes/quote-write.ts` 933-956) while the page still shows the snapshot. That is the sent-page rule. It is not a second break of `CustomerSawTheTotal`. A draft GET already in flight can write the server draft back over a local sent mark and drop the queued update (`apps/mobile/src/sync/draft-conflict-sync.ts` 97-100). That race is not a shortest path, and a normal phone pass does not hit it.

## Hidden steps

The view drops Rest, Duplicate, and Login when the phone already matches the server or the outstanding sent mark is still aimed at a server draft. It also drops opening the link after the phone already says sent, the sent mark landing while the page is open or stale, answering the old total after both sides are already sent, and answering from the open page while the phone already says sent. The server rejecting a queued sent mark is a self-loop on Customer decided, phone still says sent.

## Rerun

```bash
bash scripts/check-quote-lifecycle.sh
```

Exit 0 means the invariants in `docs/quote-lifecycle/QuoteLifecycle.cfg` hold for the switches the code turns on. On master, before #156, #158, and #159, the command exits non-zero. `--spec` forces the fixed switches. TLC is 1.7.4. The jar sha256 is `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. Read the result with `/statechart`.

The phone-stays-sent, open-page, and quote-screen repros are not skipped.
