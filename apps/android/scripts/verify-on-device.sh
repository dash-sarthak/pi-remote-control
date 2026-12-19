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
state=$(adb get-state 2>&1) || {
  echo "no phone attached (adb get-state: $state)" >&2
  exit 1
}
echo "phone: $state"

adb install -r "$apk"
adb logcat -c
adb shell am force-stop "$pkg" || true
adb shell am start -n "$pkg/.MainActivity"
if adb shell dumpsys window 2>/dev/null | grep -q 'mDreamingLockscreen=true'; then
  echo "note: the phone is locked; unlock it for the screenshot, the boot assert works anyway" >&2
fi

for _i in $(seq 1 40); do
  log=$(adb logcat -d -s pirc 2>/dev/null || true)
  if grep -q 'ready glue-1' <<<"$log" &&
    grep -q 'secret roundtrip ok' <<<"$log" &&
    grep -q 'haptic ok' <<<"$log" &&
    grep -q 'insets top=' <<<"$log"; then
    echo "PASS: the shell booted and its glue answered on the phone"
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
