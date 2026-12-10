// ธีมสว่าง/มืด/ตามระบบ. โหลดใน <head> แบบไม่ defer ก่อน style.css เพื่อตั้ง data-theme ก่อนวาดหน้าจอ
// ค่าที่เลือกเก็บใน localStorage "smartpaddle.theme": "light" | "dark"; ค่าอื่นหรือไม่มีค่า = "system"
var Theme = (function () {
  "use strict";
  var KEY = "smartpaddle.theme";
  var COLORS = { light: "#f2f3f6", dark: "#0a0c10" }; // meta theme-color = สีพื้น --bg ของแต่ละธีม
  var QUERY = "(prefers-color-scheme: dark)";

  function normalize(pref) { return pref === "light" || pref === "dark" ? pref : "system"; }

  function resolve(pref, systemDark) {
    var p = normalize(pref);
    return p === "system" ? (systemDark ? "dark" : "light") : p;
  }

  function get(win) {
    try { return normalize(win.localStorage.getItem(KEY)); } catch (e) { return normalize(win && win.__themePref); }
  }

  function systemDark(win) {
    return !!(win && win.matchMedia && win.matchMedia(QUERY).matches);
  }

  function paint(doc, win) {
    var t = resolve(get(win), systemDark(win));
    var root = doc.documentElement;
    root.dataset.theme = t;
    root.style.colorScheme = t;
    var meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = COLORS[t];
    return t;
  }

  // อ่านค่าที่เก็บไว้ + ค่าของระบบ แล้วตั้งธีม; ถ้ายังเป็น system ให้ตามระบบเมื่อระบบเปลี่ยน
  function apply(doc, win) {
    var t = paint(doc, win);
    if (win && win.matchMedia && !win.__themeBound) {
      var mq = win.matchMedia(QUERY);
      if (mq.addEventListener) {
        win.__themeBound = true;
        mq.addEventListener("change", function () { if (get(win) === "system") paint(doc, win); });
      }
    }
    return t;
  }

  function set(pref, doc, win) {
    win.__themePref = normalize(pref); // สำรองไว้เมื่อ localStorage ใช้ไม่ได้
    try { win.localStorage.setItem(KEY, normalize(pref)); } catch (e) { /* โหมดส่วนตัว: เปลี่ยนได้แต่ไม่จำ */ }
    return paint(doc, win);
  }

  return { KEY: KEY, COLORS: COLORS, resolve: resolve, get: get, set: set, apply: apply };
})();
if (typeof module !== "undefined") module.exports = Theme;
