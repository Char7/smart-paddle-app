// CheerPlayer: plays one short encouragement clip through the same AudioContext as the tick beep.
// play(url) never throws: it resolves true when the clip started, false when it could not play (muted, no audio,
// network or decode failure, or stopped while loading). onended fires when a clip ends by itself, not after stop().
var CheerPlayer = (function () {
  "use strict";

  function CheerPlayer(getCtx, fetchFn) {
    this.getCtx = getCtx;
    this.fetchFn = fetchFn || (typeof fetch === "function" ? fetch.bind(typeof window !== "undefined" ? window : undefined) : null);
    this.muted = false;
    this.onended = null;
    this.buffers = Object.create(null); // url -> decoded AudioBuffer
    this.src = null;
    this.token = 0; // bumped by stop()/new play(): an older load that finishes late must not start
  }

  function decode(ctx, bytes) {
    // promise form first; old Safari only has the callback form
    return new Promise(function (resolve, reject) {
      var r = ctx.decodeAudioData(bytes, resolve, reject);
      if (r && typeof r.then === "function") r.then(resolve, reject);
    });
  }

  CheerPlayer.prototype.stop = function () {
    this.token++;
    var s = this.src;
    this.src = null;
    if (s) {
      s.onended = null;
      try { s.stop(); } catch (e) { /* already stopped */ }
    }
  };

  CheerPlayer.prototype.setMuted = function (m) {
    this.muted = !!m;
    if (this.muted) this.stop();
  };

  CheerPlayer.prototype.play = function (url) {
    var self = this;
    if (this.muted) return Promise.resolve(false);
    this.stop();
    var my = this.token;
    var ctx;
    try { ctx = this.getCtx(); } catch (e) { return Promise.resolve(false); }
    if (!ctx || !this.fetchFn) return Promise.resolve(false);
    var load = this.buffers[url]
      ? Promise.resolve(this.buffers[url])
      : Promise.resolve().then(function () { return self.fetchFn(url); })
        .then(function (r) { if (!r || !r.ok) throw new Error("HTTP"); return r.arrayBuffer(); })
        .then(function (bytes) { return decode(ctx, bytes); })
        .then(function (buf) { self.buffers[url] = buf; return buf; });
    return load.then(function (buf) {
      if (my !== self.token || self.muted) return false;
      if (ctx.state !== "running" && typeof ctx.resume === "function") { try { ctx.resume(); } catch (e) { /* ignore */ } }
      var s = ctx.createBufferSource();
      s.buffer = buf;
      s.connect(ctx.destination);
      s.onended = function () {
        if (self.src === s) { self.src = null; if (typeof self.onended === "function") self.onended(); }
      };
      self.src = s;
      s.start(0);
      return true;
    }).catch(function () { return false; });
  };

  return CheerPlayer;
})();
if (typeof module !== "undefined") { module.exports = CheerPlayer; module.exports.CheerPlayer = CheerPlayer; }
