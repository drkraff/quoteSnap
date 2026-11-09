# Phone only

These steps need a device. `verify.mjs drive` does not cover them, and a pass on the HTTP journey is not a pass here.

## Sub-features

- `mic-capture` records from the microphone and stops onto a local file before upload.
- `share-sheet` builds `Vela-quote.pdf` with expo-print and opens the OS share sheet.
- `push` would deliver a follow-up. No push sender is shipped.

## How to get to it (user POV)

- Tap record, speak, and tap stop. The screen is the voice flow in `docs/UAT-PHASE5.md`.
- Tap share on the quote. The sheet is PDF, text, or WhatsApp, and WhatsApp is the OS share sheet (`docs/quote-lifecycle-statechart.md`).
- There is no push notification to tap. `docs/VOICE-TO-QUOTE-DESIGN.md` says FCM is not shipped. `apps/mobile/src/quotes/follow-up-notification.ts` is a no-op scheduler.

## Driving it with verify-vela

Preconditions:

- A phone or emulator build, not this HTTP server.

- **Mic.** Record in the app. This harness uploads `e2e/android/fixtures/sample-quote.wav` instead. Report `mic-capture` as not run.
- **Share sheet.** Share from the quote screen and confirm the file left the device. Report `share-sheet` as not run. `npm run android:e2e` is the repo's emulator path (`docs/ANDROID-E2E.md`).
- **Push.** Do not invent a device token or a send. Report `push` as not shipped.

## Gotchas

- The HTTP PDF is the approval page printed by Chrome. It is not the expo-print file the share sheet attaches.
- Phone list bugs in the statechart (`PhoneNotLeftOnDraft`, `PhoneNotLeftOnSent`) stay on the device. This harness does not sign in on a phone.
