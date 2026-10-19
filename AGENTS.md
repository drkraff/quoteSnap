# Agent instructions

Read **[CONTEXT.md](CONTEXT.md)** before changing code or writing new docs.

- Requirement IDs: [`.planning/REQUIREMENTS.md`](.planning/REQUIREMENTS.md)
- Device UAT: [`.planning/PHYSICAL-DEVICE-TESTING.md`](.planning/PHYSICAL-DEVICE-TESTING.md)

`.planning/STATE.md`, `.planning/ROADMAP.md`, and `.planning/PROJECT.md` are pointers, not live status. Phase PLAN/SUMMARY files under `.planning/phases/` are historical. Do not resurrect GSD `/gsd:*` ceremony or session prompts that contradict `CONTEXT.md`.

## UI changes need emulator proof

A pull request that changes mobile UI, layout, navigation, or on-screen copy must attach Android emulator screenshots from `npm run android:e2e` (see [docs/ANDROID-E2E.md](docs/ANDROID-E2E.md)). Unit tests do not replace that proof. The optional Actions workflow is `.github/workflows/android-e2e.yml`; it does not run on ordinary CI.
