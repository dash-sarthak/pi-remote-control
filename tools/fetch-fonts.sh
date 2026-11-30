#!/usr/bin/env bash
# Fetch the pinned web fonts (variable, latin subset) into public/vendor/fonts.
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
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5.2.8/files/inter-latin-wght-normal.woff2" \
    public/vendor/fonts/inter-variable-latin.woff2 \
    3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/jetbrains-mono@5.2.8/files/jetbrains-mono-latin-wght-normal.woff2" \
    public/vendor/fonts/jetbrains-mono-variable-latin.woff2 \
    18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e
