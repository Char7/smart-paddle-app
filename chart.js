// กราฟเส้นคะแนน: คำนวณจุดของ <polyline> ล้วน ๆ ไม่แตะ DOM (app.js เป็นคนวาด SVG) ทดสอบด้วย Node ได้
var Chart = (function () {
  // values: ค่าตามลำดับเวลา (ซ้ายไปขวา); พื้นที่วาดกว้าง w สูง h เว้นขอบ pad ทุกด้าน
  // yMax อยู่บนสุด (y = pad) yMin อยู่ล่างสุด (y = h - pad); ค่านอกช่วงถูกหนีบ; ค่าเดียววางกลางแนวนอน
  // คืน "x,y x,y ..." ทศนิยม 1 ตำแหน่ง; ไม่มีค่า = ""
  function points(values, w, h, pad, yMin, yMax) {
    if (!Array.isArray(values) || !values.length) return "";
    var lo = yMin === undefined ? 0 : yMin, hi = yMax === undefined ? 100 : yMax;
    var span = hi - lo, n = values.length;
    return values.map(function (v, i) {
      var x = n === 1 ? w / 2 : pad + i * (w - 2 * pad) / (n - 1);
      var c = typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo; // ไม่ใช่ตัวเลข = ค่าต่ำสุด
      var ratio = span > 0 ? (c - lo) / span : 0.5; // ช่วงว่าง (yMin = yMax) วางกลาง ไม่หารศูนย์
      var y = pad + (1 - ratio) * (h - 2 * pad);
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
  }
  return { points: points };
})();
if (typeof module !== "undefined") module.exports = Chart;
