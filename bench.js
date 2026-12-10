// Phone latency & Python-parity benchmark helper and page controller (bench.html).
(function (root) {
  "use strict";

  function defaultNow() {
    return (typeof performance !== "undefined" && typeof performance.now === "function")
      ? performance.now()
      : Date.now();
  }

  function percentile(sorted, q) {
    if (!sorted.length) return 0;
    var pos = q * (sorted.length - 1);
    var lo = Math.floor(pos);
    var hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  async function benchModel(predictor, windows, opts) {
    var o = opts || {};
    var warmup = o.warmup === undefined ? 20 : o.warmup;
    var runs = o.runs === undefined ? 200 : o.runs;
    var now = o.now || defaultNow;
    if (!windows || !windows.length) throw new Error("benchModel requires at least 1 sample window");

    var n = windows.length;
    for (var w = 0; w < warmup; w++) {
      await predictor.proba(windows[w % n]);
    }
    var times = new Array(runs);
    for (var i = 0; i < runs; i++) {
      var t0 = now();
      await predictor.proba(windows[i % n]);
      times[i] = now() - t0;
    }
    times.sort(function (a, b) { return a - b; });
    return {
      p50_ms: Math.round(percentile(times, 0.50) * 1000) / 1000,
      p95_ms: Math.round(percentile(times, 0.95) * 1000) / 1000
    };
  }

  async function parityDiff(predictor, paritySamples) {
    var wins = paritySamples.windows || [];
    var pyProba = paritySamples.python_proba || [];
    if (!wins.length || wins.length !== pyProba.length) {
      throw new Error("parity_samples.json windows/python_proba mismatch");
    }
    var maxDiff = 0;
    for (var i = 0; i < wins.length; i++) {
      var got = await predictor.proba(wins[i]);
      var exp = pyProba[i];
      if (got.length !== exp.length) {
        throw new Error("class length mismatch at sample " + i);
      }
      for (var c = 0; c < exp.length; c++) {
        var d = Math.abs(got[c] - exp[c]);
        // NaN/Infinity output must never look like "no difference" (NaN > x is false)
        if (!isFinite(d)) d = Infinity;
        if (d > maxDiff) maxDiff = d;
      }
    }
    return maxDiff;
  }

  function buildUploadPayload(args) {
    return {
      token: String(args.token || ""),
      action: "upload",
      upload_id: String(args.uploadId || ""),
      kind: "bench",
      meta: {
        device: String(args.device || ""),
        model_name: String(args.modelName || ""),
        size_bytes: Number(args.sizeBytes || 0),
        p50_ms: Number(args.p50Ms || 0),
        p95_ms: Number(args.p95Ms || 0),
        // JSON cannot carry Infinity/NaN (they become null); a broken model is sent as a huge diff, never 0
        max_proba_diff: isFinite(Number(args.maxProbaDiff)) ? Number(args.maxProbaDiff || 0) : 1e9
      }
    };
  }

  var api = {
    benchModel: benchModel,
    parityDiff: parityDiff,
    buildUploadPayload: buildUploadPayload,
    percentile: percentile
  };
  root.Bench = api;
  if (typeof module !== "undefined") module.exports = api;

  if (typeof document !== "undefined") {
    var URL_KEY = "bench.cloudUrl";
    var TOKEN_KEY = "bench.cloudToken";
    var SIZE_GATE = 30 * 1024 * 1024;
    var P95_GATE_MS = 200;
    var DIFF_GATE = 1e-4;
    var measured = [];

    function $(id) { return document.getElementById(id); }
    function lsGet(k) { try { return localStorage.getItem(k) || ""; } catch (_) { return ""; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } }

    function setStatus(msg, isWarn) {
      var el = $("benchStatus");
      el.textContent = msg;
      el.className = "note" + (isWarn ? " note-warn" : "");
      el.hidden = false;
    }

    function fmtKb(bytes) {
      if (!bytes) return "-";
      if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + " MB";
      return (bytes / 1024).toFixed(1) + " KB";
    }

    function renderRows() {
      var tb = $("benchRows");
      tb.innerHTML = "";
      measured.forEach(function (r) {
        var tr = document.createElement("tr");
        var gateOk = !r.error &&
          r.size_bytes <= SIZE_GATE &&
          r.p95_ms <= P95_GATE_MS &&
          r.max_proba_diff <= DIFF_GATE;
        var statusTxt = r.error
          ? "ล้มเหลว: " + r.error
          : (gateOk ? "ผ่านเกณฑ์" : "ไม่ผ่านเกณฑ์");
        var cells = [
          r.model_name,
          fmtKb(r.size_bytes),
          r.error ? "-" : r.p50_ms.toFixed(2),
          r.error ? "-" : r.p95_ms.toFixed(2),
          r.error ? "-" : r.max_proba_diff.toExponential(2),
          statusTxt
        ];
        cells.forEach(function (val) {
          var td = document.createElement("td");
          td.textContent = val;
          tr.appendChild(td);
        });
        tb.appendChild(tr);
      });
    }

    async function loadManifest() {
      var res = await fetch("bench_models/manifest.json", { cache: "no-store" });
      if (!res.ok) throw new Error("โหลด bench_models/manifest.json ไม่สำเร็จ (" + res.status + ")");
      var data = await res.json();
      return Array.isArray(data) ? data : (data.models || []);
    }

    async function resolveSizeBytes(item) {
      if (typeof item.size_bytes === "number" && item.size_bytes > 0) return item.size_bytes;
      var resp = await fetch("bench_models/" + item.file, { cache: "no-store" });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      var buf = await resp.arrayBuffer();
      return buf.byteLength;
    }

    async function runAllBench() {
      $("btnRunBench").disabled = true;
      $("btnUploadBench").disabled = true;
      measured = [];
      renderRows();
      try {
        var models = await loadManifest();
        if (!models.length) {
          setStatus("ยังไม่มีรายชื่อโมเดลใน webapp/bench_models/manifest.json — คัดลอกโฟลเดอร์จาก analysis/out/20_models/* มาวางก่อน", true);
          return;
        }
        var loader = function (relPath, asType) {
          return fetch("bench_models/" + relPath, { cache: "no-store" }).then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status + " (" + relPath + ")");
            return asType === "buffer" ? r.arrayBuffer() : r.json();
          });
        };

        for (var i = 0; i < models.length; i++) {
          var m = models[i];
          setStatus("กำลังทดสอบโมเดล " + m.name + " (" + (i + 1) + "/" + models.length + ")...", false);
          try {
            var sizeBytes = await resolveSizeBytes(m);
            var pred = await root.createPredictor(
              { kind: m.kind, file: m.file, meta: m.meta, input: m.input, name: m.name },
              loader,
              { wasmPaths: "vendor/ort/" }
            );
            var parityPath = m.parity || (m.name + "/parity_samples.json");
            var samples = await loader(parityPath, "json");
            var diff = await parityDiff(pred, samples);
            var lat = await benchModel(pred, samples.windows, { warmup: 20, runs: 200 });
            measured.push({
              model_name: m.name,
              size_bytes: sizeBytes,
              p50_ms: lat.p50_ms,
              p95_ms: lat.p95_ms,
              max_proba_diff: diff,
              error: null
            });
          } catch (err) {
            measured.push({
              model_name: m.name,
              size_bytes: m.size_bytes || 0,
              p50_ms: 0,
              p95_ms: 0,
              max_proba_diff: 0,
              error: err && err.message ? err.message : String(err)
            });
          }
          renderRows();
        }
        setStatus("วัดความเร็วครบ " + measured.length + " โมเดลแล้ว", false);
        $("btnUploadBench").disabled = !measured.some(function (r) { return !r.error; });
      } catch (e) {
        setStatus("เกิดข้อผิดพลาด: " + (e && e.message ? e.message : String(e)), true);
      } finally {
        $("btnRunBench").disabled = false;
      }
    }

    async function uploadAllBench() {
      var url = $("benchUrl").value.trim();
      var token = $("benchToken").value.trim();
      if (!url || !token) {
        setStatus("กรุณากรอก URL ของ Apps Script และ Token ก่อนส่งผล", true);
        return;
      }
      var valid = measured.filter(function (r) { return !r.error; });
      if (!valid.length) {
        setStatus("ยังไม่มีผลทดสอบที่สำเร็จสำหรับส่งขึ้น Google Sheet", true);
        return;
      }
      $("btnUploadBench").disabled = true;
      var okCount = 0;
      var stamp = Date.now();
      var device = (typeof navigator !== "undefined" && navigator.userAgent) ? navigator.userAgent : "unknown";
      try {
        for (var i = 0; i < valid.length; i++) {
          var r = valid[i];
          setStatus("กำลังส่งผล " + r.model_name + " (" + (i + 1) + "/" + valid.length + ")...", false);
          var payload = buildUploadPayload({
            token: token,
            uploadId: "bench_" + r.model_name + "_" + stamp + "_" + i,
            device: device,
            modelName: r.model_name,
            sizeBytes: r.size_bytes,
            p50Ms: r.p50_ms,
            p95Ms: r.p95_ms,
            maxProbaDiff: r.max_proba_diff
          });
          var resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify(payload)
          });
          var json = await resp.json();
          if (!json || !json.ok) {
            throw new Error((json && json.error) || ("HTTP " + resp.status));
          }
          okCount++;
        }
        setStatus("ส่งผลขึ้น Google Sheet สำเร็จ " + okCount + " รายการ", false);
      } catch (err) {
        setStatus("ส่งผลไม่สำเร็จ: " + (err && err.message ? err.message : String(err)), true);
      } finally {
        $("btnUploadBench").disabled = false;
      }
    }

    window.addEventListener("DOMContentLoaded", async function () {
      $("benchUrl").value = lsGet(URL_KEY);
      $("benchToken").value = lsGet(TOKEN_KEY);
      $("benchUrl").addEventListener("change", function () { lsSet(URL_KEY, $("benchUrl").value.trim()); });
      $("benchToken").addEventListener("change", function () { lsSet(TOKEN_KEY, $("benchToken").value.trim()); });
      $("btnRunBench").addEventListener("click", runAllBench);
      $("btnUploadBench").addEventListener("click", uploadAllBench);

      try {
        var models = await loadManifest();
        $("benchModelCount").textContent = String(models.length);
      } catch (e) {
        $("benchModelCount").textContent = "0";
        setStatus(e && e.message ? e.message : String(e), true);
      }
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
