// ล็อกอิน Google (ไม่บังคับ) ด้วย Google Identity Services แบบ token client + ฐานข้อมูลในเครื่องแยกตามบัญชี
// token อยู่ในหน่วยความจำเท่านั้น ไม่เขียนลง localStorage/IndexedDB; ที่จำไว้มีแค่ {sub,email} ของบัญชีล่าสุด
var Auth = (function () {
  var SCOPE = "openid email profile https://www.googleapis.com/auth/drive.appdata";
  var GIS_URL = "https://accounts.google.com/gsi/client";
  var USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
  var LAST_KEY = "smartpaddle.lastAccount";
  var SKEW_MS = 60 * 1000; // ถือว่า token หมดอายุก่อนเวลาจริง 1 นาที กันขอบเขต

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
    var clientId = config && typeof config.googleClientId === "string" ? config.googleClientId.trim() : "";

    var tokenClient = null, pending = null;
    var token = null, expiresAt = 0, user = null;

    function storage() { try { return win && win.localStorage; } catch (e) { return null; } }
    function remember(u) {
      var s = storage(); if (!s) return;
      try { s.setItem(LAST_KEY, JSON.stringify({ sub: u.sub, email: u.email })); } catch (e) { /* เต็ม/ปิด: ข้าม */ }
    }
    function forget() { var s = storage(); if (s) { try { s.removeItem(LAST_KEY); } catch (e) { /* ข้าม */ } } }

    function fail(msg) { return new Error(msg); }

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
          if (!resp || resp.error || !resp.access_token) { p.reject(fail("auth")); return; }
          token = resp.access_token;
          expiresAt = now() + (Number(resp.expires_in) || 3600) * 1000;
          p.resolve(token);
        },
        error_callback: function () {
          var p = pending; pending = null; if (p) p.reject(fail("auth"));
        }
      });
    }

    // options: {} = ให้ Google ถามผู้ใช้ตามปกติ (ต้องมาจากการกดปุ่ม); {prompt:""} = ขอใหม่แบบเงียบถ้าเคยอนุญาตแล้ว
    async function request(options) {
      await ensureClient();
      return new Promise(function (resolve, reject) {
        pending = { resolve: resolve, reject: reject };
        try { tokenClient.requestAccessToken(options); } catch (e) { pending = null; reject(fail("auth")); }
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
      var t = await request(opts && opts.silent ? { prompt: "" } : {});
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

    async function getToken(opts) {
      opts = opts || {};
      if (!user) throw fail("auth");
      if (!opts.force && token && expiresAt - now() > SKEW_MS) return token;
      return request(opts.silent ? { prompt: "" } : {});
    }

    async function signOut() {
      var t = token;
      token = null; expiresAt = 0; user = null;
      forget();
      if (t && win && win.google && win.google.accounts && win.google.accounts.oauth2) {
        await new Promise(function (resolve) {
          try { win.google.accounts.oauth2.revoke(t, function () { resolve(); }); } catch (e) { resolve(); }
        });
      }
    }

    return {
      available: function () { return clientId.length > 0; },
      signIn: signIn, getToken: getToken, signOut: signOut, preload: preload,
      current: function () { return user ? { sub: user.sub, email: user.email } : null; }
    };
  }

  return { create: create, planAccountSwitch: planAccountSwitch, lastAccount: lastAccount, LAST_KEY: LAST_KEY, SCOPE: SCOPE };
})();
if (typeof module !== "undefined") module.exports = Auth;
