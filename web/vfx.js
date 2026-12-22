/**
 * Immuno-Rail v3.0 Star-Rail Action VFX Canvas & Live Profiler
 * 支持：
 * 1. 新月弧形刀光斩痕 (spawnSlashArc) —— 多角度交叉连斩刀光
 * 2. 贝塞尔追踪流光弹道 (spawnHomingBeam) —— 远程星琴与毒素射线从施法者飞向目标
 * 3. 弱点击破玻璃晶块崩裂 (spawnBreakShatter) —— 多边形晶体碎片炸裂
 * 4. 冲刺速度线 & 冲击光环 & 漂浮星尘背景微粒
 * 5. 客户端实时 FPS / FrameMs / DOM / Heap 采样器
 */
(function (global) {
  "use strict";

  class VfxAndProfiler {
    constructor() {
      this.canvas = null;
      this.ctx = null;
      this.particles = [];
      this.rings = [];
      this.slashes = [];
      this.beams = [];
      this.shards = [];
      this.ambientSpores = [];
      this.running = false;

      this.lastFrameTime = performance.now();
      this.fpsHistory = [];
      this.currentFps = 60;
      this.currentFrameMs = 16.6;
      this.framesInSec = 0;
      this.lastSecMark = performance.now();
    }

    init(canvasId) {
      this.canvas = document.getElementById(canvasId);
      if (!this.canvas) return;
      this.ctx = this.canvas.getContext("2d");
      this._resize();
      window.addEventListener("resize", () => this._resize());
      this._seedAmbientSpores();
      if (!this.running) {
        this.running = true;
        requestAnimationFrame((ts) => this._loop(ts));
      }
    }

    _resize() {
      if (!this.canvas) return;
      this.canvas.width = window.innerWidth;
      this.canvas.height = window.innerHeight;
    }

    _seedAmbientSpores() {
      this.ambientSpores = [];
      for (let i = 0; i < 32; i++) {
        this.ambientSpores.push({
          x: Math.random() * window.innerWidth,
          y: Math.random() * window.innerHeight,
          r: 1.0 + Math.random() * 2.2,
          vx: -0.25 + Math.random() * 0.5,
          vy: -0.18 - Math.random() * 0.35,
          alpha: 0.2 + Math.random() * 0.45,
          color: i % 3 === 0 ? "#38bdf8" : i % 3 === 1 ? "#34d399" : "#c084fc"
        });
      }
    }

    getCenterOf(el) {
      if (!el) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.44 };
    }

    spawnSlashAtElement(el, color = "#38bdf8", angleDeg = -28, scale = 1.0) {
      const { x, y } = this.getCenterOf(el);
      this.slashes.push({
        x,
        y,
        angle: (angleDeg * Math.PI) / 180,
        radius: 86 * scale,
        life: 1.0,
        color
      });
      this.spawnBurst(x, y, color, 18, false);
    }

    spawnBeamBetween(fromEl, toEl, color = "#34d399") {
      const p0 = this.getCenterOf(fromEl);
      const p2 = this.getCenterOf(toEl);
      const midX = (p0.x + p2.x) / 2 + (Math.random() - 0.5) * 90;
      const midY = Math.min(p0.y, p2.y) - 70 - Math.random() * 50;
      this.beams.push({
        p0,
        p1: { x: midX, y: midY },
        p2,
        progress: 0.0,
        life: 1.0,
        color
      });
    }

    spawnBreakShatter(el, color = "#e879f9", big = false) {
      const { x, y } = this.getCenterOf(el);
      const count = big ? 26 : 18;
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
        const spd = (big ? 4.5 : 3.2) + Math.random() * 6.5;
        this.shards.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 1.2,
          size: (big ? 9 : 6) + Math.random() * 9,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 0.28,
          life: 1.0,
          color: i % 2 === 0 ? "#ffffff" : color
        });
      }
      this.rings.push({ x, y, r: 16, maxR: big ? 190 : 135, life: 1.0, color });
    }

    spawnBurstAtElement(el, color = "#38bdf8", count = 22, ring = true) {
      const { x, y } = this.getCenterOf(el);
      this.spawnBurst(x, y, color, count, ring);
    }

    spawnBurst(cx, cy, color = "#38bdf8", count = 22, ring = true) {
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
        const speed = 2.0 + Math.random() * 5.8;
        this.particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          r: 2.2 + Math.random() * 3.6,
          life: 1.0,
          decay: 0.024 + Math.random() * 0.02,
          color
        });
      }
      if (ring) {
        this.rings.push({ x: cx, y: cy, r: 14, maxR: 105, life: 1.0, color });
      }
    }

    spawnScreenWave(color = "#f59e0b") {
      if (!this.canvas) return;
      const cx = this.canvas.width / 2;
      const cy = this.canvas.height / 2;
      this.rings.push({ x: cx, y: cy, r: 30, maxR: Math.max(cx, cy) * 0.95, life: 1.0, color });
      this.spawnBurst(cx, cy, color, 42, false);
    }

    getTelemetry() {
      const mem = performance.memory
        ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1))
        : null;
      return {
        fps: this.currentFps,
        frameMs: Number(this.currentFrameMs.toFixed(1)),
        particles: this.particles.length + this.rings.length + this.slashes.length + this.beams.length + this.shards.length,
        domNodes: document.getElementsByTagName("*").length,
        heapMb: mem,
        fpsHistory: this.fpsHistory.slice(-45)
      };
    }

    _loop(now) {
      const dt = Math.max(0.1, now - this.lastFrameTime);
      this.lastFrameTime = now;
      this.currentFrameMs = this.currentFrameMs * 0.85 + dt * 0.15;
      this.framesInSec += 1;

      if (now - this.lastSecMark >= 500) {
        const elapsed = (now - this.lastSecMark) / 1000;
        this.currentFps = Math.min(240, Math.round(this.framesInSec / elapsed));
        this.fpsHistory.push(this.currentFps);
        if (this.fpsHistory.length > 60) this.fpsHistory.shift();
        this.framesInSec = 0;
        this.lastSecMark = now;
      }

      const ctx = this.ctx;
      if (ctx && this.canvas) {
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        // Ambient floating astral spores
        for (const sp of this.ambientSpores) {
          sp.x += sp.vx;
          sp.y += sp.vy;
          if (sp.y < -10) sp.y = this.canvas.height + 10;
          if (sp.x < -10) sp.x = this.canvas.width + 10;
          if (sp.x > this.canvas.width + 10) sp.x = -10;
          ctx.save();
          ctx.globalAlpha = sp.alpha;
          ctx.fillStyle = sp.color;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Homing Curved Beams
        for (let i = this.beams.length - 1; i >= 0; i--) {
          const b = this.beams[i];
          b.progress = Math.min(1.0, b.progress + 0.13);
          if (b.progress >= 1.0) b.life -= 0.09;
          if (b.life <= 0) {
            this.beams.splice(i, 1);
            continue;
          }
          ctx.save();
          ctx.globalAlpha = b.life;
          ctx.strokeStyle = b.color;
          ctx.shadowColor = b.color;
          ctx.shadowBlur = 16;
          ctx.lineWidth = 4.5 * b.life;
          ctx.lineCap = "round";
          ctx.beginPath();
          const steps = 18;
          const maxStep = Math.max(1, Math.floor(steps * b.progress));
          for (let s = 0; s <= maxStep; s++) {
            const t = s / steps;
            const u = 1 - t;
            const x = u * u * b.p0.x + 2 * u * t * b.p1.x + t * t * b.p2.x;
            const y = u * u * b.p0.y + 2 * u * t * b.p1.y + t * t * b.p2.y;
            if (s === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.restore();
        }

        // Crescent Sword Slash Arcs
        for (let i = this.slashes.length - 1; i >= 0; i--) {
          const sl = this.slashes[i];
          sl.life -= 0.085;
          if (sl.life <= 0) {
            this.slashes.splice(i, 1);
            continue;
          }
          ctx.save();
          ctx.translate(sl.x, sl.y);
          ctx.rotate(sl.angle);
          ctx.scale(1.35, 0.42);
          ctx.globalAlpha = sl.life;
          ctx.strokeStyle = "#ffffff";
          ctx.shadowColor = sl.color;
          ctx.shadowBlur = 22;
          ctx.lineWidth = 9 * sl.life;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.arc(0, 0, sl.radius * (1.15 - sl.life * 0.15), -Math.PI * 0.65, Math.PI * 0.55);
          ctx.stroke();

          ctx.strokeStyle = sl.color;
          ctx.lineWidth = 4 * sl.life;
          ctx.beginPath();
          ctx.arc(0, 0, sl.radius * 1.06, -Math.PI * 0.72, Math.PI * 0.62);
          ctx.stroke();
          ctx.restore();
        }

        // Shattered Crystalline Shards (Weakness Break)
        for (let i = this.shards.length - 1; i >= 0; i--) {
          const sh = this.shards[i];
          sh.x += sh.vx;
          sh.y += sh.vy;
          sh.vy += 0.14;
          sh.rot += sh.vrot;
          sh.life -= 0.032;
          if (sh.life <= 0) {
            this.shards.splice(i, 1);
            continue;
          }
          ctx.save();
          ctx.translate(sh.x, sh.y);
          ctx.rotate(sh.rot);
          ctx.globalAlpha = sh.life;
          ctx.fillStyle = sh.color;
          ctx.shadowColor = sh.color;
          ctx.shadowBlur = 12;
          ctx.beginPath();
          ctx.moveTo(0, -sh.size);
          ctx.lineTo(sh.size * 0.65, 0);
          ctx.lineTo(0, sh.size * 0.8);
          ctx.lineTo(-sh.size * 0.55, 0);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        // Shockwave Rings
        for (let i = this.rings.length - 1; i >= 0; i--) {
          const rg = this.rings[i];
          rg.r += (rg.maxR - rg.r) * 0.17;
          rg.life -= 0.045;
          if (rg.life <= 0) {
            this.rings.splice(i, 1);
            continue;
          }
          ctx.save();
          ctx.globalAlpha = rg.life * 0.82;
          ctx.strokeStyle = rg.color;
          ctx.shadowColor = rg.color;
          ctx.shadowBlur = 14;
          ctx.lineWidth = 3.5 * rg.life + 1;
          ctx.beginPath();
          ctx.arc(rg.x, rg.y, rg.r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Glow Particles
        for (let i = this.particles.length - 1; i >= 0; i--) {
          const p = this.particles[i];
          p.x += p.vx;
          p.y += p.vy;
          p.vx *= 0.95;
          p.vy *= 0.95;
          p.life -= p.decay;
          if (p.life <= 0) {
            this.particles.splice(i, 1);
            continue;
          }
          ctx.save();
          ctx.globalAlpha = p.life;
          ctx.fillStyle = p.color;
          ctx.shadowColor = p.color;
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      requestAnimationFrame((ts) => this._loop(ts));
    }
  }

  global.ImmunoVfx = new VfxAndProfiler();
})(window);
