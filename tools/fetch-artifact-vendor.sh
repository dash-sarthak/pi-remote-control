#!/usr/bin/env bash
# Fetch the pinned artifact runtime — React and ReactDOM UMD builds (UMD
# ended with React 18) and babel-standalone for JSX — into
# public/vendor/artifact. Served to artifact iframes by pi-serve, never
# from a CDN at runtime. The sha256 hashes are the real pin.
# Standards: AGENTS.md.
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
    curl -fsSL --max-time 120 -o "$out" "$url"
    local got
    got=$(sha256sum "$out" | cut -d' ' -f1)
    [ "$got" = "$want" ] || {
        echo "sha256 mismatch for $out: got $got want $want" >&2
        rm -f "$out"
        exit 1
    }
}

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js" \
    public/vendor/artifact/react.production.min.js \
    d949f1c3687aedadcedac85261865f29b17cd273997e7f6b2bfc53b2f9d4c4dd

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js" \
    public/vendor/artifact/react-dom.production.min.js \
    35f4f974f4b2bcd44da73963347f8952e341f83909e4498227d4e26b98f66f0d

fetch_pinned \
    "https://cdn.jsdelivr.net/npm/@babel/standalone@7.26.4/babel.min.js" \
    public/vendor/artifact/babel.min.js \
    a12872ea8da3d29b2a296c51bfac7c482e81419c755f2207a49ad9b77200f4ea
