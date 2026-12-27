#!/usr/bin/env bash
# The settings panel reports the Rust pin. Check the actual binary before shipping.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
pin="$root/src-tauri/plugins/tauri-plugin-llamacpp/build.rs"
tag=$(sed -n 's/^pub const LLAMA_CPP_TAG: \&str = "\(b[0-9][0-9]*\)";.*/\1/p' "$pin")
[[ "$tag" =~ ^b[0-9]+$ ]] || { echo "::error::Cannot read llama.cpp tag from build.rs"; exit 1; }
actual=$("$1" --version)
expected="jan-llama-worker (llama.cpp $tag)"
if [[ "${actual%$'\r'}" != "$expected" ]]; then
  echo "::error::Expected $expected, got $actual"
  exit 1
fi
echo "Verified $expected"
