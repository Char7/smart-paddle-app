// App wiring (practice mode): BLE rows (or ?replay=<fixture>) -> LiveSegmenter -> RandomForest -> Practice.Session
// -> live score, tick sound, summary (spoken only on tap). Pure helpers (csvEscape, buildCsv) are exported for Node tests.
var CSV_HEADER = "index,time_s,player,target,predicted,confidence,gyro_peak_dps,acc_peak_g,p_target,correct,form";

function csvEscape(v) {
  var s = String(v === null || v === undefined ? "" : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// records: counted swings of one finished session (Practice.Session items + player, target).
function buildCsv(records) {
  var lines = [CSV_HEADER];
  records.forEach(function (r) {
    lines.push([r.index, r.timeS.toFixed(2), r.player, r.target || "", r.tech || "", r.conf.toFixed(2),
      r.gyroPeak.toFixed(1), r.accPeak.toFixed(2), r.pTarget.toFixed(3), r.correct ? 1 : 0,
      r.form.toFixed(1)].map(csvEscape).join(","));
  });
  return lines.join("\r\n") + "\r\n";
}

// Player ids: csv = label in CSV rows/file name, cloud = anonymous id sent to cloud AI (never the nickname).
// athlete: {slot, nickname} or null (no athlete chosen yet).
function playerIds(athlete, demo) {
  if (athlete) return { csv: athlete.nickname, cloud: "p" + athlete.slot };
  return { csv: demo ? "demo" : "user", cloud: "p0" };
}

if (typeof module !== "undefined") module.exports = { CSV_HEADER: CSV_HEADER, csvEscape: csvEscape, buildCsv: buildCsv, playerIds: playerIds };

if (typeof document !== "undefined") (function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var NO_BLE_MSG = "เบราว์เซอร์นี้ใช้บลูทูธไม่ได้ ใช้ Chrome บน Android หรือแอป Bluefy บน iPhone";
  var TREND_TEXT = { up: "▲", down: "▼", flat: "●" };
  var LIVE_BARS = 10;

  // phase: pick -> practice -> draining -> summary
  var state = window.__app = {
    model: null, predictor: null, predictQueue: null, stats: null, session: null, target: null, phase: "pick",
    connected: false, replaying: false, replayPending: false, demo: false, replayFile: null, replayDone: false,
    lost: 0, resets: 0, ticks: [], records: []
  };
  var rules = null, R = null, seg = null, ble = null, voice = null, voicePromise = null;
  var tick = new Tick();
  var lostBase = 0, rowTimes = [], startMs = 0, stopMs = 0, replayTimer = null, drainTimer = null;
  var speakingUtter = null, lastUtter = null;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } }

  function streamNow() { return (seg.base + seg.gk) / seg.fs; }
  function techName(t) { return (rules.card_names && rules.card_names[t]) || rules.names[t] || t; }

  // ---------- connection status ----------
  function setConn(text, st) {
    $("connStatus").textContent = text;
    $("connStatus").setAttribute("data-state", st);
  }
  // ปุ่มเชื่อมต่อปุ่มเดียวสลับ เชื่อมต่อ/ยกเลิกเชื่อมต่อ ตามค่าจาก UiState.bleView
  var userDisconnect = false; // true = ผู้ใช้กดยกเลิกเชื่อมต่อเอง (ไม่ใช่หลุด)
  var connecting = false;
  function renderBle() {
    var v = UiState.bleView({ connected: !!state.connected, connecting: connecting, userDisconnect: userDisconnect, phase: state.phase });
    setConn(v.status, v.statusKind);
    $("btnConnectLabel").textContent = v.btnLabel;
    $("btnConnect").setAttribute("data-action", v.btnAction);
    $("btnConnect").disabled = !v.btnEnabled || state.replaying; // ต้องกดได้ตอนเชื่อมต่อแล้ว ไม่งั้นยกเลิกไม่ได้
    $("reconnectBar").hidden = !v.showReconnectBar;
    return v;
  }

  // ---------- screens ----------
  function show(phaseScreen) {
    ["scrPick", "scrPractice", "scrSummary"].forEach(function (id) { $(id).hidden = (id !== phaseScreen); });
    updateBadge();
    window.scrollTo(0, 0);
  }

  // Demo badge (in the sticky top bar): shown only while the session on screen came from recorded data.
  function updateBadge() {
    $("demoBadge").hidden = !(state.demo && state.phase !== "pick");
  }

  function updateStart() {
    var canData = state.connected || state.replaying;
    var ok = state.phase === "pick" && canData && !!state.target && !state.replayPending;
    $("btnStart").disabled = !ok;
    var hint;
    if (state.replayPending) hint = "กำลังโหลดข้อมูลสาธิต...";
    else if (ok) hint = "พร้อมแล้ว กดเริ่มฝึกได้เลย";
    else if (!canData && !state.target) hint = "เชื่อมต่อไม้และเลือกท่าก่อน จึงจะเริ่มฝึกได้";
    else if (!canData) hint = "เชื่อมต่อไม้ก่อน จึงจะเริ่มฝึกได้";
    else hint = "เลือกท่าที่จะฝึกก่อน";
    $("startHint").textContent = hint;
  }

  // ---------- cards ----------
  function buildCards() {
    var box = $("cards");
    box.innerHTML = "";
    Practice.ALLOWED.forEach(function (t) {
      var b = document.createElement("button");
      b.className = "card"; b.type = "button";
      b.setAttribute("data-tech", t); b.setAttribute("aria-pressed", "false");
      var img = document.createElement("img");
      img.className = "card-img"; img.src = rules.card_img[t]; img.alt = ""; img.width = 240; img.height = 160;
      var body = document.createElement("span"); body.className = "card-body";
      [["card-name", techName(t)], ["card-en", t], ["card-desc", (rules.card_desc && rules.card_desc[t]) || ""]].forEach(function (p) {
        var s = document.createElement("span"); s.className = p[0]; s.textContent = p[1]; body.appendChild(s);
      });
      b.appendChild(img); b.appendChild(body);
      b.addEventListener("click", function () { selectTech(t); });
      box.appendChild(b);
    });
  }

  function selectTech(t) {
    state.target = t;
    var cards = $("cards").querySelectorAll(".card");
    for (var i = 0; i < cards.length; i++) cards[i].setAttribute("aria-pressed", cards[i].getAttribute("data-tech") === t ? "true" : "false");
    updateStart();
  }

  // ---------- bars ----------
  function fillBars(el, items) {
    el.innerHTML = "";
    el.style.setProperty("--gap", items.length > 30 ? "1px" : (items.length > 16 ? "2px" : "4px")); // many swings must still fit
    items.forEach(function (r) {
      var s = document.createElement("span");
      s.className = "bar" + (r.correct ? " bar-ok" : "");
      s.style.setProperty("--v", Math.round(r.form));
      s.title = Math.round(r.form) + "";
      el.appendChild(s);
    });
  }

  function setRing(el, n) { el.closest(".ring").style.setProperty("--score", n); }

  // ---------- practice ----------
  function startPractice() {
    if (state.phase !== "pick" && state.phase !== "summary") return; // Start twice is ignored
    if (!state.target || !(state.connected || state.replaying) || state.replayPending) return;
    stopSpeech();
    state.demo = state.replaying; // a live session hides the demo badge again
    state.rowsDone = false;
    $("btnCloud").disabled = false; // a slow cloud reply of the previous run must not leave it stuck
    tick.unlock(); // inside the tap (or replay start): browsers allow audio only after a gesture
    var t = state.target;
    state.session = new Practice.Session(t, rules);
    state.session.start(streamNow());
    state.stats = new Coach.SessionStats(rules.low_conf);
    state.records = [];
    state.phase = "practice";
    updateBadge();
    startMs = Date.now(); stopMs = 0;
    $("pTechImg").src = rules.card_img[t];
    $("pTechName").textContent = techName(t);
    $("liveScore").textContent = "-"; setRing($("liveScore"), 0);
    $("liveTrend").textContent = TREND_TEXT.flat; $("liveTrend").setAttribute("data-dir", "flat");
    $("pCount").textContent = "0"; $("pCorrect").textContent = "0";
    $("barRow").innerHTML = "";
    $("lastTech").textContent = "-"; $("lastPower").textContent = "-";
    $("reconnectBar").hidden = state.connected || state.replaying;
    $("btnStop").disabled = false; $("btnStop").textContent = "หยุด";
    $("sysIgnored").textContent = "0";
    show("scrPractice");
    updateStart();
  }

  function classifyFromProba(probs, classes, allowed) {
    var al = allowed || Practice.ALLOWED;
    var best = -1;
    for (var i = 0; i < probs.length; i++) {
      if (al.indexOf(classes[i]) < 0) continue;
      if (best < 0 || probs[i] > probs[best]) best = i;
    }
    if (best < 0) return { tech: null, conf: 0, probs: probs };
    return { tech: classes[best], conf: probs[best], probs: probs };
  }

  function applyStrokeResult(s, stroke, res) {
    var before = s.ignored;
    var rec = s.consider(stroke, res, state.model);
    if (s.ignored !== before) $("sysIgnored").textContent = s.ignored;
    if (!rec) return;
    state.stats.add({ tech: rec.tech, conf: rec.conf, gyroPeak: rec.gyroPeak, accPeak: rec.accPeak });
    var items = s.items, cfg = rules.score;
    var live = Practice.liveScore(items, cfg), dir = Practice.trendOf(items, cfg);
    $("liveScore").textContent = live; setRing($("liveScore"), live);
    $("liveTrend").textContent = TREND_TEXT[dir]; $("liveTrend").setAttribute("data-dir", dir);
    $("pCount").textContent = items.length;
    $("pCorrect").textContent = items.filter(function (r) { return r.correct; }).length;
    $("lastTech").textContent = rec.tech ? techName(rec.tech) : "-";
    $("lastPower").textContent = Math.round(rec.gyroPeak) + " องศา/วินาที";
    fillBars($("barRow"), items.slice(-LIVE_BARS));
    state.ticks.push(rec.correct);
    tick.beep(rec.correct);
  }

  // One ordered queue of async predictions. If a model call hangs, the whole chain stays blocked behind it, so
  // stopPractice replaces the queue (abandoning the stuck call) instead of letting later sessions wait forever.
  function makePredictQueue() {
    return createOrderedRunner(async function (item) {
      var s = item.session;
      if (!s || state.session !== s || (state.phase !== "practice" && state.phase !== "draining")) return;
      var probs = await state.predictor.proba(item.stroke.win);
      if (!s || state.session !== s || (state.phase !== "practice" && state.phase !== "draining")) return;
      var res = classifyFromProba(probs, state.model.classes, Practice.ALLOWED);
      applyStrokeResult(s, item.stroke, res);
    });
  }

  function onStroke(stroke) {
    var s = state.session;
    if (!s || (state.phase !== "practice" && state.phase !== "draining")) return;
    if (!state.predictor || !state.predictQueue) return;
    state.predictQueue.enqueue({ stroke: stroke, session: s }).catch(function (err) {
      console.error("predict failed:", err);
    });
  }

  function stopPractice() {
    if (state.phase !== "practice") return; // Stop twice is ignored
    state.phase = "draining";
    stopMs = Date.now();
    state.session.stop(streamNow());
    $("btnStop").disabled = true; $("btnStop").textContent = "กำลังสรุปผล...";
    // Keep feeding rows: swings whose peak is before stopT are still accepted for drain_s seconds of STREAM time.
    // Wall-clock cap 2 x drain_s covers a stalled BLE link (stream time stops advancing); finishPractice runs once
    // after any queued async predictions have also completed.
    var drainS = rules.swing_gate.drain_s, stopT = state.session.stopT, t0 = Date.now();
    drainTimer = setInterval(function () {
      if (state.phase !== "draining") { clearInterval(drainTimer); drainTimer = null; return; }
      var qEmpty = !state.predictQueue || state.predictQueue.pendingCount() === 0;
      // wait for queued predictions, but never forever: a hung model call must not freeze the summary (10 s cap)
      if (!qEmpty && Date.now() - t0 < 10000) return;
      if (!qEmpty) state.predictQueue = makePredictQueue(); // a call is stuck: later sessions must not queue behind it
      if (state.rowsDone || streamNow() >= stopT + drainS || Date.now() - t0 >= 2 * drainS * 1000) finishPractice();
    }, 50);
  }

  function finishPractice() {
    if (state.phase !== "draining") return;
    clearInterval(drainTimer); drainTimer = null;
    // Stop pressed by hand mid-replay: rows kept coming during the drain (as live), now end the replay
    if (state.replaying && state.cancelReplay) state.cancelReplay();
    state.phase = "summary";
    var s = state.session, ids = playerIds(null, state.demo), player = ids.csv; // Task 9 will pass the chosen athlete
    state.playerIds = ids;
    $("btnCloud").disabled = false;
    state.records = s.items.map(function (r) {
      return Object.assign({}, r, { player: player, target: s.target });
    });
    var st = state.summaryStats = Practice.sessionStats(s.items, rules.score);
    $("sScore").textContent = st.n ? st.score : "-"; setRing($("sScore"), st.n ? st.score : 0);
    $("sCorrect").textContent = st.correct + "/" + st.n;
    $("sForm").textContent = st.form === null ? "-" : Math.round(st.form);
    $("sCons").textContent = st.consistency === null ? "-" : Math.round(st.consistency);
    $("sPower").textContent = st.gyroMean === null ? "-" : Math.round(st.gyroMean) + " °/วิ"; // narrow tile: short unit
    if (st.n) fillBars($("sBars"), s.items);
    else $("sBars").innerHTML = '<p class="empty">ไม่มีสวิงที่นับได้ ลองสวิงให้เต็มวงและเร็วขึ้นอีกนิด แล้วฝึกอีกครั้ง</p>';
    state.summaryText = Practice.summaryParts(st, s.target, rules).text;
    $("sText").textContent = state.summaryText;
    $("sVoiceNote").hidden = true;
    setSpeakLabel(false);
    updateCloudBtn();
    $("reconnectBar").hidden = true;
    show("scrSummary");
    updateStart();
  }

  function goPick() {
    if (state.phase === "practice" || state.phase === "draining") return;
    stopSpeech();
    state.phase = "pick";
    show("scrPick");
    updateStart();
  }

  // ---------- rows ----------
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
  state.feedRows = feedRows;

  setInterval(function () {
    var now = Date.now();
    while (rowTimes.length && now - rowTimes[0] > 2000) rowTimes.shift();
    var r = Math.round(rowTimes.length / 2);
    $("rate").textContent = r; $("sysRate").textContent = r;
  }, 500);

  // ---------- voice (only "เชื่อมต่อแล้ว" on connect and the summary on tap) ----------
  function makeUtterance(text) {
    var u = (typeof SpeechSynthesisUtterance !== "undefined") ? new SpeechSynthesisUtterance(text) : { text: text };
    var end = function () { if (speakingUtter === u) { speakingUtter = null; setSpeakLabel(false); } };
    u.onend = end; u.onerror = end;
    lastUtter = u;
    return u;
  }

  // Must be called synchronously inside a tap: primes iOS speech with a silent utterance.
  function initVoice(sayConnected) {
    if (voicePromise) return voicePromise;
    if (window.speechSynthesis && typeof SpeechSynthesisUtterance !== "undefined") {
      try { var u0 = new SpeechSynthesisUtterance(" "); u0.volume = 0; window.speechSynthesis.speak(u0); } catch (_) { /* ignore */ }
    }
    voice = new Voice(undefined, { makeUtterance: makeUtterance });
    voicePromise = voice.init().then(function (r) {
      if (r.ok && sayConnected) voice.say("เชื่อมต่อแล้ว");
      return r;
    });
    return voicePromise;
  }

  function setSpeakLabel(speaking) {
    var b = $("btnSpeak"), nodes = b.childNodes;
    for (var i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].nodeType === 3 && nodes[i].textContent.trim()) {
        nodes[i].textContent = speaking ? " หยุดเสียง " : " ฟังสรุปเสียง ";
        break;
      }
    }
    b.setAttribute("aria-pressed", speaking ? "true" : "false");
  }

  function stopSpeech() {
    if (speakingUtter && window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (_) { /* ignore */ } }
    speakingUtter = null;
    setSpeakLabel(false);
  }

  function speakSummary() {
    if (speakingUtter) { stopSpeech(); return; }
    var text = state.summaryText;
    if (!text) return;
    $("sText").textContent = text; // text is always shown, voice or not
    var note = $("sVoiceNote");
    note.hidden = true;
    function failed(reason) {
      speakingUtter = null; setSpeakLabel(false);
      note.textContent = "เครื่องนี้เล่นเสียงพูดไม่ได้ อ่านสรุปด้านบนได้เลย\n" + voiceHelp() +
        (reason === "no_start" || reason === "error" ? "\n(เสียงที่เลือกไว้ไม่ตอบสนอง ลองกด \"ทดสอบเสียง\" ในตั้งค่า)" : "");
      note.hidden = false;
    }
    function say() {
      if (!(voice && voice.ok)) { failed("no_voice"); return; }
      if (voice.speak(text, { onFail: failed })) { speakingUtter = lastUtter; setSpeakLabel(true); }
    }
    if (voice && voice.ok) { say(); return; } // synchronous inside the tap (iOS)
    initVoice(false).then(say);
  }

  // วิธีติดตั้งเสียงไทยตามระบบของเครื่อง
  function voiceHelp() {
    var ua = navigator.userAgent || "";
    if (/Android/i.test(ua)) return "Android: ตั้งค่า > ระบบ > ภาษาและการป้อนข้อมูล > เอาต์พุตการอ่านออกเสียง > ติดตั้งเสียงภาษาไทย";
    if (/iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1))
      return "iPad/iPhone: ตั้งค่า > การช่วยการเข้าถึง > เนื้อหาที่พูด > เสียง > ภาษาไทย แล้วดาวน์โหลดเสียง";
    if (/Windows/i.test(ua)) return "Windows: ตั้งค่า > เวลาและภาษา > ภาษา > เพิ่มภาษาไทย แล้วเลือกติดตั้ง \"การอ่านออกเสียง\"";
    return "ติดตั้งเสียงอ่านออกเสียงภาษาไทยในตั้งค่าระบบของเครื่อง";
  }

  // ปุ่ม "ทดสอบเสียง" ในตั้งค่า: พูดประโยคสั้นแล้วบอกชื่อเสียงหรือเหตุผลที่ล้ม
  function testVoice() {
    var out = $("voiceTestResult");
    out.hidden = false; out.textContent = "กำลังทดสอบ...";
    var done = function (msg) { out.textContent = msg; };
    initVoice(false).then(function (r) {
      if (!voice || !voice.ok) {
        done(r && r.reason === "unsupported" ? "เบราว์เซอร์นี้ไม่รองรับการอ่านออกเสียง" : "ไม่พบเสียงภาษาไทยในเครื่องนี้ " + voiceHelp());
        return;
      }
      var name = voice.voice.name;
      voice.speak("ทดสอบเสียงภาษาไทย", {
        onStart: function () { done("เล่นเสียงได้ เสียงที่ใช้: " + name); },
        onFail: function (reason) {
          done(reason === "muted" ? "เสียงถูกปิดอยู่" :
            "เสียง " + name + " ไม่ตอบสนอง (" + reason + ") ลองสลับเบราว์เซอร์หรือติดตั้งเสียงไทยในเครื่อง");
        }
      });
    });
  }

  // ---------- cloud (optional) ----------
  var CLOUD_URL_KEY = "smartpaddle.cloudUrl", CLOUD_ON_KEY = "smartpaddle.cloudOn", TICK_ON_KEY = "smartpaddle.tickOn";
  var CLOUD_REASON = {
    offline: "ไม่มีอินเทอร์เน็ต", timeout: "คลาวด์ตอบช้าเกินไป", http: "ติดต่อคลาวด์ไม่ได้",
    bad_reply: "คลาวด์ตอบกลับไม่ถูกต้อง", daily_limit: "ใช้ครบโควตาวันนี้แล้ว", no_url: "ยังไม่ได้ใส่ที่อยู่คลาวด์"
  };

  function updateCloudBtn() {
    var n = state.session ? state.session.items.length : 0;
    $("btnCloud").hidden = !($("cloudOn").checked && $("cloudUrl").value.trim() && n > 0 && state.phase === "summary");
  }

  async function askCloud() {
    var url = $("cloudUrl").value.trim();
    if (!url || !state.stats || !state.stats.n) return;
    var base = state.summaryText, mine = state.session;
    $("btnCloud").disabled = true;
    $("sText").textContent = base + "\n\nกำลังขอคำแนะนำจาก AI...";
    var dur = Math.round(((stopMs || Date.now()) - startMs) / 1000);
    var payload = state.stats.summary((state.playerIds || playerIds(null, state.demo)).cloud, dur, state.model.version);
    var r = await requestSummary(url, payload);
    if (state.session !== mine || state.phase !== "summary") return; // stale reply: a newer run owns the screen
    $("btnCloud").disabled = false;
    if (r.ok) $("sText").textContent = base + "\n\nคำแนะนำจาก AI:\n" + r.text;
    else $("sText").textContent = base + "\n\nขอคำแนะนำจาก AI ไม่ได้ตอนนี้ (" + (CLOUD_REASON[r.reason] || r.reason) + ")";
  }

  // ---------- BLE ----------
  var LOW_BATT_MSG = "แบตไม้ต่ำ ควรชาร์จ";
  var lowBattWarned = false; // เตือนแบตต่ำครั้งเดียวต่อการเชื่อมต่อ
  var lastCharging; // ค่า chg= ล่าสุด (เฟิร์มแวร์ v2 ไม่ส่ง = undefined)
  function renderBatt(pct, charging) {
    var v = UiState.battView(pct, charging);
    var chip = $("battChip");
    chip.setAttribute("data-level", v.level);
    chip.setAttribute("aria-label", "แบตไม้ " + (v.level === "unknown" ? "ไม่ทราบ" : v.text) + (v.charging ? " กำลังชาร์จ" : ""));
    $("batt").textContent = v.text;
    $("battFill").setAttribute("width", String(typeof pct === "number" ? Math.round(28 * Math.max(0, Math.min(100, pct)) / 100) : 0));
    $("battBolt").toggleAttribute("hidden", !v.charging); // SVG ไม่มี property hidden ต้องสลับ attribute (css [hidden] ซ่อนให้)
    return v;
  }
  function onInfo(text) {
    var p = parseInfoText(text);
    if (p.charging !== undefined) lastCharging = p.charging;
    if (p.battMv !== undefined) $("sysBatt").textContent = p.battMv + " mV";
    if (p.battPct !== undefined) {
      var v = renderBatt(p.battPct, lastCharging);
      if (v.warnLow && !lowBattWarned) {
        lowBattWarned = true;
        $("bleMsg").textContent = LOW_BATT_MSG; $("bleMsg").hidden = false;
      }
    }
  }

  function disconnectByUser() {
    if (state.phase === "practice") {
      if (!confirm("หยุดฝึกและยกเลิกเชื่อมต่อ?")) return;
      stopPractice();
    }
    userDisconnect = true;
    if (ble) try { ble.disconnect(); } catch (_) { /* ignore */ }
    state.connected = false;
    renderBle();
    updateStart();
  }

  function onConnectClick() {
    if ($("btnConnect").getAttribute("data-action") === "disconnect") disconnectByUser(); else connect();
  }

  async function connect() {
    if (!PaddleBLE.isSupported()) { setConn(NO_BLE_MSG, "off"); return; }
    if ($("btnConnect").disabled) return;
    userDisconnect = false; connecting = true;
    lowBattWarned = false; lastCharging = undefined; // การเชื่อมต่อใหม่ = เตือนแบตต่ำได้อีกครั้ง (รีเซ็ตก่อนต่อ กันข้อมูลแรกมาก่อน)
    renderBatt(undefined, undefined); // ล้างค่าแบตของการเชื่อมต่อก่อนหน้า
    if ($("bleMsg").textContent === LOW_BATT_MSG) $("bleMsg").hidden = true;
    $("btnConnect").disabled = true; $("btnReconnect").disabled = true;
    initVoice(true); // synchronously inside the click = user gesture; says "เชื่อมต่อแล้ว" once voices load
    if (ble) { lostBase += ble.counter.lost; try { ble.disconnect(); } catch (_) { /* ignore */ } }
    var mine = ble = new PaddleBLE();
    renderBle();
    try {
      await mine.connect(function (rows) { if (ble === mine && !state.replaying) feedRows(rows); }, onInfo, function () {
        if (ble !== mine) return;
        state.connected = false; connecting = false;
        renderBle(); // userDisconnect ตัดสินว่าเป็นหลุดจริง (แสดงแถบเชื่อมต่อใหม่ session ยังอยู่) หรือผู้ใช้กดเอง
        $("btnConnect").disabled = false; $("btnReconnect").disabled = false;
        updateStart();
      });
      state.connected = true; connecting = false;
      renderBle();
      $("btnReconnect").disabled = false;
    } catch (e) {
      console.error("BLE connect failed:", e);
      try { mine.disconnect(); } catch (_) { /* ignore */ }
      if (ble === mine) { lostBase += mine.counter.lost; ble = null; }
      state.connected = false; connecting = false;
      renderBle();
      setConn("ยกเลิกการเชื่อมต่อ หรือไม่พบไม้ ลองกดเชื่อมต่อใหม่", "off");
      $("btnConnect").disabled = false; $("btnReconnect").disabled = false;
    }
    updateStart();
  }

  // ---------- replay (?replay=<file>; Task 6 wraps it as the demo) ----------
  function fetchJson(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }

  // After a replay ends, is cancelled or fails: a paddle that is still connected keeps its green status and its
  // (disabled) Connect button, so a tap cannot drop the working link.
  function replayEndedUi(text) {
    if (state.connected) { setConn("เชื่อมต่อแล้ว", "on"); return; }
    setConn(text, "off");
    if (PaddleBLE.isSupported()) $("btnConnect").disabled = false;
  }

  function runReplay(file) {
    if (!/^[A-Za-z0-9_.-]+\.json$/.test(file)) { setConn("ชื่อไฟล์ replay ไม่ถูกต้อง", "off"); return Promise.resolve(false); }
    var m = /^stream_([a-z]+)_/.exec(file);
    if (!m || Practice.ALLOWED.indexOf(m[1]) < 0) { setConn("ชื่อไฟล์ replay ไม่บอกท่าที่ฝึก", "off"); return Promise.resolve(false); }
    if (state.replaying || state.phase === "practice" || state.phase === "draining") return Promise.resolve(false);
    // Synchronously, before the fetch: when called from a tap (btnAgain, demo button) this is still inside the
    // user gesture, so iOS lets the AudioContext start. startPractice() runs after the fetch, outside the gesture.
    tick.unlock();
    state.replaying = true; state.replayPending = true; state.replayFile = file; state.replayDone = false;
    updateStart(); // Start stays disabled until the file is loaded and the session really starts
    setConn("เล่นซ้ำข้อมูลบันทึก", "busy");
    $("btnConnect").disabled = true; // no live rows mixed into the replay
    return fetchJson("demo/" + file).catch(function () { return fetchJson("tests/fixtures/" + file); }).then(function (fx) {
      var rows = fx.rows.slice(), last = rows[rows.length - 1];
      for (var k = 1; k <= 100; k++) { // flush: 1 s of rest so the last swing is confirmed
        rows.push([(last[0] + k * 10000) % 4294967296, (last[1] + k) % 65536, 0, 0, 1, 0, 0, 0]);
      }
      state.replayPending = false;
      if (state.phase !== "pick") goPick();
      selectTech(m[1]);
      startPractice();
      var pos = 0;
      state.replayRows = rows; // for tests: lets a throttled page be driven by hand
      state.cancelReplay = function () { // manual Stop mid-replay: no more recorded rows after the drain
        pos = rows.length;
        clearInterval(replayTimer); replayTimer = null;
        state.replaying = false;
        replayEndedUi("หยุดเล่นซ้ำแล้ว");
      };
      state.replayStep = function () {
        if (pos >= rows.length) return false;
        feedRows(rows.slice(pos, pos + 10)); pos += 10;
        if (pos >= rows.length) {
          clearInterval(replayTimer); replayTimer = null;
          state.replaying = false; state.replayDone = true;
          replayEndedUi("เล่นซ้ำจบแล้ว");
          state.rowsDone = true; // no more rows will come: the drain need not wait
          stopPractice();
        }
        return true;
      };
      replayTimer = setInterval(state.replayStep, 100);
      return true;
    }).catch(function (e) {
      state.replaying = false; state.replayPending = false;
      console.error("replay failed:", e);
      replayEndedUi("โหลดไฟล์ replay ไม่ได้: " + e.message);
      updateStart();
      return false;
    });
  }
  window.runReplay = state.runReplay = runReplay;

  // ---------- CSV ----------
  function exportCsv() {
    var blob = new Blob(["﻿" + buildCsv(state.records)], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = (state.demo ? "demo_" : "") + "paddle_" + (state.session ? state.session.target : "session") + "_" + (state.playerIds || playerIds(null, state.demo)).csv + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  window.exportCsv = exportCsv;

  // ---------- settings sheet ----------
  function openSettings() {
    $("demoHint").hidden = true;
    $("sysIgnored").textContent = state.session ? state.session.ignored : 0;
    $("settings").hidden = false;
    $("btnSettingsClose").focus();
  }
  function closeSettings() {
    if ($("settings").hidden) return;
    $("settings").hidden = true;
    $("btnSettings").focus();
  }

  function setCalStatus() {
    var m = state.model;
    $("modelVer").textContent = m.version;
    $("calStatus").textContent = (m.axis_map && m.calibration)
      ? "สอบเทียบแกนแล้ว (" + m.calibration.status + ")"
      : (m.axis_map ? "สอบเทียบแกนแล้ว" : "ยังไม่สอบเทียบแกน — ผลทายยังไม่น่าเชื่อถือ");
  }

  // ---------- boot ----------
  async function boot() {
    if (!PaddleBLE.isSupported()) {
      setConn(NO_BLE_MSG, "off");
      $("bleMsg").textContent = NO_BLE_MSG; $("bleMsg").hidden = false;
    } else setConn("ยังไม่เชื่อมต่อ", "off");
    try {
      var rs = await Promise.all([fetch("model_config.json"), fetch("coach_rules.json")]);
      if (!rs[0].ok || !rs[1].ok) throw new Error("HTTP " + rs[0].status + "/" + rs[1].status);
      var cfg = await rs[0].json();
      rules = await rs[1].json();
      state.predictor = await createPredictor(cfg, null, { wasmPaths: "vendor/ort/" });
      state.model = {
        version: state.predictor.version || cfg.name || "model",
        classes: state.predictor.classes,
        axis_map: state.predictor.axis_map || null,
        calibration: state.predictor.calibration || null,
        train_clip: state.predictor.train_clip || null
      };
      state.predictQueue = makePredictQueue();
    } catch (e) {
      setConn("โหลดโมเดลไม่ได้: " + e.message + " (ต้องเปิดผ่านเซิร์ฟเวอร์ ไม่ใช่เปิดไฟล์ตรง)", "off");
      $("btnConnect").disabled = true; return;
    }
    state.rules = rules;
    R = state.model.axis_map || null;
    seg = new LiveSegmenter();
    setCalStatus();
    buildCards();
    updateStart();
    if (PaddleBLE.isSupported()) $("btnConnect").disabled = false;
    var rp = new URLSearchParams(location.search).get("replay");
    if (rp) runReplay(rp);
  }

  $("btnConnect").addEventListener("click", onConnectClick);
  $("btnReconnect").addEventListener("click", function () { $("btnConnect").disabled = false; connect(); });
  $("btnStart").addEventListener("click", startPractice);
  $("btnDemo").addEventListener("click", function () {
    var hint = $("demoHint");
    if (!state.target) { hint.textContent = "เลือกท่าบนหน้าแรกก่อน แล้วค่อยกดโหมดสาธิต"; hint.hidden = false; return; }
    if (state.replaying || state.phase === "practice" || state.phase === "draining") {
      hint.textContent = "กำลังฝึกอยู่ กดหยุดก่อน แล้วค่อยกดโหมดสาธิต"; hint.hidden = false; return;
    }
    hint.hidden = true;
    initVoice(false); // inside the tap: silent iOS primer, so the first Speak tap works without a Connect tap
    closeSettings();
    runReplay("stream_" + state.target + "_p2_1.json"); // still inside the tap: runReplay unlocks audio synchronously
  });
  $("btnStop").addEventListener("click", stopPractice);
  $("btnAgain").addEventListener("click", function () {
    if (state.phase !== "summary") return;
    if (!state.connected && state.demo && state.replayFile) { runReplay(state.replayFile); return; }
    if (state.connected) startPractice(); else goPick();
  });
  $("btnNew").addEventListener("click", goPick);
  $("btnSpeak").addEventListener("click", speakSummary);
  $("btnVoiceTest").addEventListener("click", testVoice);
  $("btnCloud").addEventListener("click", askCloud);
  $("btnExport").addEventListener("click", exportCsv);
  $("btnSettings").addEventListener("click", openSettings);
  $("btnSettingsClose").addEventListener("click", closeSettings);
  $("settings").addEventListener("click", function (e) { if (e.target === $("settings")) closeSettings(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSettings(); });

  $("muteTick").checked = lsGet(TICK_ON_KEY) === "0";
  tick.setMuted($("muteTick").checked);
  $("muteTick").addEventListener("change", function () {
    tick.setMuted($("muteTick").checked); lsSet(TICK_ON_KEY, $("muteTick").checked ? "0" : "1");
  });
  $("cloudUrl").value = lsGet(CLOUD_URL_KEY) || "";
  $("cloudOn").checked = lsGet(CLOUD_ON_KEY) === "1";
  $("cloudUrl").addEventListener("change", function () { lsSet(CLOUD_URL_KEY, $("cloudUrl").value.trim()); updateCloudBtn(); });
  $("cloudOn").addEventListener("change", function () { lsSet(CLOUD_ON_KEY, $("cloudOn").checked ? "1" : "0"); updateCloudBtn(); });

  state.startPractice = startPractice; state.stopPractice = stopPractice; state.finishPractice = finishPractice;
  state.selectTech = selectTech; state.tick = tick;
  boot();
})();
