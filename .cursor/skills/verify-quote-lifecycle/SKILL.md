---
name: verify-quote-lifecycle
description: "Checks the Vela quote lifecycle model (draft, sent, approved, declined, expired, resend, and the phone sync queue) after edits to the approval page, quote status routes, sync-queue.ts, or the quote screen. Use when running /verify-quote-lifecycle or when those files change."
---

# Quote lifecycle model

## What this model promises

The product owner confirms this section. A passing run claims the sentences below.

A quote starts as a draft on the phone and on the server. You can create an approval link. The customer can open that link. You can send again with a new total while that page is open. The open page keeps the old total until the customer opens the link again.

Approve and decline commit the total on the page the customer has open. A tap on the old total leaves the quote unchanged. Opening the link again shows the new total, and that page can decide it.

Confirming a share marks the phone sent and queues that mark. PDF share, Text quote, and WhatsApp are this one step. When the mark reaches a server draft, the server becomes sent. When the mark reaches a quote the server has already approved, declined, or expired, the phone takes that status and drops the mark.

Confirming a share after the server has already decided leaves the phone as a draft.

Opening the quote loads the server status. When that status is approved, declined, or expired, the phone shows it. Opening the quote leaves a local sent mark alone while the server is still a draft or still sent.

Signing in copies the server status onto the phone, except while a sent mark is still queued and the server is still a draft.

A quote that has left draft does not return to draft. A duplicate is a new quote. The model has no step that rewrites a snapshot after the server leaves draft. Every state can stutter, so a finished quote is not a deadlock.

The Quotes list can still say draft or sent after the customer decides, until you open that quote or sign in. Follow-up reads the local status during that wait. A link can expire while the phone says sent, and the phone keeps saying sent until you open the quote or sign in.

`PhoneNotLeftOnDraft` and `PhoneNotLeftOnSent` name that list claim. The module defines them. `docs/quote-lifecycle/QuoteLifecycle.cfg` leaves them unchecked. With the four switches on, TLC still reaches a stale list. Add either name under `INVARIANT` in that config to see the trace. If the list must update before anyone opens the quote, say so. The config should then check both names, and the command will fail until the product does that.

Blue on the chart is a draft. Orange is waiting on the customer, on the queued sent mark, or on you to open the quote. Teal means approved, declined, or expired on both the phone and the server. The drawing leaves out Rest, Duplicate, and opening the quote while the server is still a draft or sent. It also leaves out signing in when the phone already matches the server. Redraw it with `/statechart` after a model change. This copy matches the fixed spec at the coverage SHAs below.

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: Draft
    lg1: Waiting
    lg2: Decided
  }
  class lg0 blue
  class lg1 orange
  class lg2 teal
  s0: Draft
  s1: Approval link is out
  s2: Sent on the phone, not on the server yet
  s3: Sent on the phone, approval link is out
  s4: Customer has the page open
  s5: Customer decided, phone still shows a draft
  s6: Sent
  s7: Customer is looking at an old total
  s8: Approved
  s9: Customer decided, phone still says sent
  s10: Declined
  s11: Link expired, phone still says sent
  s12: Expired
  [*] --> s0
  s0 --> s1: you create the approval link
  s0 --> s2: you confirm the share
  s1 --> s3: you confirm the share
  s1 --> s4: the customer opens the link
  s2 --> s3: you create the approval link
  s2 --> s6: the sent mark reaches the server
  s3 --> s6: the sent mark reaches the server
  s4 --> s7: you send again with a new total
  s5 --> s8: you open the quote or you sign in again [approved on the server]
  s5 --> s10: you sign in again [declined on the server] or you open the quote
  s7 --> s4: the customer opens the link again
  s6 --> s11: the approval link expires
  s9 --> s8: you open the quote or the phone takes the decision and drops the mark or you sign in again [approved on the server]
  s9 --> s10: the phone takes the decision and drops the mark or you sign in again [declined on the server] or you open the quote
  s11 --> s12: you sign in again [expired on the server] or you open the quote
  class s0 blue
  class s1 blue
  class s2 orange
  class s3 orange
  class s4 blue
  class s5 orange
  class s6 orange
  class s7 orange
  class s8 teal
  class s9 orange
  class s10 teal
  class s11 orange
  class s12 teal
```

## Run

From the repo root:

```bash
bash scripts/check-quote-lifecycle.sh
```

The command reads four call sites, writes those booleans into a copy of `docs/quote-lifecycle/QuoteLifecycle.cfg`, and runs TLC 1.7.4 on `docs/quote-lifecycle/QuoteLifecycle.tla`. The jar sha256 is `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. Exit 0 means every invariant in the config holds for those booleans. Any other exit means TLC found a counterexample or could not start. The first lines print the booleans and the invariant names.

`--spec` forces every boolean to TRUE and ignores the call sites. Use it to check the fixed spec while the fixes are still on their branches.

The booleans:

- `RejectUnseen` is TRUE when `apps/backend/src/quotes/approval-page.ts` contains `seenMatchesIssuedSnapshot(row.payload, seen)`. That call is #158.
- `AdoptDecided` is TRUE when `apps/mobile/src/sync/sync-queue.ts` contains `await adoptDecidedQuote(localQuote)`. That call is #156.
- `BlockReshare` is TRUE when `apps/mobile/src/quotes/send-customer-quote.ts` contains `?? approvalConflictKeepsStoredLink`. That call is #156.
- `CopyDecided` is TRUE when `apps/mobile/app/(app)/quote/[id].tsx` contains `shouldCopyDecidedServerStatus(remoteQuote.status)`. That call is #159.

A FALSE boolean is the master step for that action. TLC stops at the first broken invariant. The printed booleans name every miss on this run.

#156, #158, and #159 do not depend on each other. All three have to be in the tree before the command passes. Any merge order works among them. This skill can merge first. The command stays red on master until those three land.

Renaming one of those calls turns its boolean FALSE while the behavior is unchanged. Change the needle in `scripts/check-quote-lifecycle.sh` in the same change, then rerun.

GitHub Actions runs the same command from `.github/workflows/quote-lifecycle.yml` when a pull request or a master push touches the approval page, the quote status routes, `sync-queue.ts`, the quote screen, the model, or this skill.

## Read the result

Read every TLC result with `/statechart`.

A pass is this model at this size. The TypeScript outside the actions below is outside the pass.

A counterexample is a bug when the code can take each step. A counterexample is a modeling error when one of the steps cannot happen in the code. Fix the model, then rerun. Keep the invariant.

Each action is one step in the code:

- `MintLink` is `linkOnly` on `POST /quotes/:id/send` in `apps/backend/src/quotes/send-quote.ts`.
- `OpenPage` is `GET /q/:token` while the snapshot matches the open page.
- `RefreshWhileOpen` is a later send that replaces the draft snapshot while the customer's page is still open. The SQL is `UPDATE_DRAFT_SNAPSHOT_SQL` in `send-quote.ts`.
- `ReloadPage` is `GET /q/:token` after that replacement. The page shows the new total.
- `CustomerApproves` and `CustomerDeclines` are `decideApproval` in `apps/backend/src/quotes/approval-page.ts`. With `RejectUnseen`, a stale `seen` value returns kind `updated` and leaves the quote unchanged.
- `ConfirmShare` is PDF share, Text quote, or WhatsApp, then `markQuoteSentAfterShare`. With `BlockReshare`, `issueApprovalLink` fails when the server says the quote cannot be sent, and the phone stays a draft.
- `SharePutLands` is the queued sent mark in `apps/mobile/src/sync/sync-queue.ts`. With `AdoptDecided`, `adoptDecidedQuote` copies an approved, declined, or expired server quote and drops the mark.
- `Expire` is `apps/backend/src/quotes/approval-expiry.ts` while the server is sent and the link is live.
- `Login` is hydrate. `shouldHoldLocalSentQuote` keeps a local sent row only while the mark is outstanding and the server is still a draft.
- `OpenQuote` is the quote screen load in `apps/mobile/app/(app)/quote/[id].tsx`. With `CopyDecided`, `shouldCopyDecidedServerStatus` writes approved, declined, or expired onto the local row.
- `Duplicate` is `duplicateQuoteEnqueuePlan` in `apps/mobile/src/quotes/duplicate-quote.ts`.
- `Rest` changes nothing.

## Coverage

The FALSE booleans describe master `3661adf75b8eb584c9b3f67fcce600e6c6a111bd`. That commit contains the model from #154. The switches in this skill are the later edit. Confirm them again when master moves.

The TRUE booleans describe three heads that are not in that commit.

- #156 `AdoptDecided` and `BlockReshare` at `5c77e4b257a2e01444ff6df78dc4ead38d2e8bd6`.
- #158 `RejectUnseen` at `0b62f99682b0bf9593a1837007816d359a6af3f5`.
- #159 `CopyDecided` at `6dc696052bdc8fc1052c67c59df2fb1b95f465d3`.

Move these SHAs forward only after you have read the covered code at the new commit, decided that the model still describes it, and rerun the command. A pass recorded against an older SHA is not a pass on the new code.

## Left out

`draft_local`, `draft_queued`, and `ai_failed` are one draft. `failed_send` and `ai_processing` are absent. Follow-up snooze is absent. A share that never minted a token does not expire. A POST that omits the hidden `seen` field is absent. The approval page always sends that field. A sent quote's approval page shows the snapshot and skips the stale check. An in-flight draft GET that writes the server draft over a local sent mark is absent.

## After an intended change

When a change is meant to alter a promise, change the action or the invariant, rerun, and move the coverage SHAs. When a change is not meant to alter a promise and the command fails, report the counterexample as the actions above, in order. Product edits are a separate task.

`/maintain-formal-verification-skill` brings this skill back in line after edits that skipped it.
