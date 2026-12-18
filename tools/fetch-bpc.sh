#!/data/data/com.termux/files/usr/bin/bash
# Vendors Bypass Paywalls Clean's site rules into vendor/bpc/ for the fetch
# tool (src/bpc.mjs): the package's sha256 is the pin, and the converted
# JSON and the license are kept in the repository. To take a newer weekly
# release, read the hash upstream's release-hashes.txt lists for the package
# (`tools/fetch-bpc.sh --check` reports it), update BPC_SHA256 below, run
# this again, and review the diff of vendor/bpc/sites.json.
set -euo pipefail
cd "$(dirname "$0")/.."

BPC_URL='https://gitflic.ru/project/magnolia1234/bpc_uploads/blob/raw?file=bypass_paywalls_clean-latest.xpi'
BPC_HASHES_URL='https://gitflic.ru/project/magnolia1234/bpc_uploads/blob/raw?file=release-hashes.txt'
BPC_SHA256=3d5a3d6571711d406c4b86022fa69d2da0de5309c11784769070a17191bae5a5

if [[ ${1:-} == --check ]]; then
  upstream=$(curl -fsSL --max-time 60 "$BPC_HASHES_URL" | grep -A1 'latest.xpi' | tail -1)
  if [[ $upstream == "$BPC_SHA256" ]]; then
    echo "vendor/bpc is current (BPC package sha256 $BPC_SHA256)"
    exit 0
  fi
  echo "upstream has a newer BPC package: sha256 $upstream (pinned: $BPC_SHA256)" >&2
  echo "update BPC_SHA256 in tools/fetch-bpc.sh, then run it without --check" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 --max-time 180 -o "$tmp/bpc.xpi" "$BPC_URL"
got=$(sha256sum "$tmp/bpc.xpi" | cut -d' ' -f1)
[[ $got == "$BPC_SHA256" ]] || { echo "sha256 mismatch for the BPC package: got $got want $BPC_SHA256" >&2; exit 1; }
unzip -q "$tmp/bpc.xpi" -d "$tmp/bpc" sites.js sites_updated.json custom/sites_custom.json manifest.json LICENSE
mkdir -p vendor/bpc
node src/bpc-cli.mjs "$tmp/bpc" "$BPC_SHA256" > vendor/bpc/sites.json
cp "$tmp/bpc/LICENSE" vendor/bpc/LICENSE
echo "vendored BPC $(node -p "JSON.parse(require('fs').readFileSync('vendor/bpc/sites.json', 'utf8')).source.version") into vendor/bpc (package sha256 $BPC_SHA256)"
