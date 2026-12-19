#!/usr/bin/env bash
# Runs the shell's web specs on Node, no device, no browser: the pure modules
# (session grouping, pairing notes, time formatting) as plain ESM. With no path
# arguments, Node's runner discovers test/*.test.mjs itself.
set -euo pipefail
cd "$(dirname "$0")/.."

exec node --test
