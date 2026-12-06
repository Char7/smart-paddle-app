// Smart Ping Pong Paddle - stroke classifier, JavaScript port (browser / Google Apps Script / Node).
// MUST stay numerically identical to analysis/pipeline/sticks3_adapter.py (extract_features) and to the
// exported model JSON. Parity is checked by analysis/scripts/11_final_fit_export.py against Python.
//
// window: array of 100 rows [ax_g, ay_g, az_g, gx_dps, gy_dps, gz_dps]
// R: optional 3x3 axis map (rows) applied to acc and gyro before features (from calibration), default identity.

function applyAxisMap(win, R) {
  if (!R) return win;
  return win.map(function (r) {
    var o = new Array(6);
    for (var i = 0; i < 3; i++) {
      o[i] = R[i][0] * r[0] + R[i][1] * r[1] + R[i][2] * r[2];
      o[3 + i] = R[i][0] * r[3] + R[i][1] * r[4] + R[i][2] * r[5];
    }
    return o;
  });
}

function percentile90(sorted) {            // numpy 'linear' interpolation, q = 90
  var pos = 0.9 * (sorted.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function extractFeatures(win) {            // -> 46 numbers, same order as Python
  var T = win.length, f = [], c, t;
  var stats = [[], [], [], [], [], []];    // mean, std, min, max, argmax/T, argmin/T per channel
  for (c = 0; c < 6; c++) {
    var sum = 0, mn = Infinity, mx = -Infinity, imx = 0, imn = 0;
    for (t = 0; t < T; t++) {
      var v = win[t][c]; sum += v;
      if (v > mx) { mx = v; imx = t; }     // first occurrence, like numpy argmax
      if (v < mn) { mn = v; imn = t; }
    }
    var mean = sum / T, ss = 0;
    for (t = 0; t < T; t++) { var d = win[t][c] - mean; ss += d * d; }
    stats[0].push(mean); stats[1].push(Math.sqrt(ss / T)); stats[2].push(mn); stats[3].push(mx);
    stats[4].push(imx / T); stats[5].push(imn / T);
  }
  for (var s = 0; s < 6; s++) for (c = 0; c < 6; c++) f.push(stats[s][c]);
  [0, 3].forEach(function (off) {
    var n = [], sum = 0, mx = -Infinity, imx = 0;
    for (t = 0; t < T; t++) {
      var v = Math.sqrt(win[t][off] * win[t][off] + win[t][off + 1] * win[t][off + 1] + win[t][off + 2] * win[t][off + 2]);
      n.push(v); sum += v;
      if (v > mx) { mx = v; imx = t; }
    }
    var mean = sum / T, ss = 0;
    for (t = 0; t < T; t++) { var d = n[t] - mean; ss += d * d; }
    f.push(mean, Math.sqrt(ss / T), mx, imx / T, percentile90(n.slice().sort(function (a, b) { return a - b; })));
  });
  return f;
}

function treeProba(tree, x) {
  var i = 0;
  while (tree.l[i] !== -1) i = (x[tree.f[i]] <= tree.t[i]) ? tree.l[i] : tree.r[i];
  return tree.p[tree.leaf[i]];
}

function predictProba(model, win, R) {     // model = parsed model_rf.json
  var x = extractFeatures(applyAxisMap(win, R)), k = model.classes.length, acc = new Array(k).fill(0);
  model.trees.forEach(function (tr) {
    var p = treeProba(tr, x);
    for (var c = 0; c < k; c++) acc[c] += p[c];
  });
  return acc.map(function (v) { return v / model.trees.length; });
}

function predictLabel(model, win, R) {
  var p = predictProba(model, win, R), b = 0;
  for (var c = 1; c < p.length; c++) if (p[c] > p[b]) b = c;
  return { label: model.classes[b], confidence: p[b], proba: p };
}

if (typeof module !== "undefined") module.exports = { extractFeatures: extractFeatures, predictProba: predictProba, predictLabel: predictLabel, applyAxisMap: applyAxisMap };
