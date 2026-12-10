// BLE decoding for SmartPaddle (Web Bluetooth). Works in browser (globals) and Node (module.exports).
const SVC_UUID = "7e5c0001-5b0c-4d6e-9d3a-0a1c2b3d4e5f";
const DATA_UUID = "7e5c0002-5b0c-4d6e-9d3a-0a1c2b3d4e5f";
const INFO_UUID = "7e5c0003-5b0c-4d6e-9d3a-0a1c2b3d4e5f";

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

function parseInfoText(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    let m = /batt_pct=(\d+)/.exec(line);
    if (m) out.battPct = Number(m[1]);
    m = /batt_mv=(\d+)/.exec(line);
    if (m) out.battMv = Number(m[1]);
    m = /\bchg=([01])\b/.exec(line);
    if (m) out.charging = m[1] === "1";
    m = /\bwake_src=(0x[0-9a-fA-F]+)/.exec(line);
    if (m) out.wakeSrc = m[1];
    m = /^#\s*boot=(.*)$/.exec(line.trim());
    if (m) out.boot = m[1].trim();
  }
  return out;
}

class PaddleBLE {
  constructor() { this.device = null; this.counter = new PacketCounter(); }
  static isSupported() { return typeof navigator !== "undefined" && !!navigator.bluetooth; }
  async connect(onRows, onInfo, onDisconnect) {
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: "SmartPaddle-" }],
      optionalServices: [SVC_UUID],
    });
    this.device.addEventListener("gattserverdisconnected", () => { if (onDisconnect) onDisconnect(); });
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(SVC_UUID);
    const data = await svc.getCharacteristic(DATA_UUID);
    const info = await svc.getCharacteristic(INFO_UUID);
    const decoder = new TextDecoder("ascii");
    this.counter = new PacketCounter();
    data.addEventListener("characteristicvaluechanged", (e) => {
      const p = decodeDataPacket(e.target.value);
      if (p.packetNo < 0) return;
      this.counter.push(p.packetNo);
      if (p.rows.length && onRows) onRows(p.rows);
    });
    info.addEventListener("characteristicvaluechanged", (e) => { if (onInfo) onInfo(decoder.decode(e.target.value)); });
    await info.startNotifications();
    try { const v = await info.readValue(); if (onInfo) onInfo(decoder.decode(v)); } catch (_) { /* optional */ }
    await data.startNotifications();
  }
  disconnect() {
    if (this.device && this.device.gatt && this.device.gatt.connected) this.device.gatt.disconnect();
  }
}

if (typeof module !== "undefined") module.exports = { decodeDataPacket, PacketCounter, parseInfoText, PaddleBLE, SVC_UUID, DATA_UUID, INFO_UUID };
