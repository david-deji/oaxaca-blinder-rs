# Single-file pay-gap page

`dist/pay-gap.html` is one HTML file that loads a `.xlsx` or `.csv`, lets the user map the pay, group and factor
columns, and shows the mean (Oaxaca-Blinder) decomposition, the RIF quantile decomposition at chosen percentiles,
bootstrap intervals, and the remedy costing. French by default, English with a switch. Issue #125.

What it is built to survive: a sandboxed frame with an opaque origin (`<iframe sandbox="allow-scripts">`) under a
strict content security policy (`default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src
'unsafe-inline'; img-src data: blob:; worker-src 'none'`).

- No network of any kind after load: no fetch, XHR, WebSocket, CDN, web font or analytics.
- No storage: no localStorage, sessionStorage, IndexedDB, cookie or service worker. Reload and it is empty.
- No Web Worker (SharePoint blocks blob workers) and no threads (no `SharedArrayBuffer`). Everything runs on the main
  thread; the bootstrap runs a few replicates per slice (`ChunkedDecomposition`, engine feature `chunked`) and yields
  to the browser between slices, with a progress bar and a Cancel button.
- The statistics are the engine's. The page reads a table and draws; it computes no statistic.

## Build

```bash
bash scripts/build-pay-gap-html.sh        # needs the pinned toolchain and wasm-bindgen-cli, as scripts/build-wasm.sh
```

It builds the sequential engine blob with the Meridian recipe (`scripts/wasm-recipe.sh`) plus `--features chunked`,
runs `wasm-bindgen --target no-modules`, and `tools/pay-gap-html/build.py` inlines the engine (gzip + base64, gunzipped
at load with `DecompressionStream`), the wasm-bindgen glue, SheetJS (`vendor/xlsx.mini.min.js`, community build 0.18.5,
Apache-2.0, read-only use) and the page. `dist/` is not committed.

## Tests

`tools/pay-gap-html/tests/run-tests.mjs` (Playwright, headless Chromium) generates synthetic data and runs: the sandboxed
iframe under the strict CSP with CSV and XLSX input and a request log, the same CSP without `'wasm-unsafe-eval'`,
the page's numbers against `oaxaca-cli` and a native engine run, scale (500 and 10,000 rows) with long-task
measurement, and the `.aspx` rename. `check-inline.py` is the inline-only grep.

`window.__payGapResults` is a read-only view of the last engine output, used by the tests.
