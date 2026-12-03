# Single-file pay-gap page

`dist/pay-gap.html` is one HTML file that runs the Meridian pay-gap analysis in the browser: file in (.xlsx or .csv),
column mapping, run, decomposition results, remedy costing. The screens are the app's own Vue components
(`AnalysisDataSourceCard`, `AnalysisConfigCard`, `KeyMetricsGrid`, `GapAnalysisResults`, `ExcludedRowsNotice`,
`OptimizationSimulator`) with Velvet's tokens, base styles and typefaces, French and English. Issue #125.

Built to survive a sandboxed frame with an opaque origin under a strict content security policy (`default-src 'none';
script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; worker-src 'none'`):

- No network after load, no storage, no Web Worker, no threads. The app's stores run in memory without the persistence
  plugin; its worker service is replaced by `app/shims/engine.js`, which runs every engine job on the main thread.
- A decomposition and a verification run their bootstrap in ~60 ms slices (`ChunkedDecomposition`,
  `ChunkedVerification`, engine feature `chunked`) with a progress bar and Cancel above the results.
- The statistics are the engine's. Nothing is computed in JavaScript.
- Stripped because it cannot work there: sign-in, navigation, saving and loading, the local record, documents (PDF),
  the other modules' stores. They are replaced by `app/shims/inert.js`.

## Build

```bash
bash scripts/build-pay-gap-html.sh
```

Needs the pinned toolchain and `wasm-bindgen-cli` (as `scripts/build-wasm.sh`) and the Meridian frontend checkout with
its `node_modules` at `../pay-equity-app/frontend` (or `MERIDIAN_FRONTEND=...`). It builds the sequential engine blob
with the Meridian recipe plus `--features chunked`, builds the UI with that checkout's vite (`app/vite.config.mjs`, which
swaps the modules listed in `SHIMS` for the stand-ins in `app/shims/`), and `build.py` inlines the engine (gzip +
base64, gunzipped at load with `DecompressionStream`), the wasm-bindgen glue, the script and the stylesheet.
`dist/` is not committed.

## Tests

`tools/pay-gap-html/tests/run-tests.mjs` (Playwright, headless Chromium): the sandboxed iframe under the strict CSP with
CSV and XLSX input and a request log (browser and server side), the same CSP without `'wasm-unsafe-eval'`, the page's
numbers against `oaxaca-cli` and a native `optimize` run, scale (500 and 10,000 rows) with long-task measurement, and the
`.aspx` rename. `tests/check-inline.py` is the inline-only grep. `window.__payGapResults` is a read-only view of the last
engine output used by the tests.
