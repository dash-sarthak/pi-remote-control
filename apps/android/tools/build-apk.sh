#!/usr/bin/env bash
# Builds and signs the shell APK into build/apk/shell.apk without Gradle:
# javac -> D8 (pinned r8 jar) -> aapt2 -> zipalign -> apksigner.
# Needs the tools from tools/fetch-tools.sh (pnpm --filter android setup).
# The signing key is the local .keystore (gitignored), created on first build;
# keep it backed up: a new key means uninstalling the app first.
set -euo pipefail
cd "$(dirname "$0")/.."

missing() {
  echo "missing $1; run: pnpm --filter android fetch-tools" >&2
  exit 1
}

jdk_bin=tools/jdk/bin
[[ -x $jdk_bin/javac ]] || missing "the pinned JDK"
android_jar=tools/java/android-34.jar
r8_jar=tools/java/r8-9.5.34.jar
[[ -s $android_jar ]] || missing "$android_jar"
[[ -s $r8_jar ]] || missing "$r8_jar"
bt=$(find tools/build-tools -maxdepth 2 -name aapt2 | head -1)
[[ -n $bt ]] || missing "build-tools"
bt=$(dirname "$bt")
[[ -x $bt/zipalign && -e $bt/apksigner ]] || missing "zipalign/apksigner"

export PATH="$PWD/$jdk_bin:$PATH"

bash tools/build-client.sh
keystore=.keystore
out=build/apk

rm -rf "$out"
mkdir -p "$out/classes" "$out/dex"
mapfile -t sources < <(find java/src -name '*.java')
javac -Xlint:all -Werror --release 17 -cp "$android_jar" -d "$out/classes" "${sources[@]}"
mapfile -t classes < <(find "$out/classes" -name '*.class')
java -cp "$r8_jar" com.android.tools.r8.D8 --release --min-api 26 \
  --lib "$android_jar" --output "$out/dex" "${classes[@]}"

"$bt/aapt2" compile --dir java/res -o "$out/res.zip"
"$bt/aapt2" link -o "$out/unaligned.apk" -I "$android_jar" \
  --manifest AndroidManifest.xml -A assets "$out/res.zip"
(cd "$out/dex" && zip -q ../unaligned.apk classes.dex)

"$bt/zipalign" -f -p 4 "$out/unaligned.apk" "$out/aligned.apk"

if [[ ! -s $keystore ]]; then
  "$jdk_bin/keytool" -genkeypair -keystore "$keystore" -alias pirc -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass android -keypass android -dname "CN=PiRC" >/dev/null
  echo "created signing key $keystore (back it up: a new key forces an uninstall)"
fi
"$bt/apksigner" sign --ks "$keystore" --ks-key-alias pirc --ks-pass pass:android \
  --key-pass pass:android --out "$out/shell.apk" "$out/aligned.apk"
"$bt/apksigner" verify "$out/shell.apk"

ls -la "$out/shell.apk"
