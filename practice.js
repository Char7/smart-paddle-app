// Practice mode: swing gate, per-swing score, session score and practice session window.
// Pure logic (no DOM, no BLE). Numbers come from coach_rules.json (swing_gate, score).
var Practice = (function () {
  "use strict";
  var ALLOWED = ["topspin", "push", "block", "flick", "attack"];

  // A real swing: gyroPeak >= gyro_min and accPeak >= acc_min (spec 5.1).
  function gateOk(stroke, gate) {
    return stroke.gyroPeak >= gate.gyro_min && stroke.accPeak >= gate.acc_min;
  }

  // Probability of the target class, normalised over the allowed classes only (spec 5.2).
  function pTargetOf(probs, classes, target, allowed) {
    var al = allowed || ALLOWED;
    var sum = 0, pt = 0;
    for (var i = 0; i < classes.length; i++) {
      if (al.indexOf(classes[i]) < 0) continue;
      sum += probs[i];
      if (classes[i] === target) pt = probs[i];
    }
    return sum > 0 ? pt / sum : 0;
  }

  // correct: the argmax over the allowed classes is the target and pTarget >= lowConf.
  function isCorrect(probs, classes, target, allowed, lowConf) {
    var al = allowed || ALLOWED;
    var best = -1;
    for (var i = 0; i < classes.length; i++) {
      if (al.indexOf(classes[i]) < 0) continue;
      if (best < 0 || probs[i] > probs[best]) best = i;
    }
    if (best < 0 || classes[best] !== target) return false;
    return pTargetOf(probs, classes, target, al) >= lowConf;
  }

  // Total probability the model puts on the classes the app offers (the board outputs 7, the app shows 5).
  function allowedMass(probs, classes, allowed) {
    var al = allowed || ALLOWED, s = 0;
    for (var i = 0; i < classes.length; i++) if (al.indexOf(classes[i]) >= 0) s += probs[i];
    return s;
  }

  function mean(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }

  // consistency = 100 * clamp(1 - CV / cv_zero, 0, 1) on gyro peaks; needs >= 3 swings.
  function consistencyOf(gyroPeaks, cvZero) {
    if (!gyroPeaks || gyroPeaks.length < 3) return null;
    var z = (cvZero === undefined) ? 0.5 : cvZero;
    var m = mean(gyroPeaks), v = 0;
    for (var i = 0; i < gyroPeaks.length; i++) v += (gyroPeaks[i] - m) * (gyroPeaks[i] - m);
    var sd = Math.sqrt(v / gyroPeaks.length);
    var cv = m ? sd / m : 0;
    return 100 * Math.max(0, Math.min(1, 1 - cv / z));
  }

  // items: [{pTarget, gyroPeak}] -> {n, form, consistency, score}
  function scoreOf(items, cfg) {
    var n = items.length;
    if (!n) return { n: 0, form: null, consistency: null, score: null };
    var form = 100 * mean(items.map(function (x) { return x.pTarget; }));
    var cons = consistencyOf(items.map(function (x) { return x.gyroPeak; }), cfg.cv_zero);
    var score = (cons === null) ? form : cfg.form_w * form + cfg.cons_w * cons;
    return { n: n, form: form, consistency: cons, score: Math.round(score) };
  }

  function liveScore(items, cfg) {
    if (!items.length) return null;
    return scoreOf(items.slice(-cfg.live_n), cfg).score;
  }

  function trendOf(items, cfg) {
    var older = items.slice(0, -cfg.live_n);
    if (older.length < 3) return "flat";
    var d = liveScore(items, cfg) - liveScore(older, cfg);
    if (d >= cfg.trend_pts) return "up";
    if (d <= -cfg.trend_pts) return "down";
    return "flat";
  }

  // Whole-session numbers. Halves (split at floor(n/2)) are null when n < 6.
  function sessionStats(items, cfg) {
    var s = scoreOf(items, cfg);
    var n = items.length;
    var correct = 0;
    for (var i = 0; i < n; i++) if (items[i].correct) correct++;
    var first = null, second = null;
    if (n >= 6) {
      var h = Math.floor(n / 2);
      first = scoreOf(items.slice(0, h), cfg).score;
      second = scoreOf(items.slice(h), cfg).score;
    }
    return {
      n: n, correct: correct, score: s.score, form: s.form, consistency: s.consistency,
      gyroMean: n ? mean(items.map(function (x) { return x.gyroPeak; })) : null,
      firstScore: first, secondScore: second
    };
  }

  function fill(tpl, vars) {
    return tpl.replace(/\{(\w+)\}/g, function (m, k) { return (k in vars) ? vars[k] : m; });
  }

  // Spoken/written summary in three parts (spec 5.4): result, one piece of advice, cheer.
  function summaryParts(stats, target, rules) {
    var S = rules.summary;
    if (!stats.n) {
      return { result: S.none, advice: "", cheer: "", text: [S.none, "", ""].join(" ").trim() };
    }
    var name = (rules.names && rules.names[target]) || target;
    var result = fill(S.result, { name: name, n: stats.n, k: stats.correct, score: stats.score });
    var advice;
    if (stats.form < 60) advice = (rules.cue && rules.cue[target]) || S.advice_more; // target outside the five: no hole in the text
    else if (stats.consistency !== null && stats.consistency < 60) advice = S.advice_cons;
    else if (stats.firstScore !== null && stats.secondScore !== null && stats.secondScore >= stats.firstScore + 5) advice = S.advice_improve;
    else advice = S.advice_more;
    var cheer = stats.score >= 80 ? S.cheer_high : (stats.score >= 60 ? S.cheer_mid : S.cheer_low);
    return { result: result, advice: advice, cheer: cheer, text: [result, advice, cheer].join(" ") };
  }

  // ระดับความยาก: ทับค่าบางตัวของ rules (swing_gate, unsure_mass) ตาม rules.difficulty.levels[level]; ไม่รู้จักระดับ -> ใช้ค่าเริ่มต้น; ไม่มี difficulty -> rules เดิม
  function levelIds(rules) { var d = rules && rules.difficulty; return d && d.levels ? Object.keys(d.levels) : []; }
  function rulesForLevel(rules, level) {
    var d = rules && rules.difficulty;
    if (!d || !d.levels) return rules;
    var id = d.levels[level] ? level : d.default;
    var o = d.levels[id];
    if (!o) return rules;
    var out = Object.assign({}, rules);
    out.swing_gate = Object.assign({}, rules.swing_gate, o.swing_gate || {});
    if (o.unsure_mass !== undefined) out.unsure_mass = o.unsure_mass;
    return out;
  }

  // One practice run. tS values are stream seconds (monotone across segmenter resets).
  function Session(target, rules) {
    this.target = target;
    this.rules = rules;
    this.items = [];
    this.ignored = 0;
    this.recoil = 0;   // follow-through peaks dropped (weaker peak soon after a counted swing)
    this.unsure = 0;   // counted swings the model could not place in the five offered classes
    this.startT = null;
    this.stopT = null;
    this.active = false;
  }
  Session.prototype.start = function (tNowS) {
    if (this.startT !== null) return;
    this.startT = tNowS;
    this.active = true;
  };
  Session.prototype.stop = function (tNowS) {
    if (this.startT === null || this.stopT !== null) return;
    this.stopT = tNowS;
    this.active = false;
  };
  // res = Coach.classify result {tech, conf, probs}; returns the new record or null.
  Session.prototype.consider = function (stroke, res, model) {
    var rules = this.rules;
    if (this.startT === null) return null;
    if (this.stopT !== null && stroke.tS > this.stopT) return null;
    if (stroke.tS <= this.startT + rules.swing_gate.warmup_s) return null;
    if (!gateOk(stroke, rules.swing_gate)) { this.ignored++; return null; }
    var last = this.items.length ? this.items[this.items.length - 1] : null;
    var g = rules.swing_gate;
    if (last && g.recoil_window_s && stroke.tS - last.timeS < g.recoil_window_s && stroke.gyroPeak < g.recoil_ratio * last.gyroPeak) {
      this.ignored++; this.recoil++; return null;
    }
    var unsure = allowedMass(res.probs, model.classes, ALLOWED) < (rules.unsure_mass === undefined ? 0.3 : rules.unsure_mass);
    var pt = unsure ? 0 : pTargetOf(res.probs, model.classes, this.target, ALLOWED);
    var rec = {
      index: this.items.length + 1,
      timeS: stroke.tS,
      tech: res.tech,
      conf: res.conf,
      gyroPeak: stroke.gyroPeak,
      accPeak: stroke.accPeak,
      pTarget: pt,
      correct: unsure ? false : isCorrect(res.probs, model.classes, this.target, ALLOWED, rules.low_conf),
      unsure: unsure,
      probs: res.probs ? Array.prototype.slice.call(res.probs, 0, 7) : null,
      form: 100 * pt
    };
    if (unsure) this.unsure++;
    this.items.push(rec);
    return rec;
  };

  return {
    ALLOWED: ALLOWED, allowedMass: allowedMass, gateOk: gateOk, pTargetOf: pTargetOf, isCorrect: isCorrect,
    consistencyOf: consistencyOf, scoreOf: scoreOf, liveScore: liveScore, trendOf: trendOf,
    sessionStats: sessionStats, summaryParts: summaryParts, levelIds: levelIds, rulesForLevel: rulesForLevel,
    Session: Session
  };
})();
if (typeof module !== "undefined") module.exports = Practice;
