// Cloud AI (optional): send ONLY the whitelisted numeric summary (spec 5.2) to the owner's Apps Script URL.
// The URL lives in localStorage ("smartpaddle.cloudUrl"), never in source. Offline/any failure -> {ok:false, reason}.
var TOP_KEYS = ["v", "player", "duration_s", "n_strokes", "by_technique", "low_conf_n", "model", "lang"];
var TECH_KEYS = ["n", "conf_mean", "gyro_peak_mean", "gyro_peak_cv", "acc_peak_mean"];

function sanitizePayload(obj) {
  var out = {};
  TOP_KEYS.forEach(function (k) {
    if (!(k in obj)) return;
    if (k !== "by_technique") { out[k] = obj[k]; return; }
    out.by_technique = {};
    Object.keys(obj.by_technique || {}).forEach(function (t) {
      var src = obj.by_technique[t], dst = {};
      TECH_KEYS.forEach(function (f) { if (src && f in src) dst[f] = src[f]; });
      out.by_technique[t] = dst;
    });
  });
  return out;
}

function requestSummary(url, payload, opts) {
  opts = opts || {};
  var fetchFn = opts.fetchFn || (typeof fetch !== "undefined" ? fetch : null);
  var timeoutMs = opts.timeoutMs || 20000;
  var online = (opts.online !== undefined) ? opts.online : (typeof navigator === "undefined" || navigator.onLine !== false);
  if (!url) return Promise.resolve({ ok: false, reason: "no_url" });
  if (!online) return Promise.resolve({ ok: false, reason: "offline" });
  if (!fetchFn) return Promise.resolve({ ok: false, reason: "http" });
  var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
  return new Promise(function (resolve) {
    var done = false;
    function finish(r) { if (!done) { done = true; clearTimeout(timer); resolve(r); } }
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); finish({ ok: false, reason: "timeout" }); }, timeoutMs);
    fetchFn(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(sanitizePayload(payload)), signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        if (!res.ok) { finish({ ok: false, reason: "http" }); return null; }
        return res.text();
      })
      .then(function (txt) {
        if (txt === null || txt === undefined) return;
        var j;
        try { j = JSON.parse(txt); } catch (_) { finish({ ok: false, reason: "bad_reply" }); return; }
        if (j && j.ok === true && typeof j.text === "string" && j.text) finish({ ok: true, text: j.text });
        else if (j && j.error === "daily_limit") finish({ ok: false, reason: "daily_limit" });
        else finish({ ok: false, reason: "bad_reply" });
      })
      .catch(function () { finish({ ok: false, reason: "http" }); });
  });
}

if (typeof module !== "undefined") module.exports = { requestSummary: requestSummary, sanitizePayload: sanitizePayload };
