#!/data/data/com.termux/files/usr/bin/bash
# Fetches pinned pure-JVM tool jars into tools/java/ (safe on aarch64 Termux).
# Versions are pinned by URL and sha256; the hashes are the real pin.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tools/java

fetch() {
  # fetch <url> <dest> <sha256>
  local url=$1 dest=$2 want=$3 have
  if [[ -s $dest ]]; then
    have=$(sha256sum "$dest" | cut -d' ' -f1)
    [[ $have == "$want" ]] || { echo "sha256 mismatch for $(basename "$dest")" >&2; exit 1; }
    echo "verified $(basename "$dest")"
    return
  fi
  echo "fetching $(basename "$dest")"
  curl -fL --retry 3 -o "$dest.tmp" "$url"
  have=$(sha256sum "$dest.tmp" | cut -d' ' -f1)
  [[ $have == "$want" ]] || { echo "sha256 mismatch for $(basename "$dest")" >&2; rm -f "$dest.tmp"; exit 1; }
  mv "$dest.tmp" "$dest"
}

fetch \
  https://repo1.maven.org/maven2/org/junit/platform/junit-platform-console-standalone/1.11.4/junit-platform-console-standalone-1.11.4.jar \
  tools/java/junit-platform-console-standalone-1.11.4.jar \
  b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc
fetch \
  https://github.com/google/google-java-format/releases/download/v1.23.0/google-java-format-1.23.0-all-deps.jar \
  tools/java/google-java-format-1.23.0-all-deps.jar \
  7c6375ac24b4825be6bbe61900e8b58b1a3e8944a1367a8363210f9ed2d08570
