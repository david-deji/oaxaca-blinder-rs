// Replaces services/AnalysisWorkerService.js. The app posts jobs to a Web Worker; this page may not
// start one, so each job runs here on the main thread. The WASM engine is read from the gzipped,
// base64 data block in the page. A decomposition runs its bootstrap in short slices with a yield to
// the browser between them, and reports progress; a cancel stops it between slices.
import { reactive } from "vue";

// The last request of each kind, without the data, for the page tests.
export const engineLog = {};

export const engineProgress = reactive({ active: false, label: "", done: 0, total: 0, cancelRequested: false });

const SLICE_MS = 60;
let enginePromise = null;

function b64ToBytes(b64) {
  const piece = 1048576, parts = [];
  let total = 0;
  for (let i = 0; i < b64.length; i += piece) {
    const s = atob(b64.substr(i, piece));
    const a = new Uint8Array(s.length);
    for (let j = 0; j < s.length; j++) a[j] = s.charCodeAt(j);
    parts.push(a); total += a.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
async function gunzip(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    chunks.push(r.value); total += r.value.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}
function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      const node = document.getElementById("engine-gz");
      const wasm = await gunzip(b64ToBytes(node.textContent));
      node.textContent = "";
      // Asynchronous instantiation: Chrome refuses a synchronous instance of a module over 8 MB on
      // the main thread. The bytes are in memory, so no request is made.
      // eslint-disable-next-line no-undef
      await wasm_bindgen({ module_or_path: wasm });
      // eslint-disable-next-line no-undef
      wasm_bindgen.init_panic_hook();
      // eslint-disable-next-line no-undef
      return wasm_bindgen;
    })();
  }
  return enginePromise;
}
const yieldToBrowser = () => new Promise((r) => setTimeout(r, 0));

// Runs a sliced job (a decomposition or a verification) to its result.
async function runSliced(job, label) {
  const total = job.total();
  engineProgress.label = label;
  engineProgress.done = 0; engineProgress.total = total;
  let n = 1;
  try {
    while (job.done() < total) {
      if (engineProgress.cancelRequested) throw new Error("Analysis cancelled");
      const t0 = performance.now();
      job.step(n);
      const per = (performance.now() - t0) / n;
      n = Math.max(1, Math.min(64, Math.floor(SLICE_MS / Math.max(per, 0.5))));
      engineProgress.done = job.done();
      await yieldToBrowser();
    }
  } catch (e) {
    try { job.free(); } catch { /* already consumed */ }
    throw e;
  }
  return job.finish();
}
async function decomposeSliced(eng, payload) {
  await yieldToBrowser();
  const t0 = performance.now();
  const job = new eng.ChunkedDecomposition(payload);
  engineLog.startMs = (engineLog.startMs || []).concat([["decompose", Math.round(performance.now() - t0)]]);
  return (await runSliced(job, payload.quantile == null ? "mean" : `p${Math.round(payload.quantile * 100)}`)).result;
}
async function verifySliced(eng, payload) {
  await yieldToBrowser();
  const t0 = performance.now();
  const job = new eng.ChunkedVerification(payload);
  engineLog.startMs = (engineLog.startMs || []).concat([["verify", Math.round(performance.now() - t0)]]);
  return runSliced(job, "verify");
}

let busy = 0;
export const workerService = {
  async run(type, payload) {
    busy++;
    engineLog[type] = { ...payload, csv_data: undefined };
    const calls = (engineLog.calls ||= []);
    const entry = { type, req: engineLog[type], ms: 0, summary: null };
    calls.push(entry);
    const started = performance.now();
    if (busy === 1) { engineProgress.active = true; engineProgress.cancelRequested = false; engineProgress.done = 0; engineProgress.total = 0; }
    try {
      const eng = await loadEngine();
      const sync = async (fn) => {
        await yieldToBrowser();
        const t0 = performance.now();
        const res = fn();
        entry.syncMs = Math.round(performance.now() - t0);
        return res;
      };
      switch (type) {
        case "DECOMPOSE": return await decomposeSliced(eng, payload);
        case "OPTIMIZE": {
          const res = await sync(() => eng.optimize(payload));
          entry.summary = {
            total_cost: res.total_cost, original_gap: res.original_gap, new_gap: res.new_gap,
            original_unexplained_gap: res.original_unexplained_gap, new_unexplained_gap: res.new_unexplained_gap,
            required_budget: res.required_budget, cost_target: res.cost_target, need_target: res.need_target,
            n: res.adjustments.length, sum: res.adjustments.reduce((a, r) => a + r.adjustment, 0),
          };
          return res;
        }
        case "VERIFY": return await verifySliced(eng, payload);
        case "FRONTIER": return await sync(() => eng.calculate_efficient_frontier(payload));
        case "DEFENSIBILITY": return await sync(() => eng.check_defensibility(payload));
        default: throw new Error(`Unknown message type: ${type}`);
      }
    } catch (e) {
      entry.error = String((e && e.message) || e).slice(0, 200);
      throw e;
    } finally {
      entry.ms = Math.round(performance.now() - started);
      busy--;
      if (busy === 0) engineProgress.active = false;
    }
  },
  terminate() { engineProgress.cancelRequested = true; },
  restart() { engineProgress.cancelRequested = false; },
  getComputeMode() { return "sequential"; },
};
export function cancelAnalysis() { engineProgress.cancelRequested = true; }
