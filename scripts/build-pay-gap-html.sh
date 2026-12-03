#!/usr/bin/env bash
# build-pay-gap-html.sh -- build dist/pay-gap.html, the single-file pay-gap page (issue #125).
#
# One HTML file: the engine WASM (sequential build, stable toolchain, no threads), the wasm-bindgen
# glue and the Meridian analysis screens (Vue, Velvet styles and fonts), all inline. Nothing is fetched at run time.
#
# The engine blob is built with the same recipe and flags as the Meridian sequential blob
# (scripts/wasm-recipe.sh) plus the `chunked` feature, which adds the sliced-bootstrap handle the
# page drives. The default engine build, and the committed baselines, do not carry that feature.
#
# Usage (any directory):  bash scripts/build-pay-gap-html.sh [--skip-cargo]
#   --skip-cargo   reuse target/pay-gap.raw.wasm from an earlier run
# Writes: dist/pay-gap.html and dist/pay-gap.build.json (engine commit, raw sha256, sizes).

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

SKIP_CARGO=0
for arg in "$@"; do
    case "$arg" in
        --skip-cargo) SKIP_CARGO=1 ;;
        *) echo "build-pay-gap-html.sh: unknown argument '$arg'" >&2; exit 2 ;;
    esac
done

# shellcheck source=scripts/wasm-recipe.sh
source scripts/wasm-recipe.sh

RAW=target/pay-gap.raw.wasm
if [ "$SKIP_CARGO" -eq 0 ]; then
    wasm_preflight seq
    echo "== building the engine WASM (stable, --features wasm,chunked) =="
    flags=$(wasm_seq_flags)
    RUSTFLAGS="$flags" cargo build --locked -p pay-equity-engine --features wasm,chunked \
        --target wasm32-unknown-unknown --release
    mkdir -p target
    cp "$(wasm_raw_path)" "$RAW"
fi
[ -f "$RAW" ] || { echo "missing $RAW (run without --skip-cargo)" >&2; exit 1; }

OUT=target/pay-gap-pkg
rm -rf "$OUT"
wasm-bindgen "$RAW" --out-dir "$OUT" --out-name pay_equity_engine --target no-modules \
    --remove-name-section --remove-producers-section

# The UI: the Meridian screens from the app checkout (MERIDIAN_FRONTEND, default the sibling
# ../pay-equity-app/frontend), built as one script and one stylesheet by that checkout's own vite.
FRONTEND="${MERIDIAN_FRONTEND:-$PWD/../pay-equity-app/frontend}"
[ -d "$FRONTEND/node_modules/vite" ] || { echo "the Meridian frontend with its node_modules is needed at $FRONTEND (set MERIDIAN_FRONTEND)" >&2; exit 1; }
export MERIDIAN_FRONTEND="$FRONTEND"
ln -sfn "$FRONTEND/node_modules" tools/pay-gap-html/app/node_modules
node "$FRONTEND/node_modules/vite/bin/vite.js" build --config tools/pay-gap-html/app/vite.config.mjs

RAW_SHA=$(sha256sum "$RAW" | cut -d' ' -f1)
COMMIT=$(git rev-parse HEAD)
mkdir -p dist
python3 -I tools/pay-gap-html/build.py \
    --glue "$OUT/pay_equity_engine.js" --wasm "$OUT/pay_equity_engine_bg.wasm" \
    --app-js target/pay-gap-app/app.js --app-css target/pay-gap-app/app.css \
    --raw-sha "$RAW_SHA" --commit "$COMMIT" --out dist/pay-gap.html

SIZE=$(stat -c %s dist/pay-gap.html)
printf '{"engine_commit":"%s","raw_wasm_sha256":"%s","html_bytes":%s,"html_sha256":"%s"}\n' \
    "$COMMIT" "$RAW_SHA" "$SIZE" "$(sha256sum dist/pay-gap.html | cut -d' ' -f1)" > dist/pay-gap.build.json
echo "dist/pay-gap.html: $SIZE bytes"
