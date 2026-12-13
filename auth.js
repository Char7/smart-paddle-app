// ล็อกอิน Google (ไม่บังคับ) ด้วย Google Identity Services แบบ token client + ฐานข้อมูลในเครื่องแยกตามบัญชี
// token อยู่ในหน่วยความจำเท่านั้น ไม่เขียนลง localStorage/IndexedDB; ที่จำไว้มีแค่ {sub,email} ของบัญชีล่าสุด
var Auth = (function () {
  var SCOPE = "openid email profile https://www.googleapis.com/auth/drive.appdata";
  var GIS_URL = "https://accounts.google.com/gsi/client";
  var USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
  var LAST_KEY = "smartpaddle.lastAccount";
  var SKEW_MS = 60 * 1000; // ถือว่า token หมดอายุก่อนเวลาจริง 1 นาที กันขอบเขต
  var AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
  var STATE_KEY = "smartpaddle.oauthState"; // ค่าสุ่มกันการปลอมคำตอบ เก็บใน sessionStorage (ไม่ใช่ token)
  var POPUP_TIMEOUT_MS = 120000;

  function dbNameFor(sub) {
    var S = typeof Store !== "undefined" ? Store : require("./store.js");
    return S.dbNameFor(sub);
  }

  // ฐานข้อมูลที่ต้องเปิดหลังล็อกอิน และต้องถามย้ายข้อมูลของ guest ไหม
  // ถามเฉพาะเมื่อ guest มีข้อมูลและเข้าบัญชีจากสถานะ guest; สลับบัญชี A→B ไม่ย้ายข้อมูลข้ามบัญชีเด็ดขาด
  function planAccountSwitch(p) {
    return { db: dbNameFor(p.newSub), askMoveGuest: !!p.guestHasData && (p.prevSub === null || p.prevSub === undefined) };
  }

  // บัญชีล่าสุดที่จำไว้ (storage = localStorage); ข้อมูลเสียหรือไม่มี sub = ถือว่าไม่มี
  function lastAccount(storage) {
    try {
      var v = JSON.parse(storage.getItem(LAST_KEY));
      if (v && typeof v.sub === "string" && v.sub) return { sub: v.sub, email: typeof v.email === "string" ? v.email : "" };
    } catch (e) { /* ข้อมูลเสีย */ }
    return null;
  }

  function defaultLoadScript(url) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = url; s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("offline")); };
      document.head.appendChild(s);
    });
  }

  function create(config, deps) {
    deps = deps || {};
    var win = deps.win || (typeof window !== "undefined" ? window : null);
    var loadScript = deps.loadScript || defaultLoadScript;
    var fetchFn = deps.fetchFn || function (url, init) { return fetch(url, init); };
    var now = deps.now || Date.now;
    var timeoutMs = deps.timeoutMs || POPUP_TIMEOUT_MS;
    var clientId = config && typeof config.googleClientId === "string" ? config.googleClientId.trim() : "";

    var tokenClient = null, pending = null;
    var token = null, expiresAt = 0, user = null, mode = "popup"; // mode: ได้ token มาทางไหน (popup = หน้าต่างเด้ง, redirect = เปลี่ยนหน้า)

    function storage() { try { return win && win.localStorage; } catch (e) { return null; } }
    function remember(u) {
      var s = storage(); if (!s) return;
      try { s.setItem(LAST_KEY, JSON.stringify({ sub: u.sub, email: u.email })); } catch (e) { /* เต็ม/ปิด: ข้าม */ }
    }
    function forget() { var s = storage(); if (s) { try { s.removeItem(LAST_KEY); } catch (e) { /* ข้าม */ } } }

    // detail = รหัสสาเหตุจาก Google/ตัวจับเวลา (เช่น popup_closed, popup_failed_to_open, timeout, access_denied) ไว้แสดงให้ผู้ใช้รายงาน
    function fail(msg, detail) { var e = new Error(msg); if (detail) e.detail = String(detail); return e; }

    async function ensureClient() {
      if (tokenClient) return;
      if (!win || !win.google || !win.google.accounts) {
        try { await loadScript(GIS_URL); } catch (e) { throw fail("offline"); }
      }
      if (!win || !win.google || !win.google.accounts || !win.google.accounts.oauth2) throw fail("offline");
      tokenClient = win.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: function (resp) {
          var p = pending; pending = null; if (!p) return;
          if (!resp || resp.error || !resp.access_token) { p.reject(fail("auth", resp && resp.error)); return; }
          token = resp.access_token; mode = "popup";
          expiresAt = now() + (Number(resp.expires_in) || 3600) * 1000;
          p.resolve(token);
        },
        error_callback: function (err) {
          var p = pending; pending = null; if (p) p.reject(fail("auth", err && err.type));
        }
      });
    }

    // options: {} = ให้ Google ถามผู้ใช้ตามปกติ (ต้องมาจากการกดปุ่ม); {prompt:""} = ขอใหม่แบบเงียบถ้าเคยอนุญาตแล้ว
    async function request(options) {
      await ensureClient();
      return new Promise(function (resolve, reject) {
        // บางเบราว์เซอร์ (เช่น Bluefy บน iOS) หน้าต่างล็อกอินไม่ส่งผลกลับ: ต้องมีเวลาหมด ไม่งั้นปุ่มค้างตลอดไป
        var timer = setTimeout(function () {
          if (pending && pending.timer === timer) { pending = null; reject(fail("auth", "timeout")); }
        }, timeoutMs);
        pending = {
          timer: timer,
          resolve: function (v) { clearTimeout(timer); resolve(v); },
          reject: function (e) { clearTimeout(timer); reject(e); }
        };
        try { tokenClient.requestAccessToken(options); } catch (e) { pending = null; clearTimeout(timer); reject(fail("auth", "request_failed")); }
      });
    }

    // โหลด GIS ไว้ก่อน เพื่อให้ตอนกดปุ่มล็อกอินเปิดหน้าต่างได้ทันที (Safari/iOS บล็อกหน้าต่างที่เปิดหลังรอเครือข่าย)
    async function preload() {
      if (!clientId) return false;
      try { await ensureClient(); return true; } catch (e) { return false; }
    }

    // opts.silent: ขอแบบเงียบ (prompt ว่าง) ใช้ได้เมื่อเคยอนุญาตแล้ว; ปกติให้ Google ถามผู้ใช้
    async function signIn(opts) {
      if (!clientId) throw fail("auth");
      return finishSignIn(await request(opts && opts.silent ? { prompt: "" } : {}));
    }

    async function finishSignIn(t) {
      var res;
      try { res = await fetchFn(USERINFO_URL, { headers: { Authorization: "Bearer " + t } }); }
      catch (e) { throw fail("offline"); }
      if (!res.ok) throw fail("auth");
      var info = await res.json();
      if (!info || !info.sub) throw fail("auth");
      user = { sub: String(info.sub), email: String(info.email || ""), name: String(info.name || "") };
      remember(user);
      return { sub: user.sub, email: user.email, name: user.name };
    }

    // ----- ล็อกอินแบบเปลี่ยนหน้า (ไม่ใช้หน้าต่างเด้ง) สำหรับเบราว์เซอร์ที่หน้าต่างไม่ส่งผลกลับ -----
    // ต้องเพิ่ม redirectUri() ใน "Authorized redirect URIs" ของ OAuth Client; คำตอบกลับมาที่ #access_token=... ในหน้าเดิม
    function redirectUri() {
      var loc = win.location;
      return loc.origin + loc.pathname.replace(/index\.html$/, "");
    }
    function randomState() {
      var b = new Uint8Array(16);
      win.crypto.getRandomValues(b);
      return Array.prototype.map.call(b, function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
    }
    function signInRedirect() {
      if (!clientId) throw fail("auth");
      var st = randomState();
      win.sessionStorage.setItem(STATE_KEY, st);
      var q = [
        ["client_id", clientId], ["redirect_uri", redirectUri()], ["response_type", "token"],
        ["scope", SCOPE], ["state", st], ["include_granted_scopes", "true"], ["prompt", "select_account"]
      ].map(function (kv) { return encodeURIComponent(kv[0]) + "=" + encodeURIComponent(kv[1]); }).join("&");
      win.location.assign(AUTH_URL + "?" + q);
    }

    // เรียกตอนเปิดแอป: ถ้า URL มีคำตอบ OAuth กลับมา ตรวจ state แล้วรับ token; ไม่มี = null; ล้างคำตอบออกจาก URL เสมอ
    async function completeRedirect() {
      var raw = win.location.hash || "";
      var h = new URLSearchParams(raw.replace(/^#/, ""));
      if (!h.has("access_token") && !h.has("error")) return null;
      var expected = null;
      try { expected = win.sessionStorage.getItem(STATE_KEY); win.sessionStorage.removeItem(STATE_KEY); } catch (e) { /* ข้าม */ }
      try { win.history.replaceState(null, "", win.location.pathname + (win.location.search || "")); } catch (e) { /* ข้าม */ }
      if (!expected || h.get("state") !== expected) throw fail("auth", "state_mismatch");
      if (h.has("error")) throw fail("auth", h.get("error"));
      token = h.get("access_token"); mode = "redirect";
      expiresAt = now() + (Number(h.get("expires_in")) || 3600) * 1000;
      return finishSignIn(token);
    }

    async function getToken(opts) {
      opts = opts || {};
      if (!user) throw fail("auth");
      if (!opts.force && token && expiresAt - now() > SKEW_MS) return token;
      if (mode === "redirect") {
        // โหมดเปลี่ยนหน้าขอเงียบไม่ได้: แบบเงียบล้มเหลว (ผู้ใช้กดปุ่มเองทีหลัง); แบบกดปุ่มให้เปลี่ยนหน้าไปล็อกอินใหม่
        if (opts.silent) throw fail("auth", "expired");
        signInRedirect();
        return new Promise(function () { /* หน้ากำลังเปลี่ยนไปหา Google */ });
      }
      return request(opts.silent ? { prompt: "" } : {});
    }

    async function signOut() {
      var t = token;
      token = null; expiresAt = 0; user = null;
      forget();
      if (!t) return;
      if (win && win.google && win.google.accounts && win.google.accounts.oauth2) {
        await new Promise(function (resolve) {
          try { win.google.accounts.oauth2.revoke(t, function () { resolve(); }); } catch (e) { resolve(); }
        });
      } else {
        try {
          await fetchFn("https://oauth2.googleapis.com/revoke", {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "token=" + encodeURIComponent(t)
          });
        } catch (e) { /* ออฟไลน์ก็ล้างในเครื่องไปแล้ว */ }
      }
    }

    return {
      available: function () { return clientId.length > 0; },
      signIn: signIn, getToken: getToken, signOut: signOut, preload: preload,
      signInRedirect: signInRedirect, completeRedirect: completeRedirect, redirectUri: redirectUri,
      current: function () { return user ? { sub: user.sub, email: user.email } : null; }
    };
  }

  return { create: create, planAccountSwitch: planAccountSwitch, lastAccount: lastAccount, LAST_KEY: LAST_KEY, SCOPE: SCOPE };
})();
if (typeof module !== "undefined") module.exports = Auth;
