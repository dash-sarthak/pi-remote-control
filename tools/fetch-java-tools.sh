#!/data/data/com.termux/files/usr/bin/bash
# Fetches pinned pure-JVM tool jars into tools/java/ (safe on aarch64 Termux).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tools/java

fetch() {
  # fetch <url> <dest>
  local url=$1 dest=$2
  if [[ -s $dest ]]; then
    echo "have $(basename "$dest")"
    return
  fi
  echo "fetching $(basename "$dest")"
  curl -fL --retry 3 -o "$dest.tmp" "$url"
  mv "$dest.tmp" "$dest"
}

fetch \
  https://repo1.maven.org/maven2/org/junit/platform/junit-platform-console-standalone/1.11.4/junit-platform-console-standalone-1.11.4.jar \
  tools/java/junit-platform-console-standalone-1.11.4.jar
fetch \
  https://github.com/google/google-java-format/releases/download/v1.23.0/google-java-format-1.23.0-all-deps.jar \
  tools/java/google-java-format-1.23.0-all-deps.jar
