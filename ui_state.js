// สถานะหน้าจอที่คำนวณจากค่าล้วน ๆ (ไม่แตะ DOM) เพื่อให้ทดสอบด้วย Node ได้
var UiState = (function () {
  // มุมมองการเชื่อมต่อไม้: ปุ่มเดียวสลับ เชื่อมต่อ/ยกเลิกเชื่อมต่อ, ข้อความสถานะ, แถบเชื่อมต่อใหม่
  function bleView(s) {
    var inSession = s.phase === "practice" || s.phase === "draining";
    if (s.connecting) {
      return { btnLabel: "กำลังเชื่อมต่อ...", btnAction: "none", btnEnabled: false, status: "กำลังเชื่อมต่อ...", statusKind: "busy", showReconnectBar: false };
    }
    if (s.connected) {
      return { btnLabel: "ยกเลิกเชื่อมต่อ", btnAction: "disconnect", btnEnabled: true, status: "เชื่อมต่อแล้ว", statusKind: "on", showReconnectBar: false };
    }
    var status, bar = false;
    if (s.userDisconnect) status = "ยกเลิกเชื่อมต่อแล้ว";
    else if (inSession) { status = "หลุดการเชื่อมต่อ กดเชื่อมต่อใหม่"; bar = true; }
    else status = "ยังไม่เชื่อมต่อ";
    return { btnLabel: "เชื่อมต่อไม้", btnAction: "connect", btnEnabled: true, status: status, statusKind: "off", showReconnectBar: bar };
  }
  // แบตไม้: >=50 ok, 20-49 mid, <20 low; เตือนเฉพาะตอนต่ำและไม่ได้ชาร์จ
  function battView(pct, charging) {
    var chg = charging === true;
    if (typeof pct !== "number" || isNaN(pct)) return { text: "—", level: "unknown", charging: chg, warnLow: false };
    var level = pct >= 50 ? "ok" : pct >= 20 ? "mid" : "low";
    return { text: pct + "%", level: level, charging: chg, warnLow: level === "low" && !chg };
  }
  return { bleView: bleView, battView: battView };
})();
if (typeof module !== "undefined") module.exports = UiState;
