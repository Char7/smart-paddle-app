// Smart Ping Pong Paddle - log parsing and stroke segmentation (JS port of analysis/pipeline/sticks3_adapter.py).
// Must stay equivalent to: load_sticks3_log, to_uniform, segment_stream, rotation_matrices, describe_rotation.
// Parity against Python is checked by dashboard/test_stream_parity.js.
var Stream = (function () {
  var N_PTS = 100, PEAK_IDX = 55, PRE = PEAK_IDX, POST = N_PTS - PEAK_IDX, FS = 100;

  // Phase-1 firmware CSV: time_us,sample,ax_g,ay_g,az_g,gx_dps,gy_dps,gz_dps ; '#' lines ignored.
  function parseLog(text) {
    var lines = text.split(/\r?\n/), t = [], rows = [], skipped = 0, i, p, v, k, ok;
    for (i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === "#") continue;
      p = line.split(",");
      if (p.length !== 8) { skipped++; continue; }
      v = []; ok = true;
      for (k = 0; k < 8; k++) {
        var x = Number(p[k]);
        if (p[k].trim() === "" || !isFinite(x)) { ok = false; break; }
        v.push(x);
      }
      if (!ok) { skipped++; continue; }
      t.push(v[0] * 1e-6);
      rows.push(v.slice(2));
    }
    if (rows.length < N_PTS) throw new Error("ข้อมูลน้อยเกินไป (" + rows.length + " แถวที่อ่านได้)");
    var t0 = t[0];
    for (i = 0; i < t.length; i++) t[i] -= t0;
    return { t: t, rows: rows, skipped: skipped };
  }

  function logStats(t) {
    var n = t.length, minDt = Infinity, maxDt = 0, sum = 0, i;
    for (i = 1; i < n; i++) { var d = t[i] - t[i - 1]; if (d < minDt) minDt = d; if (d > maxDt) maxDt = d; sum += d; }
    return { n: n, durationS: t[n - 1], meanDtMs: 1000 * sum / (n - 1), minDtMs: 1000 * minDt, maxDtMs: 1000 * maxDt };
  }

  // Linear resampling to a uniform grid (numpy: np.arange(0, t_end, 1/fs) + np.interp).
  function toUniform(t, rows, fs) {
    fs = fs || FS;
    var n = t.length, tEnd = t[n - 1], step = 1 / fs, out = [], j = 0, k, c;
    for (k = 0; k * step < tEnd; k++) {
      var g = k * step;
      while (j < n - 2 && t[j + 1] <= g) j++;
      var t0 = t[j], t1 = t[j + 1], a = (t1 > t0) ? (g - t0) / (t1 - t0) : 0;
      if (a < 0) a = 0; if (a > 1) a = 1;
      var r = new Array(6);
      for (c = 0; c < 6; c++) r[c] = rows[j][c] + (rows[j + 1][c] - rows[j][c]) * a;
      out.push(r);
    }
    return out;
  }

  // Cut a uniform stream into 100-sample windows with the |gyro| peak at index PEAK_IDX.
  function segment(arr, opts) {
    opts = opts || {};
    var fs = opts.fs || FS, thr = (opts.thrDps != null) ? opts.thrDps : 150, refr = (opts.refractoryS != null) ? opts.refractoryS : 0.6;
    var smooth = opts.smooth || 3, n = arr.length, gn = new Array(n), i;
    for (i = 0; i < n; i++) gn[i] = Math.sqrt(arr[i][3] * arr[i][3] + arr[i][4] * arr[i][4] + arr[i][5] * arr[i][5]);
    if (smooth > 1) {                       // numpy convolve(mode='same') with zero padding, smooth = 3
      var sm = new Array(n), h = Math.floor(smooth / 2);
      for (i = 0; i < n; i++) {
        var s = 0;
        for (var q = -h; q <= h; q++) { var idx = i + q; if (idx >= 0 && idx < n) s += gn[idx]; }
        sm[i] = s / smooth;
      }
      gn = sm;
    }
    var minGap = Math.round(refr * fs), peaks = [];
    for (i = 1; i < n - 1; i++) {
      if (gn[i] >= gn[i - 1] && gn[i] > gn[i + 1] && gn[i] >= thr) {
        if (peaks.length && i - peaks[peaks.length - 1] < minGap) {
          if (gn[i] > gn[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = i;
          continue;
        }
        peaks.push(i);
      }
    }
    var windows = [], kept = [];
    peaks.forEach(function (p) {
      var a = p - PRE, b = p + POST;
      if (a < 0 || b > n) return;
      windows.push(arr.slice(a, b)); kept.push(p);
    });
    return { windows: windows, peaks: kept };
  }

  function rotationMatrices() {              // 24 proper rotations, same order as Python itertools
    var perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]], out = [];
    perms.forEach(function (perm) {
      for (var s = 0; s < 8; s++) {
        // python product((1,-1),repeat=3) order: first element varies slowest, 1 before -1
        var signs = [(s >> 2 & 1) ? -1 : 1, (s >> 1 & 1) ? -1 : 1, (s & 1) ? -1 : 1];
        var m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        for (var row = 0; row < 3; row++) m[row][perm[row]] = signs[row];
        var det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
        if (Math.round(det) === 1) out.push(m);
      }
    });
    return out;
  }

  function describeRotation(R) {
    var names = "xyz", parts = [];
    for (var i = 0; i < 3; i++) {
      var j = 0;
      for (var k = 1; k < 3; k++) if (Math.abs(R[i][k]) > Math.abs(R[i][j])) j = k;
      parts.push(names[i] + "<-(" + (R[i][j] > 0 ? "+" : "-") + names[j] + ")");
    }
    return parts.join(" ");
  }

  return { parseLog: parseLog, logStats: logStats, toUniform: toUniform, segment: segment,
           rotationMatrices: rotationMatrices, describeRotation: describeRotation, N_PTS: N_PTS, PEAK_IDX: PEAK_IDX };
})();
if (typeof module !== "undefined") module.exports = Stream;
