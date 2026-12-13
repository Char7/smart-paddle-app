// Tick: short feedback beep after each swing (high = correct, low = not the target).
// Web Audio only; never throws when AudioContext is missing or blocked.
var Tick = (function () {
  "use strict";
  var FREQ_OK = 1100, FREQ_BAD = 800, DUR = 0.08, PEAK = 0.15;

  function defaultCtx() {
    var g = (typeof window !== "undefined") ? window : null;
    var AC = g && (g.AudioContext || g.webkitAudioContext);
    return AC ? new AC() : null;
  }

  function Tick(makeCtx) {
    this.makeCtx = makeCtx || defaultCtx;
    this.ctx = null;
    this.muted = false;
    this.duck = false; // true while a cheer clip plays: beeps at half volume
  }

  function resumeIfNeeded(c) {
    if (c && c.state !== "running" && typeof c.resume === "function") {
      var p = c.resume();
      if (p && typeof p.catch === "function") p.catch(function () {});
    }
  }

  // Call inside a click/tap handler: browsers only allow audio after a user gesture.
  Tick.prototype.unlock = function () {
    try {
      if (!this.ctx) this.ctx = this.makeCtx() || null;
      resumeIfNeeded(this.ctx);
    } catch (e) { this.ctx = null; }
  };

  Tick.prototype.setMuted = function (m) { this.muted = !!m; };
  Tick.prototype.setDuck = function (on) { this.duck = !!on; };

  Tick.prototype.beep = function (correct) {
    if (this.muted || !this.ctx) return;
    try {
      var c = this.ctx;
      resumeIfNeeded(c); // context may have been suspended again after unlock (iOS interruptions)
      var t = c.currentTime || 0;
      var osc = c.createOscillator(), g = c.createGain();
      osc.type = "sine";
      osc.frequency.value = correct ? FREQ_OK : FREQ_BAD;
      // quick fade in and out so the beep does not click
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(this.duck ? PEAK * 0.5 : PEAK, t + 0.008);
      g.gain.linearRampToValueAtTime(0, t + DUR);
      osc.connect(g);
      g.connect(c.destination);
      osc.start(t);
      osc.stop(t + DUR);
    } catch (e) { /* audio is optional */ }
  };

  return Tick;
})();
if (typeof module !== "undefined") { module.exports = Tick; module.exports.Tick = Tick; }
