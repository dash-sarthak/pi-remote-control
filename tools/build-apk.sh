#!/data/data/com.termux/files/usr/bin/bash
# Builds and signs the PiTalk shell APK into build/apk/pitalk.apk without Gradle:
# javac -> D8 (pinned r8.jar) -> aapt2 -> zipalign -> apksigner.
# Needs the jars from tools/fetch-java-tools.sh. The signing key is the local
# .keystore (gitignored), created on first build; it never leaves the device.
set -euo pipefail
cd "$(dirname "$0")/.."

android_jar=tools/java/android-34.jar
r8_jar=tools/java/r8-9.5.34.jar
keystore=.keystore
out=build/apk

for jar in "$android_jar" "$r8_jar"; do
  [[ -s $jar ]] || { echo "missing $jar; run: bash tools/fetch-java-tools.sh" >&2; exit 1; }
done

rm -rf "$out"
mkdir -p "$out/classes" "$out/dex"

javac -Xlint:all -Werror --release 17 -cp "$android_jar" -d "$out/classes" java/src/pitalk/*.java
mapfile -t classes < <(find "$out/classes" -name '*.class')
java -cp "$r8_jar" com.android.tools.r8.D8 --release --min-api 26 \
  --lib "$android_jar" --output "$out/dex" "${classes[@]}"

aapt2 compile --dir java/res -o "$out/res.zip"
aapt2 link -o "$out/unaligned.apk" -I "$android_jar" \
  --manifest java/AndroidManifest.xml "$out/res.zip"
(cd "$out/dex" && zip -q ../unaligned.apk classes.dex)

zipalign -f -p 4 "$out/unaligned.apk" "$out/aligned.apk"

if [[ ! -s $keystore ]]; then
  keytool -genkeypair -keystore "$keystore" -alias pitalk -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass android -keypass android -dname "CN=PiTalk" >/dev/null
  echo "created signing key $keystore (back it up: a new key forces an uninstall)"
fi
apksigner sign --ks "$keystore" --ks-key-alias pitalk --ks-pass pass:android \
  --key-pass pass:android --out "$out/pitalk.apk" "$out/aligned.apk"
apksigner verify "$out/pitalk.apk"

ls -la "$out/pitalk.apk"
