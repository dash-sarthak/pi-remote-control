#!/usr/bin/env bash
# Runs the shell's web specs on Node, no device, no browser: PiChat's UI
# modules and the shell's own, as plain ESM (Node's runner discovers
# test/*.test.mjs). The compiled client the page imports is built first.
set -euo pipefail
cd "$(dirname "$0")/.."

bash tools/build-client.sh >/dev/null
exec node --test --test-concurrency=2 "$@"
