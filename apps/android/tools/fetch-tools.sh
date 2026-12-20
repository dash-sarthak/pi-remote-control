#!/usr/bin/env bash
# Fetches the pinned build tools into tools/: a JDK (javac, keytool), Android
# build-tools (aapt2, zipalign, apksigner), android.jar, D8 (from the pinned r8
# jar) and the JUnit console runner. Versions are pinned by URL and sha256; the
# hashes are the real pin. The android.jar, r8 and JUnit pins match PiChat's
# proven set; the JDK and build-tools pins were computed from the vendor's
# published hashes at adoption.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tools/dl tools/java

fetch() {
  # fetch <url> <dest> <sha256>
  local url=$1 dest=$2 want=$3 have
  if [[ -s $dest ]]; then
    have=$(sha256sum "$dest" | cut -d' ' -f1)
    [[ $have == "$want" ]] || {
      echo "sha256 mismatch for $(basename "$dest")" >&2
      exit 1
    }
    echo "verified $(basename "$dest")"
    return
  fi
  echo "fetching $(basename "$dest")"
  curl -fL --retry 3 -o "$dest.tmp" "$url"
  have=$(sha256sum "$dest.tmp" | cut -d' ' -f1)
  [[ $have == "$want" ]] || {
    echo "sha256 mismatch for $(basename "$dest")" >&2
    rm -f "$dest.tmp"
    exit 1
  }
  mv "$dest.tmp" "$dest"
}

fetch_from_zip() {
  # fetch_from_zip <url> <member> <dest> <archive-sha256> <member-sha256>
  local url=$1 member=$2 dest=$3 want_zip=$4 want=$5 have tmp
  if [[ -s $dest ]]; then
    have=$(sha256sum "$dest" | cut -d' ' -f1)
    [[ $have == "$want" ]] || {
      echo "sha256 mismatch for $(basename "$dest")" >&2
      exit 1
    }
    echo "verified $(basename "$dest")"
    return
  fi
  echo "fetching $(basename "$dest") from $(basename "$url")"
  tmp=$(mktemp)
  trap 'rm -f "$tmp" "$dest.tmp"' RETURN
  curl -fL --retry 3 -o "$tmp" "$url"
  have=$(sha256sum "$tmp" | cut -d' ' -f1)
  [[ $have == "$want_zip" ]] || {
    echo "sha256 mismatch for $(basename "$url")" >&2
    exit 1
  }
  unzip -p "$tmp" "$member" >"$dest.tmp"
  have=$(sha256sum "$dest.tmp" | cut -d' ' -f1)
  [[ $have == "$want" ]] || {
    echo "sha256 mismatch for $(basename "$dest")" >&2
    exit 1
  }
  mv "$dest.tmp" "$dest"
}

fetch \
  https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz \
  tools/dl/temurin-21.0.13.1+2.tar.gz \
  bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e
fetch \
  https://dl.google.com/android/repository/build-tools_r34-linux.zip \
  tools/dl/build-tools_r34-linux.zip \
  e858c4b60069d0431051b225d384413b1643e1289b00a4825aed347f25bd510f
fetch \
  https://dl.google.com/android/maven2/com/android/tools/r8/9.5.34/r8-9.5.34.jar \
  tools/java/r8-9.5.34.jar \
  4707833a0187bc2715a0f7da0193954a27e411bfdf2f4ebdd320d35fdb630a35
fetch_from_zip \
  https://dl.google.com/android/repository/platform-34-ext7_r02.zip \
  android-34/android.jar \
  tools/java/android-34.jar \
  5323311cc3e4ad614f0b8053c72b651726f3422448cedd39e48f00737cda8ad0 \
  6cea1df3efb77103ac3e2beb9bf4718964b0e0869ab16d39d29d5cbae1c147ad
fetch \
  https://repo1.maven.org/maven2/org/junit/platform/junit-platform-console-standalone/1.11.4/junit-platform-console-standalone-1.11.4.jar \
  tools/java/junit-platform-console-standalone-1.11.4.jar \
  b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc

# Extract the JDK and build-tools into place; rm first so a re-extract never
# stacks an old version beside a new one.
rm -rf tools/jdk tools/build-tools
mkdir -p tools/jdk tools/build-tools
tar -xzf tools/dl/temurin-21.0.13.1+2.tar.gz -C tools/jdk --strip-components=1
unzip -q tools/dl/build-tools_r34-linux.zip -d tools/build-tools

tools/jdk/bin/javac -version
tools/build-tools/android-14/aapt2 version 2>&1 | head -1
