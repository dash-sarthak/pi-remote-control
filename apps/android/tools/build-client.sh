#!/usr/bin/env bash
# Compiles @pirc/protocol and @pirc/client to browser ES modules into assets/pirc/,
# for the WebView's import map. Output is gitignored; tools/build-apk.sh runs this
# before packaging, so `pnpm --filter android apk` always ships fresh client code.
#
# Compiles each package from its entry file with explicit flags instead of its
# tsconfig: the packages' configs include their tests (for the compile stage), which have no
# place under the emitted tree, and set noEmit. The emitted import specifiers are
# already browser-ready (relative imports carry .js) but one: the client's bare
# '@pirc/protocol', rewritten to the emitted protocol beside it, so the page
# needs no import map (an inline script) and Node's specs load the same files.
set -euo pipefail
cd "$(dirname "$0")/.."

app_dir=$(pwd)

emit() {
  # emit <package> <out-name>
  echo "building @pirc/$1 -> assets/pirc/$2"
  (
    cd "../../packages/$1"
    pnpm exec tsc src/index.ts --ignoreConfig \
      --target es2022 --module esnext --moduleResolution bundler \
      --strict --noUncheckedIndexedAccess --isolatedModules --skipLibCheck \
      --noEmit false --declaration false --sourceMap false \
      --outDir "$app_dir/assets/pirc/$2" --rootDir src
  )
}

rm -rf assets/pirc
emit protocol protocol
emit client client
sed -i "s#from '@pirc/protocol'#from '../protocol/index.js'#" assets/pirc/client/*.js
if grep -lE "(from|import\()[[:space:]]*'@pirc/" assets/pirc/client/*.js; then
  echo "a bare @pirc/ import is left in the emitted client" >&2
  exit 1
fi
