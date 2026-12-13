// ที่เก็บข้อมูลในเครื่อง (นักกีฬา รอบฝึก meta) มี 2 แบบที่ API เดียวกัน: ในหน่วยความจำ (ทดสอบ/สำรอง) และ IndexedDB
// ทุกเมธอดเป็น async และคืนสำเนาเสมอ ผู้เรียกแก้ผลลัพธ์แล้วไม่กระทบข้อมูลที่เก็บ
var Store = (function () {
  var SCHEMA_VERSION = 1;
  var DB_VERSION = 1;
  var OPEN_TIMEOUT_MS = 4000;

  // ชื่อฐานข้อมูลแยกตามบัญชี Google: null = ยังไม่ล็อกอิน (guest)
  function dbNameFor(sub) {
    return sub === null || sub === undefined ? "smartpaddle_guest" : "smartpaddle_" + sub;
  }

  function copy(v) {
    if (v === undefined) return undefined;
    return typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v));
  }

  // ให้ตรงกับ IndexedDB (keyPath "id"): ระเบียนต้องมี id เป็นสตริงหรือตัวเลข
  function checkKey(rec) {
    var id = rec && rec.id;
    if (typeof id !== "string" && !(typeof id === "number" && !isNaN(id))) {
      throw new Error("ระเบียนไม่มี id ที่ใช้ได้ (record without valid id)");
    }
  }

  function memory() {
    var athletes = new Map();
    var sessions = new Map();
    var meta = new Map();
    function values(m) { return Array.from(m.values()).map(copy); }
    return {
      listAthletes: function () { return Promise.resolve(values(athletes)); },
      putAthlete: function (a) { athletes.set(a.id, copy(a)); return Promise.resolve(); },
      listSessions: function () { return Promise.resolve(values(sessions)); },
      putSession: function (s) { sessions.set(s.id, copy(s)); return Promise.resolve(); },
      getMeta: function (key) { return Promise.resolve(copy(meta.get(key))); },
      setMeta: function (key, value) { meta.set(key, copy(value)); return Promise.resolve(); },
      exportAll: function () {
        return Promise.resolve({ schemaVersion: SCHEMA_VERSION, athletes: values(athletes), sessions: values(sessions) });
      },
      // ทั้งหมดหรือไม่เลย: สร้างชุดใหม่และตรวจ id ให้ครบก่อน แล้วค่อยสลับแทนของเดิม
      replaceAll: function (data) {
        var nextA = new Map(), nextS = new Map();
        try {
          copy(data.athletes || []).forEach(function (a) { checkKey(a); nextA.set(a.id, a); });
          copy(data.sessions || []).forEach(function (x) { checkKey(x); nextS.set(x.id, x); });
        } catch (e) { return Promise.reject(e); }
        athletes = nextA; sessions = nextS;
        return Promise.resolve();
      },
      clear: function () { athletes.clear(); sessions.clear(); meta.clear(); return Promise.resolve(); }
    };
  }

  // iOS Safari บางเครื่อง/บางโหมดเรียก open() แล้วไม่ยิง success/error/blocked เลย: รอเกิน timeoutMs แล้วล้าง
  // เพื่อให้แอปใช้ที่เก็บในหน่วยความจำแทน (ไม่ค้างรอตลอดไป); ถ้าฐานเปิดสำเร็จทีหลังจากล้มไปแล้วให้ปิดทิ้ง
  function openIndexedDb(dbName, idb, timeoutMs) {
    var factory = idb || (typeof indexedDB !== "undefined" ? indexedDB : null);
    if (!factory) return Promise.reject(new Error("IndexedDB ใช้ไม่ได้ในเบราว์เซอร์นี้ (IndexedDB unavailable)"));
    var limit = timeoutMs === undefined ? OPEN_TIMEOUT_MS : timeoutMs;
    return new Promise(function (resolve, reject) {
      var req, settled = false, timer = null;
      function fail(err) { if (settled) return; settled = true; clearTimeout(timer); reject(err); }
      try { req = factory.open(dbName, DB_VERSION); } catch (e) { fail(e); return; }
      timer = setTimeout(function () {
        fail(new Error("เปิด IndexedDB ไม่ทันเวลา (timeout " + limit + " ms)"));
      }, limit);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains("athletes")) db.createObjectStore("athletes", { keyPath: "id" });
        if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      };
      req.onerror = function () { fail(req.error || new Error("เปิด IndexedDB ไม่สำเร็จ")); };
      req.onblocked = function () { fail(new Error("IndexedDB ถูกบล็อก (blocked)")); };
      req.onsuccess = function () {
        if (settled) { try { req.result.close(); } catch (ignore) { /* ปิดไม่ได้ก็ปล่อย */ } return; }
        settled = true; clearTimeout(timer);
        resolve(wrap(req.result));
      };
    });
  }

  // run: เปิดธุรกรรม เรียก fn(stores) แล้ว resolve เมื่อธุรกรรมเสร็จ (complete)
  // fn คืนฟังก์ชันได้ ซึ่งจะถูกเรียกตอนเสร็จเพื่อสร้างค่าที่ resolve
  function wrap(db) {
    function run(names, mode, fn) {
      return new Promise(function (resolve, reject) {
        var tx, read;
        try {
          tx = db.transaction(names, mode);
          var stores = {};
          names.forEach(function (n) { stores[n] = tx.objectStore(n); });
          read = fn(stores);
        } catch (e) {
          // ถ้าธุรกรรมเปิดแล้วและ fn ล้มกลางคัน ต้องยกเลิก ไม่งั้นจะ commit ที่ทำไปครึ่งเดียว
          try { if (tx) tx.abort(); } catch (ignore) { /* ธุรกรรมจบไปแล้ว */ }
          reject(e); return;
        }
        tx.oncomplete = function () { resolve(typeof read === "function" ? read() : undefined); };
        tx.onerror = function () { reject(tx.error || new Error("IndexedDB error")); };
        tx.onabort = function () { reject(tx.error || new Error("IndexedDB abort")); };
      });
    }
    function getAll(storeName) {
      return run([storeName], "readonly", function (s) {
        var r = s[storeName].getAll();
        return function () { return r.result; };
      });
    }
    return {
      listAthletes: function () { return getAll("athletes"); },
      putAthlete: function (a) { return run(["athletes"], "readwrite", function (s) { s.athletes.put(a); }); },
      listSessions: function () { return getAll("sessions"); },
      putSession: function (x) { return run(["sessions"], "readwrite", function (s) { s.sessions.put(x); }); },
      getMeta: function (key) {
        return run(["meta"], "readonly", function (s) {
          var r = s.meta.get(key);
          return function () { return r.result ? r.result.value : undefined; };
        });
      },
      setMeta: function (key, value) { return run(["meta"], "readwrite", function (s) { s.meta.put({ key: key, value: value }); }); },
      exportAll: function () {
        return run(["athletes", "sessions"], "readonly", function (s) {
          var ra = s.athletes.getAll(), rs = s.sessions.getAll();
          return function () { return { schemaVersion: SCHEMA_VERSION, athletes: ra.result, sessions: rs.result }; };
        });
      },
      replaceAll: function (data) {
        return run(["athletes", "sessions"], "readwrite", function (s) {
          s.athletes.clear(); s.sessions.clear();
          (data.athletes || []).forEach(function (a) { s.athletes.put(a); });
          (data.sessions || []).forEach(function (x) { s.sessions.put(x); });
        });
      },
      clear: function () {
        return run(["athletes", "sessions", "meta"], "readwrite", function (s) {
          s.athletes.clear(); s.sessions.clear(); s.meta.clear();
        });
      },
      close: function () { db.close(); }
    };
  }

  return { memory: memory, openIndexedDb: openIndexedDb, dbNameFor: dbNameFor, OPEN_TIMEOUT_MS: OPEN_TIMEOUT_MS };
})();
if (typeof module !== "undefined") module.exports = Store;
