// Checks 2-5 of the single-file pay-gap page (issue #125), driven with Playwright (headless Chromium).
//
//   node tools/pay-gap-html/tests/run-tests.mjs [--only sandbox,numbers,scale,aspx] [--page dist/pay-gap.html]
//
// Needs playwright-core (env PLAYWRIGHT_CORE = its directory) and, for the numbers check, the native
// oaxaca-cli and the native_request example built in target/debug (cargo build -p oaxaca_blinder --bin
// oaxaca-cli; cargo build -p pay-equity-engine --example native_request). Test data is generated here,
// never committed. Writes dist/pay-gap-test-report.json.
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const pw = require(process.env.PLAYWRIGHT_CORE || "/home/deji/hr-apps/pay-equity-app/frontend/node_modules/playwright-core");
const XLSXW = require(process.env.XLSX_WRITER || "/home/deji/hr-apps/pay-equity-app/frontend/node_modules/xlsx");

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ONLY = (opt("--only", "sandbox,numbers,scale,aspx")).split(",");
const PAGE = path.resolve(ROOT, opt("--page", "dist/pay-gap.html"));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pay-gap-test-"));
const report = { startedAt: new Date().toISOString(), page: PAGE, pageBytes: fs.statSync(PAGE).size, checks: {} };
const log = (...a) => console.log(...a);

const CSP_STRICT = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; worker-src 'none'";
const CSP_NOWASM = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; worker-src 'none'";

// ------------------------------------------------------------------ data
function gen(rows, name, extra = []) {
  const out = path.join(TMP, name);
  const r = spawnSync("python3", ["-I", path.join(HERE, "gen_data.py"), "--rows", String(rows), "--out", out, ...extra], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error("gen_data failed: " + r.stderr);
  return out;
}
function csvToXlsx(csvPath, xlsxPath) {
  const lines = fs.readFileSync(csvPath, "utf-8").trim().split("\n").map((l) => l.split(","));
  const aoa = lines.map((row, i) => (i === 0 ? row : row.map((v, c) => (c === 1 || c === 3 || c === 4 ? Number(v) : v))));
  const ws = XLSXW.utils.aoa_to_sheet(aoa);
  const wb = XLSXW.utils.book_new();
  XLSXW.utils.book_append_sheet(wb, ws, "Employes");
  XLSXW.writeFile(wb, xlsxPath);
}

// ------------------------------------------------------------------ server
function startServer() {
  const requests = [];
  const pageBytes = fs.readFileSync(PAGE);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    requests.push(req.method + " " + url.pathname + url.search);
    if (url.pathname === "/host.html") {
      const name = url.searchParams.get("name") || "pay-gap.html";
      const csp = url.searchParams.get("csp") || "strict";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>host</title><link rel="icon" href="data:,"><body style="margin:0"><iframe id="f" sandbox="allow-scripts" src="/page/${name}?csp=${csp}" style="width:100%;height:100vh;border:0"></iframe></body>`);
      return;
    }
    if (url.pathname.startsWith("/page/")) {
      const csp = url.searchParams.get("csp") === "nowasm" ? CSP_NOWASM : CSP_STRICT;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": csp });
      res.end(pageBytes);
      return;
    }
    res.writeHead(404); res.end("not found");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, requests, port: server.address().port })));
}

// Injected into every frame before page scripts: counts Worker constructions and network API calls,
// and watches the main thread (long tasks, timer gaps).
const INIT = `(() => {
  const spy = { workers: 0, fetch: 0, xhr: 0, ws: 0, beacon: 0, es: 0, storage: 0, longTasks: [], longAt: [], maxGap: 0, gaps: [], gapAt: [], resetAt: 0, stages: [] };
  window.__spy = spy;
  for (const n of ["Worker", "SharedWorker"]) {
    const O = window[n]; if (!O) continue;
    window[n] = new Proxy(O, { construct(t, a) { spy.workers++; return Reflect.construct(t, a); } });
  }
  if (window.fetch) { const f = window.fetch; window.fetch = function () { spy.fetch++; return f.apply(this, arguments); }; }
  if (window.XMLHttpRequest) { const o = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function () { spy.xhr++; return o.apply(this, arguments); }; }
  if (window.WebSocket) window.WebSocket = new Proxy(window.WebSocket, { construct(t, a) { spy.ws++; return Reflect.construct(t, a); } });
  if (window.EventSource) window.EventSource = new Proxy(window.EventSource, { construct(t, a) { spy.es++; return Reflect.construct(t, a); } });
  if (navigator.sendBeacon) { const b = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = function () { spy.beacon++; return b.apply(null, arguments); }; }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { spy.longTasks.push(Math.round(e.duration)); spy.longAt.push(Math.round(e.startTime)); } }).observe({ type: "longtask", buffered: true }); } catch (e) {}
  let last = performance.now();
  setInterval(() => { const n = performance.now(); const gap = n - last - 20; last = n; if (gap > spy.maxGap) spy.maxGap = gap; if (gap > 100) { spy.gaps.push(Math.round(gap)); spy.gapAt.push(Math.round(n)); } }, 20);
  document.addEventListener("DOMContentLoaded", () => { const st = document.getElementById("stage"); if (st) new MutationObserver(() => spy.stages.push([Math.round(performance.now()), st.textContent.slice(0, 30)])).observe(st, { childList: true, characterData: true, subtree: true }); });
  window.__resetSpy = () => { spy.longTasks = []; spy.longAt = []; spy.maxGap = 0; spy.gaps = []; spy.gapAt = []; spy.stages = []; spy.resetAt = Math.round(performance.now()); last = performance.now(); };
})();`;

async function openPage(browser, port, { name = "pay-gap.html", csp = "strict" } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: false });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const net = [];
  page.on("request", (r) => net.push({ url: r.url().slice(0, 140), type: r.resourceType() }));
  const consoleMsgs = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) consoleMsgs.push(m.type() + ": " + m.text().slice(0, 300)); });
  page.on("pageerror", (e) => consoleMsgs.push("pageerror: " + String(e).slice(0, 300)));
  await page.goto(`http://127.0.0.1:${port}/host.html?name=${name}&csp=${csp}`);
  const handle = await page.waitForSelector("#f");
  const frame = await handle.contentFrame();
  await frame.waitForSelector("#file", { state: "attached" });
  return { ctx, page, frame, net, consoleMsgs };
}

async function drive(frame, file, { reps = "100", pcts = null, remedy = true, outcome, group, reference, factors = ["years", "education", "department", "grade"], idCol = null } = {}) {
  const t0 = Date.now();
  await frame.setInputFiles("#file", file);
  await frame.waitForSelector("#s-cols:not([hidden])", { timeout: 120000 });
  const loadMs = Date.now() - t0;
  const cols = await frame.evaluate(() => document.getElementById("file-info").textContent);
  const factorList = await frame.$$eval("#factors input", (els) => els.map((e) => [e.dataset.col, e.checked]));
  await frame.selectOption("#outcome", outcome);
  await frame.selectOption("#group", group);
  await frame.selectOption("#reference", reference);
  await frame.selectOption("#reps", reps);
  const afterMap = await frame.$$eval("#factors input", (els) => els.map((e) => [e.dataset.col, e.checked]));
  for (const f of factors) await frame.check(`#factors input[data-col="${f}"]`);
  if (idCol !== null) await frame.selectOption("#idcol", { label: idCol });
  if (pcts !== null) {
    for (const cb of await frame.$$("#pcts input")) await cb.setChecked(pcts.includes(Number(await cb.getAttribute("value"))));
  }
  await frame.setChecked("#remedy", remedy);
  await frame.evaluate(() => window.__resetSpy());
  const t1 = Date.now();
  await frame.click("#run");
  await frame.waitForFunction(() => !document.getElementById("s-res").hidden || !document.getElementById("error").hidden, null, { timeout: 40 * 60 * 1000, polling: 500 });
  const runMs = Date.now() - t1;
  const err = await frame.evaluate(() => { const e = document.getElementById("error"); return e.hidden ? null : e.textContent; });
  const spy = await frame.evaluate(() => JSON.parse(JSON.stringify(window.__spy)));
  const results = err ? null : await frame.evaluate(() => JSON.parse(JSON.stringify(window.__payGapResults, (k, v) => (typeof v === "number" && !isFinite(v) ? "NaN" : v))));
  const firstLabel = err || !remedy ? null : await frame.$eval("#adj tbody tr td", (td) => td.textContent).catch(() => null);
  return { loadMs, runMs, err, spy, results, info: cols, factorList, afterMap, firstLabel };
}

const DEFAULTS = { outcome: "salary", group: "gender", reference: "M" };
const fail = (check, msg) => { (report.checks[check] ||= { failures: [] }).failures ??= []; report.checks[check].failures.push(msg); log("FAIL", check, msg); };
const note = (check, key, value) => { (report.checks[check] ||= {})[key] = value; };

function netVerdict(net) {
  const beyond = net.filter((r) => !(r.url.includes("/host.html") || r.url.includes("/page/")));
  return { total: net.length, urls: net.map((r) => r.url), beyond };
}

async function main() {
  // CHROMIUM_PATH picks a browser build when the one this playwright-core expects is not installed.
  const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  report.browser = browser.version();
  const { server, requests, port } = await startServer();
  try {
    const small = gen(500, "rows500.csv");
    const smallX = path.join(TMP, "rows500.xlsx");
    csvToXlsx(small, smallX);

    // ---------------------------------------------------------- check 2: sandbox, strict CSP
    if (ONLY.includes("sandbox")) {
      log("== check 2: sandboxed iframe, strict CSP ==");
      const s = await openPage(browser, port);
      const origin = await s.frame.evaluate(() => String(window.origin));
      note("sandbox", "frameOrigin", origin);
      const csvRun = await drive(s.frame, small, { ...DEFAULTS, pcts: [10, 50, 90] });
      const xlsxRun = await drive(s.frame, smallX, { ...DEFAULTS, pcts: [10, 50, 90] });
      note("sandbox", "csv", { loadMs: csvRun.loadMs, runMs: csvRun.runMs, err: csvRun.err, info: csvRun.info, spy: { ...csvRun.spy, longTasks: csvRun.spy.longTasks.length } });
      note("sandbox", "xlsx", { loadMs: xlsxRun.loadMs, runMs: xlsxRun.runMs, err: xlsxRun.err, info: xlsxRun.info });
      if (csvRun.err || xlsxRun.err) fail("sandbox", `run error: ${csvRun.err || xlsxRun.err}`);
      // factor list: pay and group columns absent, nothing ticked for the user, row labels
      const names = csvRun.factorList.map(([c]) => c);
      note("sandbox", "factorList", csvRun.factorList);
      if (names.includes("salary") || names.includes("gender")) fail("sandbox", "pay or group column listed as a factor");
      if (csvRun.factorList.some(([, on]) => on) || csvRun.afterMap.some(([, on]) => on)) fail("sandbox", "a factor was ticked by default");
      note("sandbox", "remedyFirstLabelDefault", csvRun.firstLabel);
      if (!/^(Ligne|Row) \d+$/.test(csvRun.firstLabel || "")) fail("sandbox", "default remedy label is not the row number: " + csvRun.firstLabel);
      const idRun = await drive(s.frame, small, { ...DEFAULTS, pcts: [50], idCol: "id" });
      note("sandbox", "remedyFirstLabelWithId", idRun.firstLabel);
      if (!/^E\d{6}$/.test(idRun.firstLabel || "")) fail("sandbox", "identifier column not used as remedy label: " + idRun.firstLabel);
      if (JSON.stringify(csvRun.results) !== JSON.stringify(xlsxRun.results)) fail("sandbox", "CSV and XLSX results differ");
      else note("sandbox", "csvEqualsXlsx", true);
      const m = csvRun.results?.mean?.result;
      if (m) note("sandbox", "headline", { total_gap: m.total_gap, explained: m.explained_gap, unexplained: m.unexplained_gap });
      const v = netVerdict(s.net);
      note("sandbox", "network", { requests: v.urls });
      if (v.beyond.length) fail("sandbox", "network requests beyond the page: " + JSON.stringify(v.beyond));
      const spy = await s.frame.evaluate(() => JSON.parse(JSON.stringify(window.__spy)));
      note("sandbox", "apiCalls", { workers: spy.workers, fetch: spy.fetch, xhr: spy.xhr, ws: spy.ws, beacon: spy.beacon, es: spy.es });
      if (spy.workers || spy.fetch || spy.xhr || spy.ws || spy.beacon || spy.es) fail("sandbox", "network/worker API used: " + JSON.stringify(spy));
      // storage must be unreachable or untouched: the page never calls it
      note("sandbox", "consoleMessages", s.consoleMsgs);
      await s.ctx.close();

      log("== check 2b: same CSP without 'wasm-unsafe-eval' ==");
      const n = await openPage(browser, port, { csp: "nowasm" });
      await n.frame.setInputFiles("#file", small);
      await n.frame.waitForSelector("#s-cols:not([hidden])", { timeout: 60000 });
      await n.frame.selectOption("#outcome", "salary"); await n.frame.selectOption("#group", "gender"); await n.frame.selectOption("#reference", "M");
      await n.frame.click("#run");
      await n.frame.waitForFunction(() => !document.getElementById("s-res").hidden || !document.getElementById("error").hidden, null, { timeout: 60000 });
      const errText = await n.frame.evaluate(() => { const e = document.getElementById("error"); return e.hidden ? null : e.textContent; });
      note("sandbox", "withoutWasmUnsafeEval", { error: errText, consoleMessages: n.consoleMsgs.slice(0, 4) });
      await n.ctx.close();
    }

    // ---------------------------------------------------------- check 5: .aspx rename
    if (ONLY.includes("aspx")) {
      log("== check 5: .aspx rename ==");
      const aspx = PAGE.replace(/\.html$/, ".aspx");
      fs.copyFileSync(PAGE, aspx);
      const a = await openPage(browser, port, { name: "pay-gap.aspx" });
      const run = await drive(a.frame, small, { ...DEFAULTS, pcts: [10, 50, 90] });
      const b = await openPage(browser, port, { name: "pay-gap.html" });
      const ref = await drive(b.frame, small, { ...DEFAULTS, pcts: [10, 50, 90] });
      const same = JSON.stringify(run.results) === JSON.stringify(ref.results);
      note("aspx", "identicalResults", same);
      note("aspx", "contentType", "text/html (served by the test host for both names)");
      note("aspx", "runMs", { aspx: run.runMs, html: ref.runMs });
      if (run.err) fail("aspx", run.err);
      if (!same) fail("aspx", "results differ between .aspx and .html");
      const v = netVerdict(a.net);
      if (v.beyond.length) fail("aspx", "network requests beyond the page: " + JSON.stringify(v.beyond));
      await a.ctx.close(); await b.ctx.close();
      fs.rmSync(aspx);
    }

    // ---------------------------------------------------------- check 3: numbers vs the engine CLI
    if (ONLY.includes("numbers")) {
      log("== check 3: numbers vs oaxaca-cli ==");
      const par = gen(1000, "parity1000.csv");
      const s = await openPage(browser, port);
      const run = await drive(s.frame, par, { ...DEFAULTS, reps: "100", pcts: [10, 25, 50, 75, 90], remedy: true });
      if (run.err) fail("numbers", run.err);
      await s.ctx.close();
      const cli = path.join(ROOT, "target/debug/oaxaca-cli");
      const nat = path.join(ROOT, "target/debug/examples/native_request");
      const compare = (label, a, b, tol = 1e-9) => {
        if (a === "NaN" && (b === null || Number.isNaN(b))) return 0;
        if (a === null && b === null) return 0;
        const d = Math.abs(a - b), rel = d / Math.max(1, Math.abs(b));
        if (!(rel <= tol)) { fail("numbers", `${label}: page ${a} vs native ${b} (rel ${rel.toExponential(2)})`); }
        return rel;
      };
      let worst = 0, count = 0;
      const upd = (x) => { count++; if (x > worst) worst = x; };
      const cliJson = (extra, outName) => {
        const out = path.join(TMP, outName);
        const r = spawnSync(cli, ["--data", par, "--outcome", "salary", "--group", "gender", "--reference", "M", "--predictors", "years,education", "--categorical", "department,grade", "--ref-coeffs", process.env.PLANT_FAULT ? "pooled" : "group-b", "--bootstrap-reps", "100", "--output-json", out, ...extra], { encoding: "utf-8" });
        if (r.status !== 0) throw new Error("oaxaca-cli failed: " + r.stderr.slice(0, 400));
        return JSON.parse(fs.readFileSync(out, "utf-8"));
      };
      const cmpDecomp = (label, page, cliRes, aggPage) => {
        upd(compare(label + " total_gap", page.total_gap, cliRes.total_gap));
        const cliAgg = Object.fromEntries((cliRes.two_fold.aggregate || []).map((c) => [c.name, c]));
        for (const a of aggPage) for (const k of ["estimate", "std_err", "p_value", "ci_lower", "ci_upper"]) upd(compare(`${label} ${a.name}.${k}`, a[k], cliAgg[a.name][k]));
        for (const [pl, cl] of [[page.detailed_explained, cliRes.two_fold.detailed_explained], [page.detailed_unexplained, cliRes.two_fold.detailed_unexplained]]) {
          const byName = Object.fromEntries(cl.map((c) => [c.name, c]));
          for (const c of pl) {
            if (!byName[c.name]) { fail("numbers", `${label}: component ${c.name} missing in CLI output`); continue; }
            for (const k of ["estimate", "std_err", "p_value", "ci_lower", "ci_upper"]) upd(compare(`${label} ${c.name}.${k}`, c[k === "std_err" ? "std_err" : k], byName[c.name][k]));
          }
        }
      };
      if (!fs.existsSync(cli)) fail("numbers", "oaxaca-cli not built at " + cli);
      else {
        cmpDecomp("mean", run.results.mean.result, cliJson([], "cli-mean.json"), run.results.mean.aggregate);
        for (const p of run.results.pcts) {
          const q = (p.p / 100).toString();
          const j = cliJson(["--analysis-type", "quantile", "--quantiles", q], `cli-q${p.p}.json`);
          cmpDecomp(`q${p.p}`, p.out.result, j, p.out.aggregate);
        }
      }
      // remedy: the engine's optimize, compiled natively
      if (!fs.existsSync(nat)) fail("numbers", "native_request example not built at " + nat);
      else {
        const params = { outcome_variable: "salary", group_variable: "gender", reference_group: "M", predictors: ["years", "education"], categorical_predictors: ["department", "grade"], budget: 0, target: "Reference", strategy: "Greedy", min_gap_pct: 0, target_gap: null, range_target: null, confidence_level: null, forensic_mode: false, adjust_both_groups: false };
        const r = spawnSync(nat, [par, "optimize", JSON.stringify(params)], { encoding: "utf-8", maxBuffer: 1 << 28 });
        if (r.status !== 0) fail("numbers", "native optimize failed: " + r.stderr.slice(0, 300));
        else {
          const nr = JSON.parse(r.stdout), pr = run.results.remedy;
          for (const k of ["total_cost", "original_gap", "new_gap", "original_unexplained_gap", "new_unexplained_gap", "required_budget", "cost_target", "need_target"]) upd(compare("remedy " + k, pr[k], nr[k]));
          upd(compare("remedy adjustments.length", pr.adjustments.length, nr.adjustments.length));
          const sum = (xs) => xs.reduce((a, b) => a + b.adjustment, 0);
          upd(compare("remedy adjustment sum", sum(pr.adjustments), sum(nr.adjustments)));
        }
      }
      note("numbers", "dataset", "synthetic, 1000 rows, seed 20261203 (tools/pay-gap-html/tests/gen_data.py)");
      note("numbers", "comparisons", count);
      note("numbers", "worstRelativeDifference", worst);
      note("numbers", "tolerance", "relative 1e-9 (absolute 1e-9 below 1)");
    }

    // ---------------------------------------------------------- check 4: scale
    if (ONLY.includes("scale")) {
      log("== check 4: scale ==");
      const big = gen(10000, "rows10000.csv");
      const bigX = path.join(TMP, "rows10000.xlsx");
      csvToXlsx(big, bigX);
      const scale = {};
      const cases = [
        ["500 rows, CSV", small, { reps: "100" }],
        ["10,000 rows, CSV, no bootstrap", big, { reps: "0" }],
        ["10,000 rows, CSV, bootstrap 100 (default)", big, { reps: "100" }],
        ["10,000 rows, XLSX, no bootstrap", bigX, { reps: "0", pcts: [50] }],
      ];
      for (const [label, file, o] of cases) {
        const s = await openPage(browser, port);
        const r = await drive(s.frame, file, { ...DEFAULTS, ...o });
        scale[label] = {
          loadMs: r.loadMs, runMs: r.runMs, error: r.err,
          longestLongTaskMs: Math.max(0, ...r.spy.longTasks), longTasksOver200: r.spy.longTasks.filter((x) => x > 200).length,
          maxTimerGapMs: Math.round(r.spy.maxGap), workers: r.spy.workers,
        };
        const big = r.spy.longAt.map((at, i) => [at - r.spy.resetAt, r.spy.longTasks[i]]).filter(([, d]) => d > 150);
        scale[label].longTasksOver150At = big;
        scale[label].stageAtLongTask = big.map(([at]) => { const st = r.spy.stages.filter(([t]) => t - r.spy.resetAt <= at + 450).slice(-1)[0]; return st ? st[1] : null; });
        log(label, JSON.stringify(scale[label]));
        await s.ctx.close();
      }
      note("scale", "runs", scale);
    }
  } finally {
    await browser.close();
    server.close();
    report.serverRequests = requests;
    const stray = requests.filter((r) => !/^GET \/(host\.html|page\/)/.test(r));
    report.strayServerRequests = stray;
    if (stray.length) { (report.checks.network ||= { failures: [] }).failures = [`server saw requests beyond the pages: ${JSON.stringify(stray)}`]; console.log("FAIL network", stray); }
    report.finishedAt = new Date().toISOString();
    const dest = path.join(ROOT, "dist/pay-gap-test-report.json");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, JSON.stringify(report, null, 2));
    log("report:", dest);
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  const failed = Object.entries(report.checks).filter(([, v]) => (v.failures || []).length);
  log(failed.length ? "FAILED: " + failed.map(([k]) => k).join(", ") : "ALL CHECKS PASSED");
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
