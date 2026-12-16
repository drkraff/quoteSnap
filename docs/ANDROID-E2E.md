# Android emulator proof

Headless Android run for the Vela mobile app (`apps/mobile`, Expo 52, React Native 0.76.5). It signs up, logs in, records a voice quote against a stub, checks the Kitchen faucet line total and Kitchen room, syncs, and opens the PDF share sheet. The stub draft also shows catalog, rate card, typed, and blank prices, plus you-said and typed quantities. The faucet stays the last line. Each step saves a screenshot.

Ordinary CI (`.github/workflows/ci.yml`) does not run this. UI-touching pull requests still attach the screenshots.

## Run

From the repo root, after `npm ci`:

```bash
npm run android:e2e
```

That is `bash scripts/android-e2e`. Requirements:

- Node 22
- JDK 17 or 21
- Android SDK with platform 35, build-tools 35, emulator, and a Google APIs x86_64 system image (API 34). If `ANDROID_HOME` is unset and `~/android-sdk` is missing, the script installs them.
- `/dev/kvm`, when the emulator can actually run a guest with it. If the device is missing, or if it opens but the guest never appears in `adb`, the script says so and boots with software emulation (`-accel off`). That path is slow. The Actions workflow below is the fast path and does not run on normal CI.
- Maestro CLI. The script installs it into `~/.maestro` when it is not on `PATH`.

The script:

1. Checks the voice stub with `e2e/android/fixtures/sample-quote.wav` (no paid API).
2. Boots a headless AVD named `vela-e2e` (skipped when an emulator is already connected, or when you pass `--assume-emulator`). It tries hardware acceleration first. If `adb` stays offline, it prints that and retries with `-accel off`. After boot it joins the emulator `AndroidWifi` network so the guest can reach the host at `10.0.2.2`.
3. Builds `apps/mobile` with `expo prebuild` and `assembleDebug` (x86_64 only), then installs it. The script sets `usesCleartextTraffic` on the generated debug manifest so the emulator can call `http://10.0.2.2:3000`. That flag is not committed; `android/` stays gitignored.
4. Starts Metro and the stub API on port 3000. The debug app's default API URL is `http://10.0.2.2:3000`.
5. Runs the Maestro flows and copies PNGs to `artifacts/android-e2e/`.

Useful flags:

```bash
npm run android:e2e -- --build-only        # prebuild and assembleDebug, then stop
npm run android:e2e -- --assume-emulator   # CI already booted the emulator
npm run android:e2e -- --skip-build        # reinstall the existing debug APK
# 720x1480 at 320dpi is 360x740 dp, the same logical size as a Galaxy S8+
# (1080x2220 at 480dpi). The higher pixel grid is unstable under software
# rendering. CI runs this size as the galaxy-s8-plus matrix entry, beside Pixel 6.
ANDROID_E2E_LCD_WIDTH=720 ANDROID_E2E_LCD_HEIGHT=1480 ANDROID_E2E_LCD_DENSITY=320 npm run android:e2e
node e2e/android/mock-api.mjs --self-test  # stub only, no emulator
```

## What the stub does

`e2e/android/mock-api.mjs` speaks the slice of the API this flow calls: register, login, refresh, logout, onboarding profile, catalog list and create (the hourly rate becomes a Labor item), quote read/write, and voice upload/status/draft.

`POST /voice/upload` stores the audio bytes and returns a job. `GET /voice/status/:jobId` is immediately `complete`. `GET /voice/draft/:quoteId` returns one spoken line, **Kitchen faucet**, already at quantity 3 ($85.00 each, **$255.00** total) in the **Kitchen** room. The flow does not type a quantity or a room name. Stopping the recording opens the draft while that result is still in flight. The editor applies the Kitchen room and **$255.00** when the stub lands — no relaunch. Nothing in this path calls OpenAI or Cloudflare R2.

The sample wav is a short tone, not a spoken quote. The emulator recording can be silence. The stub ignores the audio contents either way.

## Maestro flows

| Flow | What it checks |
| --- | --- |
| `e2e/android/flows/01-signup.yaml` | Login screen, register, United States, plumbing hourly rate, skip catalog, quotes list with Type a quote |
| `e2e/android/flows/02-voice-quote.yaml` | Quotes list shows **Type a quote**, then tap **Record a quote** (the take starts on Describe the job; the flow does not tap the mic to start). On the building screen, **Type a quote** stays visible until the stub lands. Reopen that quote from Quotes, and require the last line (**Kitchen faucet**) fully on screen with its total tappable above the slim Send row. Then **Move to: Kitchen**, **Synced**, in-scroll totals with **Send** and **Copy approval link** still on screen, and the share sheet. Log out is in the header menu. |
| `e2e/android/flows/03-login.yaml` | Cold login as the same contractor and the synced quote is back |

Screenshots are named `01-login` through `17-logged-in-quote`, plus `14b-totals` (totals in the scroll, Send and Copy approval link in the bottom row).

## GitHub Actions

[`.github/workflows/android-e2e.yml`](../.github/workflows/android-e2e.yml) runs on **workflow_dispatch** or when a pull request gets the **android-e2e** label. It opens `/dev/kvm` for the runner user and uses `reactivecircus/android-emulator-runner`. Two matrix entries run in parallel, so the small phone does not add a second boot onto the Pixel 6 job:

| Entry | Logical size | What is different |
| --- | --- | --- |
| `pixel-6` | Pixel 6 (about 411×914 dp) | Hardware profile `pixel_6`. Artifact `android-e2e-screenshots-pixel-6`. |
| `galaxy-s8-plus` | **360×740 dp** | Same system image, LCD **720×1480 at 320 dpi** (a Galaxy S8+ is 1080×2220 at 480 dpi). The voice flow scrolls the draft totals fully into view and requires **Send** (`draft-send`) and **Copy approval link** on screen with them. Artifact `android-e2e-screenshots-galaxy-s8-plus`. |

The action's default AVD is 320×640, which is why the profile is set explicitly. A truncated emulator zip is retried once. A Maestro failure is not retried. `bash scripts/android-e2e-avd-skin.sh --self-test` checks the LCD config rewrite without an emulator.

Do not add this job to `ci.yml` and do not mark it required. A red emulator run must not block unrelated pull requests.

## Voice sample

`npm run android:e2e -- --voice-sample` is the one check for a voice-accuracy change. It signs up, records a quote, and stops. The drafted line is **Labor** at **$100.00**.

The CI emulator has no virtual audio cable, and the emulator action does not publish the gRPC `injectAudio` port, so the guest microphone cannot play a file. Signup clears app data, so the script copies `e2e/android/fixtures/sample-quote.wav` into the app files directory after that flow and sets `EXPO_PUBLIC_E2E_VOICE_SAMPLE=1` before Metro starts. Stopping the recording uploads that file only when that flag is `1`. A release build leaves the flag unset and uploads the microphone take even if that filename is on the phone. The file is the 440 Hz tone already in the repo. [verify-vela](../.cursor/skills/verify-vela/SKILL.md) already pairs it with `apps/backend/src/voice/fixtures/labour-100` (`labour 100`). The mock requires those bytes, then runs that transcript through the pricing pipeline for the United States profile (hourly rate $75). The spoken $100 wins.

The quote text is `artifacts/android-e2e/quote.txt`. The draft screenshot is `voice-sample-quote.png` in the same directory.

[`.github/workflows/android-voice-sample.yml`](../.github/workflows/android-voice-sample.yml) runs this mode on `workflow_dispatch` and on pull requests that change the voice pipeline or this check. It uses the same Pixel, API 34 emulator as the UI workflow. It is not part of `ci.yml` and it is not a required check. The default `npm run android:e2e` command still expects Kitchen faucet at $255.00.
