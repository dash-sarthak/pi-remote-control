#!/usr/bin/env bash
# The chat slice's end-to-end proof, all local: pair as verify-pairing does,
# then route into this repository's newest pi session (`am start --es open`) and
# assert the transcript drew from the bridge — stored messages, no model call.
#
# Usage: pnpm --filter android verify-chat
# Prereqs: pinned tools fetched, APK built, this repository has at least one pi
# session (it does — this one), and the phone answers adb.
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
adb shell pm clear dev.pirc.shell >/dev/null

root=$(mktemp -d /tmp/pirc-chat-e2e-XXXXXX)
cat >"$root/bridge.json" <<EOF
{
  "projects": ["$repo_dir"],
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
adb reverse tcp:$port tcp:$port

link=$(pnpm --silent --dir "$repo_dir" --filter @pirc/bridge pair --config "$root/bridge.json" --url "ws://127.0.0.1:$port" 2>/dev/null | grep -o 'pirc://pair[^ ]*' | head -1)
[[ -n $link ]] || {
  echo "pair printed no link" >&2
  exit 1
}

adb logcat -c
adb shell am force-stop dev.pirc.shell || true
adb shell "am start -a android.intent.action.VIEW -d '$link'"
for _i in $(seq 1 40); do
  log=$(adb logcat -d -s pirc 2>/dev/null || true)
  grep -q 'projects 1' <<<"$log" && break
  sleep 0.5
done

# Route into this repository's newest session and let the chat draw it.
adb shell "am start -n dev.pirc.shell/.MainActivity --es open '$repo_dir'"
for _i in $(seq 1 40); do
  log=$(adb logcat -d -s pirc 2>/dev/null || true)
  if grep -q 'paired ok' <<<"$log" && grep -q 'projects 1' <<<"$log" && grep -qE 'transcript [1-9]' <<<"$log"; then
    echo "PASS: the chat opened a real session and drew its transcript"
    grep -E 'page:' <<<"$log" | tail -6
    exit 0
  fi
  sleep 0.5
done

echo "FAIL: the chat markers did not arrive within 20s; the shell's log:" >&2
adb logcat -d -s pirc 2>/dev/null | tail -20 >&2
exit 1
