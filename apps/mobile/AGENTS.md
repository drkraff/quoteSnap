# Mobile agent guide

Expo 52, React Native 0.76.5, expo-router, WatermelonDB 0.27, Zustand. Screens live in `app/`. Testable quote logic lives in `src/`. Read the root [AGENTS.md](../../AGENTS.md) for PR limits, boundaries, and lessons.

## Conventions

- Routes: `app/(auth)` for login, register, and onboarding; `app/(app)` for quotes, draft, voice, catalog, and stats. `/(app)` redirects to the quotes list.
- Keep the app offline-first. Quotes, catalog, drafts, and the sync queue live in WatermelonDB (`src/db/schema.ts`, version 13). A flow that only works online is the wrong shape.
- Leave `newArchEnabled: false` in `app.config.ts` and `SQLiteAdapter({ jsi: false })` in `src/db/index.ts`.
- Store money as integer cents. Format with `formatMoneyCents` and the contractor currency from `src/money/currency.ts`. Israel is ILS and meters. The United States is USD and feet.
- Run voice lines through `repairDraftLineItems` and `lineItemsForQuotePut` before a quote PUT. `line-0` and an empty catalog id must not be sent.
- Build a duplicate with `buildDuplicateDraft`. The copy is `draft_local`, with new ids, no sent or approval fields, and no photos. The source quote stays as it is.
- The API base is `EXPO_PUBLIC_API_URL` (`app.config.ts`). The emulator fallback is `http://10.0.2.2:3000`. A physical phone needs a LAN URL in gitignored `apps/mobile/.env`. Do not commit that IP.
- A PR that changes UI, layout, navigation, or on-screen copy needs screenshots from `npm run android:e2e` ([docs/ANDROID-E2E.md](../../docs/ANDROID-E2E.md)).

## Commands

From the repo root:

```bash
npm run typecheck --workspace=apps/mobile
npm run lint --workspace=apps/mobile
npm run test --workspace=apps/mobile
npm run test --workspace=apps/mobile -- src/quotes/repair-draft-ids.test.ts
```

`npm start` inside this package is `expo start` (`npm run mobile` from the root). There is no mobile `build` script. Preview APKs use `npm run eas:android:preview` and are not part of CI.

Verified 2026-10-24: typecheck passed, lint passed with 0 errors and 3 existing warnings, Jest passed (99 suites, 963 tests).

## Examples

```ts
// Good — list key cannot collide when two lines were both "line-0"
return id ? `line-${id}-${index}` : `line-pos-${row.index}-${index}`;

// Bad — FlatList drops one of the two rows
return item.clientId ?? "line-0";
```
