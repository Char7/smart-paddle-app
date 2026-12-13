// เลเวล / EXP รายท่า / "สนิมขึ้น" (บริสุทธิ์ ไม่แตะ DOM หรือ localStorage) ค่าทั้งหมดอยู่ใน coach_rules.json หัวข้อ progress
var Progress = (function () {
  var DAY_MS = 86400000;
  var TECHNIQUES = ["topspin", "push", "block", "flick", "attack"];

  function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }

  // EXP สะสมที่ต้องมีเพื่อถึงเลเวล L = base(L-1) + step(L-1)(L-2)/2  (base 100 step 50 → 100(L-1) + 25(L-1)(L-2))
  function cumExpForLevel(L, cfg) {
    var k = Math.max(1, Math.floor(num(L))) - 1;
    return cfg.level_base * k + cfg.level_step * k * (k - 1) / 2;
  }

  function levelOf(exp, cfg) {
    var e = num(exp), L = 1;
    while (L < cfg.level_max && e >= cumExpForLevel(L + 1, cfg)) L++;
    return L;
  }

  // into = EXP ที่สะสมในเลเวลนี้, need = EXP ที่ต้องใช้ทั้งเลเวลนี้จนถึงเลเวลถัดไป (0 ที่เลเวลสูงสุด)
  function expToNext(exp, cfg) {
    var e = Math.max(0, num(exp)), L = levelOf(e, cfg), start = cumExpForLevel(L, cfg);
    var need = L >= cfg.level_max ? 0 : cumExpForLevel(L + 1, cfg) - start;
    return { level: L, into: e - start, need: need };
  }

  // EXP ต่อรอบ = Σ(สวิงถูก: round(exp_correct × pTarget); สวิงพลาด: exp_miss) + โบนัสตามคะแนนรอบ แล้วจำกัดไม่เกิน cap_per_session
  // ตัวอย่างในแบบงาน: ถูก 12 (pTarget 0.7) พลาด 8 คะแนน 65 → 12×round(10×0.7)=84 + 8×1 + 10 = 102
  // pTarget ที่หาย/NaN นับเป็น 0 และถูกจำกัดช่วง 0..1; sessionScore ว่าง/NaN = ไม่มีโบนัส; ต่ำกว่า min_swings = 0
  function expForSession(items, sessionScore, cfg) {
    if (!Array.isArray(items) || items.length < cfg.min_swings) return 0;
    var total = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it && it.correct === true) {
        var p = Math.min(1, Math.max(0, num(it.pTarget)));
        total += Math.round(cfg.exp_correct * p);
      } else {
        total += cfg.exp_miss;
      }
    }
    if (typeof sessionScore === "number" && isFinite(sessionScore)) {
      var tiers = (cfg.bonus || []).slice().sort(function (a, b) { return b[0] - a[0]; });
      for (var j = 0; j < tiers.length; j++) {
        if (sessionScore >= tiers[j][0]) { total += tiers[j][1]; break; }
      }
    }
    return Math.min(total, cfg.cap_per_session);
  }

  // สนิม: ไม่ได้ฝึกท่านี้ ≥ rust_days วัน และรอบนี้มี ≥ rust_min_swings สวิง และถูกท่า < rust_acc_below
  // lost = round(rust_exp_per_miss × สวิงพลาด × f), f = min(1, (days − rust_days)/rust_ramp_days + 0.5); คืน null ถ้าไม่เข้าเงื่อนไข
  function rustPenalty(prev, items, nowMs, cfg) {
    if (!prev || typeof prev.lastPracticeAt !== "string" || !Array.isArray(items)) return null;
    var last = Date.parse(prev.lastPracticeAt);
    if (isNaN(last) || !isFinite(nowMs)) return null;
    var days = (nowMs - last) / DAY_MS;
    if (days < cfg.rust_days) return null; // รวมช่วงเวลาติดลบ (lastPracticeAt อยู่หลังปัจจุบัน)
    var n = items.length;
    if (n < cfg.rust_min_swings) return null;
    var correct = 0;
    for (var i = 0; i < n; i++) if (items[i] && items[i].correct === true) correct++;
    if (correct / n >= cfg.rust_acc_below) return null;
    var f = Math.min(1, (days - cfg.rust_days) / cfg.rust_ramp_days + 0.5);
    return { lost: Math.round(cfg.rust_exp_per_miss * (n - correct) * f), days: Math.floor(days) };
  }

  // ผลของรอบหนึ่งต่อท่าหนึ่ง: ได้ EXP ปกติแล้วหักสนิมเป็นยอดสุทธิ ลดได้ไม่เกิน 1 เลเวลและไม่ต่ำกว่า 0
  // expLost ถูกปรับให้ตรงกับที่ลดจริง (expAfter = prev + gained − lost) เพื่อให้ยอดที่บันทึกรวมแล้วได้ exp เดิม
  function applySession(prev, items, sessionScore, nowMs, cfg) {
    var prevExp = Math.max(0, num(prev && prev.exp));
    var gained = expForSession(items, sessionScore, cfg);
    var pen = rustPenalty(prev, items, nowMs, cfg);
    var levelBefore = levelOf(prevExp, cfg);
    var floor = levelBefore > 1 ? cumExpForLevel(levelBefore - 1, cfg) : 0;
    var expAfter = Math.max(prevExp + gained - (pen ? pen.lost : 0), floor, 0);
    return {
      expGained: gained,
      expLost: prevExp + gained - expAfter,
      levelBefore: levelBefore,
      levelAfter: levelOf(expAfter, cfg),
      rustDays: pen ? pen.days : null,
      expAfter: expAfter
    };
  }

  // สรุปทักษะรายท่าจากรอบที่บันทึกไว้ (ของนักกีฬาคนเดียว): ข้าม deleted, เรียงตาม startedAt,
  // exp สะสม max(0, exp + gained − lost) ทีละรอบ; ไม่ลดตามเวลา; ท่าที่ไม่รู้จักถูกข้าม; expGained/expLost หายนับเป็น 0
  function skillsFromSessions(sessions, cfg) {
    var out = {}, i;
    for (i = 0; i < TECHNIQUES.length; i++) out[TECHNIQUES[i]] = { exp: 0, level: 1, lastPracticeAt: null, bestScore: null };
    var list = [];
    (Array.isArray(sessions) ? sessions : []).forEach(function (s, idx) {
      if (!s || s.deleted === true || !out.hasOwnProperty(s.technique)) return;
      var t = Date.parse(s.startedAt);
      list.push({ s: s, t: isNaN(t) ? 0 : t, idx: idx });
    });
    list.sort(function (a, b) { return a.t - b.t || a.idx - b.idx; });
    list.forEach(function (e) {
      var s = e.s, k = out[s.technique];
      k.exp = Math.max(0, k.exp + num(s.expGained) - num(s.expLost));
      if (typeof s.score === "number" && isFinite(s.score) && (k.bestScore === null || s.score > k.bestScore)) k.bestScore = s.score;
      if (typeof s.startedAt === "string") { k.lastPracticeAt = s.startedAt; }
    });
    for (i = 0; i < TECHNIQUES.length; i++) out[TECHNIQUES[i]].level = levelOf(out[TECHNIQUES[i]].exp, cfg);
    return out;
  }

  // รอบของนักกีฬาคนเดียว (ไม่นับรอบที่ลบ) → ทักษะรายท่า; เป็นตัวคำนวณชุดเดียวกับที่ใช้ก่อนบันทึกรอบ เลเวลทุกหน้าจึงตรงกัน
  function skillsForAthlete(sessions, athleteId, cfg) {
    var mine = (Array.isArray(sessions) ? sessions : []).filter(function (s) {
      return s && s.deleted !== true && s.athleteId === athleteId;
    });
    return skillsFromSessions(mine, cfg);
  }

  // จำนวนวันตามปฏิทินของเครื่อง (เมื่อคืน 23:00 ดูตอนเช้า = 1) ไม่ติดลบ; null ถ้าไม่มีวันที่
  function calendarDaysAgo(iso, nowMs) {
    var t = typeof iso === "string" ? Date.parse(iso) : NaN;
    if (isNaN(t) || !isFinite(nowMs)) return null;
    var a = new Date(t), b = new Date(nowMs);
    var d0 = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
    var d1 = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
    return Math.max(0, Math.round((d1 - d0) / DAY_MS)); // round: วันที่เปลี่ยนเวลาออมแสงยาว 23/25 ชั่วโมง
  }

  // ข้อมูลการ์ดท่าบนหน้าแรก: เลเวล แถบ EXP (pct 0–100) ซ้อมล่าสุดกี่วันก่อน และป้าย "ไม่ได้ซ้อมนาน"
  // stale ใช้เวลาที่ผ่านไปจริง ≥ rust_days (เกณฑ์เดียวกับสนิม) ไม่ใช่วันตามปฏิทิน
  function cardView(skill, nowMs, cfg) {
    var nx = expToNext(skill && skill.exp, cfg);
    var last = skill && typeof skill.lastPracticeAt === "string" ? Date.parse(skill.lastPracticeAt) : NaN;
    var practiced = !isNaN(last);
    return {
      level: nx.level, into: nx.into, need: nx.need,
      pct: nx.need > 0 ? Math.min(100, Math.max(0, Math.floor(100 * nx.into / nx.need))) : 100,
      practiced: practiced,
      daysAgo: practiced ? calendarDaysAgo(skill.lastPracticeAt, nowMs) : null,
      stale: practiced && (nowMs - last) / DAY_MS >= cfg.rust_days
    };
  }

  function lastPracticeText(daysAgo) {
    if (daysAgo === null || daysAgo === undefined) return "ยังไม่เคยซ้อม";
    if (daysAgo <= 0) return "ซ้อมล่าสุด วันนี้";
    if (daysAgo === 1) return "ซ้อมล่าสุด เมื่อวาน";
    return "ซ้อมล่าสุด " + daysAgo + " วันก่อน";
  }

  // แทน {key} ในแม่แบบ coach_rules.json msg ด้วยจำนวนเต็มเลขอารบิก (ไม่มีจุลภาคคั่นหลักพัน)
  function fillNums(tpl, vals) {
    return String(tpl || "").replace(/\{(\w+)\}/g, function (m, k) {
      return vals.hasOwnProperty(k) ? String(Math.round(num(vals[k]))) : m;
    });
  }
  function rustMessage(days, lost, rules) { return fillNums(rules && rules.msg && rules.msg.rust, { days: days, lost: lost }); }
  function levelUpMessage(from, to, rules) { return fillNums(rules && rules.msg && rules.msg.level_up, { from: from, to: to }); }

  return {
    TECHNIQUES: TECHNIQUES,
    skillsForAthlete: skillsForAthlete,
    cardView: cardView,
    lastPracticeText: lastPracticeText,
    rustMessage: rustMessage,
    levelUpMessage: levelUpMessage,
    cumExpForLevel: cumExpForLevel,
    levelOf: levelOf,
    expToNext: expToNext,
    expForSession: expForSession,
    rustPenalty: rustPenalty,
    applySession: applySession,
    skillsFromSessions: skillsFromSessions
  };
})();
if (typeof module !== "undefined") module.exports = Progress;
