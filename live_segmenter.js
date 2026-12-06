// Streaming swing detector (Smart Ping Pong Paddle web app, task B3).
// Rows arrive one at a time ([time_us, sample, ax_g, ay_g, az_g, gx_dps, gy_dps, gz_dps]); they are resampled
// incrementally to a 100 Hz grid and Stream.segment (the proven offline segmenter) is re-run on a sliding buffer
// every 10 new grid points. A peak is emitted only once it is "confirmed": at least max(POST=45, refractory=60)
// grid points old, so no later/larger peak can replace it. Hence latency ~0.6-0.7 s after the peak.
//
// Time handling: time_us is a u32 (wraps every ~71.6 min). A drop > 2^31 is a wrap (unwrapped by +2^32);
// a smaller drop (board reset) or a gap > gapResetS (0.25 s; up to two lost 9-row BLE packets are interpolated over) calls reset(): buffer cleared, no interpolation
// across the discontinuity, resets++. peakIndex keeps counting across resets (monotone), lastEmitted is cleared.
// Peaks still unconfirmed when a reset happens are dropped (their window would straddle the discontinuity).
//
// Equality with offline (analysis/pipeline/sticks3_adapter.segment_stream on to_uniform): see
// tests/live_segmenter.test.js test_matches_offline_all_p2 (all 20 p2 files, exact peak lists).
// RESULT (bufferS=4): 19/20 files identical to offline. attack_p2_1 differs by ONE extra peak at grid index 991
// (n=996): smoothed |gyro| there is a real local max (157 dps >= 150) but offline drops it because its window
// (991+45 > n) runs off the end of the file; the live version, fed 1 s of flush rows, sees it. Cause is the
// file-end window rule, not buffer edges (bufferS=6 changes nothing). Resolved by controller ruling: test requires all offline peaks, allows only EOF-only extras.
var LiveSegmenter = (function () {
  var Stream = (typeof require !== "undefined") ? require("./stream.js") : window.Stream;
  var TWO32 = 4294967296, TWO31 = 2147483648, POST = 45;

  function LiveSegmenter(opts) {
    opts = opts || {};
    this.fs = opts.fs || 100;
    this.thrDps = (opts.thrDps != null) ? opts.thrDps : 150;
    this.refractoryS = (opts.refractoryS != null) ? opts.refractoryS : 0.6;
    this.smooth = opts.smooth || 3;
    this.bufferS = opts.bufferS || 4;
    this.gapResetS = (opts.gapResetS != null) ? opts.gapResetS : 0.25;
    this.confirm = Math.max(POST, Math.round(this.refractoryS * this.fs));
    this.minGap = Math.round(this.refractoryS * this.fs);
    this.resets = 0;
    this.base = 0;               // cumulative grid index of local grid point 0 of the current run
    this._clear();
  }

  LiveSegmenter.prototype._clear = function () {
    this.buf = [];               // last bufferS*fs grid points ([6] each)
    this.gk = 0;                 // local grid points produced since last reset
    this.sinceSeg = 0;
    this.prevRaw = null; this.wrapOff = 0;
    this.t0 = 0; this.prevT = 0; this.prevAbsT = 0; this.prevRow = null;
    this.lastEmitted = -Infinity;
  };

  LiveSegmenter.prototype.reset = function () {
    this.base += this.gk;
    this._clear();
  };

  LiveSegmenter.prototype.push = function (row) {
    var raw = row[0], c, out = [];
    if (this.prevRaw !== null) {
      var d = raw - this.prevRaw;
      if (d < 0) {
        if (-d > TWO31) this.wrapOff += TWO32;
        else { this.resets++; this.reset(); }
      }
    }
    var t = (raw + this.wrapOff) * 1e-6;
    if (this.prevRow !== null && t - this.prevAbsT > this.gapResetS) { this.resets++; this.reset(); t = raw * 1e-6; }
    this.prevRaw = raw; this.prevAbsT = t;
    var cur = new Array(6);
    for (c = 0; c < 6; c++) cur[c] = row[2 + c];
    if (this.prevRow === null) this.t0 = t;
    var tr = t - this.t0, step = 1 / this.fs, pushed = 0, g;
    while ((g = this.gk * step) <= tr) {
      var p = this.prevRow, pt = this.prevT, pt1 = tr, pt0 = pt, a, r;
      if (p === null || g >= pt1) r = cur.slice();          // first point / exact hit: take the row itself
      else {
        a = (pt1 > pt0) ? (g - pt0) / (pt1 - pt0) : 0;
        if (a < 0) a = 0; if (a > 1) a = 1;
        r = new Array(6);
        for (c = 0; c < 6; c++) r[c] = p[c] + (cur[c] - p[c]) * a;
      }
      this.buf.push(r);
      this.gk++; pushed++;
    }
    this.prevRow = cur; this.prevT = tr;
    var cap = Math.round(this.bufferS * this.fs);
    if (this.buf.length > cap) this.buf.splice(0, this.buf.length - cap);
    this.sinceSeg += pushed;
    if (this.sinceSeg >= 10) { this.sinceSeg = 0; this._detect(out); }
    return out;
  };

  LiveSegmenter.prototype._detect = function (out) {
    var n = this.buf.length;
    if (n < Stream.N_PTS) return;
    var res = Stream.segment(this.buf, { fs: this.fs, thrDps: this.thrDps, refractoryS: this.refractoryS, smooth: this.smooth });
    var offset = this.base + this.gk - n, latest = this.base + this.gk - 1;
    for (var i = 0; i < res.peaks.length; i++) {
      var p = offset + res.peaks[i];
      if (p <= this.lastEmitted) continue;
      if (p > latest - this.confirm) continue;
      if (this.lastEmitted !== -Infinity && p - this.lastEmitted < this.minGap) continue;
      var win = res.windows[i], gp = 0, ap = 0;
      for (var k = 0; k < win.length; k++) {
        var w = win[k], gm = Math.sqrt(w[3] * w[3] + w[4] * w[4] + w[5] * w[5]), am = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
        if (gm > gp) gp = gm; if (am > ap) ap = am;
      }
      this.lastEmitted = p;
      out.push({ win: win, peakIndex: p, tS: p / this.fs, gyroPeak: gp, accPeak: ap });
    }
  };

  return LiveSegmenter;
})();
if (typeof module !== "undefined") module.exports = LiveSegmenter;
