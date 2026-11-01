# Ship an iPhone build to TestFlight

Install Vela on an iPhone with EAS Build and TestFlight. The `production` profile builds a store binary. Expo Go cannot load this app. WatermelonDB needs that native build.

You need an Expo account and a paid Apple Developer account. CI does not log in to Expo and does not submit.

Android APK steps are in [EAS Android preview builds](EAS-ANDROID.md). Railway boot is in [DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md).

There is no `app.json`. Config is `apps/mobile/app.config.ts`.

## Create the accounts and build

1. Create an Expo account. From `apps/mobile`, run `npx eas-cli login`. Then run `npx eas-cli init`. `eas init` writes the real project id over the placeholder in `apps/mobile/app.config.ts`. The UUID is not a secret. Commit it. Do not invent one. A build against `00000000-0000-4000-8000-000000000000` fails on purpose.
2. Enroll in the Apple Developer Program. The program is paid, $99 a year. EAS creates the iOS distribution certificate and the provisioning profile on the first build. Do not commit `credentials.json`, certificates, or profiles.
3. Point the production build at the Railway HTTPS API. From `apps/mobile`, set `EXPO_PUBLIC_API_URL` on the EAS production environment. Store it as plaintext. The value is a public URL. Do not commit the URL. The command below uses an example host. Replace `https://your-service.up.railway.app` with your Railway HTTPS origin. Leave off the trailing slash.

   ```bash
   npx eas-cli env:set --name EXPO_PUBLIC_API_URL --value https://your-service.up.railway.app --environment production --visibility plaintext --non-interactive
   ```

   `apps/mobile/app.config.ts` throws during an EAS build if the value is missing or does not start with `https://`.
4. From `apps/mobile`, run `npx eas-cli build -p ios --profile production`. This is a store build, not Expo Go. WatermelonDB needs that native build.
5. From `apps/mobile`, run `npx eas-cli submit -p ios`. That command uses the production submit profile. Then add testers in App Store Connect TestFlight.

## Leave these values alone

Keep `newArchEnabled` false in `apps/mobile/app.config.ts`. Keep WatermelonDB `jsi` false in `apps/mobile/src/db/index.ts`. Do not flip either flag for this ship.

The bundle id stays `com.quotesnap.app`. That id already exists for Android and for iOS. Do not switch it to `com.velaquote.app`.

`cli.appVersionSource` in `apps/mobile/eas.json` is `remote`. `production.autoIncrement` bumps the iOS build number on EAS. The local `ios.buildNumber` of `1` is only the starting value `expo config` shows. The `preview` profile does not set `autoIncrement`.

## What can break on iPhone

This repo has not compiled an iOS binary.

**Text quote.** The text-quote button runs on iOS and on Android. `apps/mobile/src/quotes/text-customer-quote.ts` builds an `sms:` URL and opens it with `Linking.openURL`. Android uses `sms:<phone>?body=<text>`. iOS uses `sms:<phone>&body=<text>` because Messages wants an ampersand. `canOpenURL('sms:')` on iOS depends on `LSApplicationQueriesSchemes` including `sms`. The config already sets that list to `sms`. `apps/mobile/with-sms-queries.js` adds an Android package-visibility query only. It does not run on iOS. The iOS Simulator often has no Messages app. `canOpenURL('sms:')` then returns false, the button shows Cannot text, and the quote is not marked sent. Check Text quote on an iPhone that has Messages.

**Share.** If the iOS share sheet reports success, an eligible draft is marked sent without the confirm prompt Android always shows. A cancel still asks. Text quote always asks on both platforms. This path was not changed.

**Cleartext HTTP.** iOS blocks `http://` URLs. The Android emulator address `http://10.0.2.2:3000` does not reach an API from an iPhone. An EAS build throws unless `EXPO_PUBLIC_API_URL` starts with `https://`.

**WatermelonDB plugin.** `@morrowdigital/watermelondb-expo-plugin` 2.3.3 adds a simdjson CocoaPod in the Podfile when `sdkVersion` is 50 or higher. Expo SDK 52 takes that branch. The plugin skips Android JSI when `disableJsi` is true. `@nozbe/simdjson` is already in the lockfile through `@nozbe/watermelondb`. The JS adapter in `apps/mobile/src/db/index.ts` stays `jsi: false`. Do not set the plugin option `excludeSimArch`. That option drops arm64 from the iOS simulator. TestFlight is a device build. The plugin README says it was tested on SDK 49 and on SDK 50. The Podfile edit looks for the text `post_install`. If that hook is missing, the iOS prebuild fails.

**Expo Go.** Expo Go cannot load this app. Use the EAS build.

**iPhone only.** `supportsTablet` is false. The ship target is iPhone.
