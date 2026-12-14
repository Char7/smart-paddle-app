/* Service worker: cache-first, ใช้งานออฟไลน์ได้ (Firmware v3 Edge AI — ไม่ต้องโหลด WASM/ONNX 14.8 MB)
 * เปลี่ยนค่า CACHE ทุกครั้งที่แก้ไฟล์แอป (ดู webapp/README.md) */
var CACHE = "smart-paddle-v21";
var FILES = [
  "./",
  "index.html",
  "bench.html",
  "style.css",
  "theme.js",
  "app.js",
  "ui_state.js",
  "store.js",
  "athletes.js",
  "drive_sync.js",
  "auth.js",
  "chart.js",
  "progress.js",
  "bench.js",
  "ble.js",
  "diag.js",
  "coach.js",
  "practice.js",
  "sound.js",
  "encourage.js",
  "cheer_player.js",
  "voice.js",
  "cloud.js",
  "coach_rules.json",
  "auth_config.json",
  "img/tech_topspin.svg",
  "img/tech_push.svg",
  "img/tech_block.svg",
  "img/tech_flick.svg",
  "img/tech_attack.svg",
  "demo/strokes_topspin_p2_1.json",
  "demo/strokes_push_p2_1.json",
  "demo/strokes_block_p2_1.json",
  "demo/strokes_flick_p2_1.json",
  "demo/strokes_attack_p2_1.json",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png"
];
var NO_CACHE_HOSTS = ["script.google.com", "script.googleusercontent.com", "accounts.google.com", "www.googleapis.com", "apis.google.com"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES.map(function (f) { return new Request(f, { cache: "reload" }); })); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (NO_CACHE_HOSTS.indexOf(url.hostname) !== -1) return; // Apps Script: ผ่านตรง ไม่ cache
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf("/spike/") !== -1) return; // หน้าทดลอง (ไม่แคช ไม่ส่งไป index.html)
  if (req.mode === "navigate") { // เช่น /?replay=... -> index.html, /bench.html -> bench.html
    var navTarget = /\/bench\.html$/.test(url.pathname) ? "bench.html" : "index.html";
    e.respondWith(caches.match(navTarget).then(function (hit) { return hit || fetch(req); }));
    return;
  }
  e.respondWith(caches.match(req).then(function (hit) {
    if (hit) return hit;
    return fetch(req).then(function (res) {
      if (res && res.ok && (url.pathname.indexOf("/tests/fixtures/") !== -1 || url.pathname.indexOf("/audio/cheer/") !== -1)) { // runtime cache เฉพาะไฟล์ replay และคลิปเสียงให้กำลังใจ
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    });
  }));
});
