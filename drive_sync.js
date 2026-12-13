// รวมข้อมูลนักกีฬา/รอบฝึก + ไฟล์สำรอง + ซิงก์กับ Google Drive (appDataFolder: ไฟล์ซ่อน เห็นได้เฉพาะแอปนี้)
// ส่วน merge/buildBackup/parseBackup เป็นฟังก์ชันล้วน ทดสอบด้วย Node; ส่วน client/syncOnce รับ fetch กับ getToken เข้ามาเอง
var DriveSync = (function () {
  var FILE_NAME = "smartpaddle_data.json";
  var SCHEMA_VERSION = 1;
  var API = "https://www.googleapis.com";

  var REASON_TEXT = {
    offline: "ไม่มีอินเทอร์เน็ต",
    auth: "ล็อกอิน Google ไม่ผ่านหรือหมดอายุ",
    http: "Google Drive ตอบกลับผิดพลาด",
    bad_file: "ไฟล์บน Drive อ่านไม่ได้ ข้อมูลในเครื่องไม่ถูกเปลี่ยน"
  };
  function reasonText(reason) { return REASON_TEXT[reason] || "ไม่ทราบสาเหตุ"; }

  function validKey(r) { return !!r && typeof r === "object" && (typeof r.id === "string" || (typeof r.id === "number" && !isNaN(r.id))); }

  // ตรวจรูปแบบข้อมูล {schemaVersion:1, athletes:[...], sessions:[...]} ทุกระเบียนต้องมี id; ไม่ผ่านโยน bad_file
  function checkData(d) {
    if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error("bad_file");
    if (d.schemaVersion !== SCHEMA_VERSION) throw new Error("bad_file");
    if (!Array.isArray(d.athletes) || !Array.isArray(d.sessions)) throw new Error("bad_file");
    if (!d.athletes.every(validKey) || !d.sessions.every(validKey)) throw new Error("bad_file");
    return { athletes: d.athletes, sessions: d.sessions };
  }

  function stamp(r) { return r && typeof r.updatedAt === "string" ? r.updatedAt : ""; }

  // รวมรายการ id เดียวกัน: updatedAt ใหม่กว่าชนะ เท่ากันใช้ของในเครื่อง ระเบียนที่มีฝั่งเดียวเก็บไว้
  // การลบคือระเบียนที่ deleted:true จึงใช้กติกาเดียวกัน (ลบที่ใหม่กว่าชนะ แก้ที่ใหม่กว่าการลบชนะ)
  function mergeList(local, remote) {
    var out = new Map();
    (local || []).forEach(function (r) { out.set(r.id, r); });
    (remote || []).forEach(function (r) {
      var mine = out.get(r.id);
      if (!mine || stamp(r) > stamp(mine)) out.set(r.id, r);
    });
    return Array.from(out.values()).map(function (r) { return JSON.parse(JSON.stringify(r)); });
  }

  function merge(local, remote) {
    return {
      athletes: mergeList(local && local.athletes, remote && remote.athletes),
      sessions: mergeList(local && local.sessions, remote && remote.sessions)
    };
  }

  function buildBackup(data, nowIso) {
    var text = JSON.stringify({
      schemaVersion: SCHEMA_VERSION, updatedAt: nowIso, athletes: data.athletes || [], sessions: data.sessions || []
    }, null, 2);
    return { filename: "smartpaddle_backup_" + String(nowIso).slice(0, 10) + ".json", text: text };
  }

  function parseBackup(text) {
    var d;
    try { d = JSON.parse(text); } catch (e) { throw new Error("bad_file"); }
    return checkData(d);
  }

  function httpError(status) {
    var e = new Error("http " + status); e.status = status; e.reason = status === 401 || status === 403 ? "auth" : "http";
    return e;
  }

  // ตัวเรียก Drive REST v3: ทุกคำขอแนบ Bearer token; 401 → ขอ token ใหม่ 1 ครั้งแล้วลองซ้ำ (ไม่วนไม่รู้จบ)
  function client(fetchFn, getToken) {
    async function token(refresh) {
      try { return await getToken(!!refresh); }
      catch (e) { var err = new Error("token"); err.reason = e && e.message === "offline" ? "offline" : "auth"; throw err; }
    }
    async function call(url, init) {
      var tries = 0, refresh = false;
      for (;;) {
        var headers = Object.assign({}, init.headers || {}, { Authorization: "Bearer " + (await token(refresh)) });
        var res = await fetchFn(url, Object.assign({}, init, { headers: headers }));
        if (res.ok) return res;
        if (res.status === 401 && tries === 0) { tries++; refresh = true; continue; }
        throw httpError(res.status);
      }
    }
    return {
      find: async function () {
        var url = API + "/drive/v3/files?spaces=appDataFolder&q=" + encodeURIComponent("name='" + FILE_NAME + "'") +
          "&fields=" + encodeURIComponent("files(id,modifiedTime)");
        var body = await (await call(url, { method: "GET" })).json();
        return body && body.files && body.files.length ? body.files[0].id : null;
      },
      download: async function (id) {
        return (await call(API + "/drive/v3/files/" + encodeURIComponent(id) + "?alt=media", { method: "GET" })).json();
      },
      create: async function (obj) {
        var b = "smartpaddle" + Math.random().toString(36).slice(2, 10);
        var body = "--" + b + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
          JSON.stringify({ name: FILE_NAME, parents: ["appDataFolder"] }) + "\r\n--" + b +
          "\r\nContent-Type: application/json\r\n\r\n" + JSON.stringify(obj) + "\r\n--" + b + "--";
        var res = await call(API + "/upload/drive/v3/files?uploadType=multipart&fields=id", {
          method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + b }, body: body
        });
        return (await res.json()).id;
      },
      update: async function (id, obj) {
        await call(API + "/upload/drive/v3/files/" + encodeURIComponent(id) + "?uploadType=media", {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj)
        });
      }
    };
  }

  function fileBody(data, nowIso) {
    return { schemaVersion: SCHEMA_VERSION, updatedAt: nowIso, athletes: data.athletes, sessions: data.sessions };
  }

  function countDiff(merged, other) {
    var index = new Map();
    (other || []).forEach(function (r) { index.set(r.id, JSON.stringify(r)); });
    return merged.filter(function (r) { return index.get(r.id) !== JSON.stringify(r); }).length;
  }

  // ซิงก์ 1 รอบ: ดึงไฟล์บน Drive → รวมกับในเครื่อง → เขียนกลับทั้งสองฝั่งเฉพาะฝั่งที่ต้องเปลี่ยน
  // ล้มเหลวแล้วข้อมูลในเครื่องต้องไม่เปลี่ยน (ไม่เขียนลงเครื่องจนกว่าจะดาวน์โหลดและตรวจไฟล์ผ่าน)
  async function syncOnce(store, cli, nowIso) {
    try {
      var local = await store.exportAll();
      var id = await cli.find();
      if (id === null) {
        await cli.create(fileBody(local, nowIso));
        return { ok: true, pulled: 0, pushed: local.athletes.length + local.sessions.length };
      }
      var remote = checkData(await cli.download(id));
      var merged = merge(local, remote);
      var pulled = countDiff(merged.athletes, local.athletes) + countDiff(merged.sessions, local.sessions);
      var pushed = countDiff(merged.athletes, remote.athletes) + countDiff(merged.sessions, remote.sessions);
      if (pulled > 0) await store.replaceAll(merged);
      if (pushed > 0) await cli.update(id, fileBody(merged, nowIso));
      return { ok: true, pulled: pulled, pushed: pushed };
    } catch (e) {
      var reason = e && e.reason ? e.reason :
        (e instanceof TypeError ? "offline" : (e && e.message === "bad_file" ? "bad_file" : "http"));
      return { ok: false, reason: reason };
    }
  }

  return {
    FILE_NAME: FILE_NAME, merge: merge, buildBackup: buildBackup, parseBackup: parseBackup,
    client: client, syncOnce: syncOnce, reasonText: reasonText
  };
})();
if (typeof module !== "undefined") module.exports = DriveSync;
