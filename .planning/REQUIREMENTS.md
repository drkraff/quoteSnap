# Requirements: QuoteSnap

**Defined:** 2026-03-25
**Operational status:** [CONTEXT.md](../CONTEXT.md) — this file is the **ID catalog**, not a live dashboard.

**As of 2026-10-05:** Phase 6a backend approval is in the API. **SMS-01**, **SMS-03**, and **SMS-08** stay unchecked. Local follow-up reminders, duplicate quote, on-device stats, and request-log / voice-cost observability are in the tree and are not new v1 IDs. **PHOTO-01** Vision is not started. Physical Android UAT is not done. A checked box means the behavior is in code and covered by tests where CI can run them. It is not device proof.

**Core Value:** A contractor can describe a job on-site and have a customer-approved quote before driving off the street — with zero paperwork at night.

Checkboxes mean “accepted as in-scope and (if checked) implemented in code,” not “human UAT passed.” Phase 5 voice items are code-complete; physical Android UAT is still open. Do not delete IDs.

---

## v1 Requirements

### Authentication

- [x] **AUTH-01**: Contractor can create an account with phone number or email
- [x] **AUTH-02**: Contractor can log in and remain logged in across sessions (JWT 15-min + 30-day rolling refresh)
- [x] **AUTH-03**: Contractor can log out; session is fully cleared from device
- [x] **AUTH-04**: App detects a valid existing session on launch and skips onboarding

### Onboarding

- [x] **ONBD-01**: Contractor selects their trade (plumbing, electrical, HVAC) during first-launch onboarding
- [x] **ONBD-02**: Contractor can receive a pre-seeded service catalog for their trade (`POST /onboarding/seed`); catalog seed is skippable and never blocks the first quote
- [ ] **ONBD-03**: Onboarding completes end-to-end within 90 seconds on a 1-bar LTE connection on a low-end Android device
- [ ] **ONBD-04**: Onboarding is completable with partial offline connectivity (account creation requires signal; catalog seeding falls back to bundled offline template)

### Catalog Management

- [x] **CAT-01**: Contractor can add a new service item to their catalog (name, unit, price in cents)
- [x] **CAT-02**: Contractor can edit an existing catalog item (name, unit, price)
- [x] **CAT-03**: Contractor can archive a catalog item (soft delete — data retained, item hidden from AI mapping)
- [x] **CAT-04**: Catalog changes sync to the server when connectivity is available
- [x] **CAT-05**: Contractor can view all active catalog items grouped by trade category
- [x] **CAT-06**: Catalog is available offline from local SQLite (WatermelonDB)

### Voice-to-Quote (AI Pipeline)

- [x] **VOICE-01**: Contractor can record a voice description of a job using the in-app mic (expo-av)
- [x] **VOICE-02**: Audio buffer is moved from cacheDirectory → documentDirectory immediately after recording stops (prevents Android cache eviction)
- [x] **VOICE-03**: Recorded audio is uploaded to the backend via a local offline queue (works without signal)
- [x] **VOICE-04**: Backend transcribes audio via Whisper and maps transcript to catalog items via GPT-4o function calling
- [x] **VOICE-05**: GPT-4o maps catalog IDs when the spoken work matches; otherwise it returns adhoc name/qty/unit. It never invents prices (spoken integer cents only if the contractor said a dollar amount)
- [x] **VOICE-06**: Backend validates catalog IDs against the contractor's active catalog. Unknown IDs become adhoc lines (name/qty/unit kept, `catalog_item_id` null) with blank price unless spoken, an exact rate-card hit, or computed labor/material from signup hourly/markup — never a guessed SKU/price
- [x] **VOICE-07**: AI draft is returned to client via polling at 1.5s intervals
- [x] **VOICE-08**: Confidence tiers are applied to each line item: ≥0.85 = clean (no badge), 0.60–0.84 = "Review" (amber), <0.60 = "Needs Input" (red, auto-scrolls to item)
- [x] **VOICE-09**: No raw confidence percentages are shown to contractors — plain language labels only

### Quote Review and Edit

- [x] **REVIEW-01**: Contractor can view the AI-generated draft as a list of line items with quantities and prices
- [x] **REVIEW-02**: Contractor can edit any line item (quantity, price) on the draft screen
- [x] **REVIEW-03**: Contractor can remove a line item from the draft
- [x] **REVIEW-04**: Contractor can add a catalog item manually to the draft
- [x] **REVIEW-05**: Draft auto-saves locally on every edit (no data loss on crash or background kill)
- [x] **REVIEW-06**: Pre-send validation checks that the draft has at least one customer-facing line and no review flag before **Send**. A customer phone is optional (Send does not text anyone). Quote detail **Share quote** is a re-share of the file and is not SMS-01.

### SMS Delivery and Customer Approval

Backend approval (no Twilio account, no device, no mobile UI) implements SMS-02, SMS-04, SMS-05, SMS-06, SMS-07, SMS-09, and SMS-10. SMS-01, SMS-03, and SMS-08 stay pending. Thin customer PDF + OS share (and marking eligible drafts `sent` without a phone) is still a separate contractor-device path — see [CONTEXT.md](../CONTEXT.md). Do not check SMS-01 for that share path.

- [ ] **SMS-01**: Contractor can enter a customer phone number and send the quote draft via SMS (Twilio)
- [x] **SMS-02**: Quote is saved as a write-once snapshot at send time (catalog/price edits after send cannot alter the approval page)
- [ ] **SMS-03**: Customer receives an SMS with a link to a branded, mobile-optimized approval page (no app download required)
- [x] **SMS-04**: Approval page renders from the write-once snapshot — not from live data
- [x] **SMS-05**: Approval tokens are 32-byte random values stored as SHA-256 hashes; expiry is enforced server-side by pg-boss cron
- [x] **SMS-06**: Customer can approve the quote with one tap; approval is recorded with a timestamp
- [x] **SMS-07**: Customer can decline the quote with one tap
- [ ] **SMS-08**: Contractor receives a push notification (FCM) immediately when a customer approves
- [x] **SMS-09**: Expired quotes show a neutral "This quote has expired" state — not an error page
- [x] **SMS-10**: Quote expiry TTL is configurable (default 72 hours; exact value to be decided before Phase 6)

### Quote Storage and History

- [x] **HIST-01**: All quote states (ai_processing, ai_failed, draft_local, draft_queued, sent, approved, declined, expired, failed_send) are persisted locally in WatermelonDB
- [x] **HIST-02**: Contractor can view a history list of all quotes sorted by recency
- [x] **HIST-03**: Contractor can open a past quote to view its full line items and status
- [x] **HIST-04**: Quote history is accessible offline without a network connection
- [x] **HIST-05**: Contractor can archive a quote from the Quotes list (soft-delete — data retained, hidden from the main list; server-backed quotes PATCH `/quotes/:id/archive` so hydrate does not resurrect them) and can view archived quotes and unarchive them

### Offline Sync

- [x] **SYNC-01**: All quotes, catalog items, and drafts live in local SQLite; the app is fully functional without network
- [x] **SYNC-02**: A background sync queue pushes changes to the server when connectivity is available
- [x] **SYNC-03**: Sync retry schedule: 5s → 15s → 60s → 5m → 15m → dead-letter after max retries
- [x] **SYNC-04**: Dead-letter items are surfaced to the contractor with a plain-language error and retry option
- [x] **SYNC-05**: WatermelonDB uses server-as-truth conflict resolution; draft conflicts (pre-send) surface as a visible "Review before sending" prompt — not silent resolution
- [x] **SYNC-06**: Post-send quotes (`sent`, `approved`, `declined`, `expired`, `failed_send`) cannot have line items or totals rewritten by sync/PUT (status guards remain; SMS-02 adds a separate write-once `quote_snapshots` row for the approval page and does not replace this freeze)

### Failure and Edge Cases

- [x] **FAIL-01**: All 16 failure scenarios defined in [docs/WORKFLOW-failure-edge-cases.md](../docs/WORKFLOW-failure-edge-cases.md) have a defined detection method, UX state, and recovery path
- [x] **FAIL-02**: Mic permission denied: contractor sees an actionable in-app prompt (not a system crash)
- [x] **FAIL-03**: Audio upload fails offline: item enters the sync queue; contractor is not shown an error mid-flow
- [x] **FAIL-04**: Whisper transcription fails: contractor is shown a retry option with the original audio available
- [x] **FAIL-05**: GPT-4o mapping timeout or failure: contractor is shown a partial draft with flagged items and a manual fallback
- [ ] **FAIL-06**: Twilio SMS delivery failure: quote enters failed_send state; contractor can retry from the history screen
- [x] **FAIL-07**: App crash during voice recording or draft editing: state is recovered from local SQLite on next launch with a "Resume where you left off" prompt
- [ ] **FAIL-08**: FCM token rotation: `contractors.fcm_token` is updated on each login to prevent stale tokens on Samsung/battery-optimized devices

---

## v2 Requirements

### Photo-to-Quote (V1.1)

- **PHOTO-01**: Contractor can photograph a job site and receive a description from GPT-4o Vision
- **PHOTO-02**: Contractor confirms or edits the AI-generated description before catalog mapping runs
- **PHOTO-03**: PII scrubbing (blur/reject faces and license plates) runs before Vision processing
- **PHOTO-04**: PII retention policy and contractor consent language are defined before V1.1 goes live

### Contractor Branding

- **BRAND-01**: Contractor can upload a logo; logo appears on the customer-facing approval page
- **BRAND-02**: Quote approval page renders contractor name and trade (name+logo template for V1; full custom branding deferred)

### Account Management

- **ACCT-01**: Contractor can delete their account; all personal data is purged within 30 days (GDPR/CCPA)
- **ACCT-02**: Contractor can export their quote history as CSV

### App Migration

- **MIGR-01**: Local SQLite schema migrations run automatically on app update without data loss

---

## Out of Scope

| Feature | Reason |
|---------|--------|
| Invoicing and payments | Separate product surface; premature before quoting is validated |
| Scheduling | Out of scope for solo contractor; adds complexity with no MVP signal |
| Team management / multi-user | Solo-only MVP; V2 expansion |
| Desktop web interface | Segment is phone-only on-site; defer until post-MVP analytics justify |
| Supplier pricing integration | Requires supplier API relationships; not needed with contractor-defined catalog |
| Real-time WebSockets for AI polling | Polling at 1.5s is sufficient at MVP scale; WebSockets add infra complexity |
| OAuth / social login | Email/phone sufficient for MVP; not a pain point for this persona |
| In-app notifications feed | Push notification is the delivery mechanism; in-app feed is V2 |
| Quote templates / saved quotes | Catalog already serves this function; separate templates add scope without MVP signal |

---

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| AUTH-01 | Phase 1 | Complete |
| AUTH-02 | Phase 1 | Complete |
| AUTH-03 | Phase 1 | Complete |
| AUTH-04 | Phase 1 | Complete |
| ONBD-01 | Phase 2 | Complete |
| ONBD-02 | Phase 2 | Complete |
| ONBD-03 | Phase 2 | Pending |
| ONBD-04 | Phase 2 | Pending |
| CAT-01 | Phase 3 | Complete |
| CAT-02 | Phase 3 | Complete |
| CAT-03 | Phase 3 | Complete |
| CAT-04 | Phase 3 | Complete |
| CAT-05 | Phase 3 | Complete |
| CAT-06 | Phase 3 | Complete |
| VOICE-01 | Phase 5 | Complete |
| VOICE-02 | Phase 5 | Complete |
| VOICE-03 | Phase 5 | Complete |
| VOICE-04 | Phase 5 | Complete |
| VOICE-05 | Phase 5 | Complete |
| VOICE-06 | Phase 5 | Complete |
| VOICE-07 | Phase 5 | Complete |
| VOICE-08 | Phase 5 | Complete |
| VOICE-09 | Phase 5 | Complete |
| REVIEW-01 | Phase 4 | Complete |
| REVIEW-02 | Phase 4 | Complete |
| REVIEW-03 | Phase 4 | Complete |
| REVIEW-04 | Phase 4 | Complete |
| REVIEW-05 | Phase 4 | Complete |
| REVIEW-06 | Phase 4 | Complete |
| SMS-01 | Phase 6 | Pending (Twilio not wired; dry-run sender only) |
| SMS-02 | Phase 6 | Complete |
| SMS-03 | Phase 6 | Pending (page exists; SMS is not delivered) |
| SMS-04 | Phase 6 | Complete |
| SMS-05 | Phase 6 | Complete |
| SMS-06 | Phase 6 | Complete |
| SMS-07 | Phase 6 | Complete |
| SMS-08 | Phase 6 | Pending |
| SMS-09 | Phase 6 | Complete |
| SMS-10 | Phase 6 | Complete (default 72h via `QUOTE_APPROVAL_TTL_MS`) |
| HIST-01 | Phase 4 | Complete |
| HIST-02 | Phase 4 | Complete |
| HIST-03 | Phase 4 | Complete |
| HIST-04 | Phase 4 | Complete |
| HIST-05 | Phase 4 | Complete |
| SYNC-01 | Phase 1 | Complete |
| SYNC-02 | Phase 1 | Complete |
| SYNC-03 | Phase 7 | Complete |
| SYNC-04 | Phase 7 | Complete |
| SYNC-05 | Phase 7 | Complete |
| SYNC-06 | Phase 7 | Complete (PUT money freeze remains; SMS-02 snapshot is separate) |
| FAIL-01 | Phase 7 | Complete (map; FAIL-06/08 remain not implemented) |
| FAIL-02 | Phase 7 | Complete |
| FAIL-03 | Phase 7 | Complete |
| FAIL-04 | Phase 7 | Complete |
| FAIL-05 | Phase 7 | Complete |
| FAIL-06 | Phase 7 | Pending |
| FAIL-07 | Phase 7 | Complete |
| FAIL-08 | Phase 7 | Pending |

**Coverage:**
- v1 requirements: 53 total
- Mapped to phases: 53
- Unmapped: 0 ✓

---
*Requirements defined: 2026-03-25*
*Last updated: 2026-10-05 — Phase 6a backend approval is in the API (SMS-02, SMS-04, SMS-05, SMS-06, SMS-07, SMS-09, SMS-10). SMS-01, SMS-03, SMS-08, FAIL-06, and FAIL-08 stay pending. Local reminders, duplicate quote, on-device stats, and request-log/voice-cost observability are implemented and are not new IDs. PHOTO-01 Vision is not started. Physical Android UAT is not done. Status narrative lives in CONTEXT.md*
