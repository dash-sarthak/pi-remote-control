#!/data/data/com.termux/files/usr/bin/bash
# Fetches sherpa-onnx's prebuilt Termux shared libraries (bin/, lib/, include/)
# and the streaming zipformer English int8 model into one directory — the
# argument, or ~/sherpa-onnx. Versions are pinned by URL and sha256; the
# hashes are the real pin. A wrong hash fails the run and leaves nothing
# half-installed. Standards: AGENTS.md.
set -euo pipefail
dest=${1:-$HOME/sherpa-onnx}
model=$dest/models/streaming-zipformer-en-2023-06-26

fetch() {
  # fetch <url> <dest> <sha256>
  local url=$1 out=$2 want=$3 have
  if [[ -s $out ]]; then
    have=$(sha256sum "$out" | cut -d' ' -f1)
    [[ $have == "$want" ]] || { echo "sha256 mismatch for $(basename "$out")" >&2; exit 1; }
    echo "verified $(basename "$out")"
    return
  fi
  echo "fetching $(basename "$out")"
  mkdir -p "$(dirname "$out")"
  curl -fL --retry 3 -o "$out.tmp" "$url"
  have=$(sha256sum "$out.tmp" | cut -d' ' -f1)
  [[ $have == "$want" ]] || { echo "sha256 mismatch for $(basename "$out")" >&2; rm -f "$out.tmp"; exit 1; }
  mv "$out.tmp" "$out"
}

fetch_libs() {
  # fetch_libs <url> <dir> <sha256> — unpacks the archive's bin/ lib/ include/
  # into <dir>; <dir>/.libs.sha256 records which verified archive is there.
  local url=$1 dir=$2 want=$3 stamp=$2/.libs.sha256
  if [[ -s $dir/lib/libsherpa-onnx-c-api.so && $(cat "$stamp" 2>/dev/null) == "$want" ]]; then
    echo "verified $(basename "$url")"
    return
  fi
  echo "fetching $(basename "$url")"
  (
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    curl -fL --retry 3 -o "$tmp/libs.tar.bz2" "$url"
    have=$(sha256sum "$tmp/libs.tar.bz2" | cut -d' ' -f1)
    [[ $have == "$want" ]] || { echo "sha256 mismatch for $(basename "$url")" >&2; exit 1; }
    mkdir -p "$tmp/x"
    tar xjf "$tmp/libs.tar.bz2" -C "$tmp/x" --strip-components=1
    mkdir -p "$dir"
    rm -rf "$dir/bin" "$dir/lib" "$dir/include"
    mv "$tmp/x/bin" "$tmp/x/lib" "$tmp/x/include" "$dir/"
    echo "$want" > "$stamp"
  )
}

fetch_libs \
  https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-android-aarch64-termux-shared.tar.bz2 \
  "$dest" \
  3f4332795bed6fccc0984fc19f715bf6858f0155d285148aa6a3158d6a0a6c31
fetch \
  https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main/encoder-epoch-99-avg-1-chunk-16-left-64.int8.onnx \
  "$model/encoder.int8.onnx" \
  0d072fd4ef956294ba9db9e9a71a541ac70659095ec4934c8453d8b2fe740187
fetch \
  https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main/decoder-epoch-99-avg-1-chunk-16-left-64.int8.onnx \
  "$model/decoder.int8.onnx" \
  98da299f471e38bb4e1a8df579b8cc9122d6039576a77e357b3c60f17dd83b02
fetch \
  https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main/joiner-epoch-99-avg-1-chunk-16-left-64.int8.onnx \
  "$model/joiner.int8.onnx" \
  d944208d660d67c8d72cd2acaeac971fa5ceb8c80e76c1968148846fedd6e297
fetch \
  https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main/tokens.txt \
  "$model/tokens.txt" \
  49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb
