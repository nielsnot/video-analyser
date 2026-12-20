// Goniometer (stereo vectorscope) with a phase correlation meter.

import { MASK } from "../frame.js";
import { fitCanvas, font, COLORS, drawMessage } from "./common.js";
import { OVER, PAIR_CHOICES, num, audioIdle } from "./audioplot.js";

export default {
  id: "goniometer",
  graticule: true,
  name: "Goniometer and phase",
  help: "Left against right of one stereo pair, turned 45° so that mono (L = R) is a vertical line, left-only leans to the upper left and right-only to the upper right. A wide, round cloud is a wide stereo image; a horizontal line means the channels cancel each other in mono. The bar below is the phase correlation: +1 is mono, 0 is unrelated left and right, below 0 (amber) the pair loses level when mixed to mono, −1 is one channel inverted.",
  defaults: { pair: 0, scale: "auto", persistence: true },
  options: [
    { key: "pair", label: "Pair", type: "select", choices: PAIR_CHOICES },
    { key: "scale", label: "Scale", type: "select", choices: [["auto", "Automatic"], [0, "Full scale (0 dBFS)"], [-12, "−12 dBFS"], [-20, "−20 dBFS"]] },
    { key: "persistence", label: "Afterglow", type: "check" },
  ],
  animated: () => true,
  audio: true,

  needs() {
    return MASK.STATS;
  },

  create() {
    return { glow: null, gain: 1, lastData: null, corr: null };
  },

  draw(canvas, _frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    const audio = app.audio;
    const pair = Number(s.pair) || 0;
    audio.want({ pair, gonio: 2048 });
    const d = audio.data;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    if (!d) {
      state.glow = null;
      return drawMessage(ctx, w, h, dpr, audioIdle(app));
    }
    if (pair * 2 >= d.channelCount) return drawMessage(ctx, w, h, dpr, `The source has ${d.channelCount} channels`);

    const meterH = 34 * dpr;
    const size = Math.min(w - 20 * dpr, h - meterH - 30 * dpr);
    const r = size / 2;
    const cx = w / 2, cy = 14 * dpr + r;

    // Afterglow buffer.
    if (!state.glow || state.glow.width !== w || state.glow.height !== h) {
      state.glow = document.createElement("canvas");
      state.glow.width = w;
      state.glow.height = h;
    }
    const g = state.glow.getContext("2d");
    const fresh = d !== state.lastData && d.pair === pair;
    if (fresh) {
      state.lastData = d;
      g.globalCompositeOperation = "source-over";
      g.fillStyle = s.persistence ? "rgba(0,0,0,0.35)" : "#000";
      g.fillRect(0, 0, w, h);
      const pts = d.gonio;
      let peak = 0;
      for (let i = 0; i < pts.length; i++) peak = Math.max(peak, Math.abs(pts[i]));
      if (s.scale === "auto") {
        // Follow the level smoothly; never zoom in more than 40 dB.
        const want = 1 / Math.max(peak, 0.01);
        state.gain += (want - state.gain) * (want < state.gain ? 0.5 : 0.08);
      } else {
        state.gain = 1 / 10 ** (Number(s.scale) / 20);
      }
      const k = (r * state.gain * 0.92) / Math.SQRT2;
      g.globalCompositeOperation = "lighter";
      g.fillStyle = "rgba(200, 240, 210, 0.55)";
      const dot = Math.max(1, dpr * 1.2);
      for (let i = 0; i < pts.length; i += 2) {
        const L = pts[i], R = pts[i + 1];
        const x = cx + (R - L) * k;
        const y = cy - (L + R) * k;
        g.fillRect(x, y, dot, dot);
      }
    }

    if (d !== state.corrData) {
      // Correlation, smoothed a little for reading.
      state.corrData = d;
      const c = d.correlation[pair];
      state.corr = Number.isFinite(c) ? (state.corr == null ? c : state.corr + (c - state.corr) * 0.3) : null;
    }

    // Graticule.
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.arc(cx, cy, r / 2, 0, Math.PI * 2);
    for (const a of [0, 45, 90, 135]) {
      const rad = (a * Math.PI) / 180;
      ctx.moveTo(cx - Math.cos(rad) * r, cy - Math.sin(rad) * r);
      ctx.lineTo(cx + Math.cos(rad) * r, cy + Math.sin(rad) * r);
    }
    ctx.stroke();
    ctx.drawImage(state.glow, 0, 0);
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const o = r * 0.78;
    ctx.fillText("M", cx, cy - r - 7 * dpr);
    ctx.fillText("L", cx - o, cy - o + 2 * dpr);
    ctx.fillText("R", cx + o, cy - o + 2 * dpr);
    ctx.fillText("+S", cx - r - 10 * dpr, cy);
    ctx.fillText("−S", cx + r + 10 * dpr, cy);
    ctx.textAlign = "left";
    const gainDb = 20 * Math.log10(state.gain);
    ctx.fillText(`Ch ${pair * 2 + 1}–${pair * 2 + 2}`, 8 * dpr, 12 * dpr);
    ctx.textAlign = "right";
    ctx.fillText(s.scale === "auto" ? `zoom ${gainDb >= 0 ? "+" : "−"}${Math.abs(gainDb).toFixed(0)} dB` : "", w - 8 * dpr, 12 * dpr);

    drawCorrelation(ctx, 16 * dpr, h - meterH + 4 * dpr, w - 32 * dpr, dpr, state.corr);
  },
};

/** Horizontal correlation meter from -1 to +1. */
export function drawCorrelation(ctx, x, y, width, dpr, value, label = "Correlation") {
  const barH = 8 * dpr;
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(x, y, width, barH);
  const toX = (v) => x + ((v + 1) / 2) * width;
  ctx.fillStyle = COLORS.grid;
  for (const v of [-1, -0.5, 0, 0.5, 1]) ctx.fillRect(Math.round(toX(v)), y - 2 * dpr, dpr, barH + 4 * dpr);
  if (value != null) {
    const x0 = toX(0), x1 = toX(value);
    ctx.fillStyle = value < -0.3 ? OVER : value < 0 ? COLORS.warn : "#e6e6df";
    ctx.fillRect(Math.min(x0, x1), y + dpr, Math.max(2 * dpr, Math.abs(x1 - x0)), barH - 2 * dpr);
  }
  ctx.font = font(dpr, 10);
  ctx.textBaseline = "top";
  ctx.fillStyle = COLORS.label;
  if (width > 190 * dpr) {
    ctx.textAlign = "left";
    ctx.fillText("−1", x, y + barH + 4 * dpr);
    ctx.textAlign = "right";
    ctx.fillText("+1", x + width, y + barH + 4 * dpr);
  }
  ctx.textAlign = "center";
  ctx.fillStyle = value != null && value < 0 ? COLORS.warn : "#d8d8d2";
  ctx.fillText(`${label} ${value == null ? "–" : num(value, 2)}`, x + width / 2, y + barH + 4 * dpr);
}
