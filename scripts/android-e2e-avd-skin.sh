#!/usr/bin/env bash
# Pin an AVD to 360x740 dp (720x1480 at 320 dpi), the logical size of a
# Galaxy S8+ (1080x2220 at 480 dpi). Sourced by scripts/android-e2e, and
# executed by the galaxy-s8-plus matrix entry before the emulator boots.
#
# The runner's pre-emulator-launch hook runs after the system image is
# installed and before avdmanager, so this file creates that AVD itself.
# The workflow sets force-avd-creation: false for that entry so the runner
# keeps this config. Pixel 6 leaves ANDROID_E2E_LCD_* unset and is unchanged.

apply_android_e2e_lcd() {
  local ini="$1"
  if [[ -z "${ANDROID_E2E_LCD_WIDTH:-}" || -z "${ANDROID_E2E_LCD_HEIGHT:-}" || -z "${ANDROID_E2E_LCD_DENSITY:-}" ]]; then
    return 0
  fi
  if [[ ! -f "$ini" ]]; then
    echo "AVD config not found: $ini" >&2
    return 1
  fi
  # One value each. The pixel_6 skin stays; hw.lcd.* is what the emulator reads
  # for this override (same rewrite the local runner already used).
  sed -E -i '/^hw\.lcd\.(width|height|density)[[:space:]]*=/d' "$ini"
  printf 'hw.lcd.width=%s\nhw.lcd.height=%s\nhw.lcd.density=%s\n' \
    "$ANDROID_E2E_LCD_WIDTH" "$ANDROID_E2E_LCD_HEIGHT" "$ANDROID_E2E_LCD_DENSITY" >> "$ini"
  echo "AVD LCD ${ANDROID_E2E_LCD_WIDTH}x${ANDROID_E2E_LCD_HEIGHT} @ ${ANDROID_E2E_LCD_DENSITY} dpi ($(android_e2e_lcd_dp) dp)"
}

android_e2e_lcd_dp() {
  local scale=$(( ANDROID_E2E_LCD_DENSITY / 160 ))
  if [[ "$scale" -lt 1 ]]; then
    echo "?"
    return 0
  fi
  echo "$(( ANDROID_E2E_LCD_WIDTH / scale ))x$(( ANDROID_E2E_LCD_HEIGHT / scale ))"
}

android_e2e_avd_skin_self_test() {
  local dir ini
  dir="$(mktemp -d)"
  ini="$dir/config.ini"
  cat >"$ini" <<'EOF'
hw.lcd.width = 1080
hw.lcd.height = 2400
hw.lcd.density = 420
skin.name=pixel_6
skin.path=/skins/pixel_6
skin.dynamic=no
showDeviceFrame=yes
hw.ramSize=2048
EOF
  export ANDROID_E2E_LCD_WIDTH=720
  export ANDROID_E2E_LCD_HEIGHT=1480
  export ANDROID_E2E_LCD_DENSITY=320
  apply_android_e2e_lcd "$ini"
  grep -q '^hw.lcd.width=720$' "$ini"
  grep -q '^hw.lcd.height=1480$' "$ini"
  grep -q '^hw.lcd.density=320$' "$ini"
  grep -q '^skin.name=pixel_6$' "$ini"
  grep -q '^skin.path=/skins/pixel_6$' "$ini"
  grep -q '^hw.ramSize=2048$' "$ini"
  [[ "$(grep -c '^hw.lcd.width=' "$ini")" == "1" ]]
  [[ "$(android_e2e_lcd_dp)" == "360x740" ]]
  # Empty overrides must leave the small-phone lines in place.
  ANDROID_E2E_LCD_WIDTH= \
    ANDROID_E2E_LCD_HEIGHT= \
    ANDROID_E2E_LCD_DENSITY= \
    apply_android_e2e_lcd "$ini"
  grep -q '^hw.lcd.width=720$' "$ini"
  rm -rf "$dir"
  echo "android-e2e-avd-skin self-test ok"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  if [[ "${1:-}" == "--self-test" ]]; then
    android_e2e_avd_skin_self_test
    exit 0
  fi
  if [[ -z "${ANDROID_E2E_LCD_WIDTH:-}" || -z "${ANDROID_E2E_LCD_HEIGHT:-}" || -z "${ANDROID_E2E_LCD_DENSITY:-}" ]]; then
    echo "No ANDROID_E2E_LCD_* override; the runner creates the profile AVD."
    exit 0
  fi
  avd_name="${ANDROID_E2E_AVD:-test}"
  avd_home="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
  avdmanager="${ANDROID_HOME:-}/cmdline-tools/latest/bin/avdmanager"
  if [[ ! -x "$avdmanager" ]]; then
    avdmanager="$(command -v avdmanager)"
  fi
  echo "Creating AVD ${avd_name} for ${ANDROID_E2E_LCD_WIDTH}x${ANDROID_E2E_LCD_HEIGHT} @ ${ANDROID_E2E_LCD_DENSITY} dpi"
  # avdmanager may not read stdin. pipefail would turn the unused "no" into a failure.
  set +o pipefail
  echo no | "$avdmanager" create avd --force \
    --name "$avd_name" \
    --package "system-images;android-34;google_apis;x86_64" \
    --abi "google_apis/x86_64" \
    --device "pixel_6"
  create_status=$?
  set -o pipefail
  if [[ "$create_status" -ne 0 ]]; then
    exit "$create_status"
  fi
  ini="${avd_home}/${avd_name}.avd/config.ini"
  apply_android_e2e_lcd "$ini"
  grep -E '^hw\.lcd\.' "$ini"
fi
