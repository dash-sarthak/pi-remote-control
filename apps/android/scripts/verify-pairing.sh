#!/usr/bin/env bash
# The pairing slice's end-to-end proof, all local: a real bridge on this laptop,
# a real pairing redeemed by the shell on the phone, and the session lists drawn
# from the bridge's answers. The phone reaches the laptop's loopback bridge over
# adb reverse, so no tailnet is needed; the pairing link arrives in the app as a
# pirc:// deep link, exactly what the QR code encodes.
#
# Usage: pnpm --filter android verify-pairing
# Prereqs: the pinned tools and APK are built (apk), and the phone answers adb.
set -euo pipefail
app_dir=$(cd "$(dirname "$0")/.." && pwd)
repo_dir=$(cd "$app_dir/../.." && pwd)

port=8787
serial=$(adb devices | awk '$2 == "device" {print $1; exit}')
[[ -n $serial ]] || {
  echo "no phone attached (adb devices lists none in device state)" >&2
  exit 1
}
export ANDROID_SERIAL=$serial
echo "phone: $serial"

apk=$app_dir/build/apk/shell.apk
[[ -s $apk ]] || {
  echo "missing $apk; run: pnpm --filter android apk" >&2
  exit 1
}
adb install -r "$apk"
# Hermetic: the last run's stored pairing (secret + bridge address) must not
# short-circuit this run's pairing — clear the app's data entirely.
adb shell pm clear dev.pirc.shell >/dev/null

root=$(mktemp -d /tmp/pirc-pair-e2e-XXXXXX)
project="$root/project"
mkdir "$project"
cat >"$root/bridge.json" <<EOF
{
  "projects": ["$project"],
  "host": "127.0.0.1",
  "port": $port,
  "stateDir": "$root/state"
}
EOF

cleanup() {
  [[ -n ${bridge_pid:-} ]] && kill "$bridge_pid" 2>/dev/null || true
  adb reverse --remove tcp:$port 2>/dev/null || true
  rm -rf "$root"
}
trap cleanup EXIT

# The bridge on this laptop's loopback; the phone's 127.0.0.1:$port routes here.
pnpm --silent --dir "$repo_dir" --filter @pirc/bridge serve --config "$root/bridge.json" >"$root/bridge.log" 2>&1 &
bridge_pid=$!
for _i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/auth" 2>/dev/null || true)
  [[ $code == 401 ]] && break
  sleep 0.5
done
[[ ${code:-} == 401 ]] || {
  echo "the bridge did not come up; its log:" >&2
  tail -10 "$root/bridge.log" >&2
  exit 1
}
echo "bridge up (loopback :$port), reverse into the phone"
adb reverse tcp:$port tcp:$port

# A fresh pairing every run: the shell stores one secret per bridge origin.
link=$(pnpm --silent --dir "$repo_dir" --filter @pirc/bridge pair --config "$root/bridge.json" --url "ws://127.0.0.1:$port" 2>/dev/null | grep -o 'pirc://pair[^ ]*' | head -1)
[[ -n $link ]] || {
  echo "pair printed no link" >&2
  exit 1
}

adb logcat -c
adb shell am force-stop dev.pirc.shell || true
adb shell "am start -a android.intent.action.VIEW -d '$link'" dev.pirc.shell

for _i in $(seq 1 40); do
  log=$(adb logcat -d -s pirc 2>/dev/null || true)
  if grep -q 'paired ok' <<<"$log" && grep -qE 'recents [0-9]+' <<<"$log"; then
    echo "PASS: paired over the wire, and the projects came from the bridge"
    grep -E 'page:' <<<"$log"
    exit 0
  fi
  sleep 0.5
done

echo "FAIL: the pairing markers did not arrive within 20s; the shell's log:" >&2
adb logcat -d -s pirc 2>/dev/null | tail -20 >&2
exit 1
