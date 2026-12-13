// เลือกคลิปเสียงให้กำลังใจหลังแต่ละสวิง (บริสุทธิ์ ไม่แตะ DOM / localStorage / เสียง / เวลาจริง)
// สถานะทั้งหมดอยู่ในอ็อบเจ็กต์ Encourager เวลารับจากอาร์กิวเมนต์ nowMs เท่านั้น ตัวสุ่มรับจาก opts.rng
// กติกาตาม spec 5.3: ไม่พูดทับ, เว้น 6000 ms (streak5/streak10/best เว้น 3000 ms), good โอกาส 0.35, ถุงสุ่มไม่ซ้ำ
var Encourage = (function () {
  var GAP_MS = 6000;
  var GAP_FAST_MS = 3000;
  var START_DELAY_MS = 1000;
  var KEEP_GOING_MS = 20000;
  var GOOD_PROB = 0.35;
  // ลำดับความสำคัญจากสูงไปต่ำ; กลุ่มที่เว้น 3 วินาที
  var PRIORITY = ["best", "streak10", "streak5", "comeback", "streak3", "first_good", "miss_soft", "good"];
  var FAST_GAP = { best: true, streak10: true, streak5: true };

  function isTime(n) { return typeof n === "number" && isFinite(n); }

  function unit(rng) {
    var r = rng();
    return r >= 0 && r < 1 ? r : 0; // ค่านอกช่วง/NaN จาก rng ที่กำหนดเอง ถือเป็น 0 (ไม่ให้ดัชนีเพี้ยน)
  }

  // ถุงสุ่มของ 1 กลุ่ม: สลับลำดับแล้วหยิบจนหมดก่อนสลับใหม่ และคลิปแรกของถุงใหม่ไม่ซ้ำคลิปสุดท้ายของถุงเก่า
  // state = {order, pos, last} ที่เก็บไว้ได้; รับสถานะที่เก่า/เสียหายได้โดยไม่ throw
  // (id ที่ไม่อยู่ใน ids แล้วถูกทิ้ง, id ใหม่ต่อท้ายของที่ยังไม่ได้หยิบ, ใช้ไม่ได้เลย = เริ่มถุงใหม่)
  function Bag(ids, rng, state) {
    if (typeof rng !== "function") rng = Math.random;
    var all = [], inAll = Object.create(null), i; // อ็อบเจ็กต์ไร้ prototype: id ชื่อ constructor/__proto__ ใช้ได้
    for (i = 0; i < (ids || []).length; i++) {
      if (typeof ids[i] === "string" && !inAll[ids[i]]) { inAll[ids[i]] = true; all.push(ids[i]); }
    }
    var order = [], pos = 0, last = null;

    function restore(st) {
      if (!st || typeof st !== "object" || !Array.isArray(st.order)) return;
      var p = st.pos;
      if (typeof p !== "number" || Math.floor(p) !== p || p < 0 || p > st.order.length) return;
      var seen = Object.create(null), used = [], rest = [], k, id;
      for (k = 0; k < st.order.length; k++) {
        id = st.order[k];
        if (typeof id !== "string" || !inAll[id] || seen[id]) continue;
        seen[id] = true;
        (k < p ? used : rest).push(id);
      }
      if (!used.length && !rest.length) return; // ไม่เหลืออะไรใช้ได้ → ถุงเปล่า สลับใหม่ตอนหยิบ
      for (k = 0; k < all.length; k++) if (!seen[all[k]]) rest.push(all[k]);
      order = used.concat(rest);
      pos = used.length;
      if (typeof st.last === "string" && inAll[st.last]) last = st.last;
    }
    restore(state);

    function reshuffle() {
      order = all.slice();
      for (var j = order.length - 1; j > 0; j--) {
        var m = Math.floor(unit(rng) * (j + 1));
        var t = order[j]; order[j] = order[m]; order[m] = t;
      }
      // คลิปแรกของถุงใหม่ห้ามซ้ำคลิปที่เพิ่งพูด (สลับกับคลิปท้ายถุง ไม่ใช้ rng เพิ่ม)
      if (order.length > 1 && order[0] === last) {
        var z = order.length - 1;
        var u = order[0]; order[0] = order[z]; order[z] = u;
      }
      pos = 0;
    }

    return {
      next: function () {
        if (!all.length) return null;
        if (pos >= order.length) reshuffle();
        last = order[pos++];
        return last;
      },
      getState: function () { return { order: order.slice(), pos: pos, last: last }; }
    };
  }

  // clips: [{id, group, file}]; opts: {rng, demo, bestScore, bagState}
  function create(clips, opts) {
    opts = opts || {};
    var rng = typeof opts.rng === "function" ? opts.rng : Math.random;
    var demo = opts.demo === true;
    var bestScore = typeof opts.bestScore === "number" && isFinite(opts.bestScore) ? opts.bestScore : null;
    var saved = opts.bagState && typeof opts.bagState === "object" && !Array.isArray(opts.bagState) ? opts.bagState : {};
    var hasOwn = Object.prototype.hasOwnProperty;

    var byId = Object.create(null), groupIds = Object.create(null), groups = [];
    (clips || []).forEach(function (c) {
      if (!c || typeof c.id !== "string" || typeof c.group !== "string" || byId[c.id]) return;
      byId[c.id] = c;
      if (!groupIds[c.group]) { groupIds[c.group] = []; groups.push(c.group); }
      groupIds[c.group].push(c.id);
    });
    var bags = Object.create(null); // สร้างตอนสร้าง Encourager แต่ยังไม่สลับ (ไม่ใช้ rng จนกว่าจะหยิบ)
    groups.forEach(function (g) { bags[g] = Bag(groupIds[g], rng, hasOwn.call(saved, g) ? saved[g] : null); });

    var playing = false;
    var s; // สถานะรอบฝึก
    function resetRound(nowMs) {
      s = {
        startMs: isTime(nowMs) ? nowMs : null,
        lastSwingMs: isTime(nowMs) ? nowMs : null,
        lastSpokeMs: null,
        startDone: false, keepGoingDone: false,
        streak: 0, missRun: 0, missSoft: 0, anyCorrect: false, bestSpoken: false
      };
    }
    resetRound(null);

    function pick(group, nowMs) {
      var bag = bags[group];
      var id = bag ? bag.next() : null;
      if (id === null) return null;
      s.lastSpokeMs = nowMs;
      return byId[id];
    }
    function cooledDown(group, nowMs) {
      if (s.lastSpokeMs === null) return true;
      return nowMs - s.lastSpokeMs >= (FAST_GAP[group] ? GAP_FAST_MS : GAP_MS);
    }

    return {
      start: function (nowMs) { resetRound(nowMs); },

      setPlaying: function (p) { playing = p === true; },

      // เหตุการณ์ที่เกิดพร้อมกันเลือกตัวสำคัญที่สุดตัวเดียว (PRIORITY); ถ้าตัวนั้นติดช่วงเว้น/ไม่มีกลุ่มคลิป = null
      // ไม่ตกไปใช้เหตุการณ์ที่สำคัญน้อยกว่าในสวิงเดียวกัน (กันพูดถี่เกินกติกา)
      // nowMs ที่ไม่ใช่ตัวเลขจำกัด: ข้ามทั้งสวิง (null) ไม่แตะตัวนับ/ตัวจับเวลา
      swing: function (info, nowMs) {
        if (!isTime(nowMs)) return null;
        var correct = !!info && info.correct === true;
        var live = info && typeof info.liveScore === "number" && isFinite(info.liveScore) ? info.liveScore : null;
        var ev = {};
        s.lastSwingMs = nowMs;
        s.keepGoingDone = false;
        // อัปเดตตัวนับเสมอ แม้ไม่พูด (กำลังเล่นคลิป/ติดช่วงเว้น)
        if (correct) {
          var prevMiss = s.missRun;
          s.streak++; s.missRun = 0; s.missSoft = 0;
          if (!demo && bestScore !== null && live !== null && live > bestScore && !s.bestSpoken) ev.best = true;
          if (s.streak === 10) ev.streak10 = true;
          if (s.streak === 5) ev.streak5 = true;
          if (prevMiss >= 3) ev.comeback = true;
          if (s.streak === 3) ev.streak3 = true;
          if (!s.anyCorrect) ev.first_good = true;
          s.anyCorrect = true;
          ev.good = true;
        } else {
          s.streak = 0; s.missRun++; s.missSoft++;
          if (s.missSoft === 3) { s.missSoft = 0; ev.miss_soft = true; }
        }
        if (playing) return null;
        var top = null;
        for (var i = 0; i < PRIORITY.length; i++) if (ev[PRIORITY[i]]) { top = PRIORITY[i]; break; }
        if (top === null) return null;
        if (!bags[top]) { if (top === "best") s.bestSpoken = true; return null; }
        if (!cooledDown(top, nowMs)) return null;
        if (top === "good" && !(rng() < GOOD_PROB)) return null;
        var clip = pick(top, nowMs);
        if (clip && top === "best") s.bestSpoken = true;
        return clip;
      },

      // เรียกทุก ~500 ms: start (1 วินาทีหลังเริ่ม ถ้ายังไม่เคยพูด) และ keep_going (เงียบ 20 วินาที ครั้งเดียวต่อช่วงเงียบ)
      tick: function (nowMs) {
        if (!isTime(nowMs)) return null;
        if (playing || s.startMs === null) return null;
        if (!s.startDone && s.lastSpokeMs === null && nowMs - s.startMs >= START_DELAY_MS) {
          if (!bags.start) { s.startDone = true; return null; }
          s.startDone = true;
          return pick("start", nowMs);
        }
        if (!s.keepGoingDone && nowMs - s.lastSwingMs >= KEEP_GOING_MS) {
          if (!bags.keep_going) { s.keepGoingDone = true; return null; }
          if (!cooledDown("keep_going", nowMs)) return null;
          s.keepGoingDone = true;
          return pick("keep_going", nowMs);
        }
        return null;
      },

      // สถานะถุงทุกกลุ่ม (JSON ได้) สำหรับ localStorage smartpaddle.cheerBags
      bagState: function () {
        var out = Object.create(null);
        groups.forEach(function (g) { out[g] = bags[g].getState(); });
        return out;
      }
    };
  }

  return { Bag: Bag, create: create };
})();
if (typeof module !== "undefined") module.exports = Encourage;
