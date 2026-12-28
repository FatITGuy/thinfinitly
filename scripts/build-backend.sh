#!/usr/bin/env bash
# Builds the Rust backend to wasm, shrinks it, embeds the Candid interface, writes $ICP_WASM_OUTPUT_PATH.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
cd "$HERE/backend"
cargo build --release --target wasm32-unknown-unknown --locked 2>&1 | tail -n 3
WASM="$HERE/backend/target/wasm32-unknown-unknown/release/thinfinitly_backend.wasm"
OUT="${ICP_WASM_OUTPUT_PATH:-$HERE/backend/thinfinitly_backend.wasm}"
ic-wasm "$WASM" -o "$OUT" shrink
ic-wasm "$OUT" -o "$OUT" metadata candid:service -f "$HERE/backend/backend.did" -v public
echo "backend wasm: $OUT ($(wc -c < "$OUT") bytes)"
