/**
 * Immuno-Rail v3.0 Star-Rail Tactile Audio Synthesizer
 * 新增：招式瞄准锁定音、冲刺破风音、多段刀剑连斩音、追踪琴弦激光音、终结技拔刀待机嗡鸣、蓄力打断重音
 */
(function (global) {
  "use strict";

  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.bgmEnabled = false;
      this.bgmTimer = null;
      this.bgmStep = 0;
      this.masterGain = null;
    }

    _ensureCtx() {
      if (this.muted) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 0.30;
        this.masterGain.connect(this.ctx.destination);
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    setMuted(m) {
      this.muted = m;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(m ? 0 : 0.30, this.ctx.currentTime, 0.03);
      }
      if (m) this.stopBgm();
    }

    toggleBgm() {
      this.bgmEnabled = !this.bgmEnabled;
      if (this.bgmEnabled && !this.muted) this.startBgm();
      else this.stopBgm();
      return this.bgmEnabled;
    }

    startBgm() {
      if (this.bgmTimer || this.muted) return;
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const notes = [293.66, 349.23, 440.0, 523.25, 587.33, 523.25, 440.0, 349.23];
      const bass = [146.83, 146.83, 174.61, 174.61, 130.81, 130.81, 110.0, 110.0];
      this.bgmTimer = setInterval(() => {
        if (this.muted || !this.bgmEnabled) return;
        const c = this._ensureCtx();
        if (!c) return;
        const now = c.currentTime;
        const idx = this.bgmStep % notes.length;
        this.bgmStep += 1;
        this._tone(notes[idx], "sine", 0.055, 0.44, now);
        if (idx % 2 === 0) this._tone(bass[idx], "triangle", 0.05, 0.78, now);
      }, 430);
    }

    stopBgm() {
      if (this.bgmTimer) {
        clearInterval(this.bgmTimer);
        this.bgmTimer = null;
      }
    }

    _tone(freq, type, gainVal, duration, startTime = null, endFreq = null) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const t0 = startTime !== null ? startTime : ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
      }
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(gainVal, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + duration + 0.02);
    }

    playClick() {
      this._tone(740, "sine", 0.12, 0.06, null, 1020);
    }

    playAimLock() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(880, "sine", 0.11, 0.05, now, 1174);
      this._tone(1318, "triangle", 0.09, 0.07, now + 0.045, 1568);
    }

    playDash() {
      this._tone(520, "sawtooth", 0.12, 0.14, null, 140);
    }

    playBeam() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(620, "sine", 0.16, 0.22, now, 1240);
      this._tone(930, "triangle", 0.10, 0.24, now + 0.03, 1480);
    }

    playSlashHit(isCrit = false, hitIdx = 0) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      const pitchShift = 1 + hitIdx * 0.09;
      if (isCrit) {
        this._tone(185 * pitchShift, "sawtooth", 0.36, 0.20, now, 42);
        this._tone(1040 * pitchShift, "triangle", 0.24, 0.16, now, 1680);
      } else {
        this._tone(240 * pitchShift, "triangle", 0.25, 0.13, now, 68);
        this._tone(680 * pitchShift, "sawtooth", 0.12, 0.08, now, 320);
      }
    }

    playUltStandby() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(196, "sine", 0.24, 0.45, now, 392);
      this._tone(587.33, "triangle", 0.18, 0.48, now + 0.04, 880);
    }

    playUlt() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(220, "sawtooth", 0.24, 0.44, now, 987.77);
      this._tone(440, "triangle", 0.22, 0.56, now + 0.1, 659.25);
      this._tone(110, "sine", 0.38, 0.68, now + 0.24, 52);
    }

    playBreak(interrupted = false) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(125, "sawtooth", 0.42, 0.38, now, 34);
      const chord = interrupted ? [1318, 1760, 2349, 3135] : [1174, 1568, 2093, 2637];
      chord.forEach((f, i) => {
        this._tone(f, "sine", 0.18, 0.28, now + i * 0.032, f * 0.74);
      });
    }

    playHeal() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this._tone(f, "sine", 0.14, 0.22, now + i * 0.05);
      });
    }

    playShield() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(330, "triangle", 0.18, 0.24, now, 495);
      this._tone(660, "sine", 0.15, 0.28, now + 0.04, 880);
    }

    playPhase2() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      this._tone(92, "sawtooth", 0.40, 0.78, now, 44);
      this._tone(311.13, "square", 0.16, 0.35, now + 0.08, 233.08);
    }

    playVictory() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this._tone(f, "triangle", 0.22, 0.40, now + i * 0.11);
      });
    }
  }

  global.ImmunoSound = new SoundEngine();
})(window);
