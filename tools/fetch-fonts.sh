#!/usr/bin/env bash
# Fetch the pinned web fonts (variable, latin subset) and their OFL license
# texts into public/vendor/fonts; the OFL requires the license to ship with them.
# The sha256 hashes are the real pin. Standards: AGENTS.md.
set -euo pipefail
cd "$(dirname "$0")/.."

fetch_pinned() {
    local url=$1 out=$2 want=$3
    [ -f "$out" ] && [ "$(sha256sum "$out" | cut -d' ' -f1)" = "$want" ] && {
        echo "ok  $out"
        return
    }
    echo "fetch $url"
    mkdir -p "$(dirname "$out")"
    curl -fsSL --max-time 60 -o "$out" "$url"
    local got
    got=$(sha256sum "$out" | cut -d' ' -f1)
    [ "$got" = "$want" ] || {
        echo "sha256 mismatch for $out: got $got want $want" >&2
        rm -f "$out"
        exit 1
    }
}

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/nunito@5.3.1/files/nunito-latin-wght-normal.woff2" \
    public/vendor/fonts/nunito-variable-latin.woff2 \
    ba344451eab25b217a165363b1982048a5e5830a0daf36577973955a04cac793

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/nunito@5.3.1/LICENSE" \
    public/vendor/fonts/nunito-OFL.txt \
    40991bfa02ac620aae16dc527f3c47765a25e43f270d4c301ee6ab663a8d9015

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/cascadia-code@5.3.1/files/cascadia-code-latin-wght-normal.woff2" \
    public/vendor/fonts/cascadia-code-variable-latin.woff2 \
    a3018c0c6b4ed21b123349cc6c8d4d35d32cb11f91fe5e960aa4886eb27a9209

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/cascadia-code@5.3.1/LICENSE" \
    public/vendor/fonts/cascadia-code-OFL.txt \
    18aabf190848725e2576eefb5c29ba06aac1029d02132252a7f312eac2e50cf3


