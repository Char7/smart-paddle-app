// Linear interpolation per IMU channel from T (100) steps to 128 steps.
// Numerically identical to analysis/benchmark/models_deep.py:resample_128.
(function (root) {
  "use strict";

  function resample128(win) {
    if (!Array.isArray(win) || win.length < 2) {
      throw new Error("resample128 requires at least 2 time steps");
    }
    var tLen = win.length;
    var nCh = win[0].length;
    var out = new Array(128);
    var scale = (tLen - 1) / 127.0;
    for (var i = 0; i < 128; i++) {
      var pos = i * scale;
      var lo = Math.floor(pos);
      var hi = lo + 1 < tLen ? lo + 1 : tLen - 1;
      var frac = Math.fround(pos - lo);
      var oneMinus = Math.fround(1.0 - frac);
      var row = new Array(nCh);
      var rLo = win[lo];
      var rHi = win[hi];
      for (var c = 0; c < nCh; c++) {
        row[c] = Math.fround(
          Math.fround(oneMinus * Math.fround(rLo[c])) +
          Math.fround(frac * Math.fround(rHi[c]))
        );
      }
      out[i] = row;
    }
    return out;
  }

  root.resample128 = resample128;
  root.Resample = { resample128: resample128 };
  if (typeof module !== "undefined") {
    module.exports = { resample128: resample128 };
  }
})(typeof window !== "undefined" ? window : globalThis);
