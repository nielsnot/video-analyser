// A/V sync: the offset between a flash in the picture and a beep in the sound.

import { MASK } from "../frame.js";
import { fitCanvas, font, COLORS, drawMessage, vline } from "./common.js";
import { num, audioIdle } from "./audioplot.js";

/** EBU R37: sound may lead the picture by up to 40 ms and lag by up to 60 ms. */
const EARLY_LIMIT = -40;
const LATE_LIMIT = 60;

export default {
  id: "avsync",
  graticule: true,
  name: "A/V sync",
  help: "Measures how far the sound is ahead of or behind the picture. Send a signal with a white flash and a short beep at the same moment, once a second: for example this app's A/V sync test pattern played out through your chain, or a sync test clip. The flash is detected in the picture, the beep on the loudness channels. Positive values mean the sound is late. The grey band is the EBU R37 tolerance: sound at most 40 ms early or 60 ms late.",
  defaults: {},
  options: [],
  animated: () => true,
  audio: true,

  needs() {
    return MASK.STATS;
  },

  create() {
    return { history: [], lastCount: 0, lastValue: null };
  },

  draw(canvas, _frame, _s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const audio = app.audio;
    audio.want({});
    const d = audio.data;
    if (!d) return drawMessage(ctx, w, h, dpr, audioIdle(app));
    const fps = (app.status && app.status.fps) || 25;
    const family = getComputedStyle(document.body).fontFamily;

    const av = d.av;
    if (av && (av.last !== state.lastValue || av.count !== state.lastCount)) {
      state.lastValue = av.last;
      state.lastCount = av.count;
      state.history.push(av.last);
      if (state.history.length > 20) state.history.shift();
    }
    if (!av) {
      ctx.fillStyle = COLORS.label;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `600 ${18 * dpr}px ${family}`;
      ctx.fillText("Waiting for a flash and a beep", w / 2, h / 2 - 14 * dpr);
      ctx.font = font(dpr, 11);
      ctx.fillText("Use the A/V sync test pattern, or any signal with a flash and a beep once a second.", w / 2, h / 2 + 12 * dpr);
      return;
    }

    const value = av.average;
    const ok = value >= EARLY_LIMIT && value <= LATE_LIMIT;
    const frames = value / (1000 / fps);
    const stale = av.age > 3;

    // Big read-out.
    let size = Math.min(h * 0.28, 90 * dpr);
    const text = `${value > 0.5 ? "+" : value < -0.5 ? "−" : "±"}${Math.abs(value).toFixed(0)} ms`;
    ctx.font = `600 ${size}px ${family}`;
    const tw = ctx.measureText(text).width;
    if (tw > w * 0.9) size *= (w * 0.9) / tw;
    ctx.font = `600 ${size}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = stale ? COLORS.label : ok ? "#f0f0ea" : COLORS.warn;
    const cy = h * 0.12 + size;
    ctx.fillText(text, w / 2, cy);
    ctx.font = font(dpr, 13);
    ctx.fillStyle = ok ? "#d8d8d2" : COLORS.warn;
    const verdict = Math.abs(value) < 1000 / fps / 4
      ? "In sync"
      : `Sound ${value > 0 ? "late" : "early"} by ${num(Math.abs(frames), 1)} frame${Math.abs(frames) >= 1.05 || Math.abs(frames) < 0.95 ? "s" : ""}`;
    ctx.fillText(`${verdict}${ok ? ", within EBU R37" : ", outside EBU R37"}`, w / 2, cy + 22 * dpr);
    ctx.font = font(dpr, 11);
    ctx.fillStyle = COLORS.label;
    ctx.fillText(
      `Average of the last ${av.count} measurements, last ${num(av.last, 0)} ms${stale ? `, ${Math.round(av.age)} s ago` : ""}`,
      w / 2,
      cy + 40 * dpr,
    );

    // Scale from -200 to +200 ms with the tolerance band and recent measurements.
    const x0 = 24 * dpr, x1 = w - 24 * dpr;
    const y = Math.min(h - 34 * dpr, cy + 70 * dpr);
    const range = 200;
    const toX = (ms) => x0 + ((Math.max(-range, Math.min(range, ms)) + range) / (2 * range)) * (x1 - x0);
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(toX(EARLY_LIMIT), y - 10 * dpr, toX(LATE_LIMIT) - toX(EARLY_LIMIT), 20 * dpr);
    ctx.fillStyle = "rgba(255,255,255,0.2)";
    ctx.fillRect(x0, y, x1 - x0, dpr);
    ctx.textBaseline = "top";
    ctx.font = font(dpr, 10);
    for (let ms = -range; ms <= range; ms += 40) {
      const x = toX(ms);
      vline(ctx, x, y - 4 * dpr, y + 4 * dpr, ms === 0 ? "rgba(255,255,255,0.6)" : COLORS.gridMajor);
      if (ms % 80 === 0) {
        ctx.fillStyle = COLORS.label;
        ctx.fillText(ms === 0 ? "0" : `${ms > 0 ? "+" : "−"}${Math.abs(ms)}`, x, y + 12 * dpr);
      }
    }
    ctx.textAlign = "left";
    ctx.fillText("sound early", x0, y - 24 * dpr);
    ctx.textAlign = "right";
    ctx.fillText("sound late", x1, y - 24 * dpr);
    state.history.forEach((ms, i) => {
      const a = 0.25 + (0.75 * (i + 1)) / state.history.length;
      ctx.fillStyle = `rgba(240,240,234,${a})`;
      ctx.beginPath();
      ctx.arc(toX(ms), y, 3.5 * dpr, 0, Math.PI * 2);
      ctx.fill();
    });
  },
};
