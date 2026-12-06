// voice.js — พูดคำแนะนำภาษาไทยด้วย speechSynthesis ของเบราว์เซอร์
// Utterance: ในเบราว์เซอร์ใช้ SpeechSynthesisUtterance; ถ้าไม่มี (Node/เทส) ใช้ object {text, lang, voice, rate}
// ตัวเลือก opts: {timeoutMs=2000, makeUtterance(text), onLate(info)}
// ถ้าเสียงไทยโหลดหลัง timeout (init ได้ ok:false แล้ว) listener voiceschanged ยังอยู่: เจอเสียงเมื่อไรจะตั้ง ok=true และเรียก onLate({ok:true, voiceName})
(function (root) {
  const NO_THAI_MSG =
    "เครื่องนี้ไม่มีเสียงพูดภาษาไทย: ติดตั้งได้ที่ ตั้งค่า > ระบบ > ภาษาและการป้อนข้อมูล > Text-to-speech " +
    "(Android: ติดตั้ง Google Speech Services แล้วดาวน์โหลดเสียงไทย; iOS: ตั้งค่า > การช่วยการเข้าถึง > เนื้อหาที่พูด > เสียง > ไทย) " +
    "ระหว่างนี้แอปจะแสดงคำแนะนำเป็นข้อความแทน";
  const UNSUPPORTED_MSG = "เบราว์เซอร์นี้ไม่รองรับการอ่านออกเสียง (speechSynthesis) แอปจะแสดงคำแนะนำเป็นข้อความแทน";

  class Voice {
    constructor(synth, opts) {
      if (synth === undefined) {
        synth = (typeof window !== "undefined" && window.speechSynthesis) || null;
      }
      this.synth = synth;
      this.opts = Object.assign({ timeoutMs: 2000 }, opts || {});
      this.voice = null;
      this.ok = false;
      this.muted = false;
    }

    _pick() {
      const vs = (this.synth.getVoices && this.synth.getVoices()) || [];
      return vs.find((v) => /^th([-_]|$)/i.test(v.lang || "")) || null;
    }

    init() {
      const synth = this.synth;
      if (!synth) return Promise.resolve({ ok: false, reason: "unsupported", message: UNSUPPORTED_MSG });
      return new Promise((resolve) => {
        let timer = null, settled = false;
        const done = () => { if (synth.removeEventListener) synth.removeEventListener("voiceschanged", check); };
        const finish = () => {
          settled = true;
          if (timer) clearTimeout(timer);
          this.voice = this._pick();
          this.ok = !!this.voice;
          if (this.ok) done(); // ถ้ายังไม่เจอเสียงไทย เก็บ listener ไว้รอเสียงที่โหลดช้ากว่า timeout
          resolve(this.ok
            ? { ok: true, voiceName: this.voice.name }
            : { ok: false, reason: "no_thai_voice", message: NO_THAI_MSG });
        };
        const check = () => {
          if (!this._pick()) return;
          if (!settled) return finish();
          // เสียงไทยมาหลัง timeout: เปิดใช้งานแล้วแจ้งแอป (ผ่าน opts.onLate หรือ voice.onLate)
          this.voice = this._pick(); this.ok = true; done();
          const cb = this.onLate || this.opts.onLate;
          if (cb) cb({ ok: true, voiceName: this.voice.name });
        };
        if (this._pick()) return finish();
        if (synth.addEventListener) synth.addEventListener("voiceschanged", check);
        timer = setTimeout(finish, this.opts.timeoutMs);
      });
    }

    _utterance(text) {
      if (this.opts.makeUtterance) return this.opts.makeUtterance(text);
      if (typeof SpeechSynthesisUtterance !== "undefined") return new SpeechSynthesisUtterance(text);
      return { text };
    }

    say(text) {
      if (this.muted || !this.ok || !text) return false;
      const u = this._utterance(text);
      u.text = text;
      u.lang = this.voice.lang || "th-TH";
      u.voice = this.voice;
      u.rate = 1.1;
      this.synth.cancel(); // ตัดคิวเก่า ไม่ให้เสียงค้างตามหลังสวิง
      this.synth.speak(u);
      return true;
    }

    setMuted(m) {
      this.muted = !!m;
      if (this.muted && this.synth && this.synth.cancel) this.synth.cancel();
    }
  }

  if (typeof module !== "undefined") module.exports = { Voice };
  else root.Voice = Voice;
})(typeof window !== "undefined" ? window : this);
