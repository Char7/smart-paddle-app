// App wiring: BLE rows (or ?replay=<fixture>) -> LiveSegmenter -> RandomForest -> Thai advice -> speech.
// Pure helpers (csvEscape, buildCsv, localSummaryText) are exported for Node tests.
var CSV_HEADER = "index,time_s,player,target,predicted,confidence,gyro_peak_dps,acc_peak_g,advice";

function csvEscape(v) {
  var s = String(v === null || v === undefined ? "" : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function buildCsv(strokes) {
  var lines = [CSV_HEADER];
  strokes.forEach(function (s) {
    lines.push([s.index, s.timeS.toFixed(2), s.player, s.target || "", s.tech, s.conf.toFixed(2),
      s.gyroPeak.toFixed(1), s.accPeak.toFixed(2), s.advice].map(csvEscape).join(","));
  });
  return lines.join("\r\n") + "\r\n";
}

// Local (Edge) summary: counts per technique and mean power (gyro peak). No network.
function localSummaryText(stats, names) {
  if (!stats.n) return "ยังไม่มีข้อมูลช็อต";
  var out = ["ทั้งหมด " + stats.n + " ช็อต"];
  Object.keys(stats.byTech).forEach(function (t) {
    var g = stats.byTech[t].gyro, m = g.reduce(function (a, b) { return a + b; }, 0) / g.length;
    out.push((names[t] || t) + ": " + g.length + " ครั้ง แรงเฉลี่ย " + Math.round(m) + " องศา/วินาที");
  });
  return out.join("\n");
}

if (typeof module !== "undefined") module.exports = { CSV_HEADER: CSV_HEADER, csvEscape: csvEscape, buildCsv: buildCsv, localSummaryText: localSummaryText };

if (typeof document !== "undefined") (function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var NO_BLE_MSG = "เบราว์เซอร์นี้ใช้บลูทูธไม่ได้ ใช้ Chrome บน Android หรือแอป Bluefy บน iPhone";
  var NO_THAI_VOICE_MSG = "เครื่องนี้ไม่มีเสียงภาษาไทย: ตั้งค่า > ภาษา > เอาต์พุตการอ่านออกเสียง > ติดตั้งภาษาไทย";

  var state = window.__app = { model: null, stats: null, strokes: [], lost: 0, resets: 0 };
  var rules = null, R = null, seg = null, ble = null, voice = null, voiceInited = false;
  var lostBase = 0, rowTimes = [], startMs = Date.now(), replayTimer = null;

  function resetSession() {
    state.stats = new Coach.SessionStats(rules ? rules.low_conf : 0.45);
    state.strokes = [];
    seg = new LiveSegmenter();
    $("tbl").querySelector("tbody").innerHTML = "";
    $("lastTech").textContent = "-"; $("lastConf").textContent = "-"; $("lastPower").textContent = "-";
    $("lastMsg").textContent = "รอการตีลูกแรก"; $("summaryText").textContent = "";
    startMs = Date.now();
    lostBase = 0; state.lost = 0; $("lost").textContent = 0;
    if (ble) ble.counter = new PacketCounter();
  }

  function setVoiceMsg(msg) {
    var el = $("voiceMsg");
    el.textContent = msg || ""; el.hidden = !msg;
  }

  function onStroke(stroke) {
    var res = Coach.classify(state.model, stroke, R);
    var player = $("player").value, target = $("target").value;
    var advice, tech = res.tech;
    if (tech === null) { $("lastMsg").textContent = "ยังดูไม่ออกว่าเป็นท่าไหน ลองสวิงให้เต็มวงอีกครั้ง"; return; }
    advice = Coach.adviceFor({ tech: tech, conf: res.conf, gyroPeak: stroke.gyroPeak }, state.stats, target, rules);
    state.stats.add({ tech: tech, conf: res.conf, gyroPeak: stroke.gyroPeak, accPeak: stroke.accPeak });
    var rec = { index: state.strokes.length + 1, timeS: stroke.tS, player: player, target: target, tech: tech,
      conf: res.conf, gyroPeak: stroke.gyroPeak, accPeak: stroke.accPeak, advice: advice };
    state.strokes.push(rec);
    var name = rules.names[tech] || tech;
    $("lastTech").textContent = name;
    $("lastConf").textContent = Math.round(res.conf * 100) + "%";
    $("lastPower").textContent = Math.round(stroke.gyroPeak) + " องศา/วินาที";
    $("lastMsg").textContent = advice;
    var tr = document.createElement("tr");
    [rec.index, name, Math.round(res.conf * 100) + "%", Math.round(stroke.gyroPeak)].forEach(function (v) {
      var td = document.createElement("td"); td.textContent = v; tr.appendChild(td);
    });
    var tb = $("tbl").querySelector("tbody"); tb.insertBefore(tr, tb.firstChild);
    if (voice) voice.say(advice);
  }

  function feedRows(rows) {
    var now = Date.now();
    for (var i = 0; i < rows.length; i++) {
      rowTimes.push(now);
      var strokes = seg.push(rows[i]);
      for (var j = 0; j < strokes.length; j++) onStroke(strokes[j]);
    }
    state.resets = seg.resets;
    if (ble) { state.lost = lostBase + ble.counter.lost; $("lost").textContent = state.lost; }
  }

  setInterval(function () {
    var now = Date.now();
    while (rowTimes.length && now - rowTimes[0] > 2000) rowTimes.shift();
    $("rate").textContent = Math.round(rowTimes.length / 2);
  }, 500);

  async function initVoice(prime) {
    if (voiceInited) return;
    voiceInited = true;
    if (prime && window.speechSynthesis && typeof SpeechSynthesisUtterance !== "undefined") {
      try { var u0 = new SpeechSynthesisUtterance(" "); u0.volume = 0; window.speechSynthesis.speak(u0); } catch (_) { /* ignore */ }
    }
    voice = new Voice();
    voice.onLate = function () { setVoiceMsg(""); }; // เสียงไทยโหลดช้ากว่า 2 วินาที: ล้างข้อความเตือน และพูดได้ตั้งแต่ตอนนี้
    voice.setMuted($("mute").checked);
    var r = await voice.init();
    if (r.ok && prime) voice.say("เชื่อมต่อแล้ว");
    if (!r.ok) {
      setVoiceMsg(r.message || NO_THAI_VOICE_MSG);
    }
  }

  function onInfo(text) {
    var p = parseInfoText(text);
    if (p.battPct !== undefined) $("batt").textContent = p.battPct + "%" + (p.battMv !== undefined ? " (" + p.battMv + " mV)" : "");
    else if (p.battMv !== undefined) $("batt").textContent = p.battMv + " mV";
  }

  async function connect() {
    if (!PaddleBLE.isSupported()) { $("connStatus").textContent = NO_BLE_MSG; return; }
    if ($("btnConnect").disabled) return;
    $("btnConnect").disabled = true;
    initVoice(true); // started synchronously inside the click = user gesture; primes speech once voices load
    if (ble) { lostBase += ble.counter.lost; try { ble.disconnect(); } catch (_) { /* ignore */ } }
    var mine = ble = new PaddleBLE();
    $("connStatus").textContent = "กำลังเชื่อมต่อ...";
    try {
      await mine.connect(function (rows) { if (ble === mine) feedRows(rows); }, onInfo, function () {
        if (ble !== mine) return;
        $("connStatus").textContent = "หลุดการเชื่อมต่อ กดเชื่อมต่อใหม่";
        $("btnConnect").disabled = false;
      });
      $("connStatus").textContent = "เชื่อมต่อแล้ว";
    } catch (e) {
      console.error("BLE connect failed:", e);
      try { mine.disconnect(); } catch (_) { /* ignore */ }
      if (ble === mine) { lostBase += mine.counter.lost; ble = null; }
      $("connStatus").textContent = "ยกเลิกการเชื่อมต่อ หรือไม่พบไม้ ลองกดเชื่อมต่อใหม่";
      $("btnConnect").disabled = false;
    }
  }

  function startReplay(name) {
    if (!/^[A-Za-z0-9_.-]+\.json$/.test(name)) { $("connStatus").textContent = "ชื่อไฟล์ replay ไม่ถูกต้อง"; return; }
    $("btnConnect").disabled = true;
    $("connStatus").textContent = "โหมดเล่นซ้ำ: " + name;
    fetch("tests/fixtures/" + name).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (fx) {
      var rows = fx.rows.slice(), last = rows[rows.length - 1];
      for (var k = 1; k <= 100; k++) { // flush: 1 s of rest so the last swing is confirmed
        rows.push([(last[0] + k * 10000) % 4294967296, (last[1] + k) % 65536, 0, 0, 1, 0, 0, 0]);
      }
      var pos = 0;
      replayTimer = setInterval(function () {
        feedRows(rows.slice(pos, pos + 10)); pos += 10;
        if (pos >= rows.length) {
          clearInterval(replayTimer);
          $("connStatus").textContent = "เล่นซ้ำจบแล้ว (" + state.strokes.length + " ช็อต)";
          state.replayDone = true;
        }
      }, 100);
    }).catch(function (e) { $("connStatus").textContent = "โหลดไฟล์ replay ไม่ได้: " + e.message; });
  }

  function exportCsv() {
    var blob = new Blob(["﻿" + buildCsv(state.strokes)], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "paddle_session_" + $("player").value + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  window.exportCsv = exportCsv;

  function setCalStatus() {
    var m = state.model;
    $("modelVer").textContent = m.version;
    $("calStatus").textContent = (m.axis_map && m.calibration)
      ? "สอบเทียบแกนแล้ว (" + m.calibration.status + ")"
      : (m.axis_map ? "สอบเทียบแกนแล้ว" : "ยังไม่สอบเทียบแกน — ผลทายยังไม่น่าเชื่อถือ");
  }

  async function boot() {
    if (!PaddleBLE.isSupported()) {
      $("connStatus").textContent = NO_BLE_MSG;
      $("bleMsg").textContent = NO_BLE_MSG; $("bleMsg").hidden = false;
    }
    try {
      var rs = await Promise.all([fetch("model.json"), fetch("coach_rules.json")]);
      if (!rs[0].ok || !rs[1].ok) throw new Error("HTTP " + rs[0].status + "/" + rs[1].status);
      state.model = await rs[0].json(); rules = await rs[1].json();
    } catch (e) {
      $("connStatus").textContent = "โหลดโมเดลไม่ได้: " + e.message + " (ต้องเปิดผ่านเซิร์ฟเวอร์ ไม่ใช่เปิดไฟล์ตรง)";
      $("btnConnect").disabled = true; return;
    }
    R = state.model.axis_map || null;
    setCalStatus();
    resetSession();
    if (PaddleBLE.isSupported()) $("btnConnect").disabled = false;
    var rp = new URLSearchParams(location.search).get("replay");
    if (rp) { initVoice(); startReplay(rp); }
  }

  $("btnConnect").addEventListener("click", connect);
  $("mute").addEventListener("change", function () { if (voice) voice.setMuted($("mute").checked); });
  var CLOUD_URL_KEY = "smartpaddle.cloudUrl", CLOUD_ON_KEY = "smartpaddle.cloudOn";
  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } }
  $("cloudUrl").value = lsGet(CLOUD_URL_KEY) || "";
  $("cloudOn").checked = lsGet(CLOUD_ON_KEY) === "1";
  $("cloudUrl").addEventListener("change", function () { lsSet(CLOUD_URL_KEY, $("cloudUrl").value.trim()); });
  $("cloudOn").addEventListener("change", function () { lsSet(CLOUD_ON_KEY, $("cloudOn").checked ? "1" : "0"); });
  $("btnSummary").addEventListener("click", async function () {
    var names = rules ? rules.names : {};
    var local = localSummaryText(state.stats, names);
    var url = $("cloudUrl").value.trim();
    if (!$("cloudOn").checked || !url || !state.stats.n) { $("summaryText").textContent = local; return; }
    $("summaryText").textContent = local + "\n\nกำลังขอสรุปจาก Cloud AI...";
    var payload = state.stats.summary($("player").value, Math.round((Date.now() - startMs) / 1000), state.model.version);
    var r = await requestSummary(url, payload);
    if (r.ok) {
      $("summaryText").textContent = local + "\n\nสรุปจาก Cloud AI (Gemini):\n" + r.text;
      if (voice) voice.say(r.text);
    } else {
      $("summaryText").textContent = "ใช้คลาวด์ไม่ได้ตอนนี้ (" + r.reason + ") แสดงสรุปในเครื่องแทน\n" + local;
    }
  });
  $("btnExport").addEventListener("click", exportCsv);
  $("btnReset").addEventListener("click", function () {
    if (confirm("ล้างข้อมูลเซสชันนี้ทั้งหมด?")) resetSession();
  });
  boot();
})();
