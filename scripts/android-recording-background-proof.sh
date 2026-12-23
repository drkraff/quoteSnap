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

SERVICE_LOG="$ARTIFACTS/logcat-service.txt"
SERVICE_LOG_PID=""
: >"$SERVICE_LOG"
adb logcat -c || true
stdbuf -oL adb logcat -v time -s RecordingForeground:I >>"$SERVICE_LOG" 2>&1 &
SERVICE_LOG_PID=$!

stop_service_log() {
  if [[ -n "$SERVICE_LOG_PID" ]]; then
    kill "$SERVICE_LOG_PID" >/dev/null 2>&1 || true
    wait "$SERVICE_LOG_PID" 2>/dev/null || true
    SERVICE_LOG_PID=""
  fi
}
trap stop_service_log EXIT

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
  local attempt xml
  for attempt in 1 2 3 4 5 6; do
    if adb shell uiautomator dump /sdcard/vela-uidump.xml >/dev/null 2>&1; then
      xml="$(adb exec-out cat /sdcard/vela-uidump.xml 2>/dev/null || true)"
      if printf '%s' "$xml" | grep -qE 'text="[0-9]{2}:[0-9]{2}"|voice-duration'; then
        printf '%s' "$xml"
        return 0
      fi
    fi
    sleep 1
  done
  adb exec-out cat /sdcard/vela-uidump.xml 2>/dev/null || true
}

seconds_of() {
  node -e '
    const fs = require("fs");
    const xml = fs.readFileSync(0, "utf8");
    const nodes = xml.split("<node");
    let text = "";
    for (const node of nodes) {
      const found = node.match(/text="([^"]*)"/);
      if (!found) continue;
      if (node.includes("voice-duration") && /^(\d\d):(\d\d)$/.test(found[1])) {
        text = found[1];
        break;
      }
      if (!text && /^(\d\d):(\d\d)$/.test(found[1])) text = found[1];
    }
    const match = /^(\d\d):(\d\d)$/.exec(text);
    if (!match) {
      console.error("duration text missing: " + text);
      process.exit(2);
    }
    process.stdout.write(String(Number(match[1]) * 60 + Number(match[2])));
  '
}

install_clip() {
  local src="$1"
  local name="$2"
  local expect got b64
  expect="$(wc -c < "$src" | tr -d ' ')"
  b64="$(base64 -w0 "$src")"
  adb shell run-as com.quotesnap.app mkdir -p files
  adb shell "run-as com.quotesnap.app sh -c \"printf '%s' '$b64' | base64 -d > files/$name\""
  got="$(adb shell run-as com.quotesnap.app wc -c "files/$name" | tr -d '\r' | awk '{print $1}')"
  if [[ "$got" != "$expect" ]]; then
    echo "proof clip $name was not copied (got ${got:-missing}, expected $expect)" >&2
    exit 1
  fi
  echo "proof clip $name=$got"
}

echo "background memo proof $(date -u +%Y-%m-%dT%H:%M:%SZ)"
sdk="$(adb shell getprop ro.build.version.sdk | tr -d '\r')"
adb shell pm grant com.quotesnap.app android.permission.RECORD_AUDIO || true
if [[ "${sdk:-0}" -ge 33 ]]; then
  adb shell pm grant com.quotesnap.app android.permission.POST_NOTIFICATIONS || true
fi
install_clip "$ROOT/e2e/android/fixtures/segment-before.m4a" vela-segment-before.m4a
install_clip "$ROOT/e2e/android/fixtures/segment-after.m4a" vela-segment-after.m4a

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
if adb emu gsm call 5551212; then
  echo "gsmCall=placed"
else
  echo "gsmCall=unavailable"
fi
sleep 4
screencap 05-call
adb emu gsm cancel 5551212 || echo "gsmCancel=unavailable"
sleep 1
echo "focusSteal=exclusive"
adb shell am broadcast -a com.quotesnap.app.STEAL_RECORDING_FOCUS -p com.quotesnap.app \
  || adb shell am broadcast -a com.quotesnap.app.STEAL_RECORDING_FOCUS
sleep 2

adb shell am start -n com.quotesnap.app/.MainActivity >/dev/null
sleep 2
screencap 06-resumed
AFTER="$(dump_duration | seconds_of || true)"
echo "timerAfterResume=${AFTER:-missing}"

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
maestro test --test-output-dir "$ARTIFACTS/maestro-background-continue" \
  "$ROOT/e2e/android/flows/05-background-continue.yaml"
CONTINUE=$?
set -e
if [[ "$CONTINUE" != 0 ]]; then
  find "$ARTIFACTS/maestro-background-start" "$ARTIFACTS/maestro-background-continue" -name '*.png' -exec cp -f {} "$SHOTS/" \; 2>/dev/null || true
  echo "continue flow failed ($CONTINUE). the interruption did not hold the memo" >&2
  exit "$CONTINUE"
fi
sleep 3
set +e
maestro test --test-output-dir "$ARTIFACTS/maestro-background-finish" \
  "$ROOT/e2e/android/flows/05-background-finish.yaml"
FINISH=$?
set -e
find "$ARTIFACTS/maestro-background-start" "$ARTIFACTS/maestro-background-continue" "$ARTIFACTS/maestro-background-finish" -name '*.png' -exec cp -f {} "$SHOTS/" \; 2>/dev/null || true
stop_service_log
if [[ "$FINISH" != 0 ]]; then
  echo "finish flow failed ($FINISH). screenshots are in $SHOTS" >&2
  exit "$FINISH"
fi

SPEECH_LINE="$(grep -F "speechBefore=" "$ARTIFACTS/mock-api.log" | tail -n 1 || true)"
echo "uploadSpeech=$SPEECH_LINE"
QUOTE="$(cat "$ARTIFACTS/quote.txt" 2>/dev/null || true)"
printf '%s\n' "$QUOTE"
if ! printf '%s' "$QUOTE" | grep -F "Before the call" >/dev/null; then
  echo "draft is missing speech from before the interruption" >&2
  exit 1
fi
if ! printf '%s' "$QUOTE" | grep -F "After the call" >/dev/null; then
  echo "draft is missing speech from after the interruption" >&2
  exit 1
fi
stop_service_log
if ! grep -F "recording foreground service started" "$SERVICE_LOG" >/dev/null; then
  echo "logcat is missing the foreground service start" >&2
  exit 1
fi
if ! grep -F "recording foreground service stopped" "$SERVICE_LOG" >/dev/null; then
  echo "logcat is missing the foreground service stop" >&2
  exit 1
fi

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
