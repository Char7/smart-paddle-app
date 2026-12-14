// App wiring (practice mode, v11 Edge AI): Firmware v3 BLE StrokePacket (or ?replay=strokes_*.json) -> Practice.Session
// -> live score, tick sound, summary (spoken only on tap). Pure helpers (csvEscape, buildCsv) are exported for Node tests.
// Last 7 columns = raw probabilities of the board model (order of BOARD_CLASSES), kept for tuning/diagnosis; empty when absent.
var CSV_HEADER = "index,time_s,player,target,predicted,confidence,gyro_peak_dps,acc_peak_g,p_target,correct,form," +
  "p_attack,p_block,p_flick,p_pendulum,p_push,p_short,p_topspin";

function csvEscape(v) {
  var s = String(v === null || v === undefined ? "" : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// Spreadsheet formula guard for the player column only (a nickname is typed by a child, a file may be opened in Excel):
// a value starting with = + - @ gets a leading ' so it is read as text.
function csvPlayer(v) {
  var s = String(v === null || v === undefined ? "" : v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function probCells(probs) {
  var out = [];
  for (var i = 0; i < 7; i++) out.push(Array.isArray(probs) && typeof probs[i] === "number" && isFinite(probs[i]) ? probs[i].toFixed(3) : "");
  return out;
}

// records: counted swings of one finished session (Practice.Session items + player, target).
function buildCsv(records) {
  var lines = [CSV_HEADER];
  records.forEach(function (r) {
    lines.push([r.index, r.timeS.toFixed(2), csvPlayer(r.player), r.target || "", r.unsure ? "unsure" : (r.tech || ""), r.conf.toFixed(2),
      r.gyroPeak.toFixed(1), r.accPeak.toFixed(2), r.pTarget.toFixed(3), r.correct ? 1 : 0,
      r.form.toFixed(1)].concat(probCells(r.probs)).map(csvEscape).join(","));
  });
  return lines.join("\r\n") + "\r\n";
}

// Player ids: csv = label in CSV rows/file name, cloud = anonymous id sent to cloud AI (never the nickname).
// athlete: {slot, nickname} or null (no athlete chosen yet).
function playerIds(athlete, demo) {
  if (athlete) return { csv: athlete.nickname, cloud: "p" + athlete.slot };
  return { csv: demo ? "demo" : "user", cloud: "p0" };
}

// คลิปตัวอย่าง YouTube ต่อท่า (spec 5.4b): รับเฉพาะ https บน youtube.com / www. / m. (watch?v= หรือ shorts/) และ youtu.be
var YOUTUBE_RE = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)[A-Za-z0-9_-]{1,64}(?:[?&][A-Za-z0-9_=&%.-]*)?$/;
function isYoutubeUrl(url) {
  return typeof url === "string" && YOUTUBE_RE.test(url);
}

// rules.card_video[tech] = [{title, url}] -> เฉพาะคลิปที่มีชื่อและ URL ผ่าน isYoutubeUrl (ไม่มีเลย = [])
function videoLinks(rules, tech) {
  var list = rules && rules.card_video && rules.card_video[tech];
  if (!Array.isArray(list)) return [];
  return list.filter(function (c) {
    return c && typeof c.title === "string" && c.title.trim() && isYoutubeUrl(c.url);
  }).map(function (c) { return { title: c.title, url: c.url }; });
}

// Same release number as the service worker cache name (sw.js CACHE = "smart-paddle-" + APP_VERSION); a test keeps them equal.
var APP_VERSION = "v21";
var TECHS = ["topspin", "push", "block", "flick", "attack"];
var HISTORY_CHART_N = 30; // rounds in the history line chart

// One finished practice round as stored (spec 5.7: summary numbers only). athlete = {id, ...}; stats = Practice.sessionStats;
// progressResult = Progress.applySession(...) result; only expGained, expLost, levelBefore, levelAfter are stored.
function buildSessionRecord(o) {
  var p = o.progressResult;
  return {
    id: o.uuid, athleteId: o.athlete.id, technique: o.target, startedAt: o.startedAtIso, durationS: o.durationS,
    n: o.stats.n, correct: o.stats.correct, score: o.stats.score, form: o.stats.form, consistency: o.stats.consistency,
    powerMean: o.stats.gyroMean,
    expGained: p.expGained, expLost: p.expLost, levelBefore: p.levelBefore, levelAfter: p.levelAfter,
    modelVersion: o.modelVersion, appVersion: o.appVersion, updatedAt: o.nowIso, deleted: false
  };
}

// History screen data for one athlete: rows = all rounds newest first; series = last HISTORY_CHART_N rounds of tech, oldest first.
// Deleted rounds and other athletes' rounds never appear. Equal start times are ordered by id so every device agrees.
function historyView(sessions, athleteId, tech) {
  var mine = (sessions || []).filter(function (s) { return s && !s.deleted && s.athleteId === athleteId; });
  mine.sort(function (a, b) {
    if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? -1 : 1;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });
  var counts = {}, swings = 0, correct = 0, best = null;
  TECHS.forEach(function (t) { counts[t] = 0; });
  mine.forEach(function (s) {
    if (s.technique in counts) counts[s.technique]++;
    swings += s.n; correct += s.correct;
    if (best === null || s.score > best) best = s.score;
  });
  var ofTech = mine.filter(function (s) { return s.technique === tech; });
  return {
    rows: mine.slice().reverse(),
    series: ofTech.slice(-HISTORY_CHART_N),
    counts: counts,
    latestTech: mine.length ? mine[mine.length - 1].technique : null,
    totals: { rounds: mine.length, swings: swings, correct: correct, correctPct: swings > 0 ? Math.round(100 * correct / swings) : null, best: best }
  };
}

// History EXP column: EXP gained in the round, plus "−lost" when rust took some ("+28 −39")
function historyExpText(s) {
  var g = Math.round(s.expGained || 0), l = Math.round(s.expLost || 0);
  return "+" + g + (l > 0 ? " −" + l : "");
}

if (typeof module !== "undefined") module.exports = {
  CSV_HEADER: CSV_HEADER, csvEscape: csvEscape, buildCsv: buildCsv, playerIds: playerIds,
  isYoutubeUrl: isYoutubeUrl, videoLinks: videoLinks,
  APP_VERSION: APP_VERSION, buildSessionRecord: buildSessionRecord, historyView: historyView, historyExpText: historyExpText
};

if (typeof document !== "undefined") (function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var NO_BLE_MSG = "เบราว์เซอร์นี้ใช้บลูทูธไม่ได้ ใช้ Chrome บน Android หรือแอป Bluefy บน iPhone";
  var LEGACY_V2_MSG = "บอร์ดนี้เป็นเฟิร์มแวร์รุ่นเก่า (v2) หน้าฝึกนี้ต้องใช้ Firmware v3 กรุณาอัปเดตเฟิร์มแวร์บอร์ด";
  var TREND_TEXT = { up: "▲", down: "▼", flat: "●" };
  var LIVE_BARS = 10;
  var BOARD_CLASSES = ["attack", "block", "flick", "pendulum", "push", "short", "topspin"];
  var BOARD_AXIS_MAP = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];

  // phase: pick -> practice -> draining -> summary
  var state = window.__app = {
    model: null, stats: null, session: null, target: null, phase: "pick",
    connected: false, replaying: false, replayPending: false, demo: false, replayFile: null, replayDone: false,
    lost: 0, resets: 0, ticks: [], records: [],
    athletes: [], athleteId: null, athlete: null // athletes = ทุกระเบียนในที่เก็บ (รวมที่ลบ); athlete = คนที่ฝึกรอบนี้ {id, nickname, slot}
  };
  var rules = null, R = null, ble = null, voice = null, voicePromise = null;
  var tick = new Tick();
  // Encouragement voice (spec 5.3): Encourage picks a clip after each counted swing, CheerPlayer plays it through the tick's AudioContext
  var CHEER_ON_KEY = "smartpaddle.cheerOn", SUMMARY_VOICE_KEY = "smartpaddle.summaryVoiceOn", CHEER_BAGS_KEY = "smartpaddle.cheerBags";
  var cheerPlayer = new CheerPlayer(function () { return tick.ctx; });
  var cheer = { clips: null, enc: null, timer: null, seq: 0 };
  var lostBase = 0, startMs = 0, startWallMs = 0, stopMs = 0, startIso = "", lastReplayTS = 0;
  var replayTimer = null, drainTimer = null;
  var speakingUtter = null, lastUtter = null;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } }

  // บันทึกสถานะการเชื่อมต่อ (diag.js): ไว้ตอบว่าตอนข้อมูลหยุด ลิงก์ค้าง / สวิงหาย / บอร์ดไม่ส่ง; เก็บใน localStorage รอดการรีเฟรชหน้า
  var diag = Diag.create({ storage: (function () { try { return window.localStorage; } catch (_) { return null; } })() });
  var diagMine = null; // PaddleBLE ที่ diag กำลังติดตามอยู่

  function elapsedSec() {
    var now = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
    return Math.max(0, (now - startWallMs) / 1000);
  }
  // ชื่อท่าที่แสดงบนจอ = ชื่อไทย + (ชื่ออังกฤษ); ข้อความที่ใช้อ่านออกเสียงมาจาก coach_rules.json ชื่อไทยล้วน ไม่ผ่านฟังก์ชันนี้
  var EN_NAMES = { topspin: "Topspin", push: "Push", block: "Block", flick: "Flick", attack: "Attack" };
  function techName(t) {
    var th = (rules && rules.names && rules.names[t]) || (rules && rules.card_names && rules.card_names[t]) || t;
    return EN_NAMES[t] ? th + " (" + EN_NAMES[t] + ")" : th;
  }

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
    ["scrPick", "scrPractice", "scrSummary", "scrHistory"].forEach(function (id) { $(id).hidden = (id !== phaseScreen); });
    updateBadge();
    scrollToTop();
  }

  // A new screen always opens at the top. On a phone the pick screen is long (scrolled to Start or to the ready
  // panel); Chrome sometimes puts the old offset back one frame after the switch (seen: practice opened at
  // scrollY 373 with the score ring cut off), so the reset is repeated on the next two frames.
  function scrollToTop() {
    window.scrollTo(0, 0);
    if (!window.requestAnimationFrame) return;
    window.requestAnimationFrame(function () {
      window.scrollTo(0, 0);
      window.requestAnimationFrame(function () { window.scrollTo(0, 0); });
    });
  }

  // Demo badge (in the sticky top bar): shown only while the session on screen came from recorded data.
  function updateBadge() {
    $("demoBadge").hidden = !(state.demo && state.phase !== "pick");
  }

  function updateStart() {
    var canData = state.connected || state.replaying;
    var needAthlete = !state.replaying && !currentAthlete(); // ฝึกจริงต้องเลือกนักกีฬาก่อน (โหมดสาธิตไม่ต้อง)
    var ok = state.phase === "pick" && canData && !!state.target && !state.replayPending && !needAthlete;
    $("btnStart").disabled = !ok;
    var hint;
    if (state.replayPending) hint = "กำลังโหลดข้อมูลสาธิต...";
    else if (ok) hint = "พร้อมแล้ว กดเริ่มฝึกได้เลย";
    else if (!canData && !state.target) hint = "เชื่อมต่อไม้และเลือกท่าก่อน จึงจะเริ่มฝึกได้";
    else if (!canData) hint = "เชื่อมต่อไม้ก่อน จึงจะเริ่มฝึกได้";
    else if (!state.target) hint = "เลือกท่าที่จะฝึกก่อน";
    else hint = "เลือกคนตีก่อน";
    $("startHint").textContent = hint;
  }

  // ---------- cards ----------
  var SVG_NS = "http://www.w3.org/2000/svg";
  function icon(name) {
    var svg = document.createElementNS(SVG_NS, "svg"), use = document.createElementNS(SVG_NS, "use");
    svg.setAttribute("class", "ico"); svg.setAttribute("aria-hidden", "true");
    use.setAttribute("href", "#i-" + name);
    svg.appendChild(use);
    return svg;
  }
  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function techImg(t) {
    var img = mk("img"); img.src = rules.card_img[t]; img.alt = ""; img.width = 240; img.height = 160;
    return img;
  }
  function techColor(t) { return "var(--tech-" + t + ")"; }
  // ลิงก์ YouTube ภายนอก: แท็บใหม่ ไม่ส่ง referrer ไม่ฝัง iframe (spec 5.4b)
  function clipAnchor(clip, cls) {
    var a = mk("a", cls);
    a.href = clip.url; a.target = "_blank"; a.rel = "noopener noreferrer";
    return a;
  }

  function buildCards() {
    var box = $("cards");
    box.innerHTML = "";
    Practice.ALLOWED.forEach(function (t) {
      var card = mk("div", "skill");
      card.setAttribute("data-tech", t);
      card.style.setProperty("--c", techColor(t));
      var b = mk("button", "skill-pick"); b.type = "button";
      b.setAttribute("data-tech", t); b.setAttribute("aria-pressed", "false");
      var plate = mk("span", "plate"); plate.appendChild(techImg(t));
      var stale = mk("span", "badge badge-rust"); stale.hidden = true; // ป้าย "ไม่ได้ซ้อมนาน" (refreshSkillCards)
      stale.appendChild(icon("clock")); stale.appendChild(mk("span", "", (rules.msg && rules.msg.stale) || ""));
      plate.appendChild(stale);
      var body = mk("span", "skill-body"), head = mk("span", "skill-head");
      var name = mk("span", "skill-name", techName(t));
      var sub = rules.card_sub && rules.card_sub[t];
      if (sub) name.appendChild(mk("small", "", sub));
      var lv = mk("span", "lv"); lv.hidden = true;
      lv.appendChild(mk("small", "", "Lv")); lv.appendChild(mk("b", "num", "1"));
      head.appendChild(name); head.appendChild(lv);
      body.appendChild(head);
      body.appendChild(mk("span", "skill-desc", (rules.card_desc && rules.card_desc[t]) || ""));
      // เลเวลของนักกีฬาที่เลือก: แถบ EXP, EXP ในเลเวลนี้, ซ้อมล่าสุด (ไม่มีนักกีฬา = ซ่อน การ์ดเหมือนเดิม)
      var prog = mk("span", "skill-prog"); prog.hidden = true;
      var bar = mk("span", "xp-bar"); bar.setAttribute("aria-hidden", "true"); bar.appendChild(mk("span"));
      var row = mk("span", "exp-row"); row.appendChild(mk("span", "exp-of")); row.appendChild(mk("span", "exp-next"));
      var meta = mk("span", "skill-meta"); meta.appendChild(mk("span", "meta-ico")); meta.appendChild(mk("span", "meta-text"));
      prog.appendChild(bar); prog.appendChild(row); prog.appendChild(meta);
      body.appendChild(prog);
      b.appendChild(plate); b.appendChild(body);
      b.addEventListener("click", function () { selectTech(t); revealReady(); });
      card.appendChild(b);
      var clips = videoLinks(rules, t);
      if (clips.length) { // ปุ่มบนการ์ดเปิดคลิปแรก และไม่เลือกการ์ด
        var a = clipAnchor(clips[0], "clip-link");
        a.setAttribute("aria-label", "ดูคลิปตัวอย่างท่า" + techName(t) + " เปิดใน YouTube ต้องต่ออินเทอร์เน็ต");
        a.appendChild(icon("play")); a.appendChild(mk("span", "", "ดูคลิปตัวอย่าง"));
        a.addEventListener("click", function (e) { e.stopPropagation(); });
        card.appendChild(a);
      }
      box.appendChild(card);
    });
  }

  function selectTech(t) {
    state.target = t;
    var picks = $("cards").querySelectorAll(".skill-pick");
    for (var i = 0; i < picks.length; i++) picks[i].setAttribute("aria-pressed", picks[i].getAttribute("data-tech") === t ? "true" : "false");
    renderReady(t);
    updateStart();
  }

  // แผงพร้อมฝึก: ภาพใหญ่ คำแนะนำท่า รายการคลิปทุกคลิป (ไม่มีคลิป = ซ่อนส่วนคลิป)
  function renderReady(t) {
    var panel = $("readyPanel");
    panel.style.setProperty("--c", techColor(t));
    $("readyImg").src = rules.card_img[t];
    $("readyName").textContent = techName(t);
    $("readyTip").textContent = (rules.card_desc && rules.card_desc[t]) || "";
    var list = $("readyClipList"), clips = videoLinks(rules, t);
    list.innerHTML = "";
    clips.forEach(function (c) {
      var li = mk("li"), a = clipAnchor(c, "clip-row");
      a.appendChild(icon("play")); a.appendChild(mk("span", "", c.title)); a.appendChild(icon("external"));
      li.appendChild(a); list.appendChild(li);
    });
    $("readyClips").hidden = !clips.length;
    panel.hidden = false;
  }

  // หลังแตะการ์ด: เลื่อนให้เห็นแผงพร้อมฝึก (มือถือการ์ดเรียงยาว แผงอยู่ใต้การ์ด)
  function revealReady() {
    var panel = $("readyPanel");
    if (!panel.scrollIntoView) return;
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try { panel.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" }); } catch (_) { panel.scrollIntoView(false); }
  }

  // ---------- เลเวล / EXP รายท่า (Progress) ----------
  // ทุกตัวเลขบนการ์ด หน้าสรุป และหน้าประวัติมาจากรอบที่บันทึกไว้ (skillsForAthlete) และผล applySession ที่บันทึกพร้อมรอบ จึงตรงกันเสมอ
  var skillsSeq = 0;

  // แถบ EXP: --w = เปอร์เซ็นต์; 0 = ไม่มีเส้น (เส้นสั้นสุด 10px ไว้ให้เห็นว่าเริ่มแล้ว)
  function setXpBar(span, pct) {
    span.style.setProperty("--w", pct + "%");
    span.toggleAttribute("data-empty", !(pct > 0));
  }
  // "190 / 250 EXP" (ตัวเลขแรกหนา); เลเวลสูงสุด = "1234 EXP"
  function fillExpOf(el, into, need) {
    el.textContent = "";
    el.appendChild(mk("b", "num", String(into)));
    el.appendChild(document.createTextNode(need > 0 ? " / " + need + " EXP" : " EXP"));
  }

  function renderSkillProgress(card, v) {
    var prog = card.querySelector(".skill-prog"), lv = card.querySelector(".skill-head .lv"), stale = card.querySelector(".badge-rust");
    card.toggleAttribute("data-progress", !!v);
    prog.hidden = !v; lv.hidden = !v; stale.hidden = !(v && v.stale);
    if (!v) return;
    lv.querySelector("b").textContent = String(v.level);
    setXpBar(prog.querySelector(".xp-bar > span"), v.practiced ? v.pct : 0);
    fillExpOf(prog.querySelector(".exp-of"), v.into, v.need);
    prog.querySelector(".exp-next").textContent = !v.practiced ? "เริ่มได้เลย"
      : (v.need > 0 ? "อีก " + (v.need - v.into) + " ถึง Lv " + (v.level + 1) : "เลเวลสูงสุดแล้ว");
    var ico = prog.querySelector(".meta-ico");
    ico.textContent = ""; ico.appendChild(icon(v.practiced ? "clock" : "sprout"));
    prog.querySelector(".meta-text").textContent = Progress.lastPracticeText(v.daysAgo);
  }

  // การ์ดท่าบนหน้าแรก: เลเวลของนักกีฬาที่เลือก (ไม่มีนักกีฬาหรืออ่านที่เก็บไม่ได้ = ไม่แสดงแถวเลเวล)
  async function refreshSkillCards() {
    var my = ++skillsSeq, a = currentAthlete(), box = $("cards");
    if (!rules || !rules.progress || !box.querySelector(".skill-prog")) return;
    var skills = null;
    if (a && store) {
      try { skills = Progress.skillsForAthlete(await store.listSessions(), a.id, rules.progress); }
      catch (e) { console.error("อ่านเลเวลไม่สำเร็จ:", e); skills = null; }
    }
    if (my !== skillsSeq) return; // มีการวาดใหม่กว่า (เช่น เปลี่ยนคนระหว่างอ่าน) เป็นเจ้าของการ์ดแล้ว
    var now = Date.now(), cards = box.querySelectorAll(".skill");
    for (var i = 0; i < cards.length; i++) {
      var t = cards[i].getAttribute("data-tech");
      try { renderSkillProgress(cards[i], skills && skills[t] ? Progress.cardView(skills[t], now, rules.progress) : null); }
      catch (e) { console.error("วาดเลเวลบนการ์ดไม่สำเร็จ:", e); } // never an unhandled rejection: callers do not await this
    }
  }
  state.refreshSkillCards = refreshSkillCards;

  // หน้าสรุป: EXP ของรอบที่เพิ่งบันทึก (res = ผล applySession ชุดเดียวกับที่บันทึก), n = จำนวนสวิงที่นับได้
  function renderGain(res, n) {
    var cfg = rules.progress, msg = rules.msg || {}, nx = Progress.expToNext(res.expAfter, cfg);
    var up = res.levelAfter > res.levelBefore, down = res.levelAfter < res.levelBefore;
    var rust = res.expLost > 0 && res.rustDays !== null, few = n < cfg.min_swings;
    $("sLevelUp").hidden = !up;
    $("sLevelUpText").textContent = up ? Progress.levelUpMessage(res.levelBefore, res.levelAfter, rules) : "";
    $("sGainTop").hidden = down;
    $("sExp").hidden = rust || few;
    $("sExpNum").textContent = "+" + res.expGained;
    $("sLv").textContent = String(res.levelAfter);
    $("sLvDown").hidden = !down;
    $("sLvFrom").textContent = "Lv " + res.levelBefore; $("sLvTo").textContent = "Lv " + res.levelAfter;
    $("sLedger").hidden = !rust;
    if (rust) {
      var net = res.expGained - res.expLost;
      $("sLedGain").textContent = "+" + res.expGained + " EXP";
      $("sLedRust").textContent = "ห่างท่านี้ " + res.rustDays + " วัน";
      $("sLedLost").textContent = "−" + res.expLost + " EXP";
      $("sLedNet").textContent = (net < 0 ? "−" : "+") + Math.abs(net) + " EXP";
    }
    $("sExpMin").hidden = !few;
    $("sExpMinText").textContent = few ? (msg.exp_min || "") : "";
    setXpBar($("sBar"), nx.need > 0 ? Math.floor(100 * nx.into / nx.need) : 100);
    fillExpOf($("sExpOf"), nx.into, nx.need);
    $("sExpNext").textContent = nx.need <= 0 ? "เลเวลสูงสุดแล้ว"
      : (down ? "อีก " + (nx.need - nx.into) + " EXP ก็กลับไป Lv " + res.levelBefore
        : "อีก " + (nx.need - nx.into) + " ถึง Lv " + (nx.level + 1));
    $("sRust").hidden = !rust;
    $("sRustText").textContent = rust ? Progress.rustMessage(res.rustDays, res.expLost, rules) : "";
    $("sGain").classList.toggle("is-levelup", up);
    $("sGain").hidden = false;
  }

  // ---------- athletes (สูงสุด 4 คน เก็บในเครื่อง: Store + Athletes) ----------
  var LAST_ATHLETE_KEY = "smartpaddle.lastAthlete";
  var store = null, storeVolatile = false; // volatile = เปิด IndexedDB ไม่ได้ ใช้ที่เก็บในหน่วยความจำ (หายเมื่อปิดแอป)
  var athMode = null;   // null = ไม่ได้เปิดฟอร์ม, "add" = เพิ่มคนใหม่, นอกนั้น = id ของคนที่กำลังแก้
  var athColor = null, athOpener = null, athBusy = false;

  // uuid v4: ใช้ crypto.randomUUID ถ้ามี (ต้องเป็นหน้า https/localhost) ไม่มีก็สร้างเองจาก getRandomValues
  function newId() {
    var c = window.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    var b = new Uint8Array(16), i;
    if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
    else for (i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }

  function findAthlete(id) {
    var v = Athletes.visible(state.athletes);
    for (var i = 0; i < v.length; i++) if (v[i].id === id) return v[i];
    return null;
  }
  function currentAthlete() { return state.athleteId ? findAthlete(state.athleteId) : null; }
  // ข้อมูลคนตีที่ส่งให้ playerIds: csv ใช้ชื่อเล่น, คลาวด์ใช้ "p"+ช่อง (ไม่ส่งชื่อ)
  function athleteInfo(a) { return a ? { id: a.id, nickname: a.nickname, slot: Athletes.slotOf(a.id, state.athletes) } : null; }

  async function reloadAthletes() { state.athletes = await store.listAthletes(); }

  function avatarEl(a, withCheck) {
    var av = mk("span", "avatar", Athletes.initial(a.nickname));
    av.setAttribute("aria-hidden", "true");
    if (withCheck) av.appendChild(icon("tick")).classList.add("avatar-check");
    return av;
  }

  // หน้าแรก: แถวนักกีฬา + ปุ่มเพิ่ม (หายเมื่อครบ 4) / การ์ดชวนเพิ่มคนแรก (ยังไม่มีใคร)
  function renderAthletes() {
    var vis = Athletes.visible(state.athletes), can = Athletes.canAdd(state.athletes), box = $("athletes");
    box.innerHTML = "";
    vis.forEach(function (a) {
      var b = mk("button", "athlete"); b.type = "button";
      b.setAttribute("aria-pressed", a.id === state.athleteId ? "true" : "false");
      b.style.setProperty("--ac", a.color);
      b.appendChild(avatarEl(a, true));
      var nm = mk("span", "athlete-name", a.nickname); nm.title = a.nickname;
      b.appendChild(nm);
      b.addEventListener("click", function () { selectAthlete(a.id); });
      box.appendChild(b);
    });
    if (vis.length && can) {
      var add = mk("button", "athlete athlete-add"); add.type = "button"; add.id = "btnAthleteAdd";
      var av = mk("span", "avatar"); av.setAttribute("aria-hidden", "true"); av.appendChild(icon("plus"));
      add.appendChild(av); add.appendChild(mk("span", "athlete-name", "เพิ่ม"));
      add.setAttribute("aria-label", "เพิ่มนักกีฬา");
      add.addEventListener("click", function () { openAthleteSheet(add, "add"); });
      box.appendChild(add);
    }
    $("whoCard").hidden = false; // the card starts hidden in the markup: shown only once the athletes are known
    box.hidden = !vis.length;
    $("whoEmpty").hidden = vis.length > 0;
    $("btnManage").hidden = !vis.length;
    $("btnHistory").hidden = !vis.length;
    $("whoFull").hidden = !vis.length || can;
  }

  function selectAthlete(id) {
    state.athleteId = id;
    lsSet(LAST_ATHLETE_KEY, id || "");
    renderAthletes();
    updateStart();
    refreshSkillCards();
  }

  // เปิดฐานข้อมูลของบัญชีนั้น (sub = null คือ guest); ฐานเดิมถูกปิดก่อน; เปิดไม่ได้ (เช่น โหมดส่วนตัว) ใช้หน่วยความจำแทน
  var accountSub = null; // บัญชี Google ของฐานข้อมูลที่เปิดอยู่ (null = guest ยังไม่ล็อกอิน)
  async function openStoreFor(sub) {
    try { if (store && typeof store.close === "function") store.close(); } catch (e) { /* ปิดไม่ได้ก็ปล่อย */ }
    try { store = await Store.openIndexedDb(Store.dbNameFor(sub)); storeVolatile = false; }
    catch (e) { console.warn("IndexedDB ใช้ไม่ได้ ใช้ที่เก็บชั่วคราวแทน:", e); store = Store.memory(); storeVolatile = true; }
    accountSub = sub;
  }

  // เปิดที่เก็บ: ของบัญชี Google ล่าสุดที่จำไว้ (ใช้ออฟไลน์ได้ ไม่ต้องล็อกอินใหม่) ไม่มีก็ของ guest
  async function initAthletes() {
    var rem = Auth.lastAccount({ getItem: lsGet });
    await openStoreFor(rem ? rem.sub : null);
    try { await reloadAthletes(); } catch (e) { console.error("อ่านรายชื่อนักกีฬาไม่ได้:", e); state.athletes = []; }
    var last = lsGet(LAST_ATHLETE_KEY);
    state.athleteId = last && findAthlete(last) ? last : null; // จำคนล่าสุดไว้ แต่ถ้าคนนั้นถูกลบแล้วต้องเลือกใหม่
    renderAthletes();
    $("storeNote").hidden = !storeVolatile;
    updateStart();
    refreshSkillCards();
  }

  // initAthletes itself catches the expected failures; this is the last resort so a surprise (e.g. a throw while drawing)
  // never leaves the athlete card hidden and live Start disabled with no explanation: memory store + the existing note.
  function athletesFallback(e) {
    console.error("เริ่มที่เก็บนักกีฬาไม่สำเร็จ ใช้ที่เก็บชั่วคราวแทน:", e);
    if (!store) store = Store.memory();
    storeVolatile = true;
    try { renderAthletes(); } catch (_) { $("whoCard").hidden = false; }
    $("storeNote").hidden = false;
    updateStart();
    refreshSkillCards();
  }

  // ---- แผ่นจัดการนักกีฬา ----
  function renderAthleteSheet() {
    var vis = Athletes.visible(state.athletes), can = Athletes.canAdd(state.athletes), list = $("athList");
    $("athCount").textContent = vis.length + " / " + Athletes.MAX + " คน";
    list.innerHTML = "";
    if (!vis.length) list.appendChild(mk("li", "muted", "ยังไม่มีนักกีฬา"));
    vis.forEach(function (a) {
      var li = mk("li", "ath-row"); li.style.setProperty("--ac", a.color);
      li.appendChild(avatarEl(a, false));
      li.appendChild(mk("span", "ath-name", a.nickname));
      var eb = mk("button", "btn btn-soft btn-sm", "แก้ไข"); eb.type = "button";
      eb.setAttribute("aria-label", "แก้ไข " + a.nickname);
      eb.addEventListener("click", function () { openAthleteForm(a.id); });
      li.appendChild(eb);
      list.appendChild(li);
    });
    $("btnAthAdd").hidden = !can || athMode !== null;
    $("athFull").hidden = can || athMode !== null;
    $("storeNote").hidden = !storeVolatile;
  }

  function renderSwatches() {
    var box = $("athColors");
    box.innerHTML = "";
    Athletes.COLORS.forEach(function (c, i) {
      var b = mk("button", "swatch"); b.type = "button";
      b.style.setProperty("--ac", c);
      b.setAttribute("aria-pressed", c === athColor ? "true" : "false");
      b.setAttribute("aria-label", "สี" + Athletes.COLOR_NAMES[i]);
      b.appendChild(icon("tick"));
      b.addEventListener("click", function () { athColor = c; renderSwatches(); });
      box.appendChild(b);
    });
  }

  function showAthError(msg) {
    var e = $("athError");
    e.textContent = msg || ""; e.hidden = !msg;
    if (msg) $("athName").setAttribute("aria-invalid", "true"); else $("athName").removeAttribute("aria-invalid");
  }

  function openAthleteForm(mode) {
    var editing = mode !== "add" ? findAthlete(mode) : null;
    if (mode !== "add" && !editing) return;
    athMode = mode;
    $("athFormTitle").textContent = editing ? "แก้ไขนักกีฬา" : "เพิ่มนักกีฬา";
    $("athName").value = editing ? editing.nickname : "";
    athColor = editing ? editing.color : Athletes.nextColor(state.athletes);
    $("btnAthDelete").hidden = !editing;
    showAthError("");
    renderSwatches();
    $("athForm").hidden = false;
    renderAthleteSheet();
    $("athName").focus();
  }

  function closeAthleteForm() {
    athMode = null;
    $("athForm").hidden = true;
    showAthError("");
    renderAthleteSheet();
  }

  function openAthleteSheet(opener, mode) {
    athOpener = opener;
    $("athleteSheet").hidden = false;
    athMode = null; $("athForm").hidden = true;
    renderAthleteSheet();
    if (mode === "add" && Athletes.canAdd(state.athletes)) openAthleteForm("add");
    else $("btnAthClose").focus();
  }

  function closeAthleteSheet() {
    if ($("athleteSheet").hidden) return;
    $("athleteSheet").hidden = true;
    closeAthleteForm();
    // ปุ่มที่เปิดแผ่นอาจหายไปแล้ว (เช่น "เพิ่มนักกีฬาคนแรก" ซ่อนทั้งกล่อง หรือปุ่ม "เพิ่ม" หลังครบ 4 คน):
    // hidden ของปุ่มเองบอกไม่ได้ ต้องดูว่าวาดอยู่จริง แล้วลองไล่ไปปุ่มถัดไปที่เห็น
    focusFirstShown([athOpener, $("btnManage"), $("athletes").querySelector('.athlete[aria-pressed="true"]'),
      $("athletes").querySelector(".athlete"), $("btnAddFirst"), $("btnSettings")]);
  }

  // วาดอยู่จริง = มีกล่องบนหน้า (ไม่ใช่ display:none ของตัวเองหรือของพ่อแม่)
  function isShown(el) { return !!el && document.body.contains(el) && el.getClientRects().length > 0; }
  function focusFirstShown(list) {
    for (var i = 0; i < list.length; i++) if (isShown(list[i])) { list[i].focus(); return list[i]; }
    return null;
  }

  async function saveAthlete(ev) {
    ev.preventDefault();
    if (athBusy || athMode === null) return;
    var adding = athMode === "add", name = $("athName").value;
    var msg = Athletes.validateNickname(name, state.athletes, adding ? undefined : athMode);
    if (!msg && adding && !Athletes.canAdd(state.athletes)) msg = "มีนักกีฬาครบ 4 คนแล้ว ต้องลบคนเดิมก่อน";
    if (msg) { showAthError(msg); $("athName").focus(); return; }
    var now = new Date().toISOString(), rec;
    if (adding) rec = Athletes.create(name, athColor, now, newId());
    else rec = Object.assign({}, findAthlete(athMode), { nickname: name.trim(), color: athColor, updatedAt: now });
    athBusy = true; $("btnAthSave").disabled = true;
    try {
      await store.putAthlete(rec);
      await reloadAthletes();
    } catch (e) {
      console.error("บันทึกนักกีฬาไม่สำเร็จ:", e);
      showAthError("บันทึกไม่สำเร็จ ลองอีกครั้ง");
      return;
    } finally { athBusy = false; $("btnAthSave").disabled = false; }
    if (adding && !currentAthlete()) { state.athleteId = rec.id; lsSet(LAST_ATHLETE_KEY, rec.id); } // ยังไม่มีคนถูกเลือก = เลือกคนที่เพิ่งเพิ่มให้เลย
    renderAthletes();
    updateStart();
    refreshSkillCards();
    closeAthleteForm();
  }

  async function deleteAthlete() {
    var a = athMode !== null && athMode !== "add" ? findAthlete(athMode) : null;
    if (!a || athBusy) return;
    if (!confirm("ลบ \"" + a.nickname + "\" ใช่ไหม?\nข้อมูลการฝึกของคนนี้จะถูกซ่อน")) return;
    athBusy = true;
    try {
      await store.putAthlete(Object.assign({}, a, { deleted: true, updatedAt: new Date().toISOString() }));
      await reloadAthletes();
    } catch (e) {
      console.error("ลบนักกีฬาไม่สำเร็จ:", e);
      showAthError("ลบไม่สำเร็จ ลองอีกครั้ง");
      return;
    } finally { athBusy = false; }
    if (state.athleteId === a.id) { state.athleteId = null; lsSet(LAST_ATHLETE_KEY, ""); }
    renderAthletes();
    updateStart();
    refreshSkillCards();
    closeAthleteForm();
  }

  // ปุ่ม "เปลี่ยนคน" บนหน้าสรุป: กลับหน้าเลือก แล้วโฟกัสที่นักกีฬาที่เลือกอยู่
  function changeAthlete() {
    goPick();
    var cur = $("athletes").querySelector('.athlete[aria-pressed="true"]') || $("athletes").querySelector(".athlete");
    if (cur) cur.focus({ preventScroll: true });
  }

  // ---------- bars ----------
  function fillBars(el, items) {
    el.innerHTML = "";
    el.style.setProperty("--bar-gap", items.length > 120 ? "0px" : (items.length > 60 ? "1px" : (items.length > 30 ? "2px" : (items.length > 16 ? "4px" : "8px")))); // many swings must still fit
    items.forEach(function (r) {
      var s = document.createElement("span");
      s.className = "bar" + (r.correct ? " bar-ok" : "");
      s.style.setProperty("--v", Math.round(r.form));
      s.title = Math.round(r.form) + "";
      el.appendChild(s);
    });
  }

  // วงแหวน SVG: --p = 0–100; data-empty ซ่อนเส้นค่า (หัวมนของเส้นยาว 0 จะกลายเป็นจุด)
  function setRing(node, n) {
    var ring = node.closest(".ring");
    ring.style.setProperty("--p", n);
    ring.toggleAttribute("data-empty", !(n > 0));
  }

  // ---------- practice ----------
  function startPractice() {
    if (state.phase !== "pick" && state.phase !== "summary") return; // Start twice is ignored
    if (!state.target || !(state.connected || state.replaying) || state.replayPending) return;
    if (!state.replaying && !currentAthlete()) return; // ฝึกจริงต้องรู้ว่าใครตี (EXP ถูกคน); โหมดสาธิตไม่ต้อง
    stopSpeech();
    state.demo = state.replaying; // a live session hides the demo badge again
    state.athlete = state.demo ? null : athleteInfo(currentAthlete()); // จำคนตีไว้ตอนเริ่ม ไม่เปลี่ยนตามการแก้รายชื่อกลางรอบ
    state.rowsDone = false;
    $("btnCloud").disabled = false; // a slow cloud reply of the previous run must not leave it stuck
    tick.unlock(); // inside the tap (or replay start): browsers allow audio only after a gesture
    startCheer(Date.now());
    var t = state.target;
    state.session = new Practice.Session(t, Practice.rulesForLevel(rules, getLevel()));
    state.session.level = getLevel();
    startMs = Date.now();
    startWallMs = (typeof performance !== "undefined" && performance.now) ? performance.now() : startMs;
    stopMs = 0; startIso = new Date(startMs).toISOString();
    lastReplayTS = 0;
    if (state.connected && !state.replaying && ble) {
      ble.strokeCounter.reset();
      ble.sendControl(0x10).catch(function () {}); // CMD_RESET_SEGMENTER: sync board sessionStartAbsUs = 0
    }
    state.session.start(0);
    state.stats = new Coach.SessionStats(rules.low_conf);
    state.records = []; $("exportBox").hidden = true;
    state.phase = "practice";
    updateBadge();
    $("scrPractice").style.setProperty("--c", techColor(t));
    $("pTechImg").src = rules.card_img[t];
    $("pTechName").textContent = techName(t);
    $("pCue").textContent = (rules.card_desc && rules.card_desc[t]) || "";
    $("liveScore").textContent = "-"; setRing($("liveScore"), 0);
    $("liveTrend").textContent = TREND_TEXT.flat; $("liveTrend").setAttribute("data-dir", "flat");
    $("pCorrect").textContent = "0";
    $("barRow").innerHTML = "";
    $("lastTech").textContent = "-"; $("lastPower").textContent = "-";
    $("reconnectBar").hidden = state.connected || state.replaying;
    $("btnStop").disabled = false; $("btnStopLabel").textContent = "หยุด";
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

  // ระดับความยาก: เก็บในเครื่อง (ไม่ผูกกับนักกีฬา) ค่าเริ่มต้นตาม rules.difficulty.default
  var LEVEL_KEY = "smartpaddle.level";
  function getLevel() {
    var ids = Practice.levelIds(rules), v = lsGet(LEVEL_KEY);
    return ids.indexOf(v) >= 0 ? v : ((rules && rules.difficulty && rules.difficulty.default) || null);
  }
  function levelLabel(id) { var l = rules && rules.difficulty && rules.difficulty.levels && rules.difficulty.levels[id]; return l ? l.label : ""; }
  function renderLevelUi() {
    var box = $("levelSeg"), cur = getLevel(), ids = Practice.levelIds(rules);
    box.innerHTML = "";
    ids.forEach(function (id) {
      var b = mk("button", "btn btn-soft", levelLabel(id));
      b.type = "button"; b.setAttribute("data-level", id); b.setAttribute("aria-pressed", id === cur ? "true" : "false");
      b.addEventListener("click", function () { lsSet(LEVEL_KEY, id); renderLevelUi(); });
      box.appendChild(b);
    });
    var l = cur && rules.difficulty.levels[cur];
    $("levelDesc").textContent = l ? l.desc + " (มีผลกับรอบฝึกถัดไป)" : "";
    box.parentNode.hidden = !ids.length;
  }

  function cheerOn() { return lsGet(CHEER_ON_KEY) !== "0"; }
  function summaryVoiceOn() { return lsGet(SUMMARY_VOICE_KEY) !== "0"; }

  // Manifest audio/cheer/manifest.json = {"version","voice","clips":[{"id","group","file":"<id>.mp3","text"}]} (spec 5.3); missing or bad -> no cheer voice (nothing else changes)
  function loadCheerManifest() {
    return fetchJson("audio/cheer/manifest.json").then(function (m) {
      var list = (m && Array.isArray(m.clips)) ? m.clips : [];
      cheer.clips = list.filter(function (c) {
        return c && typeof c.id === "string" && typeof c.group === "string" && typeof c.file === "string" &&
          /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(c.file) && c.file.indexOf("..") < 0;
      }).map(function (c) { return { id: c.id, group: c.group, url: "audio/cheer/" + c.file }; });
      if (!cheer.clips.length) cheer.clips = null;
    }).catch(function () { cheer.clips = null; }).then(renderCheerUi);
  }

  function renderCheerUi() {
    var avail = !!cheer.clips, on = cheerOn();
    $("cheerOn").checked = on; $("cheerOn").disabled = !avail; $("cheerNote").hidden = avail;
    $("summaryVoiceOn").checked = summaryVoiceOn();
    $("btnSpeak").hidden = !summaryVoiceOn();
  }

  function setCheerOn(v) {
    lsSet(CHEER_ON_KEY, v ? "1" : "0");
    cheerPlayer.setMuted(!v);
    if (!v) endClip();
    renderCheerUi();
  }

  function endClip() {
    tick.setDuck(false);
    if (cheer.enc) cheer.enc.setPlaying(false);
  }
  cheerPlayer.onended = endClip;

  function playClip(clip) {
    if (!clip || !cheer.enc || !cheerOn()) return;
    cheer.enc.setPlaying(true); tick.setDuck(true);
    cheerPlayer.play(clip.url).then(function (ok) { if (!ok) endClip(); });
  }

  // Called inside the Start tap (after tick.unlock). The athlete's best score for this technique comes from the saved rounds.
  function startCheer(startAt) {
    stopCheer(false);
    cheerPlayer.setMuted(!cheerOn());
    if (!cheer.clips) return;
    var my = ++cheer.seq, a = state.demo ? null : currentAthlete(), tech = state.target;
    var bags = null;
    try { bags = JSON.parse(lsGet(CHEER_BAGS_KEY) || "null"); } catch (e) { bags = null; }
    var bestP = Promise.resolve(null);
    if (a && store && rules && rules.progress) {
      bestP = store.listSessions().then(function (all) {
        var sk = Progress.skillsForAthlete(all, a.id, rules.progress);
        return sk && sk[tech] ? sk[tech].bestScore : null;
      }).catch(function () { return null; });
    }
    bestP.then(function (best) {
      if (my !== cheer.seq || state.phase !== "practice") return; // stopped or restarted while the store was read
      cheer.enc = Encourage.create(cheer.clips, { demo: !!state.demo, bestScore: best, bagState: bags });
      cheer.enc.start(startAt);
      cheer.timer = setInterval(function () {
        try { if (cheer.enc) playClip(cheer.enc.tick(Date.now())); } catch (e) { console.error("เสียงให้กำลังใจ:", e); }
      }, 500);
    });
  }

  function stopCheer(save) {
    cheer.seq++;
    if (cheer.timer) { clearInterval(cheer.timer); cheer.timer = null; }
    cheerPlayer.stop();
    tick.setDuck(false);
    if (save && cheer.enc) { try { lsSet(CHEER_BAGS_KEY, JSON.stringify(cheer.enc.bagState())); } catch (e) { /* ignore */ } }
    cheer.enc = null;
  }

  function applyStrokeResult(s, stroke, res) {
    var before = s.ignored;
    var rec = s.consider(stroke, res, state.model);
    if (s.ignored !== before) $("sysIgnored").textContent = s.ignored;
    if (!rec) return;
    if (!rec.unsure) state.stats.add({ tech: rec.tech, conf: rec.conf, gyroPeak: rec.gyroPeak, accPeak: rec.accPeak });
    var items = s.items, cfg = rules.score;
    var live = Practice.liveScore(items, cfg), dir = Practice.trendOf(items, cfg);
    $("liveScore").textContent = live; setRing($("liveScore"), live);
    $("liveTrend").textContent = TREND_TEXT[dir]; $("liveTrend").setAttribute("data-dir", dir);
    $("pCorrect").textContent = items.filter(function (r) { return r.correct; }).length;
    $("lastTech").textContent = rec.unsure ? "ยังดูไม่ออก" : (rec.tech ? techName(rec.tech) : "-");
    $("lastPower").textContent = Math.round(rec.gyroPeak) + " องศา/วินาที";
    fillBars($("barRow"), items.slice(-LIVE_BARS));
    state.ticks.push(rec.correct);
    tick.beep(rec.correct);
    try { if (cheer.enc) playClip(cheer.enc.swing({ correct: rec.correct, liveScore: live }, Date.now())); } catch (e) { console.error("เสียงให้กำลังใจ:", e); }
  }

  // Firmware v3 Edge AI: board sends 48-byte StrokePacket with probabilities already computed (synchronous path)
  function onBoardStroke(pkt) {
    if (!pkt || !pkt.probs) return;
    if (typeof pkt.inferUs === "number" && $("sysInfer")) {
      $("sysInfer").textContent = (pkt.inferUs / 1000).toFixed(2) + " ms";
    }
    if (ble && !state.replaying) {
      state.lost = lostBase + ble.strokeCounter.lost;
      $("lost").textContent = state.lost;
    }
    var s = state.session;
    if (!s || (state.phase !== "practice" && state.phase !== "draining")) return;
    var tS = (typeof pkt.tS === "number") ? pkt.tS : (pkt.peakTimeUs / 1e6);
    var stroke = {
      tS: tS,
      gyroPeak: pkt.gyroPeak,
      accPeak: pkt.accPeak,
      strokeId: pkt.strokeId,
      inferUs: pkt.inferUs || 0,
      flags: pkt.flags || 0
    };
    var res = classifyFromProba(pkt.probs, state.model.classes, Practice.ALLOWED);
    applyStrokeResult(s, stroke, res);
  }
  state.onBoardStroke = onBoardStroke;

  function stopPractice() {
    if (state.phase !== "practice") return; // Stop twice is ignored
    state.phase = "draining";
    stopCheer(true); // no more cheering after Stop; remember which clips were already heard
    stopMs = Date.now();
    var stopT = state.replaying ? (lastReplayTS + 0.2) : (elapsedSec() + 0.2);
    state.session.stop(stopT);
    $("btnStop").disabled = true; $("btnStopLabel").textContent = "กำลังสรุปผล...";
    // Wait up to drain_s for any in-flight StrokePacket whose peak occurred before stopT.
    var drainMs = Math.round((rules.swing_gate.drain_s || 0.9) * 1000), t0 = Date.now();
    drainTimer = setInterval(function () {
      if (state.phase !== "draining") { clearInterval(drainTimer); drainTimer = null; return; }
      if (state.rowsDone || Date.now() - t0 >= drainMs) finishPractice();
    }, 50);
  }

  function finishPractice() {
    if (state.phase !== "draining") return;
    clearInterval(drainTimer); drainTimer = null;
    stopCheer(true);
    // Stop pressed by hand mid-replay: rows kept coming during the drain (as live), now end the replay
    if (state.replaying && state.cancelReplay) state.cancelReplay();
    state.phase = "summary";
    var s = state.session, ids = playerIds(state.athlete, state.demo), player = ids.csv; // สาธิต: athlete = null -> "demo" / "p0"
    state.playerIds = ids;
    $("btnCloud").disabled = false;
    state.records = s.items.map(function (r) {
      return Object.assign({}, r, { player: player, target: s.target });
    });
    var st = state.summaryStats = Practice.sessionStats(s.items, rules.score);
    $("scrSummary").style.setProperty("--c", techColor(s.target));
    $("sSub").textContent = techName(s.target) + (state.demo ? " · สาธิต" : (state.athlete ? " · " + state.athlete.nickname : "")) + (levelLabel(s.level) ? " · ระดับ" + levelLabel(s.level) : "");
    $("sScore").textContent = st.n ? st.score : "-"; setRing($("sScore"), st.n ? st.score : 0);
    $("sCorrect").textContent = String(st.correct);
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
    $("sSaveNote").hidden = true;
    $("sGain").hidden = true; // EXP shows only once this round is saved (demo / no athlete / no swing: never)
    state.saved = saveRound(st); // after the screen is up: a failed save must never block the summary
  }

  // Save the finished round (not demo, >= 1 counted swing, an athlete chosen) as a session summary in the local store,
  // with its EXP: the athlete's skill now (from the saved rounds) -> Progress.applySession -> the record. The summary
  // shows that same result, so summary, history and home cards always agree. Saves run one after another, so a quick
  // "ฝึกอีกครั้ง" reads a skill that already includes the round before it.
  var saveChain = Promise.resolve();
  function saveRound(st) {
    if (state.demo || !(st.n >= 1) || !state.athlete || !store) return Promise.resolve(false);
    var mine = state.session, ath = state.athlete, cfg = rules.progress;
    var t0 = startMs, t1 = stopMs || Date.now(), iso = startIso; // a new round may start while this one is saving
    function onScreen() { return state.session === mine && state.phase === "summary"; }
    var job = saveChain.then(async function () {
      try {
        var skills = Progress.skillsForAthlete(await store.listSessions(), ath.id, cfg);
        var res = Progress.applySession(skills[mine.target], mine.items, st.score, t0, cfg);
        var rec = buildSessionRecord({
          athlete: ath, target: mine.target, stats: st,
          durationS: Math.round((t1 - t0) / 1000), startedAtIso: iso, progressResult: res,
          modelVersion: state.model.version, appVersion: APP_VERSION, uuid: newId(), nowIso: new Date().toISOString()
        });
        await store.putSession(rec);
        scheduleSync(); // ถ้าล็อกอินอยู่ สำรองขึ้น Drive อีก 5 วินาที (ไม่ระหว่างฝึก)
      } catch (e) {
        console.error("บันทึกรอบฝึกไม่สำเร็จ:", e);
        if (onScreen()) $("sSaveNote").hidden = false;
        return false;
      }
      // saved: a drawing error must not claim the save failed, nor crash — the summary stays up without the EXP block
      try { if (onScreen()) renderGain(res, st.n); }
      catch (e) { console.error("วาด EXP ไม่สำเร็จ:", e); $("sGain").hidden = true; }
      refreshSkillCards();
      return true;
    });
    // job never rejects (every step above catches), so the next save never waits on a failure and nothing goes unhandled
    saveChain = job;
    return job;
  }

  function goPick() {
    if (state.phase === "practice" || state.phase === "draining") return;
    stopSpeech();
    state.phase = "pick";
    show("scrPick");
    updateStart();
    refreshSkillCards(); // วันผ่านไประหว่างเปิดแอป: "ซ้อมล่าสุด" กับป้ายไม่ได้ซ้อมนานต้องตามวันจริง
  }

  // ---------- board telemetry ----------
  // Firmware v3 sends # stats and # ai_stats over INFO_UUID (handled in onInfo)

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

  // ---------- history (หน้าประวัติของนักกีฬาที่เลือก: กราฟคะแนนต่อท่า + รายการรอบ) ----------
  var HIST_ROWS = 10;
  function shortName(t) { return techName(t); } // ชื่อไทย (English) ไม่มีคำใต้ชื่อ
  var histSessions = [], histTech = "topspin", histAll = false, histLoadFailed = false;
  // ขนาดกราฟ (หน่วย viewBox 720x264): เส้นตาราง 100 อยู่ y=28, 0 อยู่ y=228; จุดคะแนนเว้นขอบ HC.pad ในกรอบที่ Chart.points คำนวณ
  var HC = { left: 44, right: 704, top: 28, bottom: 228, pad: 8 };

  function svgEl(name, attrs, text) {
    var e = document.createElementNS(SVG_NS, name);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function histTechColor(t) { return TECHS.indexOf(t) >= 0 ? "var(--tech-" + t + ")" : "var(--muted)"; }
  // วันที่แบบไทย "9 ธ.ค." (ใส่ปีเมื่อไม่ใช่ปีนี้)
  function fmtDay(iso, withYear) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "-";
    var o = { day: "numeric", month: "short" };
    if (withYear) o.year = "numeric";
    return d.toLocaleDateString("th-TH", o);
  }

  function renderHistChips(v) {
    var box = $("histChips");
    box.innerHTML = "";
    TECHS.forEach(function (t) {
      var b = mk("button", "chip"); b.type = "button";
      b.setAttribute("data-tech", t);
      b.style.setProperty("--c", histTechColor(t));
      b.setAttribute("aria-pressed", t === histTech ? "true" : "false");
      if (!v.counts[t]) { b.setAttribute("data-empty", ""); b.setAttribute("aria-label", shortName(t) + " ยังไม่มีรอบ"); }
      b.appendChild(mk("i"));
      b.appendChild(document.createTextNode(shortName(t)));
      b.addEventListener("click", function () {
        histTech = t;
        var all = box.querySelectorAll(".chip");
        for (var i = 0; i < all.length; i++) all[i].setAttribute("aria-pressed", all[i] === b ? "true" : "false");
        var a = currentAthlete();
        if (a) renderHistChart(historyView(histSessions, a.id, histTech));
      });
      box.appendChild(b);
    });
  }

  function renderHistChart(v) {
    var svg = $("histChart"), n = v.series.length, t = histTech;
    $("histChartSub").textContent = n ? shortName(t) + " " + v.counts[t] + " รอบ" : "";
    svg.toggleAttribute("hidden", n === 0); // SVG ไม่มี property hidden ต้องสลับ attribute (css [hidden] ซ่อนให้)
    $("histChartEmpty").hidden = n > 0;
    svg.innerHTML = "";
    if (!n) return;
    var scores = v.series.map(function (s) { return s.score; });
    // กรอบคำนวณจุด: กว้างเท่าพื้นที่ตาราง สูง = ตาราง + pad บนล่าง; เลื่อนกลุ่มขึ้นให้ 100 ตรงเส้นตาราง y=28 และ 0 ตรง y=228
    var pw = HC.right - HC.left, ph = HC.bottom - HC.top + 2 * HC.pad;
    var pts = Chart.points(scores, pw, ph, HC.pad).split(" ").map(function (p) { return p.split(",").map(Number); });

    var grid = svgEl("g", { "class": "grid" });
    [[100, HC.top], [50, (HC.top + HC.bottom) / 2], [0, HC.bottom]].forEach(function (g) {
      grid.appendChild(svgEl("line", { x1: HC.left, y1: g[1], x2: HC.right, y2: g[1] }));
      grid.appendChild(svgEl("text", { x: HC.left - 10, y: g[1] + 4, "text-anchor": "end" }, String(g[0])));
    });
    svg.appendChild(grid);

    var series = svgEl("g", { "class": "series", transform: "translate(" + HC.left + " " + (HC.top - HC.pad) + ")" });
    series.style.setProperty("--c", histTechColor(t));
    series.appendChild(svgEl("polyline", { points: pts.map(function (p) { return p[0] + "," + p[1]; }).join(" ") }));
    pts.forEach(function (p, i) {
      var c = svgEl("circle", { cx: p[0], cy: p[1], r: 4 });
      if (i === n - 1) c.setAttribute("class", "last");
      series.appendChild(c);
    });
    svg.appendChild(series);

    // คะแนนดีที่สุดเหนือจุด (ถ้าจุดชิดขอบบนให้วางใต้จุดแทน)
    var bi = 0;
    scores.forEach(function (sc, i) { if (sc >= scores[bi]) bi = i; });
    var best = svgEl("g", { "class": "best", transform: series.getAttribute("transform") });
    var by = pts[bi][1];
    best.appendChild(svgEl("text", { x: pts[bi][0], y: by < 14 ? by + 30 : by - 14, "text-anchor": "middle" }, String(scores[bi])));
    svg.appendChild(best);

    // ป้ายวันที่: ซ้ายสุด/ขวาสุดชิดขอบตาราง, กลางอยู่ใต้จุดกลาง; ซ้ำกันไม่ใส่ซ้ำ
    var yr = new Date().getFullYear();
    function lab(i) {
      var d = new Date(v.series[i].startedAt);
      return fmtDay(v.series[i].startedAt, !isNaN(d.getTime()) && d.getFullYear() !== yr);
    }
    var xl = svgEl("g", { "class": "xlab" }), first = lab(0), last = lab(n - 1);
    function xlab(text, x, anchor) { xl.appendChild(svgEl("text", { x: x, y: HC.bottom + 28, "text-anchor": anchor }, text)); }
    if (n === 1) xlab(first, HC.left + pts[0][0], "middle");
    else if (first === last) xlab(first, (HC.left + HC.right) / 2, "middle");
    else {
      xlab(first, HC.left, "start"); xlab(last, HC.right, "end");
      var mi = Math.floor((n - 1) / 2), mid = lab(mi);
      if (n >= 3 && mid !== first && mid !== last) xlab(mid, HC.left + pts[mi][0], "middle");
    }
    svg.appendChild(xl);

    svg.setAttribute("aria-label", "กราฟคะแนน " + n + " รอบล่าสุดของท่า" + shortName(t) +
      (n > 1 ? " จาก " + scores[0] + " เป็น " + scores[n - 1] + " ดีที่สุด " + scores[bi] : " คะแนน " + scores[0]));
  }

  function renderHistList(v) {
    var rows = v.rows, shown = histAll ? rows : rows.slice(0, HIST_ROWS), body = $("histRows");
    var yr = new Date().getFullYear();
    body.innerHTML = "";
    shown.forEach(function (s) {
      var tr = mk("tr"), d = new Date(s.startedAt);
      tr.style.setProperty("--c", histTechColor(s.technique));
      tr.appendChild(mk("td", "date", fmtDay(s.startedAt, !isNaN(d.getTime()) && d.getFullYear() !== yr)));
      var tt = mk("td", "t"); tt.appendChild(mk("span", "tech", shortName(s.technique))); tr.appendChild(tt);
      tr.appendChild(mk("td", "n cor", String(s.correct)));
      var sc = mk("td", "n score"); sc.appendChild(mk("b", "", String(s.score))); tr.appendChild(sc);
      tr.appendChild(mk("td", "n exp", historyExpText(s)));
      tr.appendChild(mk("td", "mob", "ถูกท่า " + s.correct + " · " + historyExpText(s) + " EXP"));
      body.appendChild(tr);
    });
    $("histTable").hidden = !rows.length;
    $("histListEmpty").hidden = rows.length > 0;
    $("histListSub").textContent = rows.length > HIST_ROWS ? shown.length + " จาก " + rows.length + " รอบ" : "";
    $("histFoot").hidden = rows.length <= HIST_ROWS;
    $("histMoreLabel").textContent = histAll ? "แสดงเฉพาะ " + HIST_ROWS + " รอบล่าสุด" : "ดูทั้งหมด " + rows.length + " รอบ";
    $("btnHistMore").setAttribute("aria-expanded", histAll ? "true" : "false");
  }

  function renderHistory() {
    var a = currentAthlete();
    $("histError").hidden = !histLoadFailed;
    $("histNoAthlete").hidden = !!a;
    $("histBody").hidden = !a || histLoadFailed;
    $("histAvatar").hidden = !a;
    $("histRange").hidden = !a;
    if (!a) { $("histTitle").textContent = "ประวัติ"; return; }
    var v = historyView(histSessions, a.id, histTech);
    $("histAvatar").textContent = Athletes.initial(a.nickname);
    $("histAvatar").style.setProperty("--ac", a.color);
    $("histTitle").textContent = "ประวัติของ" + a.nickname;
    if (v.rows.length) {
      var yr = new Date().getFullYear();
      var newest = v.rows[0].startedAt, oldest = v.rows[v.rows.length - 1].startedAt;
      var wy = new Date(newest).getFullYear() !== yr || new Date(oldest).getFullYear() !== yr;
      var f = fmtDay(oldest, wy), l = fmtDay(newest, wy);
      $("histRange").textContent = f === l ? f : f + " – " + l;
    } else $("histRange").textContent = "ยังไม่มีรอบฝึก";
    $("histRounds").textContent = v.totals.rounds;
    $("histSwings").textContent = v.totals.correct;
    $("histCorrect").textContent = v.totals.correctPct === null ? "-" : v.totals.correctPct + "%";
    $("histBest").textContent = v.totals.best === null ? "-" : v.totals.best;
    renderHistChips(v);
    renderHistChart(v);
    renderHistList(v);
  }

  async function openHistory() {
    if (state.phase !== "pick") return;
    histTech = "topspin"; histAll = false; histLoadFailed = false; histSessions = [];
    if (currentAthlete() && store) {
      try { histSessions = await store.listSessions(); }
      catch (e) { console.error("อ่านประวัติไม่สำเร็จ:", e); histLoadFailed = true; }
    }
    if (state.phase !== "pick") return; // a demo run started while the store was being read
    var a = currentAthlete();
    if (a) { var first = historyView(histSessions, a.id, histTech); if (first.latestTech) histTech = first.latestTech; }
    renderHistory();
    show("scrHistory");
    $("histTitle").focus({ preventScroll: true });
  }

  function closeHistory() {
    if (state.phase !== "pick") return;
    show("scrPick");
    refreshSkillCards();
    focusFirstShown([$("btnHistory"), $("btnManage"), $("btnAddFirst"), $("btnSettings")]);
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
    var b = $("batt");
    if (v.level === "unknown") b.textContent = v.text;
    else { b.textContent = v.text.replace(/%$/, ""); b.appendChild(mk("small", "", "%")); } // 79<small>%</small>
    // ช่องในตัวแบตกว้าง 26 หน่วย (viewBox 38×22)
    $("battFill").setAttribute("width", String(typeof pct === "number" ? Math.round(260 * Math.max(0, Math.min(100, pct)) / 100) / 10 : 0));
    $("battBolt").toggleAttribute("hidden", !v.charging); // SVG ไม่มี property hidden ต้องสลับ attribute (css [hidden] ซ่อนให้)
    return v;
  }
  function onInfo(text) {
    var p = parseInfoText(text);
    if (p.charging !== undefined) lastCharging = p.charging;
    if (p.battMv !== undefined) $("sysBatt").textContent = p.battMv + " mV";
    if (p.meanDtUs !== undefined && p.meanDtUs > 0) {
      $("sysRate").textContent = String(Math.round(1e6 / p.meanDtUs));
    }
    if (p.inferUs !== undefined && $("sysInfer")) {
      $("sysInfer").textContent = (p.inferUs / 1000).toFixed(2) + " ms";
    }
    if (p.freeHeap !== undefined && $("sysHeap")) {
      $("sysHeap").textContent = Math.round(p.freeHeap / 1024) + " KB";
    }
    if (p.droppedSwings !== undefined && !state.replaying) {
      $("lost").textContent = String(lostBase + (ble ? ble.strokeCounter.lost : 0) + p.droppedSwings);
    }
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
    diag.note("ผู้ใช้กดเชื่อมต่อ (" + (document.visibilityState || "?") + ")");
    lowBattWarned = false; lastCharging = undefined; // การเชื่อมต่อใหม่ = เตือนแบตต่ำได้อีกครั้ง (รีเซ็ตก่อนต่อ กันข้อมูลแรกมาก่อน)
    renderBatt(undefined, undefined); // ล้างค่าแบตของการเชื่อมต่อก่อนหน้า
    if ($("bleMsg").textContent === LOW_BATT_MSG || $("bleMsg").textContent === LEGACY_V2_MSG) $("bleMsg").hidden = true;
    $("btnConnect").disabled = true; $("btnReconnect").disabled = true;
    initVoice(true); // synchronously inside the click = user gesture; says "เชื่อมต่อแล้ว" once voices load
    if (diagMine) { diagMine = null; diag.abort("เชื่อมต่อใหม่ทับลิงก์เดิมที่ยังไม่ถูกตัด"); }
    if (ble) { lostBase += ble.strokeCounter.lost; try { ble.disconnect(); } catch (_) { /* ignore */ } }
    var mine = ble = new PaddleBLE();
    renderBle();
    try {
      var res = await mine.connect(null, function (text) {
        if (ble === mine) {
          if (diagMine !== mine) { diagMine = mine; diag.connected(); } // ข้อความแรกมาถึง = เปิดรับ notification สำเร็จ
          diag.info(text);
        }
        onInfo(text);
      }, function () {
        if (ble !== mine) return;
        if (diagMine === mine) { diagMine = null; diag.disconnected(userDisconnect); }
        state.connected = false; connecting = false;
        renderBle(); // userDisconnect ตัดสินว่าเป็นหลุดจริง (แสดงแถบเชื่อมต่อใหม่ session ยังอยู่) หรือผู้ใช้กดเอง
        $("btnConnect").disabled = false; $("btnReconnect").disabled = false;
        updateStart();
      }, function (pkt) {
        if (ble === mine) diag.stroke(pkt); // นับที่ "เว็บรับได้" ก่อนด่านอื่นทั้งหมด
        if (ble === mine && !state.replaying) onBoardStroke(pkt);
      });
      if (res && res.firmwareMode === "legacy_v2") {
        try { mine.disconnect(); } catch (_) { /* ignore */ }
        if (ble === mine) ble = null;
        state.connected = false; connecting = false;
        renderBle();
        setConn(LEGACY_V2_MSG, "off");
        $("bleMsg").textContent = LEGACY_V2_MSG; $("bleMsg").hidden = false;
        $("btnConnect").disabled = false; $("btnReconnect").disabled = false;
        updateStart();
        return;
      }
      state.connected = true; connecting = false;
      renderBle();
      $("btnReconnect").disabled = false;
    } catch (e) {
      console.error("BLE connect failed:", e);
      diag.abort("เชื่อมต่อไม่สำเร็จ: " + ((e && e.name) || "?") + " " + ((e && e.message) || ""));
      if (diagMine === mine) diagMine = null;
      try { mine.disconnect(); } catch (_) { /* ignore */ }
      if (ble === mine) { lostBase += mine.strokeCounter.lost; ble = null; }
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

  // After a replay ends, is cancelled or fails (state.replaying is already false): the Connect button and status
  // come from UiState.bleView again, so a paddle that stayed connected gets its "ยกเลิกเชื่อมต่อ" button back.
  // Without a paddle the replay's own message is shown; a demo never had a live link, so no reconnect bar.
  function replayEndedUi(text) {
    renderBle();
    if (state.connected) return;
    setConn(text, "off");
    $("reconnectBar").hidden = true;
    if (!PaddleBLE.isSupported()) $("btnConnect").disabled = true;
  }

  function runReplay(file) {
    if (!/^[A-Za-z0-9_.-]+\.json$/.test(file)) { setConn("ชื่อไฟล์ replay ไม่ถูกต้อง", "off"); return Promise.resolve(false); }
    var normalizedFile = file.replace(/^stream_/, "strokes_");
    var m = /^strokes_([a-z]+)_/.exec(normalizedFile);
    if (!m || Practice.ALLOWED.indexOf(m[1]) < 0) { setConn("ชื่อไฟล์ replay ไม่บอกท่าที่ฝึก", "off"); return Promise.resolve(false); }
    if (state.replaying || state.phase === "practice" || state.phase === "draining") return Promise.resolve(false);
    // Synchronously, before the fetch: when called from a tap (btnAgain, demo button) this is still inside the
    // user gesture, so iOS lets the AudioContext start. startPractice() runs after the fetch, outside the gesture.
    tick.unlock();
    state.replaying = true; state.replayPending = true; state.replayFile = normalizedFile; state.replayDone = false;
    updateStart(); // Start stays disabled until the file is loaded and the session really starts
    setConn("เล่นซ้ำข้อมูลบันทึก", "busy");
    $("btnConnect").disabled = true; // no live strokes mixed into the replay
    return fetchJson("demo/" + normalizedFile).then(function (fx) {
      var strokes = Array.isArray(fx.strokes) ? fx.strokes.slice() : [];
      state.replayPending = false;
      if (state.phase !== "pick") goPick();
      selectTech(m[1]);
      startPractice();
      var pos = 0;
      state.replayStrokes = strokes; // for tests: lets a throttled page be driven by hand
      state.cancelReplay = function () {
        pos = strokes.length;
        clearInterval(replayTimer); replayTimer = null;
        state.replaying = false;
        replayEndedUi("หยุดเล่นซ้ำแล้ว");
      };
      state.replayStep = function () {
        if (pos >= strokes.length) return false;
        var st = strokes[pos++];
        if (typeof st.tS === "number" && st.tS > lastReplayTS) lastReplayTS = st.tS;
        onBoardStroke(st);
        if (pos >= strokes.length) {
          clearInterval(replayTimer); replayTimer = null;
          state.replaying = false; state.replayDone = true;
          replayEndedUi("เล่นซ้ำจบแล้ว");
          state.rowsDone = true; // no more strokes will come: the drain need not wait
          stopPractice();
        }
        return true;
      };
      replayTimer = setInterval(state.replayStep, 700);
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
  // iPhone (Bluefy/Safari) ไม่รองรับดาวน์โหลดไฟล์จากปุ่มโดยตรงเสมอไป: ใช้แผ่นแชร์ของระบบก่อน ถ้าไม่ได้ให้ดาวน์โหลดและเปิดช่องคัดลอกข้อความ CSV ไว้เป็นทางสำรอง
  function csvFileName() {
    return (state.demo ? "demo_" : "") + "paddle_" + (state.session ? state.session.target : "session") + "_" + (state.playerIds || playerIds(null, state.demo)).csv + ".csv";
  }
  function showExportFallback(csv, msg) {
    $("exportText").value = csv;
    if (msg) $("exportMsg").textContent = msg;
    $("exportCopied").hidden = true;
    $("exportBox").hidden = false;
    $("exportBox").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  function exportCsv() {
    var csv = "\uFEFF" + buildCsv(state.records), name = csvFileName();
    var file = null;
    try { file = new File([csv], name, { type: "text/csv" }); } catch (e) { file = null; }
    if (file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: name }).catch(function (e) {
        if (e && e.name === "AbortError") return; // ผู้ใช้ปิดแผ่นแชร์เอง
        showExportFallback(csv, "แชร์ไฟล์ไม่สำเร็จ กดคัดลอกข้อความด้านล่างแล้ววางลงแอปโน้ตหรืออีเมลของตัวเอง");
      });
      return;
    }
    var a = document.createElement("a");
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    showExportFallback(csv, "ถ้าไฟล์ไม่ถูกบันทึกในเครื่อง ให้กดคัดลอกแล้ววางลงแอปโน้ตหรืออีเมลของตัวเอง ข้อมูลนี้คือไฟล์ CSV เดียวกัน");
  }
  function copyCsv() {
    var ta = $("exportText");
    function done() { $("exportCopied").hidden = false; }
    function legacy() {
      ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length);
      try { if (document.execCommand("copy")) done(); } catch (e) { /* ผู้ใช้เลือกข้อความเองได้ */ }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(done, legacy);
    else legacy();
  }
  $("btnCopyCsv").addEventListener("click", copyCsv);
  window.exportCsv = exportCsv;

  // ---------- ไฟล์สำรองข้อมูล (นักกีฬา + รอบฝึก) ----------
  function backupMsg(msg, bad) {
    var p = $("backupMsg");
    p.textContent = msg || ""; p.hidden = !msg;
    p.classList.toggle("is-bad", !!bad);
  }
  async function exportBackup() {
    if (!store) { backupMsg("ที่เก็บข้อมูลยังไม่พร้อม ลองอีกครั้งในสักครู่", true); return; }
    var data;
    try { data = await store.exportAll(); } catch (e) { backupMsg("อ่านข้อมูลในเครื่องไม่สำเร็จ", true); return; }
    var b = DriveSync.buildBackup(data, new Date().toISOString());
    var file = null;
    try { file = new File([b.text], b.filename, { type: "application/json" }); } catch (e) { file = null; }
    if (file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: b.filename }); backupMsg("ส่งออกไฟล์สำรองแล้ว"); return; }
      catch (e) { if (e && e.name === "AbortError") return; /* อย่างอื่นล้ม: ไปทางสำรองด้านล่าง */ }
    }
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([b.text], { type: "application/json" }));
    a.download = b.filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    $("backupText").value = b.text;
    $("backupBox").hidden = false;
    backupMsg("สร้างไฟล์ " + b.filename + " แล้ว ถ้าไม่พบไฟล์ในเครื่อง ให้ใช้ช่องคัดลอกด้านล่าง");
  }
  function readFileText(file) {
    if (file.text) return file.text();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(r.error); };
      r.readAsText(file);
    });
  }
  // นำเข้า = รวมกับข้อมูลในเครื่อง (ใหม่กว่าชนะ) ไม่ใช่ทับทั้งหมด; ไฟล์เสียต้องไม่แตะข้อมูลเดิม
  async function importBackup(file) {
    if (!file) return;
    if (!store) { backupMsg("ที่เก็บข้อมูลยังไม่พร้อม ลองอีกครั้งในสักครู่", true); return; }
    var incoming;
    try { incoming = DriveSync.parseBackup(await readFileText(file)); }
    catch (e) { backupMsg("ไฟล์สำรองนี้อ่านไม่ได้ ข้อมูลเดิมไม่ถูกเปลี่ยน", true); return; }
    try {
      var merged = DriveSync.merge(await store.exportAll(), incoming);
      await store.replaceAll(merged);
      await reloadAthletes();
    } catch (e) { backupMsg("นำเข้าไม่สำเร็จ ข้อมูลเดิมไม่ถูกเปลี่ยน", true); return; }
    if (state.athleteId && !findAthlete(state.athleteId)) { state.athleteId = null; lsSet(LAST_ATHLETE_KEY, ""); }
    renderAthletes(); updateStart(); refreshSkillCards();
    var alive = state.athletes.filter(function (a) { return !a.deleted; }).length;
    var rounds = incoming.sessions.filter(function (x) { return !x.deleted; }).length;
    backupMsg("นำเข้าแล้ว: ในไฟล์มีรอบฝึก " + rounds + " รอบ ตอนนี้มีนักกีฬา " + alive + " คน" +
      (alive > Athletes.MAX ? " แอปแสดงได้ " + Athletes.MAX + " คน ลบบางคนในหน้าจัดการนักกีฬา" : ""), alive > Athletes.MAX);
  }
  function copyBackup() {
    var ta = $("backupText");
    function done() { backupMsg("คัดลอกแล้ว วางลงแอปโน้ตหรืออีเมลของตัวเอง"); }
    function legacy() {
      ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length);
      try { if (document.execCommand("copy")) done(); } catch (e) { /* ผู้ใช้เลือกข้อความเองได้ */ }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(done, legacy);
    else legacy();
  }
  $("btnBackupExport").addEventListener("click", exportBackup);
  $("btnBackupImport").addEventListener("click", function () { $("backupFile").value = ""; $("backupFile").click(); });
  $("backupFile").addEventListener("change", function () { importBackup($("backupFile").files[0]); });
  $("btnBackupCopy").addEventListener("click", copyBackup);

  // ---------- บัญชี Google + สำรองขึ้น Drive (ไม่บังคับ) ----------
  // ข้อมูลหลักอยู่ในเครื่อง (IndexedDB แยกตามบัญชี) แล้วซิงก์ขึ้น Drive appDataFolder เมื่อมีอินเทอร์เน็ตและล็อกอินอยู่
  // token อยู่ในหน่วยความจำ: โหลดหน้าใหม่แล้วต้องกด "เชื่อมต่อ Google อีกครั้ง" 1 ครั้ง (ข้อมูลในเครื่องยังใช้ได้ตามปกติ)
  var auth = null, syncBusy = false, syncTimer = null, syncErr = "";
  var SYNC_DELAY_MS = 5000;
  // "redirect" = ล็อกอินแบบเปลี่ยนหน้า (ไม่ใช้หน้าต่างเด้ง) ตั้งเมื่อผู้ใช้กดลองแบบเปลี่ยนหน้า เพราะบางเบราว์เซอร์ (เช่น Bluefy) หน้าต่างไม่ส่งผลกลับ
  var LOGIN_FLOW_KEY = "smartpaddle.loginFlow";
  // บันทึกการล็อกอินล่าสุด (เก็บ 12 บรรทัดในเครื่อง ไม่มีโทเค็น/อีเมล) ไว้ให้ผู้ใช้ถ่ายภาพส่งเมื่อล็อกอินไม่ผ่าน
  var AUTH_LOG_KEY = "smartpaddle.authLog";
  function renderAuthLog() {
    var list = [];
    try { list = JSON.parse(lsGet(AUTH_LOG_KEY) || "[]"); } catch (e) { list = []; }
    $("acctLog").textContent = list.length ? list.join("\n") : "(ยังไม่มีบันทึก)";
  }
  function authLog(msg) {
    try {
      var list = JSON.parse(lsGet(AUTH_LOG_KEY) || "[]");
      list.push(new Date().toTimeString().slice(0, 8) + " " + msg);
      lsSet(AUTH_LOG_KEY, JSON.stringify(list.slice(-12)));
    } catch (e) { /* บันทึกไม่ได้ก็ข้าม */ }
    renderAuthLog();
  }
  var redirectOffer = false; // true หลังล็อกอินแบบหน้าต่างล้มเหลว: แสดงปุ่มลองแบบเปลี่ยนหน้า

  function acctBusyNow() { return state.phase === "practice" || state.phase === "draining" || !!state.replaying; }
  function acctMsg(msg, bad) {
    var p = $("acctStatus");
    p.textContent = msg || ""; p.hidden = !msg;
    p.classList.toggle("is-bad", !!bad);
  }
  function acctErrText(e) {
    if (e && e.message === "offline") return "ต่อ Google ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่";
    var code = e && e.detail ? " (รหัส: " + e.detail + ")" : "";
    return "ล็อกอินไม่สำเร็จหรือถูกยกเลิก" + code + " ถ้าหน้าต่างล็อกอินไม่เด้งหรือไม่ส่งผลกลับ ให้กด \"ลองล็อกอินแบบเปลี่ยนหน้า\" ด้านล่าง";
  }
  function whenText(iso) {
    var d = new Date(iso), t = d.toTimeString().slice(0, 5), n = new Date();
    return d.toDateString() === n.toDateString() ? t : d.getDate() + "/" + (d.getMonth() + 1) + " " + t;
  }
  function hasLiveData(d) {
    return !!d && (d.athletes.some(function (a) { return !a.deleted; }) || d.sessions.some(function (x) { return !x.deleted; }));
  }
  async function countUnsynced() {
    try {
      var last = await store.getMeta("lastSyncAt");
      return (await store.listSessions()).filter(function (x) { return !last || (x.updatedAt || "") > last; }).length;
    } catch (e) { return 0; }
  }

  async function renderSyncStatus() {
    if (accountSub === null) { acctMsg(""); return; }
    var last = null;
    try { last = await store.getMeta("lastSyncAt"); } catch (e) { /* ไม่มีก็ถือว่ายังไม่เคย */ }
    var unsynced = await countUnsynced();
    var alive = state.athletes.filter(function (a) { return !a.deleted; }).length;
    var parts = [];
    if (!auth.current()) parts.push("ยังไม่ได้เชื่อมต่อ Google ในรอบนี้ ข้อมูลยังบันทึกในเครื่องตามปกติ");
    parts.push(last ? "สำรองล่าสุด " + whenText(last) : "ยังไม่เคยสำรอง");
    if (unsynced > 0) parts.push("ยังไม่ได้สำรอง " + unsynced + " รอบ");
    if (syncErr) parts.push(syncErr);
    if (alive > Athletes.MAX) parts.push("มีนักกีฬาเกิน " + Athletes.MAX + " คน แอปแสดง " + Athletes.MAX + " คนแรก ลบบางคนในหน้าจัดการนักกีฬา");
    acctMsg(parts.join(" · "), !!syncErr || alive > Athletes.MAX);
  }

  // preload: โหลดสคริปต์ Google ไว้ล่วงหน้า ทำเฉพาะตอนเปิดหน้าตั้งค่า (ไม่ติดต่อ Google ตอนเปิดแอปเฉยๆ)
  async function renderAccount(preload) {
    if (!auth || !auth.available()) { $("acctGroup").hidden = true; return; }
    $("acctGroup").hidden = false;
    $("acctVer").textContent = "รุ่นแอป " + APP_VERSION + " · ล็อกอินแบบ" + (lsGet(LOGIN_FLOW_KEY) === "redirect" ? "เปลี่ยนหน้า" : "หน้าต่างเด้ง");
    renderAuthLog();
    var signedIn = accountSub !== null, connected = !!auth.current();
    var rem = Auth.lastAccount({ getItem: lsGet });
    $("acctEmail").hidden = !signedIn;
    $("acctEmail").textContent = signedIn && rem ? rem.email : "";
    $("btnSignIn").hidden = connected;
    $("btnSignInRedirect").hidden = connected || !redirectOffer;
    $("btnSignIn").textContent = signedIn ? "เชื่อมต่อ Google อีกครั้ง" : "เข้าสู่ระบบด้วย Google";
    $("btnSyncNow").hidden = !connected;
    $("btnSignOut").hidden = !signedIn;
    $("btnAcctWipe").hidden = !signedIn;
    await renderSyncStatus();
    if (preload && !connected && navigator.onLine && lsGet(LOGIN_FLOW_KEY) !== "redirect") auth.preload(); // โหลด GIS ไว้ให้ปุ่มล็อกอินเปิดหน้าต่างได้ทันทีเมื่อกด
  }

  async function syncNow(manual) {
    if (syncBusy || !auth || accountSub === null || !auth.current()) return;
    if (!navigator.onLine) { syncErr = "สำรองไม่สำเร็จ: " + DriveSync.reasonText("offline"); renderSyncStatus(); return; }
    syncBusy = true; syncErr = "";
    var s = store, sub = accountSub;
    $("btnSyncNow").disabled = true; acctMsg("กำลังสำรอง…");
    var r, iso = new Date().toISOString();
    try {
      r = await DriveSync.syncOnce(s, DriveSync.client(function (u, i) { return fetch(u, i); }, function (refresh) {
        return auth.getToken({ silent: !manual, force: !!refresh });
      }), iso);
    } finally { syncBusy = false; $("btnSyncNow").disabled = false; }
    if (accountSub !== sub) return; // สลับบัญชีระหว่างสำรอง: ผลนี้ไม่ใช่ของบัญชีที่เปิดอยู่แล้ว
    if (r.ok) {
      try { await s.setMeta("lastSyncAt", iso); } catch (e) { /* ข้ามได้ */ }
      if (r.pulled > 0) { await reloadAthletes(); afterStoreSwitch(); }
      authLog("สำรองขึ้น Drive ผ่าน ดึง " + r.pulled + " ส่ง " + r.pushed);
    } else { syncErr = "สำรองไม่สำเร็จ: " + DriveSync.reasonText(r.reason); authLog("สำรองไม่ผ่าน: " + r.reason); }
    renderSyncStatus();
  }

  // 5 วินาทีหลังบันทึกรอบ (รอบใหม่ภายในช่วงนั้นรวมเป็นการสำรองครั้งเดียว) ไม่สำรองระหว่างฝึก
  function scheduleSync() {
    try {
      if (!auth || accountSub === null || !auth.current()) return;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(function () {
        if (acctBusyNow()) { scheduleSync(); return; }
        syncNow(false);
      }, SYNC_DELAY_MS);
    } catch (e) { /* การสำรองล้มต้องไม่กระทบการบันทึกรอบ */ }
  }

  // หลังเปลี่ยนฐานข้อมูล/ดึงข้อมูลจาก Drive: คนที่เลือกไว้ไม่อยู่แล้วให้ล้าง แล้ววาดหน้าใหม่
  function afterStoreSwitch() {
    if (state.athleteId && !findAthlete(state.athleteId)) { state.athleteId = null; lsSet(LAST_ATHLETE_KEY, ""); }
    renderAthletes();
    $("storeNote").hidden = !storeVolatile;
    updateStart();
    refreshSkillCards();
  }

  // เข้าสู่ระบบสำเร็จ: เปิดฐานข้อมูลของบัญชีนั้น และถามย้ายข้อมูล guest เฉพาะตอนเข้าบัญชีจากสถานะ guest
  async function applySignIn(u) {
    await saveChain; await state.athletesReady; // รอบที่กำลังบันทึกต้องลงฐานเดิมให้เสร็จก่อน
    var prev = accountSub;
    if (prev === u.sub) { await renderAccount(); syncNow(true); return; }
    var guestStore = null, guestVolatile = storeVolatile, guestData = null;
    if (prev === null) { guestStore = store; guestData = await guestStore.exportAll(); }
    var plan = Auth.planAccountSwitch({ guestHasData: hasLiveData(guestData), prevSub: prev, newSub: u.sub });
    await openStoreFor(u.sub);
    await reloadAthletes();
    state.athleteId = null; lsSet(LAST_ATHLETE_KEY, "");
    if (plan.askMoveGuest && window.confirm("ย้ายข้อมูลนักกีฬาในเครื่องนี้ไปเก็บในบัญชี " + u.email + " ไหม\nถ้ากด ยกเลิก ข้อมูลเดิมจะยังอยู่ในเครื่อง ใช้ได้ตอนไม่ได้ล็อกอิน")) {
      var merged = DriveSync.merge(await store.exportAll(), guestData);
      await store.replaceAll(merged); // ลงฐานบัญชีให้สำเร็จก่อน แล้วค่อยล้างฐาน guest
      await reloadAthletes();
      try {
        if (guestVolatile) await guestStore.clear();
        else { var g = await Store.openIndexedDb(Store.dbNameFor(null)); await g.clear(); g.close(); }
      } catch (e) { console.warn("ล้างข้อมูล guest ไม่สำเร็จ (ข้อมูลอยู่ในบัญชีแล้ว):", e); }
    }
    afterStoreSwitch();
    await renderAccount();
    syncNow(true);
  }

  async function onSignInClick() {
    if (acctBusyNow()) { acctMsg("กำลังฝึกอยู่ จบรอบก่อนแล้วค่อยล็อกอิน", true); return; }
    if (!navigator.onLine) { acctMsg("ต้องต่ออินเทอร์เน็ต", true); return; }
    if (lsGet(LOGIN_FLOW_KEY) === "redirect") { onSignInRedirectClick(); return; }
    $("btnSignIn").disabled = true; acctMsg("กำลังเปิดหน้าล็อกอิน Google …");
    authLog("เริ่มล็อกอินแบบหน้าต่างเด้ง");
    var u;
    try { u = await auth.signIn(); }
    catch (e) {
      console.warn("ล็อกอินแบบหน้าต่างไม่สำเร็จ:", e && e.message, e && e.detail);
      authLog("หน้าต่างเด้งล้มเหลว: " + (e && e.message) + (e && e.detail ? " รหัส " + e.detail : ""));
      redirectOffer = !(e && e.message === "offline");
      acctMsg(acctErrText(e), true); $("btnSignIn").disabled = false;
      $("btnSignInRedirect").hidden = !redirectOffer;
      return;
    }
    redirectOffer = false;
    authLog("ล็อกอินแบบหน้าต่างเด้งผ่าน");
    $("btnSignIn").disabled = false;
    try { await applySignIn(u); }
    catch (e) { console.error("เปลี่ยนบัญชีไม่สำเร็จ:", e); acctMsg("เปลี่ยนบัญชีไม่สำเร็จ ข้อมูลเดิมยังอยู่ในเครื่อง", true); }
  }

  // เปลี่ยนหน้าไปล็อกอินที่ Google แล้วกลับมาที่หน้านี้ (หน้าเว็บโหลดใหม่ ผลถูกรับใน initAccount)
  function onSignInRedirectClick() {
    if (acctBusyNow()) { acctMsg("กำลังฝึกอยู่ จบรอบก่อนแล้วค่อยล็อกอิน", true); return; }
    if (!navigator.onLine) { acctMsg("ต้องต่ออินเทอร์เน็ต", true); return; }
    lsSet(LOGIN_FLOW_KEY, "redirect");
    authLog("เริ่มล็อกอินแบบเปลี่ยนหน้า redirect_uri=" + auth.redirectUri());
    acctMsg("กำลังพาไปหน้าล็อกอินของ Google …");
    try { auth.signInRedirect(); } catch (e) { acctMsg("เริ่มล็อกอินไม่สำเร็จ", true); }
  }

  async function leaveAccount(note) {
    await saveChain; await state.athletesReady;
    clearTimeout(syncTimer);
    try { await auth.signOut(); } catch (e) { /* ไม่ต่อเน็ตก็ออกจากเครื่องนี้ได้ */ }
    await openStoreFor(null);
    await reloadAthletes();
    state.athleteId = null; lsSet(LAST_ATHLETE_KEY, ""); syncErr = "";
    afterStoreSwitch();
    await renderAccount();
    acctMsg(note);
  }

  async function onSignOutClick() {
    if (acctBusyNow()) { acctMsg("กำลังฝึกอยู่ จบรอบก่อนแล้วค่อยออกจากระบบ", true); return; }
    var n = await countUnsynced();
    if (n > 0 && auth.current()) { await syncNow(true); n = await countUnsynced(); }
    if (n > 0 && !window.confirm("มี " + n + " รอบที่ยังไม่ได้สำรองขึ้น Google Drive ข้อมูลยังอยู่ในเครื่อง และจะกลับมาเมื่อล็อกอินบัญชีนี้อีกครั้ง ออกจากระบบเลยไหม")) return;
    await leaveAccount("ออกจากระบบแล้ว ข้อมูลของบัญชีนี้ยังอยู่ในเครื่อง จะกลับมาเมื่อล็อกอินบัญชีเดิมอีกครั้ง");
  }

  async function onAcctWipeClick() {
    if (acctBusyNow()) { acctMsg("กำลังฝึกอยู่ จบรอบก่อนแล้วค่อยลบข้อมูล", true); return; }
    var rem = Auth.lastAccount({ getItem: lsGet }), n = await countUnsynced();
    if (!window.confirm("ลบข้อมูลของบัญชี " + (rem ? rem.email : "นี้") + " ออกจากเครื่องนี้ใช่ไหม\n" +
      (n > 0 ? "มี " + n + " รอบที่ยังไม่ได้สำรองขึ้น Google Drive และจะหายถาวร\n" : "") +
      "ข้อมูลที่สำรองไว้ใน Google Drive ไม่ถูกลบ และจะกลับมาเมื่อล็อกอินใหม่")) return;
    await saveChain; await state.athletesReady;
    try { await store.clear(); } catch (e) { acctMsg("ลบข้อมูลไม่สำเร็จ ข้อมูลเดิมยังอยู่", true); return; }
    await leaveAccount("ลบข้อมูลของบัญชีนี้ออกจากเครื่องแล้ว");
  }

  async function initAccount() {
    try {
      var r = await fetch("auth_config.json");
      if (!r.ok) throw new Error("HTTP " + r.status);
      auth = Auth.create(await r.json(), {});
    } catch (e) { auth = null; } // ไม่มีไฟล์ตั้งค่า = ไม่แสดงส่วนล็อกอิน แอปใช้ได้ตามปกติ
    $("btnSignIn").addEventListener("click", onSignInClick);
    $("btnSignInRedirect").addEventListener("click", onSignInRedirectClick);
    $("btnSyncNow").addEventListener("click", function () { syncNow(true); });
    $("btnSignOut").addEventListener("click", onSignOutClick);
    $("btnAcctWipe").addEventListener("click", onAcctWipeClick);
    window.addEventListener("online", scheduleSync);
    renderAccount();
    if (!auth) return;
    // กลับมาจากหน้าล็อกอินของ Google (โหมดเปลี่ยนหน้า): รับผล เปิดบัญชี แล้วเปิดหน้าตั้งค่าให้เห็นผล
    var user = null, err = null;
    var hashKeys = (location.hash || "").replace(/^#/, "").split("&").map(function (p) { return p.split("=")[0]; }).filter(Boolean);
    try { user = await auth.completeRedirect(); } catch (e) { err = e; }
    if (hashKeys.indexOf("access_token") >= 0 || hashKeys.indexOf("error") >= 0) {
      authLog("กลับจาก Google พร้อมคำตอบใน URL (" + hashKeys.join(",") + ") → " + (user ? "ผ่าน" : "ไม่ผ่าน " + (err && err.detail || "")));
    }
    if (!user && !err) return;
    await state.athletesReady;
    openSettings();
    if (err) {
      redirectOffer = true;
      await renderAccount(false); // วาดสถานะก่อน แล้วค่อยแสดงข้อความผิดพลาดทับ (ไม่ให้ถูกล้าง)
      acctMsg(acctErrText(err), true);
      return;
    }
    try { await applySignIn(user); }
    catch (e) { console.error("เปลี่ยนบัญชีไม่สำเร็จ:", e); acctMsg("เปลี่ยนบัญชีไม่สำเร็จ ข้อมูลเดิมยังอยู่ในเครื่อง", true); }
  }

  // ---------- theme ----------
  function syncThemeButtons() {
    var pref = Theme.get(window);
    var btns = document.querySelectorAll("[data-theme-pref]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute("aria-pressed", btns[i].getAttribute("data-theme-pref") === pref ? "true" : "false");
    }
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-theme-pref]"), function (b) {
    b.addEventListener("click", function () {
      Theme.set(b.getAttribute("data-theme-pref"), document, window);
      syncThemeButtons();
    });
  });
  syncThemeButtons();

  // ---------- settings sheet ----------
  function openSettings() {
    $("demoHint").hidden = true;
    $("sysIgnored").textContent = state.session ? state.session.ignored : 0;
    $("settings").hidden = false;
    $("btnSettingsClose").focus();
    renderAccount(true);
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

  // ---------- connection diagnostics panel (ตั้งค่า > ข้อมูลระบบ > วินิจฉัยการเชื่อมต่อ) ----------
  function ago(s) { return s === null || s === undefined ? "-" : (s < 60 ? s + " วิที่แล้ว" : Math.floor(s / 60) + " นาที " + (s % 60) + " วิที่แล้ว"); }
  function renderDiag() {
    var box = $("diagDetails");
    if (!box || !box.open) return;
    var s = diag.snapshot();
    $("diagVerdict").textContent = s.verdictText;
    $("diagVerdict").setAttribute("data-state", s.verdict);
    $("diagLinkAge").textContent = s.connected ? s.linkAgeS + " วินาที" : "-";
    $("diagSinceInfo").textContent = s.connected ? ago(s.sinceInfoS) : "-";
    $("diagSinceStroke").textContent = s.connected ? ago(s.sinceStrokeS) : "-";
    $("diagStrokes").textContent = s.connected ? (s.rxStrokes + " / " + (s.boardStrokes === null ? "?" : s.boardStrokes)) : "-";
    $("diagMtu").textContent = s.mtu === null ? "-" : String(s.mtu);
    var ta = $("diagLog"), text = diag.toText("แอป " + APP_VERSION);
    if (ta.value !== text) { ta.value = text; ta.scrollTop = ta.scrollHeight; }
  }
  function initDiag() {
    document.addEventListener("visibilitychange", function () {
      diag.note(document.visibilityState === "hidden" ? "หน้าเว็บถูกซ่อน (สลับแอป/ล็อกจอ)" : "หน้าเว็บกลับมาแสดง");
    });
    document.addEventListener("freeze", function () { diag.note("เบราว์เซอร์พักหน้านี้ (freeze)"); });
    document.addEventListener("resume", function () { diag.note("เบราว์เซอร์ปลุกหน้านี้ (resume)"); });
    window.addEventListener("pagehide", function () { diag.note("ปิด/ออกจากหน้า (pagehide)"); });
    window.addEventListener("online", function () { diag.note("เครือข่ายกลับมาออนไลน์"); });
    window.addEventListener("offline", function () { diag.note("เครือข่ายออฟไลน์"); });
    setInterval(function () { diag.tick(); renderDiag(); }, 1000);
    var box = $("diagDetails");
    if (box) box.addEventListener("toggle", renderDiag);
    $("btnDiagCopy").addEventListener("click", function () {
      var text = diag.toText("แอป " + APP_VERSION), ta = $("diagLog");
      var done = function () { $("btnDiagCopy").textContent = "คัดลอกแล้ว"; setTimeout(function () { $("btnDiagCopy").textContent = "คัดลอกบันทึก"; }, 2000); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { ta.focus(); ta.select(); });
      else { ta.focus(); ta.select(); }
    });
    $("btnDiagClear").addEventListener("click", function () { diag.clear(); renderDiag(); });
    diag.note("เปิดหน้าเว็บ " + APP_VERSION + " (" + (document.visibilityState || "?") + ")");
  }

  // ---------- boot ----------
  async function boot() {
    state.athletesReady = initAthletes().catch(athletesFallback); // ไม่รอ: โหลดรายชื่อนักกีฬาขนานกับโหลดโมเดล (เสร็จแล้ววาดเองและเรียก updateStart)
    $("appVer").textContent = APP_VERSION;
    initDiag();
    initAccount();
    if (!PaddleBLE.isSupported()) {
      setConn(NO_BLE_MSG, "off");
      $("bleMsg").textContent = NO_BLE_MSG; $("bleMsg").hidden = false;
    } else setConn("ยังไม่เชื่อมต่อ", "off");
    try {
      var r = await fetch("coach_rules.json");
      if (!r.ok) throw new Error("HTTP " + r.status);
      rules = await r.json();
      state.model = {
        version: "cnn1d-sticks3-v3",
        classes: BOARD_CLASSES.slice(),
        axis_map: BOARD_AXIS_MAP,
        calibration: { status: "onboard_v3" }
      };
    } catch (e) {
      setConn("โหลดข้อมูลกติกาไม่ได้: " + e.message + " (ต้องเปิดผ่านเซิร์ฟเวอร์ ไม่ใช่เปิดไฟล์ตรง)", "off");
      $("btnConnect").disabled = true; return;
    }
    state.rules = rules;
    renderLevelUi();
    R = state.model.axis_map || null;
    setCalStatus();
    buildCards();
    var ln = rules.msg && rules.msg.level_note;
    if (ln) { $("levelNote").textContent = ln; $("levelNote").hidden = false; }
    refreshSkillCards(); // ที่เก็บนักกีฬาอาจพร้อมก่อนการ์ด: initAthletes วาดไม่ได้ จึงวาดอีกครั้งที่นี่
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
    runReplay("strokes_" + state.target + "_p2_1.json"); // still inside the tap: runReplay unlocks audio synchronously
  });
  $("btnStop").addEventListener("click", stopPractice);
  $("btnAgain").addEventListener("click", function () {
    if (state.phase !== "summary") return;
    if (!state.connected && state.demo && state.replayFile) { runReplay(state.replayFile); return; }
    if (state.connected) startPractice(); else goPick();
  });
  $("btnNew").addEventListener("click", goPick);
  $("btnChange").addEventListener("click", changeAthlete);
  $("btnManage").addEventListener("click", function () { openAthleteSheet($("btnManage")); });
  $("btnHistory").addEventListener("click", openHistory);
  $("btnHistBack").addEventListener("click", closeHistory);
  $("btnHistMore").addEventListener("click", function () {
    histAll = !histAll;
    var a = currentAthlete();
    if (a) renderHistList(historyView(histSessions, a.id, histTech));
  });
  $("btnAddFirst").addEventListener("click", function () { openAthleteSheet($("btnAddFirst"), "add"); });
  $("btnAthAdd").addEventListener("click", function () { openAthleteForm("add"); });
  $("btnAthClose").addEventListener("click", closeAthleteSheet);
  $("btnAthCancel").addEventListener("click", closeAthleteForm);
  $("btnAthDelete").addEventListener("click", deleteAthlete);
  $("athForm").addEventListener("submit", saveAthlete);
  $("athName").addEventListener("input", function () { if (!$("athError").hidden) showAthError(""); });
  $("athleteSheet").addEventListener("click", function (e) { if (e.target === $("athleteSheet")) closeAthleteSheet(); });
  $("btnSpeak").addEventListener("click", speakSummary);
  $("btnVoiceTest").addEventListener("click", testVoice);
  $("btnCloud").addEventListener("click", askCloud);
  $("btnExport").addEventListener("click", exportCsv);
  $("btnSettings").addEventListener("click", openSettings);
  $("btnSettingsClose").addEventListener("click", closeSettings);
  $("settings").addEventListener("click", function (e) { if (e.target === $("settings")) closeSettings(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") { closeSettings(); closeAthleteSheet(); } });

  $("muteTick").checked = lsGet(TICK_ON_KEY) === "0";
  tick.setMuted($("muteTick").checked);
  $("muteTick").addEventListener("change", function () {
    tick.setMuted($("muteTick").checked); lsSet(TICK_ON_KEY, $("muteTick").checked ? "0" : "1");
  });
  $("cheerOn").addEventListener("change", function () { setCheerOn($("cheerOn").checked); });
  $("summaryVoiceOn").addEventListener("change", function () {
    lsSet(SUMMARY_VOICE_KEY, $("summaryVoiceOn").checked ? "1" : "0");
    if (!$("summaryVoiceOn").checked) stopSpeech();
    renderCheerUi();
  });
  renderCheerUi();
  loadCheerManifest();
  $("cloudUrl").value = lsGet(CLOUD_URL_KEY) || "";
  $("cloudOn").checked = lsGet(CLOUD_ON_KEY) === "1";
  $("cloudUrl").addEventListener("change", function () { lsSet(CLOUD_URL_KEY, $("cloudUrl").value.trim()); updateCloudBtn(); });
  $("cloudOn").addEventListener("change", function () { lsSet(CLOUD_ON_KEY, $("cloudOn").checked ? "1" : "0"); updateCloudBtn(); });

  state.startPractice = startPractice; state.stopPractice = stopPractice; state.finishPractice = finishPractice;
  state.selectTech = selectTech; state.tick = tick; state.selectAthlete = selectAthlete;
  boot();
})();
