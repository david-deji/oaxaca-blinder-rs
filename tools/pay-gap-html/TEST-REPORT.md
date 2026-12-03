# Pay-gap page: test report

Run 2026-12-03 on the build with `dist/pay-gap.html` of 3,617,625 bytes (engine raw sha256 and commit are in the
file's first comment). Browser: headless Chromium 153.0.8010.12 (Linux). Raw output: `dist/pay-gap-test-report.json`,
written by `tools/pay-gap-html/tests/run-tests.mjs`.

| # | Check | Result |
|---|---|---|
| 1 | Inline-only grep (`check-inline.py`) | `https://`, `src=`, `import(`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `serviceWorker`, `document.cookie`, `new Worker`, `sendBeacon`, `EventSource`, `<link`, `<img`, `url(`: 0 hits. `http://`: 80 hits, all XML namespace and copyright strings inside SheetJS plus the SVG namespace in the page code; none is requested. `href=`: 2 hits inside SheetJS, its browser-download helper and HTML table writer; the page calls neither. The wasm-bindgen `fetch(module)` branch is replaced at build time (the build stops if it is not found exactly once). |
| 2 | Sandboxed iframe (`sandbox="allow-scripts"`, origin `null`), CSP `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; worker-src 'none'` | CSV and XLSX of 500 rows loaded through the file input, run (mean, three percentiles, remedy), results read. CSV and XLSX results identical. Requests: the host page and the framed page only, nothing else. Worker, fetch, XHR, WebSocket, EventSource, beacon constructions: 0. |
| 2b | Same CSP without `'wasm-unsafe-eval'` | Fails at engine start with a visible message (`WebAssembly.instantiate(): Compiling or instantiating WebAssembly module violates ... 'unsafe-eval' is not an allowed source`). A CSP without `wasm-unsafe-eval` blocks the page; no fallback built. |
| 3 | Numbers against `oaxaca-cli` (mean and percentiles 10, 25, 50, 75, 90, reference scheme `group-b`, 100 replications) and a native run of the engine's `optimize` | 1,000 synthetic rows. 676 values compared (totals, explained and unexplained with standard error, p and interval, every per-factor row, remedy cost, gaps and adjustments). Worst relative difference 2.5e-13; tolerance 1e-9. With a planted fault (CLI run under `pooled`) the same check fails. |
| 4 | Scale | See below. |
| 5 | `.aspx` rename, served as `text/html` | Results identical to the `.html`. |

## Scale (10,000 employees is the stated maximum)

Main thread only, no worker. "Run" is the click to the results being on screen. Long tasks are measured with a
PerformanceObserver and a 20 ms timer in the frame.

| Case | Load (file to column mapping) | Run | Longest long task | Longest timer gap |
|---|---|---|---|---|
| 500 rows, CSV, mean + 5 percentiles + remedy, 100 replications | 144 ms | 627 ms | 71 ms | 79 ms |
| 10,000 rows, CSV, no bootstrap | 165 ms | 542 ms | 148 ms | 140 ms |
| 10,000 rows, CSV, 100 replications (default): mean, 5 percentiles, remedy | 161 ms | 4.4 s | 129 ms | 140 ms |
| 10,000 rows, XLSX, no bootstrap, one percentile | 458 ms | 562 ms | 134 ms | 127 ms |

No task above 150 ms during a run. The first run after the page opens also decompresses and instantiates the engine;
in the sandbox test that start showed one timer gap of 208 ms.

## Library and engine tests

- `cargo test -p oaxaca_blinder --features bootstrap-job --lib builder::job`: a sliced bootstrap equals `run()` and
  `decompose_quantile()` bit for bit.
- `cargo test -p pay-equity-engine --features chunked --lib chunked`: `ChunkedDecomposition` serialises to the same
  JSON as `decompose`, for mean, three-fold, and percentiles 0.5 and 0.9.
- Default engine build (no new feature): raw sha256 equals `engine/pay_equity_engine.wasm.sha256`.
- `cargo fmt --check` and `cargo clippy -D warnings` clean on both crates with the new features.
