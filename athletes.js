// นักกีฬาสูงสุด 4 คน (ชื่อเล่นเท่านั้น): กติกาล้วน ๆ ไม่แตะ DOM ไม่สุ่ม ไม่อ่านเวลา ทดสอบด้วย Node ได้
// ระเบียนนักกีฬา: { id, nickname, color, createdAt, updatedAt, deleted } ไม่มีชื่อจริง อายุ หรือรูป
var Athletes = (function () {
  var MAX = 4;
  var NAME_MAX = 12;
  // 6 สีประจำตัว: 3 ค่าแรกมาจาก mockup ที่อนุมัติ (webapp/mockup/home.html) อีก 3 ค่าเลือกให้โทนเดียวกัน
  // ทุกสีมีความต่างกับตัวอักษรขาว >= 4.5:1 และกับพื้นการ์ดธีมมืด >= 3:1
  var COLORS = ["#0b6cb5", "#0d7a6a", "#a8500c", "#7a4bd0", "#c0306a", "#5f7d10"];
  var COLOR_NAMES = ["น้ำเงิน", "เขียวน้ำทะเล", "ส้มอิฐ", "ม่วง", "ชมพูเข้ม", "เขียวมะกอก"];

  var MSG_EMPTY = "ใส่ชื่อเล่นก่อน";
  var MSG_LONG = "ชื่อเล่นยาวได้ไม่เกิน " + NAME_MAX + " ตัวอักษร";
  var MSG_DUP = "มีชื่อเล่นนี้แล้ว";

  function clean(name) { return name === null || name === undefined ? "" : String(name).trim(); }
  function charCount(s) { return Array.from(s).length; } // นับตัวอักษรไม่ใช่หน่วย UTF-16
  function alive(list) { return (list || []).filter(function (a) { return !a.deleted; }); }

  // null = ใช้ได้, ไม่งั้นข้อความภาษาไทยที่แสดงให้ผู้ใช้; selfId = คนที่กำลังแก้ชื่อ (ไม่นับซ้ำกับตัวเอง)
  function validateNickname(name, list, selfId) {
    var t = clean(name);
    if (!t) return MSG_EMPTY;
    if (charCount(t) > NAME_MAX) return MSG_LONG;
    var dup = alive(list).some(function (a) { return a.id !== selfId && clean(a.nickname) === t; });
    return dup ? MSG_DUP : null;
  }

  function create(nickname, color, nowIso, uuid) {
    return { id: uuid, nickname: clean(nickname), color: color, createdAt: nowIso, updatedAt: nowIso, deleted: false };
  }

  // ไม่ลบ เรียงตามเวลาสร้าง (เวลาเท่ากันเรียงตาม id ให้ผลเหมือนกันทุกเครื่อง) เอา 4 คนแรก; ไม่แก้รายการเดิม
  function visible(list) {
    return alive(list).sort(function (a, b) {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    }).slice(0, MAX);
  }

  // ช่องนักกีฬา 1..4 ตามลำดับใน visible (ส่งขึ้นคลาวด์เป็น "p1".."p4"); ไม่แสดง/ลบแล้ว = null
  function slotOf(id, list) {
    var v = visible(list);
    for (var i = 0; i < v.length; i++) if (v[i].id === id) return i + 1;
    return null;
  }

  function canAdd(list) { return alive(list).length < MAX; }

  // สีแรกในชุดที่ยังไม่มีใครใช้ (คนที่ลบแล้วไม่นับ); หมดแล้ววนกลับมาใช้สีตามจำนวนคน
  function nextColor(list) {
    var used = alive(list).map(function (a) { return a.color; });
    for (var i = 0; i < COLORS.length; i++) if (used.indexOf(COLORS[i]) < 0) return COLORS[i];
    return COLORS[used.length % COLORS.length];
  }

  // ตัวอักษรในวงกลม: ข้ามสระนำ (เ แ โ ใ ไ) ไปที่พยัญชนะ เช่น "เบสท์" -> "บ"; ละติน -> ตัวพิมพ์ใหญ่
  function initial(nickname) {
    var chars = Array.from(clean(nickname));
    if (!chars.length) return "?";
    var i = 0;
    while (i < chars.length - 1 && "เแโใไ".indexOf(chars[i]) >= 0) i++;
    return chars[i].toUpperCase();
  }

  return {
    MAX: MAX, NAME_MAX: NAME_MAX, COLORS: COLORS, COLOR_NAMES: COLOR_NAMES,
    validateNickname: validateNickname, create: create, visible: visible, slotOf: slotOf, canAdd: canAdd,
    nextColor: nextColor, initial: initial
  };
})();
if (typeof module !== "undefined") module.exports = Athletes;
