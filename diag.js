// Connection diagnostics: records WHEN data stops flowing so a field test can tell the three failure modes apart.
//   1. link dead      : no "# stats" status line from the board for > STALE_INFO_S (board sends one every 5 s, strokes or not)
//   2. notify lost    : status lines still arrive, but the board's own stroke counter (# ai_stats strokes=) grew more than
//                       the number of stroke packets this page received
//   3. board stalled  : status lines arrive, board stroke counter not growing (only the player can tell if they were hitting)
// Pure logic (no DOM): works in the browser (global Diag) and in Node (module.exports). The event log is persisted through an
// optional storage object so it survives the page refresh that users do to recover.
(function (root) {
  var STALE_INFO_S = 12;          // 2+ missed 5-second status lines
  var KEY = "smartpaddle.diag.v1";
  var MAX_EVENTS = 300;

  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function clock(ms) {
    var d = new Date(ms);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function num(re, text) { var m = re.exec(text); return m ? Number(m[1]) : null; }

  function create(opts) {
    opts = opts || {};
    var now = typeof opts.now === "function" ? opts.now : Date.now;
    var storage = opts.storage || null;
    var maxEvents = opts.maxEvents || MAX_EVENTS;
    var events = [];
    var link = null; // state of the current connection; null = not connected

    try {
      var raw = storage && storage.getItem(KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) events = parsed.filter(function (e) { return e && typeof e.t === "number" && typeof e.msg === "string"; });
    } catch (_) { events = []; }

    function save() {
      try { if (storage) storage.setItem(KEY, JSON.stringify(events)); } catch (_) { /* full / private mode: keep in memory */ }
    }
    function log(msg) {
      events.push({ t: now(), msg: msg });
      if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
      save();
    }

    function connected(label) {
      var t = now();
      link = {
        at: t, lastInfoAt: t, lastStrokeAt: null, infoCount: 0, rxStrokes: 0, lastStrokeId: null,
        boardStrokes: null, baseBoard: null, baseRx: 0, drop: null, mtu: null,
        stalled: false, missing: 0, missingPrev: 0, missingLogged: false
      };
      log("เชื่อมต่อสำเร็จ" + (label ? " (" + label + ")" : ""));
    }

    function disconnected(byUser) {
      if (!link) { log(byUser ? "ผู้ใช้กดยกเลิกเชื่อมต่อ" : "ลิงก์หลุด (ไม่ได้เชื่อมต่ออยู่)"); return; }
      var t = now();
      var s = Math.round((t - link.at) / 1000);
      log((byUser ? "ผู้ใช้กดยกเลิกเชื่อมต่อ" : "ลิงก์หลุด (gattserverdisconnected)") + " หลังต่ออยู่ " + s + " วิ, รับสถานะ " + link.infoCount + " ครั้ง, รับสวิง " + link.rxStrokes + " ครั้ง");
      link = null;
    }

    // a connection attempt failed (possibly after notifications had already started): log why and forget the half-made link
    function abort(msg) { log(msg); link = null; }

    function info(text) {
      if (!link) return;
      var t = now();
      link.lastInfoAt = t;
      link.infoCount++;
      if (link.stalled) { link.stalled = false; log("สถานะจากบอร์ดกลับมาแล้ว"); }
      var s = String(text);
      var mtu = /^#\s*stats\b/.test(s) ? num(/\bmtu=(\d+)/, s) : null;
      if (mtu !== null) {
        if (link.mtu !== null && link.mtu !== mtu) log("MTU เปลี่ยน " + link.mtu + " → " + mtu);
        link.mtu = mtu;
      }
      if (!/^#\s*ai_stats\b/.test(s)) return;
      var strokes = num(/\bstrokes=(\d+)/, s);
      var drop = num(/\bdrop=(\d+)/, s);
      if (drop !== null) link.drop = drop;
      if (strokes === null) return;
      if (link.boardStrokes !== null && strokes < link.boardStrokes) {
        log("ตัวนับสวิงของบอร์ดลดลง " + link.boardStrokes + " → " + strokes + " (บอร์ดรีสตาร์ท?) ตั้งฐานนับใหม่");
        link.baseBoard = null;
      }
      link.boardStrokes = strokes;
      if (link.baseBoard === null) { link.baseBoard = strokes; link.baseRx = link.rxStrokes; link.missing = 0; link.missingPrev = 0; return; }
      var missing = Math.max(0, (strokes - link.baseBoard) - (link.rxStrokes - link.baseRx));
      link.missingPrev = link.missing;
      link.missing = missing;
      // one status line can overtake the notify of a stroke finished milliseconds earlier; only a gap seen twice in a row is real
      if (missing >= 1 && link.missingPrev >= 1 && !link.missingLogged) {
        link.missingLogged = true;
        log("สวิงหาย: บอร์ดนับ " + (strokes - link.baseBoard) + " แต่เว็บรับ " + (link.rxStrokes - link.baseRx) + " (ขาด " + missing + ")");
      } else if (missing === 0 && link.missingLogged) {
        link.missingLogged = false;
        log("ตัวนับสวิงบอร์ดกับเว็บตรงกันแล้ว");
      }
    }

    function stroke(pkt) {
      if (!link) return;
      var t = now();
      link.rxStrokes++;
      link.lastStrokeAt = t;
      if (pkt && typeof pkt.strokeId === "number") link.lastStrokeId = pkt.strokeId;
    }

    // call about once a second: notices a stalled link even when nothing at all arrives
    function tick() {
      if (!link) return;
      var sinceInfo = (now() - link.lastInfoAt) / 1000;
      if (!link.stalled && sinceInfo > STALE_INFO_S) {
        link.stalled = true;
        log("ไม่ได้รับสถานะจากบอร์ดนาน " + Math.round(sinceInfo) + " วิ ทั้งที่หน้าจอยังแสดงว่าเชื่อมต่อ (ลิงก์ค้างเงียบ)");
      }
    }

    function note(msg) { log(msg); }

    function verdict() {
      if (!link) return { code: "off", text: "ยังไม่ได้เชื่อมต่อ" };
      var sinceInfo = (now() - link.lastInfoAt) / 1000;
      if (sinceInfo > STALE_INFO_S) return { code: "link_dead", text: "ลิงก์ค้าง: ไม่ได้รับสถานะจากบอร์ดมา " + Math.round(sinceInfo) + " วินาที" };
      if (link.missing >= 1 && link.missingPrev >= 1) return { code: "notify_lost", text: "สวิงหายระหว่างส่ง: บอร์ดนับมากกว่าที่เว็บรับ " + link.missing + " ครั้ง" };
      return { code: "ok", text: "ปกติ: ยังได้รับสถานะจากบอร์ดต่อเนื่อง" };
    }

    function snapshot() {
      var t = now();
      var v = verdict();
      return {
        connected: !!link,
        verdict: v.code,
        verdictText: v.text,
        linkAgeS: link ? Math.round((t - link.at) / 1000) : null,
        sinceInfoS: link ? Math.round((t - link.lastInfoAt) / 1000) : null,
        sinceStrokeS: link && link.lastStrokeAt !== null ? Math.round((t - link.lastStrokeAt) / 1000) : null,
        infoCount: link ? link.infoCount : 0,
        rxStrokes: link ? link.rxStrokes : 0,
        boardStrokes: link && link.baseBoard !== null ? link.boardStrokes - link.baseBoard : null,
        missing: link ? link.missing : 0,
        drop: link ? link.drop : null,
        mtu: link ? link.mtu : null,
        lastStrokeId: link ? link.lastStrokeId : null
      };
    }

    function toText(extra) {
      var lines = ["SmartPaddle connection log" + (extra ? " · " + extra : "")];
      if (!events.length) lines.push("(ยังไม่มีบันทึก)");
      for (var i = 0; i < events.length; i++) lines.push(clock(events[i].t) + "  " + events[i].msg);
      return lines.join("\n");
    }

    function clear() { events = []; save(); }
    function list() { return events.slice(); }

    return { connected: connected, disconnected: disconnected, abort: abort, info: info, stroke: stroke, tick: tick, note: note,
             verdict: verdict, snapshot: snapshot, toText: toText, clear: clear, list: list };
  }

  var api = { create: create, STALE_INFO_S: STALE_INFO_S, STORAGE_KEY: KEY };
  if (typeof module !== "undefined") module.exports = api;
  root.Diag = api;
})(typeof window !== "undefined" ? window : globalThis);
