# Pay-gap page: test report

Run 2026-12-03 on the build with `dist/pay-gap.html` of 3,618,529 bytes (engine raw sha256 and commit are in the
file's first comment). Browser: headless Chromium 153.0.8010.12 (Linux). Raw output: `dist/pay-gap-test-report.json`,
written by `tools/pay-gap-html/tests/run-tests.mjs`.

| # | Check | Result |
|---|---|---|
| 1 | Inline-only grep (`check-inline.py`) | `https://`, `src=`, `import(`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `serviceWorker`, `document.cookie`, `new Worker`, `sendBeacon`, `EventSource`, `<img`, `url(`: 0 hits. `<link`: 1 hit, `<link rel="icon" href="data:,">`, which stops the browser asking for /favicon.ico. `http://`: 80 hits, all XML namespace and copyright strings inside SheetJS plus the SVG namespace in the page code; none is requested. `href=`: 3 hits, the icon link and 2 inside SheetJS, its browser-download helper and HTML table writer; the page calls neither. The wasm-bindgen `fetch(module)` branch is replaced at build time (the build stops if it is not found exactly once). |
| 2 | Sandboxed iframe (`sandbox="allow-scripts"`, origin `null`), CSP `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; worker-src 'none'` | CSV and XLSX of 500 rows loaded through the file input, run (mean, three percentiles, remedy), results read. CSV and XLSX results identical. Requests (browser side and server side, favicon included): the host page and the framed page only, nothing else. The factor list omits the pay and group columns, nothing is ticked by default, and the remedy list is labelled "Ligne N" by default and by the chosen Identifiant column otherwise. Worker, fetch, XHR, WebSocket, EventSource, beacon constructions: 0. |
| 2b | Same CSP without `'wasm-unsafe-eval'` | Fails at engine start with a visible message (`WebAssembly.instantiate(): Compiling or instantiating WebAssembly module violates ... 'unsafe-eval' is not an allowed source`). A CSP without `wasm-unsafe-eval` blocks the page; no fallback built. |
| 3 | Numbers against `oaxaca-cli` (mean and percentiles 10, 25, 50, 75, 90, reference scheme `group-b`, 100 replications) and a native run of the engine's `optimize` | 1,000 synthetic rows. 676 values compared (totals, explained and unexplained with standard error, p and interval, every per-factor row, remedy cost, gaps and adjustments). Worst relative difference 2.5e-13; tolerance 1e-9. With a planted fault (CLI run under `pooled`) the same check fails. |
| 4 | Scale | See below. |
| 5 | `.aspx` rename, served as `text/html` | Results identical to the `.html`. |

## Scale (10,000 employees is the stated maximum)

Main thread only, no worker. "Run" is the click to the results being on screen. Long tasks are measured with a
PerformanceObserver and a 20 ms timer in the frame.

| Case | Load (file to column mapping) | Run | Longest long task | Longest timer gap |
|---|---|---|---|---|
| 500 rows, CSV, mean + 5 percentiles + remedy, 100 replications | 129 ms | 581 ms | 56 ms | 64 ms |
| 10,000 rows, CSV, no bootstrap | 183 ms | 548 ms | 130 ms | 126 ms |
| 10,000 rows, CSV, 100 replications (default): mean, 5 percentiles, remedy | 218 ms | 3.7 s | 141 ms | 156 ms |
| 10,000 rows, XLSX, no bootstrap, one percentile | 383 ms | 540 ms | 163 ms | 185 ms |

One task above 150 ms (163 ms, at the start of the XLSX run). The first run after the page opens also decompresses and instantiates the engine;
in the sandbox test that start showed one timer gap of 208 ms.

## Library and engine tests

- `cargo test -p oaxaca_blinder --features bootstrap-job --lib builder::job`: a sliced bootstrap equals `run()` and
  `decompose_quantile()` bit for bit.
- `cargo test -p pay-equity-engine --features chunked --lib chunked`: `ChunkedDecomposition` serialises to the same
  JSON as `decompose`, for mean, three-fold, and percentiles 0.5 and 0.9.
- Default engine build (no new feature): raw sha256 equals `engine/pay_equity_engine.wasm.sha256`.
- `cargo fmt --check` and `cargo clippy -D warnings` clean on both crates with the new features.
