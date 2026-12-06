// Coach: classify each swing with the in-browser RandomForest, keep per-session stats,
// and produce one short Thai advice sentence. Thai wording lives in coach_rules.json.
// Cloud summary follows spec 5.2 only (no raw data, no wall-clock time, no names).
var Coach = (function () {
  "use strict";
  var DEFAULT_ALLOWED = ["topspin", "push", "block", "flick", "attack"];

  function getPredict() {
    return (typeof require !== "undefined") ? require("./predict.js") : window;
  }

  // Clip each channel to the range the model was trained with (model.train_clip: acc_g, gyro_dps), BEFORE the axis map,
  // exactly like analysis/pipeline/sticks3_adapter.clip_to_sensor. No train_clip (model_v0) -> window unchanged.
  function clipWindow(win, clip) {
    if (!clip) return win;
    var a = clip.acc_g, g = clip.gyro_dps;
    return win.map(function (r) {
      var o = new Array(6);
      for (var i = 0; i < 3; i++) { o[i] = Math.max(-a, Math.min(a, r[i])); o[3 + i] = Math.max(-g, Math.min(g, r[3 + i])); }
      return o;
    });
  }

  // classify(model, stroke, R, opts) -> {tech, conf, probs}; opts.allowed restricts the argmax.
  function classify(model, stroke, R, opts) {
    var allowed = (opts && opts.allowed) || DEFAULT_ALLOWED;
    var win = clipWindow(stroke.win, model.train_clip);
    var probs = getPredict().predictProba(model, win, R);
    var best = -1;
    for (var i = 0; i < probs.length; i++) {
      if (allowed.indexOf(model.classes[i]) < 0) continue;
      if (best < 0 || probs[i] > probs[best]) best = i;
    }
    if (best < 0) return { tech: null, conf: 0, probs: probs };
    return { tech: model.classes[best], conf: probs[best], probs: probs };
  }

  function round(x, d) { var m = Math.pow(10, d); return Math.round(x * m) / m; }
  function mean(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
  function std(a) {
    var m = mean(a), s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / a.length);
  }
  function median(a) {
    var b = a.slice().sort(function (x, y) { return x - y; });
    var n = b.length;
    return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
  }

  // lowConf: confidence threshold used to count low_conf_n in summary (rules.low_conf, default 0.45).
  function SessionStats(lowConf) {
    this.lowConf = (lowConf === undefined) ? 0.45 : lowConf;
    this.byTech = {};
    this.n = 0;
    this.lowConfN = 0;
  }
  SessionStats.prototype.add = function (r) {
    var t = this.byTech[r.tech] || (this.byTech[r.tech] = { conf: [], gyro: [], acc: [] });
    t.conf.push(r.conf); t.gyro.push(r.gyroPeak); t.acc.push(r.accPeak);
    this.n++;
    if (r.conf < this.lowConf) this.lowConfN++;
  };
  SessionStats.prototype.medianGyro = function (tech) {
    var t = this.byTech[tech];
    return (t && t.gyro.length >= 3) ? median(t.gyro) : null;
  };
  SessionStats.prototype.summary = function (player, durationS, modelVersion) {
    var by = {};
    for (var tech in this.byTech) {
      var t = this.byTech[tech], gm = mean(t.gyro);
      by[tech] = {
        n: t.gyro.length,
        conf_mean: round(mean(t.conf), 2),
        gyro_peak_mean: round(gm, 1),
        gyro_peak_cv: gm ? round(std(t.gyro) / gm, 2) : 0,
        acc_peak_mean: round(mean(t.acc), 1)
      };
    }
    return { v: 1, player: player, duration_s: durationS, n_strokes: this.n,
             by_technique: by, low_conf_n: this.lowConfN, model: modelVersion, lang: "th" };
  };

  function fill(tpl, vars) {
    return tpl.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] !== undefined ? vars[k] : m; });
  }

  // result: {tech, conf, gyroPeak}. Call BEFORE stats.add(result) so the median excludes this swing.
  function adviceFor(result, stats, target, rules) {
    var names = rules.names, msg = rules.msg;
    var name = names[result.tech] || result.tech;
    if (result.conf < rules.low_conf) return msg.low_conf;
    if (target && result.tech !== target)
      return fill(msg.mismatch, { name: name, target: names[target] || target });
    var med = stats.medianGyro(result.tech);
    if (med === null) return fill(msg.first, { name: name });
    var ratio = result.gyroPeak / med;
    if (ratio >= rules.ratio_strong) return fill(msg.strong, { name: name });
    if (ratio <= rules.ratio_weak) return fill(msg.weak, { name: name });
    return fill(msg.normal, { name: name });
  }

  return { classify: classify, clipWindow: clipWindow, SessionStats: SessionStats, adviceFor: adviceFor };
})();
if (typeof module !== "undefined") module.exports = Coach;
