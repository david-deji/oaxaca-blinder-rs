# Pay-gap page: test report

Run 2026-12-03 on `dist/pay-gap.html` (the Meridian screens, 5,180,285 bytes; engine raw sha256 and commit are in the
file's first comment). Headless Chromium 153.0.8010.12 (Linux). Raw output: `dist/pay-gap-test-report.json`, written by
`tools/pay-gap-html/tests/run-tests.mjs`. Test data is synthetic.

| # | Check | Result |
|---|---|---|
| 1 | Inline-only grep (`check-inline.py`) | `src=`, `import(`, `fetch(`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `serviceWorker`, `document.cookie`, `new Worker`, `sendBeacon`, `EventSource`, `<img`, `url(`: 0 hits. `http://` (48): XML namespace strings in SheetJS (`schemas.openxmlformats.org`, `www.w3.org`, `schemas.microsoft.com`, `purl.oclc.org`, `sheetjs.openxmlformats.org`); none is requested. `https://` (1): Vue's error-reference message text. `XMLHttpRequest` (1): PapaParse's download-by-URL path, not used (the card parses the file's text). `href=` (3): the `<link rel="icon" href="data:,">`, SheetJS's HTML table writer, and a download helper; none is called. `<link` (1): that icon. The wasm-bindgen `fetch(module)` branch is replaced at build time (the build stops if it is not found exactly once). |
| 2 | Sandboxed iframe (`allow-scripts`, origin `null`), CSP `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; worker-src 'none'` | CSV and XLSX of 500 rows loaded through the file input and run; results equal (numbers within 1e-12). Requests, browser and server side: the host page and the framed page only; the favicon is not requested. Worker, fetch, XHR, WebSocket, EventSource, beacon constructions: 0. No console error. The three typefaces load under this CSP (registered from binary data, so no `font-src` is needed). |
| 2b | Same CSP without `'wasm-unsafe-eval'` | The analysis fails with the app's own error screen: "WebAssembly.instantiate(): Compiling or instantiating WebAssembly module violates ... 'unsafe-eval' is not an allowed source". No fallback built. |
| 3 | Numbers against `oaxaca-cli` (mean and 50th percentile, the request the page sent, 200 replications) and a native run of every `optimize` request the page sent | 1,000 synthetic rows; 238 values compared (totals, parts, every per-factor row with standard error, p and interval, every remedy figure of the 3 `optimize` requests). Worst relative difference 7.3e-14; tolerance 1e-9. With a planted fault (CLI under `pooled`) the same check fails. |
| 5 | `.aspx` rename, served as `text/html` | Results identical to the `.html`. |

## Scale (10,000 employees is the stated maximum)

Main thread only. The screen offers 50, 200 (default) and 1000 replications; it has no "none". "Run" is the click to the
remedy being on screen (decomposition, remedy, verification, defensibility, frontier).

| Case | Load | Run | Longest long task | Tasks over 200 ms |
|---|---|---|---|---|
| 500 rows, default 200 reps | 76 ms | 0.7 s | 90 ms | 0 |
| 10,000 rows CSV, 50 reps | 113 ms | 1.7 s | 884 ms | 2 |
| 10,000 rows CSV, 200 reps (default) | 116 ms | 2.4 s | 929 ms | 2 |
| 10,000 rows CSV, 50th percentile, 200 reps | 115 ms | 2.6 s | 912 ms | 2 |
| 10,000 rows XLSX, 50 reps | 426 ms | 2.1 s | 1,089 ms | 4 |

What blocks at 10,000 rows: the bootstrap of the decomposition and of the verification runs in slices of about 60 ms
(the longest sliced step is under 150 ms). The engine's single-shot remedy calls take 110 to 250 ms each (`optimize`
184 to 250 ms, `check_defensibility` about 200 ms, the efficient frontier about 120 ms). The rest is the app's own screens
after the remedy lands: one task of about 0.9 s and two of about 0.3 s that are not engine calls (the engine constructors
take 40 to 105 ms). They are the app's code as it is and were not changed.

## Library and engine tests

- `cargo test -p oaxaca_blinder --features bootstrap-job --lib builder::job`: a sliced bootstrap equals `run()` and
  `decompose_quantile()` bit for bit.
- `cargo test -p pay-equity-engine --features chunked --lib chunked`: `ChunkedDecomposition` serialises to the same JSON as
  `decompose` (mean, three-fold, percentiles 0.5 and 0.9) and `ChunkedVerification` to the same JSON as
  `verify_adjustments`.
- Default engine build (no new feature): raw sha256 equals `engine/pay_equity_engine.wasm.sha256`.
- `cargo fmt --check` and `cargo clippy -D warnings` clean on both crates with the new features.
