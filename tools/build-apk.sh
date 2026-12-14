#!/data/data/com.termux/files/usr/bin/bash
# Builds and signs the PiChat shell APK into build/apk/pichat.apk without Gradle:
# javac -> D8 (pinned r8.jar) -> aapt2 -> zipalign -> apksigner.
# Needs the jars from tools/fetch-java-tools.sh. The signing key is the local
# .keystore (gitignored), created on first build; it never leaves the device.
# The APK carries pi-serve's pin (asset server-pin, from src/identity-cli.mjs,
# which creates ~/.pichat/identity on first use): the app trusts only the
# server holding that key, so a new pi-serve key needs a rebuilt APK.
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
mkdir -p "$out/classes" "$out/dex" "$out/assets"
node src/identity-cli.mjs > "$out/assets/server-pin"

javac -Xlint:all -Werror --release 17 -cp "$android_jar" -d "$out/classes" java/src/pichat/*.java
mapfile -t classes < <(find "$out/classes" -name '*.class')
java -cp "$r8_jar" com.android.tools.r8.D8 --release --min-api 26 \
  --lib "$android_jar" --output "$out/dex" "${classes[@]}"

aapt2 compile --dir java/res -o "$out/res.zip"
aapt2 link -o "$out/unaligned.apk" -I "$android_jar" \
  --manifest java/AndroidManifest.xml -A "$out/assets" "$out/res.zip"
(cd "$out/dex" && zip -q ../unaligned.apk classes.dex)

zipalign -f -p 4 "$out/unaligned.apk" "$out/aligned.apk"

if [[ ! -s $keystore ]]; then
  keytool -genkeypair -keystore "$keystore" -alias pichat -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass android -keypass android -dname "CN=PiChat" >/dev/null
  echo "created signing key $keystore (back it up: a new key forces an uninstall)"
fi
apksigner sign --ks "$keystore" --ks-key-alias pichat --ks-pass pass:android \
  --key-pass pass:android --out "$out/pichat.apk" "$out/aligned.apk"
apksigner verify "$out/pichat.apk"

ls -la "$out/pichat.apk"
