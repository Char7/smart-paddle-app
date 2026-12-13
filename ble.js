// BLE decoding for SmartPaddle v3 (Web Bluetooth). Works in browser (globals) and Node (module.exports).
const SVC_UUID    = "7e5c0001-5b0c-4d6e-9d3a-0a1c2b3d4e5f";
const DATA_UUID   = "7e5c0002-5b0c-4d6e-9d3a-0a1c2b3d4e5f";
const INFO_UUID   = "7e5c0003-5b0c-4d6e-9d3a-0a1c2b3d4e5f";
const STROKE_UUID = "7e5c0004-5b0c-4d6e-9d3a-0a1c2b3d4e5f";
const CTRL_UUID   = "7e5c0005-5b0c-4d6e-9d3a-0a1c2b3d4e5f";

const CMD_MODE_EDGE_AI    = 0x01;
const CMD_MODE_RAW_STREAM = 0x02;
const CMD_MODE_DUAL       = 0x03;
const CMD_RESET_SEGMENTER = 0x10;
const CMD_PING            = 0x11;

// DATA packet = u16 packet_no + n x 18 bytes (u32 time_us, u16 sample_no, i16 ax,ay,az,gx,gy,gz), little-endian
function decodeDataPacket(dv) {
  if (!dv || dv.byteLength < 20) return { packetNo: -1, rows: [] };
  const packetNo = dv.getUint16(0, true);
  const rows = [];
  for (let off = 2; off + 18 <= dv.byteLength; off += 18) {
    const r = [dv.getUint32(off, true), dv.getUint16(off + 4, true)];
    for (let k = 0; k < 6; k++) {
      const v = dv.getInt16(off + 6 + 2 * k, true);
      r.push(k < 3 ? v / 2048 : v / 16);
    }
    rows.push(r);
  }
  return { packetNo, rows };
}

// STROKE packet (48 bytes, little-endian, packed):
//  0: u16 stroke_id | 2: u32 peak_time_us | 6: u32 infer_us | 10: f32 gyro_peak | 14: f32 acc_peak
// 18: f32[7] probs  | 46: u8 flags        | 47: u8 checksum (XOR of bytes 0..46)
function decodeStrokePacket(dv) {
  if (!dv || dv.byteLength !== 48) return { ok: false, reason: "bad_length" };
  let x = 0;
  for (let i = 0; i < 47; i++) x ^= dv.getUint8(i);
  if (x !== dv.getUint8(47)) return { ok: false, reason: "bad_checksum" };

  const strokeId   = dv.getUint16(0, true);
  const peakTimeUs = dv.getUint32(2, true);
  const inferUs    = dv.getUint32(6, true);
  const gyroPeak   = dv.getFloat32(10, true);
  const accPeak    = dv.getFloat32(14, true);
  const probs = [];
  for (let k = 0; k < 7; k++) {
    const p = dv.getFloat32(18 + 4 * k, true);
    if (!Number.isFinite(p)) return { ok: false, reason: "non_finite" };
    probs.push(p);
  }
  if (!Number.isFinite(gyroPeak) || !Number.isFinite(accPeak)) {
    return { ok: false, reason: "non_finite" };
  }
  const flags = dv.getUint8(46);
  return { ok: true, strokeId, peakTimeUs, inferUs, gyroPeak, accPeak, probs, flags };
}

class PacketCounter {
  constructor() { this.last = null; this.lost = 0; this.received = 0; }
  push(packetNo) {
    let lostNow = 0;
    if (this.last !== null) lostNow = ((packetNo - this.last - 1) % 65536 + 65536) % 65536;
    // >= 32768 means the number went backwards (duplicate / out-of-order / board restart), not ~65535 lost packets
    if (lostNow >= 32768) lostNow = 0;
    this.last = packetNo;
    this.lost += lostNow;
    this.received++;
    return lostNow;
  }
}

class StrokeCounter {
  constructor() { this.last = null; this.lost = 0; this.received = 0; }
  reset() { this.last = null; this.lost = 0; this.received = 0; }
  push(strokeId) {
    let lostNow = 0;
    if (this.last !== null) lostNow = ((strokeId - this.last - 1) % 65536 + 65536) % 65536;
    if (lostNow >= 32768) lostNow = 0;
    this.last = strokeId;
    this.lost += lostNow;
    this.received++;
    return lostNow;
  }
}

function parseInfoText(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let m = /batt_pct=(\d+)/.exec(line);
    if (m) out.battPct = Number(m[1]);
    m = /batt_mv=(\d+)/.exec(line);
    if (m) out.battMv = Number(m[1]);
    m = /\bchg=([01])\b/.exec(line);
    if (m) out.charging = m[1] === "1";
    m = /\bwake_src=(0x[0-9a-fA-F]+)/.exec(line);
    if (m) out.wakeSrc = m[1];
    m = /^#\s*boot=(.*)$/.exec(line);
    if (m) out.boot = m[1].trim();

    if (/^#\s*stats\b/.test(line)) {
      m = /\bmean_dt_us=([0-9.]+)/.exec(line);
      if (m) out.meanDtUs = Number(m[1]);
      m = /\bfailed_updates=(\d+)/.exec(line);
      if (m) out.failedUpdates = Number(m[1]);
    }
    if (/^#\s*ai_stats\b/.test(line)) {
      m = /\bmode=(\d+)/.exec(line);
      if (m) out.mode = Number(m[1]);
      m = /\bstrokes=(\d+)/.exec(line);
      if (m) out.strokes = Number(m[1]);
      m = /\binfer_us=(\d+)/.exec(line);
      if (m) out.inferUs = Number(m[1]);
      m = /\bdrop=(\d+)/.exec(line);
      if (m) out.droppedSwings = Number(m[1]);
      m = /\bheap=(\d+)/.exec(line);
      if (m) out.freeHeap = Number(m[1]);
      m = /\bmin_heap=(\d+)/.exec(line);
      if (m) out.minFreeHeap = Number(m[1]);
    }
    if (/^#\s*pong\b/.test(line)) {
      m = /\bt_us=(\d+)/.exec(line);
      if (m) out.pongUs = Number(m[1]);
    }
  }
  return out;
}

class PaddleBLE {
  constructor() {
    this.device = null;
    this.ctrlChar = null;
    this.firmwareMode = null;
    this.counter = new PacketCounter();
    this.strokeCounter = new StrokeCounter();
  }
  static isSupported() { return typeof navigator !== "undefined" && !!navigator.bluetooth; }

  async connect(onRows, onInfo, onDisconnect, onStroke, opts) {
    const options = opts || {};
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: "SmartPaddle-" }],
      optionalServices: [SVC_UUID],
    });
    this.device.addEventListener("gattserverdisconnected", () => { if (onDisconnect) onDisconnect(); });
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(SVC_UUID);
    const info = await svc.getCharacteristic(INFO_UUID);
    const decoder = new TextDecoder("ascii");

    this.counter = new PacketCounter();
    this.strokeCounter = new StrokeCounter();
    this.ctrlChar = null;

    info.addEventListener("characteristicvaluechanged", (e) => {
      if (onInfo) onInfo(decoder.decode(e.target.value));
    });
    await info.startNotifications();
    try { const v = await info.readValue(); if (onInfo) onInfo(decoder.decode(v)); } catch (_) { /* optional */ }

    // Detect Firmware v3 via STROKE_UUID + CTRL_UUID
    let strokeChar = null;
    try {
      strokeChar = await svc.getCharacteristic(STROKE_UUID);
    } catch (_) {
      strokeChar = null;
    }

    if (!strokeChar) {
      this.firmwareMode = "legacy_v2";
      return { firmwareMode: "legacy_v2" };
    }

    try {
      this.ctrlChar = await svc.getCharacteristic(CTRL_UUID);
    } catch (_) {
      this.ctrlChar = null;
    }

    strokeChar.addEventListener("characteristicvaluechanged", (e) => {
      const pkt = decodeStrokePacket(e.target.value);
      if (!pkt.ok) return;
      this.strokeCounter.push(pkt.strokeId);
      if (onStroke) onStroke(pkt);
    });
    await strokeChar.startNotifications();

    // Optional raw stream subscription (used only in bench/dual debug mode)
    if (options.subscribeRaw && onRows) {
      const data = await svc.getCharacteristic(DATA_UUID);
      data.addEventListener("characteristicvaluechanged", (e) => {
        const p = decodeDataPacket(e.target.value);
        if (p.packetNo < 0) return;
        this.counter.push(p.packetNo);
        if (p.rows.length) onRows(p.rows);
      });
      await data.startNotifications();
    }

    this.firmwareMode = "edge_v3";
    return { firmwareMode: "edge_v3" };
  }

  async sendControl(cmdByte) {
    if (!this.ctrlChar) return false;
    const payload = new Uint8Array([cmdByte & 0xFF]);
    if (typeof this.ctrlChar.writeValueWithoutResponse === "function") {
      try {
        await this.ctrlChar.writeValue(payload);
        return true;
      } catch (_) {
        await this.ctrlChar.writeValueWithoutResponse(payload);
        return true;
      }
    }
    await this.ctrlChar.writeValue(payload);
    return true;
  }

  disconnect() {
    if (this.device && this.device.gatt && this.device.gatt.connected) this.device.gatt.disconnect();
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    decodeDataPacket,
    decodeStrokePacket,
    PacketCounter,
    StrokeCounter,
    parseInfoText,
    PaddleBLE,
    SVC_UUID,
    DATA_UUID,
    INFO_UUID,
    STROKE_UUID,
    CTRL_UUID,
    CMD_MODE_EDGE_AI,
    CMD_MODE_RAW_STREAM,
    CMD_MODE_DUAL,
    CMD_RESET_SEGMENTER,
    CMD_PING,
  };
}
