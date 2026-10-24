# Mobile

Expo 52, React Native 0.76.5, expo-router, WatermelonDB. Screens in `app/`. Testable logic in `src/`. Shared rules: [AGENTS.md](../../AGENTS.md).

```bash
npm run typecheck --workspace=apps/mobile
npm run lint --workspace=apps/mobile
npm run test --workspace=apps/mobile
npm run test --workspace=apps/mobile -- path/to/file.test.ts
```

`npm run mobile` starts Expo. There is no mobile `build` script. UI, layout, navigation, or copy changes need `npm run android:e2e` screenshots.

Keep `newArchEnabled: false` and `SQLiteAdapter({ jsi: false })`. Repair `line-0` ids before a quote PUT. A duplicate is a new `draft_local` with no sent fields and no photos.
