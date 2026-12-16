#!/usr/bin/env bash
# While a memo is recording: Home, lock, notification shade, and an incoming call.
# The uploaded m4a duration and the draft line are the proof the memo was kept.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ARTIFACTS="${ANDROID_E2E_ARTIFACTS:-$ROOT/artifacts/android-e2e}"
LOG="$ARTIFACTS/background-memo.log"
SHOTS="$ARTIFACTS/background"
mkdir -p "$SHOTS"
export PATH="${ANDROID_HOME:-$HOME/android-sdk}/platform-tools:${HOME}/.maestro/bin:${PATH}"

exec > >(tee "$LOG") 2>&1

screencap() {
  local id=""
  if [[ -n "${DISPLAY:-}" ]] && command -v xwininfo >/dev/null 2>&1 && command -v import >/dev/null 2>&1; then
    id="$(xwininfo -root -tree 2>/dev/null | awk '/Android Emulator/ { print $1; exit }')"
  fi
  if [[ -n "$id" ]]; then
    import -window "$id" "$SHOTS/$1.png" && return
  fi
  adb exec-out screencap -p >"$SHOTS/$1.png" || echo "screencap $1 failed"
}

dump_duration() {
  adb shell uiautomator dump /sdcard/vela-uidump.xml >/dev/null
  adb exec-out cat /sdcard/vela-uidump.xml
}

seconds_of() {
  node -e '
    const fs = require("fs");
    const xml = fs.readFileSync(0, "utf8");
    const nodes = xml.split("<node");
    let text = "";
    for (const node of nodes) {
      if (!node.includes("voice-duration")) continue;
      const found = node.match(/text="([^"]*)"/);
      if (found) text = found[1];
    }
    const match = /^(\d\d):(\d\d)$/.exec(text);
    if (!match) {
      console.error("duration text missing: " + text);
      process.exit(2);
    }
    process.stdout.write(String(Number(match[1]) * 60 + Number(match[2])));
  '
}

echo "background memo proof $(date -u +%Y-%m-%dT%H:%M:%SZ)"
adb shell pm grant com.quotesnap.app android.permission.RECORD_AUDIO || true
adb shell pm grant com.quotesnap.app android.permission.POST_NOTIFICATIONS || true

maestro test --test-output-dir "$ARTIFACTS/maestro-background-start" \
  "$ROOT/e2e/android/flows/04-background-start.yaml"

BEFORE="$(dump_duration | seconds_of)"
echo "timerBeforeBackground=$BEFORE"
screencap 01-recording

if ! adb shell dumpsys notification --noredact | grep -F "Recording a quote" >/dev/null; then
  echo "missing ongoing recording notification before Home" >&2
  adb shell dumpsys notification --noredact | tail -n 80 >&2 || true
  exit 1
fi
echo "notification=visible"

adb shell input keyevent KEYCODE_HOME
sleep 5
screencap 02-home
if ! adb shell dumpsys notification --noredact | grep -F "Recording a quote" >/dev/null; then
  echo "notification gone after Home" >&2
  exit 1
fi
echo "notificationAfterHome=visible"

adb shell cmd statusbar expand-notifications || true
sleep 2
screencap 03-shade
adb shell cmd statusbar collapse || adb shell input keyevent KEYCODE_BACK || true
sleep 1

adb shell input keyevent KEYCODE_SLEEP || true
sleep 5
echo "locked"
adb shell input keyevent KEYCODE_WAKEUP || true
adb shell wm dismiss-keyguard || true
adb shell input keyevent 82 || true
sleep 1
screencap 04-awake

echo "incoming call"
adb emu gsm call 5551212 || echo "gsm call unavailable"
sleep 4
screencap 05-call
adb emu gsm cancel 5551212 || echo "gsm cancel unavailable"
sleep 2

adb shell am start -n com.quotesnap.app/.MainActivity >/dev/null
sleep 2
AFTER="$(dump_duration | seconds_of || true)"
echo "timerAfterResume=${AFTER:-missing}"
screencap 06-resumed

TIMER_OK=0
if [[ -n "${AFTER:-}" && "$AFTER" =~ ^[0-9]+$ ]]; then
  GREW=$((AFTER - BEFORE))
  echo "timerGrew=$GREW"
  if (( GREW >= 8 )); then
    TIMER_OK=1
  else
    echo "timer did not keep the background time (grew ${GREW}s)" >&2
  fi
else
  echo "timer after resume was not readable" >&2
fi

set +e
maestro test --test-output-dir "$ARTIFACTS/maestro-background-finish" \
  "$ROOT/e2e/android/flows/05-background-finish.yaml"
FINISH=$?
set -e
find "$ARTIFACTS/maestro-background-start" "$ARTIFACTS/maestro-background-finish" -name '*.png' -exec cp -f {} "$SHOTS/" \; 2>/dev/null || true
if [[ "$FINISH" != 0 ]]; then
  echo "finish flow failed ($FINISH). screenshots are in $SHOTS" >&2
  exit "$FINISH"
fi

AUDIO_LINE="$(grep -F "audioSeconds=" "$ARTIFACTS/mock-api.log" | tail -n 1 || true)"
echo "upload=$AUDIO_LINE"
AUDIO_SECONDS="$(printf '%s' "$AUDIO_LINE" | sed -n 's/.*audioSeconds=\([0-9.]*\).*/\1/p')"
echo "audioSeconds=${AUDIO_SECONDS:-missing}"
if [[ -z "$AUDIO_SECONDS" ]]; then
  echo "uploaded memo has no mpeg4 duration" >&2
  exit 1
fi
node -e '
  const seconds = Number(process.argv[1]);
  if (!Number.isFinite(seconds) || seconds < 8) {
    console.error("uploaded memo is shorter than the background wait: " + seconds);
    process.exit(1);
  }
  console.log("uploadedMemoSeconds=" + seconds);
' "$AUDIO_SECONDS"

if [[ "$TIMER_OK" != 1 ]]; then
  echo "background memo proof failed: timer did not advance across background" >&2
  exit 1
fi

if [[ -d /opt/cursor/artifacts ]]; then
  mkdir -p /opt/cursor/artifacts/background-memo
  cp -f "$SHOTS"/*.png /opt/cursor/artifacts/background-memo/ || true
  cp -f "$LOG" /opt/cursor/artifacts/background-memo/background-memo.log || true
fi
echo "background memo proof ok"
