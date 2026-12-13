// StickS3 Firmware v3 <-> Dashboard BLE Performance Benchmark
(function () {
  var CLASSES = ["attack", "block", "flick", "pendulum", "push", "short", "topspin"];
  var CONFIRM_DELAY_MS = 650; // 0.60-0.70 s window confirmation delay (midpoint 650 ms)

  function percentile(arr, p) {
    if (!arr || !arr.length) return null;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
    return s[idx];
  }

  function buildBenchCsv(records, summary) {
    var lines = [
      "# summary onboard_p50_ms=" + (summary.onboardP50Ms ?? "") +
      " onboard_p95_ms=" + (summary.onboardP95Ms ?? "") +
      " ble_rtt_half_p95_ms=" + (summary.bleRttHalfP95Ms ?? "") +
      " e2e_p95_ms=" + (summary.e2eP95Ms ?? "") +
      " stroke_received=" + summary.received +
      " stroke_lost=" + summary.lost +
      " mean_dt_us=" + (summary.meanDtUs ?? "") +
      " failed_updates=" + (summary.failedUpdates ?? "") +
      " min_free_heap_bytes=" + (summary.minFreeHeap ?? ""),
      "stroke_id,peak_time_s,infer_us,infer_ms,gyro_peak,acc_peak,top_class,top_prob,flags"
    ];
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      lines.push([
        r.strokeId,
        (r.peakTimeUs * 1e-6).toFixed(3),
        r.inferUs,
        (r.inferUs / 1000).toFixed(3),
        r.gyroPeak.toFixed(2),
        r.accPeak.toFixed(3),
        r.topClass,
        r.topProb.toFixed(4),
        r.flags
      ].join(","));
    }
    return lines.join("\n") + "\n";
  }

  if (typeof module !== "undefined") {
    module.exports = { percentile: percentile, buildBenchCsv: buildBenchCsv, CLASSES: CLASSES };
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var ble = null;
  var records = [];
  var rttHalvesMs = [];
  var latestInfo = {};
  // ตัวนับ strokes ในบอร์ดนับสะสมตั้งแต่เปิดเครื่อง ไม่ถูกล้างตอนรีเซ็ต
  // จึงต้องจดค่าตอนรีเซ็ตเป็นฐาน แล้วเทียบเฉพาะส่วนที่เพิ่มขึ้น
  var strokeBaseline = null;
  var awaitBaseline = false;
  var pendingPongResolve = null;

  function setStatus(msg) { $("benchStatus").textContent = msg; }

  function computeSummary() {
    var inferMs = records.map(function (r) { return r.inferUs / 1000; });
    var p50 = percentile(inferMs, 50);
    var p95 = percentile(inferMs, 95);
    var bleP95 = percentile(rttHalvesMs, 95);
    var e2eP95 = (p95 !== null) ? (CONFIRM_DELAY_MS + p95 + (bleP95 || 0)) : null;
    return {
      onboardP50Ms: p50 !== null ? Number(p50.toFixed(2)) : null,
      onboardP95Ms: p95 !== null ? Number(p95.toFixed(2)) : null,
      bleRttHalfP95Ms: bleP95 !== null ? Number(bleP95.toFixed(2)) : null,
      e2eP95Ms: e2eP95 !== null ? Number(e2eP95.toFixed(2)) : null,
      received: ble ? ble.strokeCounter.received : records.length,
      lost: (ble ? ble.strokeCounter.lost : 0) + (latestInfo.droppedSwings || 0),
      meanDtUs: latestInfo.meanDtUs ?? null,
      failedUpdates: latestInfo.failedUpdates ?? null,
      freeHeap: latestInfo.freeHeap ?? null,
      minFreeHeap: latestInfo.minFreeHeap ?? null
    };
  }

  function renderMetrics() {
    var s = computeSummary();
    $("mInfer").textContent = (s.onboardP50Ms !== null) ? (s.onboardP50Ms + " / " + s.onboardP95Ms + " ms") : "-";
    $("mBle").textContent = (s.bleRttHalfP95Ms !== null) ? (s.bleRttHalfP95Ms + " ms") : "-";
    $("mE2e").textContent = (s.e2eP95Ms !== null) ? (s.e2eP95Ms + " ms") : "-";
    $("mLost").textContent = s.received + " / " + s.lost +
      (strokeBaseline !== null && latestInfo.strokes !== undefined
        ? " (บอร์ดนับตั้งแต่รีเซ็ต " + (latestInfo.strokes - strokeBaseline) + ")"
        : (awaitBaseline ? " (รอค่าฐานจากบอร์ด ~5 วินาที)" : ""));
    $("mImu").textContent = (s.meanDtUs !== null) ? (s.meanDtUs.toFixed(1) + " / " + (s.failedUpdates ?? 0)) : "-";
    $("mHeap").textContent = (s.minFreeHeap !== null)
      ? (Math.round((s.freeHeap || 0) / 1024) + " / " + Math.round(s.minFreeHeap / 1024) + " KB")
      : "-";
    $("btnBenchExport").disabled = records.length === 0 && rttHalvesMs.length === 0;
  }

  function onInfo(text) {
    var p = parseInfoText(text);
    Object.assign(latestInfo, p);
    if (awaitBaseline && p.strokes !== undefined) {
      strokeBaseline = p.strokes;
      awaitBaseline = false;
    }
    if (p.pongUs !== undefined && pendingPongResolve) {
      var resolve = pendingPongResolve;
      pendingPongResolve = null;
      resolve(p.pongUs);
    }
    renderMetrics();
  }

  function onStroke(pkt) {
    var best = 0;
    for (var i = 1; i < pkt.probs.length; i++) {
      if (pkt.probs[i] > pkt.probs[best]) best = i;
    }
    var rec = Object.assign({}, pkt, { topClass: CLASSES[best], topProb: pkt.probs[best] });
    records.push(rec);

    var tr = document.createElement("tr");
    tr.innerHTML =
      "<td>" + rec.strokeId + "</td>" +
      "<td>" + (rec.peakTimeUs * 1e-6).toFixed(2) + "</td>" +
      "<td>" + (rec.inferUs / 1000).toFixed(2) + "</td>" +
      "<td>" + rec.gyroPeak.toFixed(1) + "</td>" +
      "<td>" + rec.accPeak.toFixed(2) + "</td>" +
      "<td>" + rec.topClass + "</td>" +
      "<td>" + (rec.topProb * 100).toFixed(1) + "%</td>" +
      "<td>0x" + rec.flags.toString(16) + "</td>";
    $("benchRows").prepend(tr);
    renderMetrics();
  }

  $("btnBenchConnect").addEventListener("click", async function () {
    if (!PaddleBLE.isSupported()) { setStatus("เบราว์เซอร์นี้ไม่รองรับ Web Bluetooth"); return; }
    // กดเชื่อมต่อซ้ำจะได้อุปกรณ์เดิมกลับมา ถ้าไม่ตัดการเชื่อมต่อเก่าก่อน
    // ตัวรับสวิงจะซ้อนกันและทุกสวิงถูกบันทึกซ้ำหลายรอบ
    if (ble) { try { ble.disconnect(); } catch (e) { /* ไม่มีอะไรต้องตัด */ } }
    ble = new PaddleBLE();
    try {
      setStatus("กำลังเชื่อมต่อ StickS3...");
      var res = await ble.connect(null, onInfo, function () {
        setStatus("การเชื่อมต่อ BLE หลุด");
        $("btnBenchPing").disabled = true;
        $("btnBenchReset").disabled = true;
      }, onStroke);
      if (res.firmwareMode !== "edge_v3") {
        setStatus("บอร์ดนี้เป็นเฟิร์มแวร์รุ่นเก่า (v2) กรุณาอัปเดตเป็น Firmware v3");
        ble.disconnect();
        return;
      }
      setStatus("เชื่อมต่อ Firmware v3 สำเร็จ — พร้อมรับสวิงและทดสอบ BLE Ping");
      $("btnBenchPing").disabled = false;
      $("btnBenchReset").disabled = false;
    } catch (e) {
      setStatus("เชื่อมต่อไม่สำเร็จ: " + e.message);
    }
  });

  $("btnBenchPing").addEventListener("click", async function () {
    if (!ble) return;
    $("btnBenchPing").disabled = true;
    rttHalvesMs = [];
    setStatus("กำลังส่ง BLE Ping (0x11) 20 ครั้ง...");
    for (var i = 0; i < 20; i++) {
      var t0 = performance.now();
      var pongPromise = new Promise(function (resolve) {
        pendingPongResolve = resolve;
        setTimeout(function () { if (pendingPongResolve === resolve) { pendingPongResolve = null; resolve(null); } }, 500);
      });
      await ble.sendControl(CMD_PING);
      var pong = await pongPromise;
      if (pong !== null) {
        rttHalvesMs.push((performance.now() - t0) / 2);
      }
    }
    renderMetrics();
    setStatus("ทดสอบ BLE Ping เสร็จแล้ว (" + rttHalvesMs.length + "/20 ครั้ง)");
    $("btnBenchPing").disabled = false;
  });

  $("btnBenchReset").addEventListener("click", async function () {
    if (!ble) return;
    records = [];
    $("benchRows").innerHTML = "";
    ble.strokeCounter.reset();
    strokeBaseline = null;
    awaitBaseline = true;
    await ble.sendControl(CMD_RESET_SEGMENTER);
    setStatus("ส่งคำสั่งรีเซ็ตตัวตัดสวิง (0x10) แล้ว");
    renderMetrics();
  });

  $("btnBenchExport").addEventListener("click", function () {
    var csv = buildBenchCsv(records, computeSummary());
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "bench_sticks3.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
})();
