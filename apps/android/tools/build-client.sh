#!/usr/bin/env bash
# Compiles @pirc/protocol and @pirc/client to browser ES modules into assets/pirc/,
# for the WebView's import map. Output is gitignored; tools/build-apk.sh runs this
# before packaging, so `pnpm --filter android apk` always ships fresh client code.
#
# Compiles each package from its entry file with explicit flags instead of its
# tsconfig: the packages' configs include their tests (for vitest), which have no
# place under the emitted tree, and set noEmit. The emitted import specifiers are
# already browser-ready (relative imports carry .js); the one bare specifier,
# '@pirc/protocol', is resolved by the page's import map.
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
