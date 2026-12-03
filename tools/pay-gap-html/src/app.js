// Pay-gap page. One file, no network, no storage, no workers. The statistics are the engine's
// (pay-equity-engine WASM, single-threaded); this file reads a table, builds the engine request,
// runs the bootstrap in short slices so the page stays responsive, and draws the answer.
(function () {
  "use strict";

  var PERCENTILES = [10, 25, 50, 75, 90];
  var SLICE_MS = 60; // target length of one bootstrap slice on the main thread
  var lang = "fr";
  var $ = function (id) { return document.getElementById(id); };

  // ---------------------------------------------------------------- text
  function t(key, params) {
    var s = (I18N[lang] && I18N[lang][key]) || I18N.fr[key] || key;
    if (params) {
      s = s.replace(/\{(\w+)\}/g, function (_, k) { return params[k] === undefined ? "" : params[k]; });
    }
    return s;
  }
  function locale() { return lang === "fr" ? "fr-CA" : "en-CA"; }
  function fmt(x, digits) {
    if (x === null || x === undefined || !isFinite(x)) return t("notAvailable");
    return new Intl.NumberFormat(locale(), { maximumFractionDigits: digits === undefined ? 0 : digits, minimumFractionDigits: digits === undefined ? 0 : digits }).format(x);
  }
  function pct(x, digits) {
    if (x === null || x === undefined || !isFinite(x)) return t("notAvailable");
    return new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: digits === undefined ? 1 : digits }).format(x);
  }
  function applyStatic() {
    document.documentElement.lang = lang;
    document.title = t("title");
    var nodes = document.querySelectorAll("[data-i]");
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-i"));
    // numeric option labels need no translation; refresh the dynamic labels
    if (state.table) refreshFileInfo();
    if (state.table) renderFactorTypes();
    if (state.results) renderResults();
  }
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (k === "text") n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]); }
    if (children) for (var i = 0; i < children.length; i++) if (children[i]) n.appendChild(children[i]);
    return n;
  }

  // ---------------------------------------------------------------- state
  var state = {
    sheets: null,      // [{name, rows}] rows = array of arrays, first row is the header
    sheetIndex: 0,
    table: null,       // {cols: [names], rows: [[...]], types: ["num"|"cat"], distinct: [n]}
    results: null,
    running: false,
    cancel: false,
    engine: null,
    page: 0,
    filter: "",
  };

  // ---------------------------------------------------------------- engine
  function b64ToBytes(b64) {
    // atob in 1 MiB pieces (multiple of 4) so no single call is huge
    var piece = 1048576, parts = [], total = 0, i, s, a, out;
    for (i = 0; i < b64.length; i += piece) {
      s = atob(b64.substr(i, piece));
      a = new Uint8Array(s.length);
      for (var j = 0; j < s.length; j++) a[j] = s.charCodeAt(j);
      parts.push(a); total += a.length;
    }
    out = new Uint8Array(total);
    var off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  async function gunzip(bytes) {
    var ds = new DecompressionStream("gzip");
    var reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
    var chunks = [], total = 0;
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      chunks.push(r.value); total += r.value.length;
    }
    var out = new Uint8Array(total), off = 0;
    for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
    return out;
  }
  var enginePromise = null;
  function loadEngine() {
    if (enginePromise) return enginePromise;
    enginePromise = (async function () {
      var node = $("engine-gz");
      var gz = b64ToBytes(node.textContent);
      node.textContent = "";
      var wasm = await gunzip(gz);
      // Asynchronous instantiation: Chrome refuses a synchronous instance of a module over 8 MB on
      // the main thread. The bytes are in memory, so this makes no request.
      await wasm_bindgen({ module_or_path: wasm });
      wasm_bindgen.init_panic_hook();
      state.engine = wasm_bindgen;
      state.intercept = wasm_bindgen.intercept_token();
      return wasm_bindgen;
    })();
    return enginePromise;
  }

  // ---------------------------------------------------------------- reading files
  function parseNumber(raw, decimalComma) {
    if (typeof raw === "number") return raw;
    var s = String(raw).replace(/[\s\u00a0$€£]/g, "");
    if (s === "") return null;
    if (/^[-+]?\d{1,3}(\.\d{3})+,\d+$/.test(s)) return parseFloat(s.replace(/\./g, "").replace(",", "."));
    if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) && !decimalComma) return parseFloat(s.replace(/,/g, ""));
    if (decimalComma && /^[-+]?\d+,\d+$/.test(s)) return parseFloat(s.replace(",", "."));
    if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return parseFloat(s);
    return null;
  }
  function parseCsv(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    var firstLine = text.split(/\r?\n/, 1)[0] || "";
    var best = ",", bestN = -1, cands = [",", ";", "\t", "|"];
    for (var c = 0; c < cands.length; c++) {
      var n = firstLine.split(cands[c]).length;
      if (n > bestN) { best = cands[c]; bestN = n; }
    }
    var rows = [], row = [], cur = "", inq = false, i = 0, len = text.length, ch;
    while (i < len) {
      ch = text[i];
      if (inq) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; continue; } inq = false; i++; continue; }
        cur += ch; i++; continue;
      }
      if (ch === '"') { inq = true; i++; continue; }
      if (ch === best) { row.push(cur); cur = ""; i++; continue; }
      if (ch === "\r") { i++; continue; }
      if (ch === "\n") { row.push(cur); cur = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = []; i++; continue; }
      cur += ch; i++;
    }
    if (cur !== "" || row.length) { row.push(cur); if (row.length > 1 || row[0] !== "") rows.push(row); }
    var decimalComma = best !== ",";
    for (var r = 1; r < rows.length; r++) {
      for (var k = 0; k < rows[r].length; k++) {
        var v = rows[r][k];
        if (v === "") { rows[r][k] = null; continue; }
        var num = parseNumber(v, decimalComma);
        rows[r][k] = num === null ? v.trim() : num;
      }
    }
    return rows;
  }
  function readXlsx(buf) {
    var wb = XLSX.read(buf, { type: "array", dense: true, cellDates: false });
    var out = [];
    for (var i = 0; i < wb.SheetNames.length; i++) {
      var ws = wb.Sheets[wb.SheetNames[i]];
      var rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
      if (rows.length) out.push({ name: wb.SheetNames[i], rows: rows });
    }
    return out;
  }
  function tableFrom(rows) {
    var header = rows[0].map(function (h, i) { return h === null || h === undefined || String(h).trim() === "" ? "col" + (i + 1) : String(h).trim(); });
    var seen = {};
    header = header.map(function (h) { var n = h; var k = 2; while (seen[n]) n = h + " (" + k++ + ")"; seen[n] = 1; return n; });
    var width = header.length, body = [];
    for (var r = 1; r < rows.length; r++) {
      var cells = rows[r], row = new Array(width);
      for (var c = 0; c < width; c++) {
        var v = cells[c];
        row[c] = v === undefined || v === "" ? null : (typeof v === "string" ? v.trim() : v);
        if (typeof v === "boolean") row[c] = v ? "TRUE" : "FALSE";
        if (typeof row[c] === "string" && row[c] === "") row[c] = null;
      }
      body.push(row);
    }
    var types = [], distinct = [];
    for (var c2 = 0; c2 < width; c2++) {
      var nums = 0, nonnull = 0, set = {}, nd = 0;
      for (var r2 = 0; r2 < body.length; r2++) {
        var x = body[r2][c2];
        if (x === null) continue;
        nonnull++;
        if (typeof x === "number") nums++;
        if (nd <= 2000) { var key = String(x); if (!Object.prototype.hasOwnProperty.call(set, key)) { set[key] = 1; nd++; } }
      }
      types.push(nonnull > 0 && nums === nonnull ? "num" : "cat");
      distinct.push(nd);
    }
    return { cols: header, rows: body, types: types, distinct: distinct };
  }

  // ---------------------------------------------------------------- column mapping UI
  function option(value, text) { return el("option", { value: value, text: text === undefined ? value : text }); }
  function fillSelect(sel, items, keep) {
    var prev = sel.value;
    sel.textContent = "";
    for (var i = 0; i < items.length; i++) sel.appendChild(option(items[i].value, items[i].text));
    if (keep && items.some(function (x) { return x.value === prev; })) sel.value = prev;
  }
  function colIndex(name) { return state.table.cols.indexOf(name); }
  function groupValues(col) {
    var idx = colIndex(col), seen = {}, out = [];
    for (var r = 0; r < state.table.rows.length; r++) {
      var v = state.table.rows[r][idx];
      if (v === null) continue;
      var k = String(v);
      if (!Object.prototype.hasOwnProperty.call(seen, k)) { seen[k] = 1; out.push(k); if (out.length > 200) break; }
    }
    out.sort();
    return out;
  }
  function refreshFileInfo() {
    $("file-info").textContent = t("loaded", { rows: fmt(state.table.rows.length), cols: state.table.cols.length });
  }
  function setupMapping() {
    var tb = state.table;
    var numCols = [], allCols = [];
    for (var i = 0; i < tb.cols.length; i++) {
      allCols.push({ value: tb.cols[i], text: tb.cols[i] });
      if (tb.types[i] === "num") numCols.push({ value: tb.cols[i], text: tb.cols[i] });
    }
    fillSelect($("outcome"), numCols.length ? numCols : allCols);
    fillSelect($("group"), allCols);
    // heuristics: pay column by name, group column with two values
    var payRe = /sal|pay|wage|remun|gain|revenu|income|earn/i, grpRe = /sex|genre|gender|group|groupe/i;
    var o = numCols.filter(function (c) { return payRe.test(c.value); })[0];
    if (o) $("outcome").value = o.value;
    var g = null, k;
    for (k = 0; k < tb.cols.length && !g; k++) if (grpRe.test(tb.cols[k]) && tb.distinct[k] >= 2 && tb.distinct[k] <= 50) g = tb.cols[k];
    for (k = 0; k < tb.cols.length && !g; k++) if (tb.distinct[k] === 2 && tb.cols[k] !== $("outcome").value) g = tb.cols[k];
    if (g) $("group").value = g;
    onGroupChange(true);
    renderFactors();
    renderIdSelect();
    renderOptions();
    $("s-cols").hidden = false;
    $("s-opts").hidden = false;
    $("s-res").hidden = true;
    state.results = null;
  }
  function onGroupChange(auto) {
    var vals = groupValues($("group").value);
    var items = vals.map(function (v) { return { value: v, text: v }; });
    fillSelect($("reference"), items, false);
    // reference defaults to the value that reads as men / the larger group
    var men = vals.filter(function (v) { return /^(h|m|homme|male|man|men|masculin)$/i.test(v); })[0];
    if (men) $("reference").value = men;
    updateCompared();
  }
  function updateCompared() {
    var vals = groupValues($("group").value);
    var ref = $("reference").value;
    var others = vals.filter(function (v) { return v !== ref; });
    $("cmp-wrap").hidden = others.length <= 1;
    if (others.length > 1) fillSelect($("compared"), others.map(function (v) { return { value: v, text: v }; }), true);
  }
  // The factor list: every column except the ones chosen as pay and group. Nothing is ticked for the
  // user; a tick or a number/category choice survives a change of the pay or group column.
  function renderFactors() {
    var box = $("factors");
    var ticked = {}, kinds = {};
    var oldCbs = box.querySelectorAll("input[type=checkbox]");
    for (var q = 0; q < oldCbs.length; q++) {
      var oc = oldCbs[q].getAttribute("data-col");
      ticked[oc] = oldCbs[q].checked;
    }
    var oldKinds = box.querySelectorAll("select");
    for (var z = 0; z < oldKinds.length; z++) kinds[oldKinds[z].getAttribute("data-kind")] = oldKinds[z].value;
    box.textContent = "";
    var tb = state.table;
    for (var i = 0; i < tb.cols.length; i++) {
      if (tb.cols[i] === $("outcome").value || tb.cols[i] === $("group").value) continue;
      var id = "f" + i;
      var cb = el("input", { type: "checkbox", id: id, "data-col": tb.cols[i] });
      cb.checked = ticked[tb.cols[i]] === true;
      var kind = el("select", { "aria-label": tb.cols[i] + " type", "data-kind": tb.cols[i] });
      kind.appendChild(option("num", ""));
      kind.appendChild(option("cat", ""));
      kind.value = kinds[tb.cols[i]] || tb.types[i];
      var lab = el("label", { for: id, text: tb.cols[i] });
      box.appendChild(el("div", { class: "f" }, [cb, lab, kind]));
    }
    renderFactorTypes();
  }
  // Optional identifier column, only used to label rows in the remedy list.
  function renderIdSelect() {
    var sel = $("idcol");
    sel.textContent = "";
    var none = option("", "");
    none.setAttribute("data-i", "idNone");
    none.textContent = t("idNone");
    sel.appendChild(none);
    for (var i = 0; i < state.table.cols.length; i++) sel.appendChild(option(String(i), state.table.cols[i]));
    sel.value = "";
  }
  function renderFactorTypes() {
    var sels = document.querySelectorAll("#factors select");
    for (var i = 0; i < sels.length; i++) {
      sels[i].options[0].textContent = t("colNumber");
      sels[i].options[1].textContent = t("colCategory");
    }
  }
  function renderOptions() {
    var box = $("pcts");
    if (box.childNodes.length) return;
    PERCENTILES.forEach(function (p) {
      var cb = el("input", { type: "checkbox", value: String(p) });
      cb.checked = true;
      box.appendChild(el("label", null, [cb, el("span", { text: String(p) })]));
    });
  }
  function syncRemedyFields() {
    var on = $("remedy").checked;
    var f = document.querySelectorAll(".rem input,.rem select");
    for (var i = 0; i < f.length; i++) f[i].disabled = !on;
  }

  // ---------------------------------------------------------------- building the request
  function csvCell(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return String(v);
    var s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  // A text column made only of numbers would be read by the engine as numbers; mark its values.
  function textSafe(values) {
    var allNum = true, any = false;
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (v === null) continue;
      any = true;
      if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(String(v))) { allNum = false; break; }
    }
    return any && allNum;
  }
  function currentSpec() {
    var tb = state.table;
    var spec = {
      outcome: $("outcome").value,
      group: $("group").value,
      reference: $("reference").value,
      compared: $("cmp-wrap").hidden ? null : $("compared").value,
      scheme: $("scheme").value,
      continuous: [],
      categorical: [],
    };
    var cbs = document.querySelectorAll("#factors input[type=checkbox]");
    for (var i = 0; i < cbs.length; i++) {
      if (!cbs[i].checked) continue;
      var col = cbs[i].getAttribute("data-col");
      if (col === spec.outcome || col === spec.group) continue;
      var kindSel = document.querySelector('#factors select[data-kind="' + col.replace(/(["\\])/g, "\\$1") + '"]');
      (kindSel && kindSel.value === "num" ? spec.continuous : spec.categorical).push(col);
    }
    spec.idColumn = $("idcol").value === "" ? -1 : parseInt($("idcol").value, 10);
    spec.pcts = [];
    var pc = document.querySelectorAll("#pcts input:checked");
    for (var p = 0; p < pc.length; p++) spec.pcts.push(parseInt(pc[p].value, 10));
    spec.reps = parseInt($("reps").value, 10);
    spec.remedy = $("remedy").checked;
    spec.budget = Math.max(0, parseFloat($("budget").value) || 0);
    spec.target = $("target").value;
    spec.strategy = $("strategy").value;
    spec.minGap = Math.max(0, (parseFloat($("mingap").value) || 0) / 100);
    return spec;
  }
  // The table the engine reads: outcome, group, factors, in that order, only the two groups,
  // plus the display ordinal of each kept row so an adjustment can be traced to its line.
  function buildRequestBase(spec) {
    var tb = state.table;
    var cols = [spec.outcome, spec.group].concat(spec.continuous, spec.categorical);
    var idx = cols.map(colIndex);
    var gi = colIndex(spec.group);
    var catSafe = {};
    spec.categorical.forEach(function (c) {
      catSafe[c] = textSafe(tb.rows.map(function (r) { return r[colIndex(c)]; }));
    });
    var groupMark = textSafe(tb.rows.map(function (r) { return r[gi]; }));
    var keep = [], lines = [cols.map(csvCell).join(",")];
    for (var r = 0; r < tb.rows.length; r++) {
      var row = tb.rows[r], gv = row[gi];
      if (gv === null) continue;
      var gs = String(gv);
      if (gs !== spec.reference && (spec.compared === null || gs === spec.compared) === false) continue;
      var cells = new Array(idx.length);
      for (var c = 0; c < idx.length; c++) {
        var v = row[idx[c]];
        if (c === 1) v = groupMark && v !== null ? "#" + v : v;
        else if (c >= 2 + spec.continuous.length && v !== null && catSafe[cols[c]]) v = "#" + v;
        else if (c === 0 && typeof v === "string") v = parseNumber(v, false);
        cells[c] = csvCell(v);
      }
      lines.push(cells.join(","));
      keep.push(r);
    }
    return {
      csv: new TextEncoder().encode(lines.join("\n")),
      keep: keep,
      groupMark: groupMark,
      catSafe: catSafe,
      base: {
        outcome_variable: spec.outcome,
        group_variable: spec.group,
        reference_group: (groupMark ? "#" : "") + spec.reference,
        predictors: spec.continuous,
        categorical_predictors: spec.categorical.length ? spec.categorical : null,
        three_fold: false,
        reference_coefficients: spec.scheme,
      },
    };
  }

  // ---------------------------------------------------------------- running
  function yieldToBrowser() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function setStage(label, done, total) {
    $("stage").textContent = t("stage", { label: label, done: fmt(done), total: fmt(total) });
    $("bar-i").style.width = (total ? Math.min(100, (done / total) * 100) : 0) + "%";
  }
  // Runs one decomposition in slices. Returns {result, aggregate} or null when cancelled.
  async function decomposeSliced(eng, request, label, onProgress) {
    await yieldToBrowser();
    var job = new eng.ChunkedDecomposition(request);
    try {
      var total = job.total(), n = 1;
      onProgress(0, total);
      while (job.done() < total) {
        if (state.cancel) { job.free(); return null; }
        var t0 = performance.now();
        job.step(n);
        var dt = performance.now() - t0;
        var per = dt / n;
        n = Math.max(1, Math.min(64, Math.floor(SLICE_MS / Math.max(per, 0.5))));
        onProgress(job.done(), total);
        await yieldToBrowser();
      }
      var out = job.finish();
      return out;
    } catch (e) {
      try { job.free(); } catch (_) { /* already consumed */ }
      throw e;
    }
  }
  function errText(e) {
    var m = e && e.message ? e.message : String(e);
    return m.replace(/^Error:\s*/, "");
  }
  async function run() {
    if (state.running) return;
    var box = $("error");
    box.hidden = true;
    var spec = currentSpec();
    if (!spec.outcome || !spec.group || !spec.reference) return showError(t("errNeedPickOutcome"));
    if (spec.compared !== null && spec.compared === spec.reference) return showError(t("errSameGroup"));
    state.running = true; state.cancel = false;
    $("run").disabled = true; $("cancel").hidden = false; $("bar").hidden = false;
    $("s-res").hidden = true;
    try {
      setStage(t("stageStart"), 0, 1);
      var eng = await loadEngine();
      await yieldToBrowser();
      var built = buildRequestBase(spec);
      var steps = [{ key: "mean", q: null, label: t("stageMean") }];
      spec.pcts.forEach(function (p) { steps.push({ key: "p" + p, q: p / 100, label: t("stagePct", { p: p }) }); });
      var results = { spec: spec, built: built, mean: null, pcts: [], remedy: null, intercept: state.intercept };
      for (var s = 0; s < steps.length; s++) {
        var st = steps[s];
        var req = Object.assign({ csv_data: built.csv, quantile: st.q, bootstrap_reps: spec.reps }, built.base);
        var out = await decomposeSliced(eng, req, st.label, function (d, tot) { setStage(st.label, d, tot); });
        if (out === null) { $("stage").textContent = t("cancelled"); return finishRun(); }
        if (st.q === null) results.mean = out; else results.pcts.push({ p: Math.round(st.q * 100), out: out });
      }
      if (spec.remedy) {
        setStage(t("stageRemedy"), 0, 1);
        await yieldToBrowser();
        var rreq = {
          csv_data: built.csv,
          outcome_variable: built.base.outcome_variable,
          group_variable: built.base.group_variable,
          reference_group: built.base.reference_group,
          predictors: built.base.predictors,
          categorical_predictors: built.base.categorical_predictors,
          budget: spec.budget,
          target: spec.target,
          strategy: spec.strategy,
          min_gap_pct: spec.minGap,
          target_gap: null,
          range_target: null,
          confidence_level: null,
          forensic_mode: false,
          adjust_both_groups: false,
        };
        results.remedy = eng.optimize(rreq);
        setStage(t("stageRemedy"), 1, 1);
      }
      state.results = results; state.page = 0; state.filter = "";
      $("stage").textContent = "";
      renderResults();
      $("s-res").hidden = false;
    } catch (e) {
      showError(errText(e));
    } finally {
      finishRun();
    }
  }
  function finishRun() {
    state.running = false;
    $("run").disabled = false; $("cancel").hidden = true; $("bar").hidden = true;
  }
  function showError(msg) {
    var box = $("error");
    box.textContent = t("errorTitle") + " : " + msg;
    box.hidden = false;
  }

  // ---------------------------------------------------------------- display names
  function displayFactor(name) {
    var tok = state.results ? state.results.intercept : null;
    if (tok && name === tok) return "(" + (lang === "fr" ? "constante" : "constant") + ")";
    return name.replace("_#", " = ");
  }

  // ---------------------------------------------------------------- results
  function card(label, value, sub) {
    return el("div", { class: "card" }, [el("span", { text: label }), el("b", { text: value }), sub ? el("span", { text: sub }) : null]);
  }
  function ciText(lo, hi) {
    if (lo === null || lo === undefined || !isFinite(lo)) return t("notAvailable");
    return "[" + fmt(lo) + " ; " + fmt(hi) + "]";
  }
  function table(headers, rows) {
    var thead = el("thead", null, [el("tr", null, headers.map(function (h) { return el("th", { text: h }); }))]);
    var tbody = el("tbody", null, rows.map(function (r) { return el("tr", null, r.map(function (c) { return el("td", { text: c }); })); }));
    return el("div", { class: "tablewrap" }, [el("table", null, [thead, tbody])]);
  }
  function detailTable(list, intercept) {
    var rows = [];
    list.forEach(function (c) {
      if (c.name === intercept) return;
      rows.push([displayFactor(c.name), fmt(c.estimate), ciText(c.ci_lower, c.ci_upper), c.p_value === null || c.p_value === undefined || !isFinite(c.p_value) ? t("notAvailable") : fmt(c.p_value, 3)]);
    });
    rows.sort(function (a, b) { return Math.abs(parseNum(b[1])) - Math.abs(parseNum(a[1])); });
    return table([t("factor"), t("estimate"), t("ci"), t("pValue")], rows);
  }
  function parseNum(s) { var n = parseFloat(String(s).replace(/[^\d,.\-−]/g, "").replace("−", "-").replace(",", ".")); return isFinite(n) ? n : 0; }

  function warningLines(r) {
    var lines = [];
    (r.warnings || []).forEach(function (w) {
      var k = "w_" + w.code;
      if (!I18N.fr[k]) return;
      var subject = w.subject === "reference" ? t("reference") : (w.subject === "target" ? t("compared") : (w.subject || ""));
      lines.push(t(k, { subject: subject, pct: pct(w.value, 0), value: fmt(w.value, 2) }));
    });
    var md = r.run_metadata;
    if (md && md.bootstrap_reps_discarded > 0) lines.push(t("discarded", { count: md.bootstrap_reps_discarded, requested: md.bootstrap_reps_requested }));
    return lines;
  }

  function renderResults() {
    var R = state.results, box = $("res");
    box.textContent = "";
    var m = R.mean.result, ds = m.data_summary;
    var gap = m.total_gap, cmpName = R.spec.compared !== null ? R.spec.compared : t("allOthers");
    var headline = gap < 0 ? t("rawLess", { group: cmpName, amount: fmt(Math.abs(gap)) }) : (gap > 0 ? t("rawMore", { group: cmpName, amount: fmt(gap) }) : t("rawEqual"));
    box.appendChild(el("p", { text: headline }));
    var excluded = m.excluded_rows ? m.excluded_rows.length : 0;
    var cards = el("div", { class: "cards" }, [
      card(t("rawGap"), fmt(gap), ds ? pct(ds.group_a_mean ? gap / ds.group_a_mean : null) : null),
      card(t("meanRef"), ds ? fmt(ds.group_a_mean) : "", ds ? fmt(ds.group_a_count) : null),
      card(t("meanCmp"), ds ? fmt(ds.group_b_mean) : "", ds ? fmt(ds.group_b_count) : null),
    ]);
    box.appendChild(cards);
    if (excluded) box.appendChild(el("p", { class: "muted", text: t("excluded", { count: fmt(excluded) }) }));

    // headline parts with intervals
    var agg = {};
    R.mean.aggregate.forEach(function (a) { agg[a.name] = a; });
    var ex = agg.explained, un = agg.unexplained;
    var partRows = [];
    [["explained", ex, m.explained_gap, m.explained_percentage], ["unexplained", un, m.unexplained_gap, m.unexplained_percentage]].forEach(function (x) {
      var a = x[1];
      partRows.push([t(x[0]), fmt(x[2]), isFinite(x[3]) ? pct(x[3] / 100, 0) : t("notAvailable"), a ? ciText(a.ci_lower, a.ci_upper) : t("notAvailable"), a && a.std_err !== null && isFinite(a.std_err) ? fmt(a.std_err) : t("notAvailable")]);
    });
    box.appendChild(table(["", t("estimate"), t("share"), t("ci"), t("se")], partRows));

    // charts
    var charts = el("div", { class: "charts" });
    charts.appendChild(el("div", { class: "chart" }, [el("h3", { text: t("chartSplit") }), splitChart(m, ex, un)]));
    if (R.pcts.length) charts.appendChild(el("div", { class: "chart" }, [el("h3", { text: t("chartPct") }), percentileChart(R)]));
    box.appendChild(charts);

    // percentile table
    if (R.pcts.length) {
      var prow = [[t("mean"), fmt(m.total_gap), fmt(m.explained_gap), fmt(m.unexplained_gap)]];
      R.pcts.forEach(function (p) {
        var q = p.out.result;
        prow.push([p.p + "", fmt(q.quantile_report ? q.quantile_report.quantile_gap : q.total_gap), fmt(q.explained_gap), fmt(q.unexplained_gap)]);
      });
      box.appendChild(el("h3", { text: t("tablePct") }));
      box.appendChild(table([t("percentile"), t("pctGap"), t("explained"), t("unexplained")], prow));
    }

    // detail by factor
    if (m.detailed_explained.length) {
      box.appendChild(el("h3", { text: t("detailExplained") }));
      box.appendChild(detailTable(m.detailed_explained, R.intercept));
    }
    if (m.detailed_unexplained.length) {
      box.appendChild(el("h3", { text: t("detailUnexplained") }));
      box.appendChild(detailTable(m.detailed_unexplained, R.intercept));
    }

    var lines = warningLines(m);
    R.pcts.forEach(function (p) { warningLines(p.out.result).forEach(function (l) { if (lines.indexOf(l) < 0) lines.push(l); }); });
    if (R.remedy) warningLines(R.remedy).forEach(function (l) { if (lines.indexOf(l) < 0) lines.push(l); });
    if (lines.length) {
      box.appendChild(el("h3", { text: t("warnings") }));
      var ul = el("ul", { class: "warn" });
      lines.forEach(function (l) { ul.appendChild(el("li", { text: l })); });
      box.appendChild(ul);
    }

    if (R.remedy) renderRemedy(box, R.remedy);
  }

  // ---------------------------------------------------------------- remedy
  function renderRemedy(box, rem) {
    box.appendChild(el("h3", { text: t("remedyTitle") }));
    var adj = rem.adjustments.filter(function (a) { return a.adjustment > 0.005; });
    box.appendChild(el("div", { class: "cards" }, [
      card(t("cost"), fmt(rem.total_cost)),
      card(t("paid"), fmt(adj.length)),
      card(t("required"), fmt(rem.required_budget)),
      card(t("unfunded"), rem.unfunded_amount === null || rem.unfunded_amount === undefined ? t("notAvailable") : fmt(rem.unfunded_amount)),
      card(t("gapBefore"), fmt(rem.original_unexplained_gap)),
      card(t("gapAfter"), fmt(rem.new_unexplained_gap)),
    ]));
    var keep = state.results.built.keep;
    var rows = adj.map(function (a) {
      var line = keep[a.index];
      return { line: line === undefined ? a.index : line, a: a };
    });
    rows.sort(function (x, y) { return y.a.adjustment - x.a.adjustment; });
    var holder = el("div", { id: "adj" });
    box.appendChild(holder);
    var searchBox = el("input", { type: "text", id: "adj-search", "aria-label": t("search"), placeholder: t("search"), value: state.filter });
    box.insertBefore(searchBox, holder);
    function draw() {
      var q = state.filter.trim().toLowerCase();
      var shown = rows.filter(function (r) { return q === "" || String(r.line + 2).indexOf(q) >= 0 || labelFor(r.line).toLowerCase().indexOf(q) >= 0; });
      var size = 10, pages = Math.max(1, Math.ceil(shown.length / size));
      if (state.page >= pages) state.page = pages - 1;
      var from = state.page * size, slice = shown.slice(from, from + size);
      holder.textContent = "";
      holder.appendChild(table([t("employee"), t("current"), t("fair"), t("adjustment"), t("newPay")], slice.map(function (r) {
        return [labelFor(r.line), fmt(r.a.current_wage), fmt(r.a.fair_wage), fmt(r.a.adjustment), fmt(r.a.new_wage)];
      })));
      var prev = el("button", { type: "button", text: t("prev") });
      var next = el("button", { type: "button", text: t("next") });
      prev.disabled = state.page === 0; next.disabled = state.page >= pages - 1;
      prev.addEventListener("click", function () { state.page--; draw(); });
      next.addEventListener("click", function () { state.page++; draw(); });
      holder.appendChild(el("div", { class: "pager" }, [prev, el("span", { text: shown.length ? t("range", { from: fmt(from + 1), to: fmt(from + slice.length), total: fmt(shown.length) }) : "0" }), next]));
    }
    searchBox.addEventListener("input", function () { state.filter = searchBox.value; state.page = 0; draw(); });
    draw();
  }
  // The row as the user knows it: the first non-numeric text column of the file when it looks
  // like a name or an identifier, else the spreadsheet line number.
  function labelFor(line) {
    var tb = state.table, idc = state.results ? state.results.spec.idColumn : -1;
    if (idc >= 0) { var v = tb.rows[line][idc]; if (v !== null) return String(v); }
    return t("row") + " " + (line + 2);
  }

  // ---------------------------------------------------------------- charts (inline SVG)
  var NS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, text) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }
  var C_EXP = "#3b6ea5", C_UNEXP = "#d08c2f", C_TOT = "#1d1d1f";
  // One horizontal bar: explained and unexplained parts of the gap, signed, on a shared axis.
  function splitChart(m, ex, un) {
    var W = 460, H = 150, pl = 24, pr = 24, bw = W - pl - pr;
    var e = m.explained_gap, u = m.unexplained_gap;
    var lo = Math.min(0, e, u, e + u), hi = Math.max(0, e, u, e + u);
    var span = niceMax(Math.max(hi, -lo) * 1.0);
    var min = lo < 0 ? -span : 0, max = hi > 0 ? span : 0;
    if (min === max) max = 1;
    var x = function (v) { return pl + ((v - min) / (max - min)) * bw; };
    var svg = s("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": t("chartSplit") });
    svg.appendChild(s("line", { x1: x(0), y1: 20, x2: x(0), y2: 100, stroke: "#8a8a92" }));
    // stacked from zero: the part with the same sign as the gap first
    var segs = [["explained", e, C_EXP], ["unexplained", u, C_UNEXP]];
    var posAcc = 0, negAcc = 0;
    segs.forEach(function (sg) {
      var v = sg[1], a, b;
      if (v >= 0) { a = posAcc; b = posAcc + v; posAcc = b; } else { a = negAcc; b = negAcc + v; negAcc = b; }
      var x0 = Math.min(x(a), x(b)), w = Math.abs(x(b) - x(a));
      svg.appendChild(s("rect", { x: x0, y: 40, width: Math.max(w, 1), height: 34, fill: sg[2] }));
      if (w > 40) svg.appendChild(s("text", { x: x0 + w / 2, y: 61, "text-anchor": "middle", fill: "#fff", style: "fill:#fff" }, fmt(v)));
    });
    svg.appendChild(s("text", { x: x(e + u), y: 32, "text-anchor": "middle" }, t("rawGap") + " " + fmt(e + u)));
    svg.appendChild(s("rect", { x: pl, y: 112, width: 10, height: 10, fill: C_EXP }));
    svg.appendChild(s("text", { x: pl + 14, y: 121 }, t("explained") + " " + fmt(e)));
    svg.appendChild(s("rect", { x: pl + 190, y: 112, width: 10, height: 10, fill: C_UNEXP }));
    svg.appendChild(s("text", { x: pl + 204, y: 121 }, t("unexplained") + " " + fmt(u)));
    svg.appendChild(s("text", { x: x(min), y: 142 }, fmt(min)));
    svg.appendChild(s("text", { x: x(max), y: 142, "text-anchor": "end" }, fmt(max)));
    return svg;
  }
  // Gap by percentile: explained and unexplained stacked per percentile, the mean first.
  function percentileChart(R) {
    var items = [{ label: t("mean"), e: R.mean.result.explained_gap, u: R.mean.result.unexplained_gap }];
    R.pcts.forEach(function (p) { items.push({ label: String(p.p), e: p.out.result.explained_gap, u: p.out.result.unexplained_gap }); });
    var W = 460, H = 240, pl = 56, pr = 12, pt = 16, pb = 44;
    var hi = 0, lo = 0;
    items.forEach(function (it) {
      hi = Math.max(hi, it.e > 0 ? it.e : 0, 0) + 0; // placeholders, recomputed below
    });
    hi = 0; lo = 0;
    items.forEach(function (it) {
      var pos = (it.e > 0 ? it.e : 0) + (it.u > 0 ? it.u : 0), neg = (it.e < 0 ? it.e : 0) + (it.u < 0 ? it.u : 0);
      hi = Math.max(hi, pos); lo = Math.min(lo, neg);
    });
    var span = niceMax(Math.max(hi, -lo));
    var max = hi > 0 ? span : 0, min = lo < 0 ? -span : 0;
    if (max === min) max = 1;
    var y = function (v) { return pt + ((max - v) / (max - min)) * (H - pt - pb); };
    var svg = s("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": t("chartPct") });
    [min, 0, max].forEach(function (g) {
      svg.appendChild(s("line", { x1: pl, y1: y(g), x2: W - pr, y2: y(g), stroke: g === 0 ? "#8a8a92" : "#e4e4e8" }));
      svg.appendChild(s("text", { x: pl - 6, y: y(g) + 4, "text-anchor": "end" }, fmt(g)));
    });
    var slot = (W - pl - pr) / items.length, bw = Math.min(40, slot * 0.6);
    items.forEach(function (it, i) {
      var cx = pl + slot * i + slot / 2, posAcc = 0, negAcc = 0;
      [[it.e, C_EXP], [it.u, C_UNEXP]].forEach(function (sg) {
        var v = sg[0], a, b;
        if (v >= 0) { a = posAcc; b = posAcc + v; posAcc = b; } else { a = negAcc; b = negAcc + v; negAcc = b; }
        var yt = Math.min(y(a), y(b)), h = Math.abs(y(b) - y(a));
        svg.appendChild(s("rect", { x: cx - bw / 2, y: yt, width: bw, height: Math.max(h, 0.5), fill: sg[1] }));
      });
      svg.appendChild(s("text", { x: cx, y: H - pb + 16, "text-anchor": "middle" }, it.label));
      var total = it.e + it.u;
      svg.appendChild(s("circle", { cx: cx, cy: y(total), r: 3, fill: C_TOT }));
    });
    svg.appendChild(s("rect", { x: pl, y: H - 14, width: 10, height: 10, fill: C_EXP }));
    svg.appendChild(s("text", { x: pl + 14, y: H - 5 }, t("explained")));
    svg.appendChild(s("rect", { x: pl + 110, y: H - 14, width: 10, height: 10, fill: C_UNEXP }));
    svg.appendChild(s("text", { x: pl + 124, y: H - 5 }, t("unexplained")));
    svg.appendChild(s("circle", { cx: pl + 236, cy: H - 9, r: 3, fill: C_TOT }));
    svg.appendChild(s("text", { x: pl + 244, y: H - 5 }, t("rawGap")));
    return svg;
  }

  // ---------------------------------------------------------------- file loading
  function showFileError(msg) {
    $("file-info").textContent = t("errFile", { message: msg });
  }
  async function onFile(file) {
    if (!file) return;
    $("file-info").textContent = t("loading");
    $("s-cols").hidden = true; $("s-opts").hidden = true; $("s-res").hidden = true;
    state.table = null; state.results = null;
    await yieldToBrowser();
    try {
      var buf = await file.arrayBuffer();
      var name = file.name.toLowerCase(), sheets;
      if (/\.(xlsx|xlsm|xls)$/.test(name)) {
        sheets = readXlsx(new Uint8Array(buf));
      } else {
        var text = new TextDecoder("utf-8").decode(buf);
        if (text.indexOf("\ufffd") >= 0) text = new TextDecoder("windows-1252").decode(buf);
        sheets = [{ name: file.name, rows: parseCsv(text) }];
      }
      sheets = sheets.filter(function (sh) { return sh.rows.length > 1; });
      if (!sheets.length) return showFileError(t("errNoSheet"));
      state.sheets = sheets;
      var sel = $("sheet");
      fillSelect(sel, sheets.map(function (sh, i) { return { value: String(i), text: sh.name }; }), false);
      $("sheet-wrap").hidden = sheets.length < 2;
      useSheet(0);
    } catch (e) {
      showFileError(errText(e));
    }
  }
  function useSheet(i) {
    state.sheetIndex = i;
    state.table = tableFrom(state.sheets[i].rows);
    refreshFileInfo();
    setupMapping();
    syncRemedyFields();
    // load the engine while the user maps columns
    loadEngine().catch(function (e) { showError(errText(e)); });
  }

  // ---------------------------------------------------------------- wiring
  $("file").addEventListener("change", function (e) { onFile(e.target.files && e.target.files[0]); });
  $("sheet").addEventListener("change", function () { useSheet(parseInt($("sheet").value, 10)); });
  $("group").addEventListener("change", function () { onGroupChange(false); renderFactors(); });
  $("outcome").addEventListener("change", renderFactors);
  $("reference").addEventListener("change", updateCompared);
  $("remedy").addEventListener("change", syncRemedyFields);
  $("run").addEventListener("click", run);
  $("cancel").addEventListener("click", function () { state.cancel = true; });
  $("lang").addEventListener("click", function () { lang = lang === "fr" ? "en" : "fr"; applyStatic(); });
  var drop = $("drop");
  ["dragenter", "dragover"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); }); });
  ["dragleave", "drop"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); }); });
  drop.addEventListener("drop", function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) onFile(f); });
  // Read-only view of the last engine output, for the page's own tests. Nothing is written anywhere.
  Object.defineProperty(window, "__payGapResults", {
    get: function () {
      var R = state.results;
      return R ? { mean: R.mean, pcts: R.pcts, remedy: R.remedy, keep: R.built.keep } : null;
    },
  });
  renderOptions();
  applyStatic();
})();
