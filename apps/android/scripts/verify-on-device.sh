#!/usr/bin/env bash
# Installs the shell APK on the attached phone, launches it, and asserts the UI
# booted: the page calls the shell bridge, which logs the ready marker to
# logcat. Saves a screenshot into build/shots/ for a visual check.
# Usage: pnpm --filter android verify-on-device   (phone over USB or adb-over-Tailscale)
set -euo pipefail
cd "$(dirname "$0")/.."

apk=build/apk/shell.apk
pkg=dev.pirc.shell
[[ -s $apk ]] || {
  echo "missing $apk; run: pnpm --filter android apk" >&2
  exit 1
}
# One phone may be reachable over several transports (USB plus wireless); target
# the first one in device state for every adb call in this script.
serial=$(adb devices | awk '$2 == "device" {print $1; exit}')
[[ -n $serial ]] || {
  echo "no phone attached (adb devices lists none in device state)" >&2
  exit 1
}
export ANDROID_SERIAL=$serial
echo "phone: $serial"

adb install -r "$apk"
adb logcat -c
adb shell am force-stop "$pkg" || true
adb shell am start -n "$pkg/.MainActivity"
if adb shell dumpsys window 2>/dev/null | grep -q 'mDreamingLockscreen=true'; then
  echo "note: the phone is locked; unlock it for the screenshot, the boot assert works anyway" >&2
fi

for _i in $(seq 1 40); do
  log=$(adb logcat -d -s pirc 2>/dev/null || true)
  if grep -q 'ready client-1' <<<"$log" &&
    grep -q 'modules ok' <<<"$log" &&
    grep -q 'secret roundtrip ok' <<<"$log" &&
    grep -q 'ws url ok' <<<"$log" &&
    grep -q 'socket refused as expected' <<<"$log" &&
    grep -q 'haptic ok' <<<"$log" &&
    grep -q 'insets top=' <<<"$log"; then
    echo "PASS: the shell booted and its client stack answered on the phone"
    # Let the first frame reach the display before capturing; a screencap at the
    # ready marker races the WebView's first paint and can come back all black.
    sleep 1.5
    mkdir -p build/shots
    adb exec-out screencap -p >build/shots/spike.png
    grep -E 'ready|page:' <<<"$log"
    ls -la build/shots/spike.png
    exit 0
  fi
  sleep 0.5
done

echo "FAIL: the glue markers did not all arrive within 20s; the shell's log:" >&2
adb logcat -d -s pirc 2>/dev/null | tail -20 >&2
exit 1
