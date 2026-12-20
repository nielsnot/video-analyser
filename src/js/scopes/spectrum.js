// Audio spectrum: third-octave RTA, a fine log-frequency line, or a waterfall.

import { MASK } from "../frame.js";
import { fitCanvas, font, COLORS, drawMessage, hline, vline } from "./common.js";
import { BANDS } from "../audio.js";
import { SOURCE_CHOICES, FREQ_LABELS, freqX, dbY, audioIdle } from "./audioplot.js";

const POINTS = 240;
const pointHz = (i) => 20 * 1000 ** ((i + 0.5) / POINTS);

/** Waterfall colour for a level between 0 (floor) and 1 (0 dBFS). */
function heat(t) {
  t = Math.max(0, Math.min(1, t));
  // Black, through grey, to warm white; amber only for the loudest parts.
  if (t < 0.75) {
    const v = Math.round((t / 0.75) * 215);
    return [v, v, Math.round(v * 0.97)];
  }
  const k = (t - 0.75) / 0.25;
  return [Math.round(215 + 30 * k), Math.round(215 - 50 * k), Math.round(208 - 172 * k)];
}

export default {
  id: "spectrum",
  graticule: true,
  name: "Audio spectrum",
  help: "Level per frequency, from 20 Hz to 20 kHz. Bars: third-octave bands, as on a real-time analyser (a full-scale sine reads 0 dB in its band). Line: a finer spectrum. Waterfall: the spectrum over time, newest at the top. Peak hold keeps the highest level of the last few seconds. The source is the mono sum of a pair or a single channel.",
  defaults: { view: "bars", source: "pair:0", hold: true, floor: -90, response: "medium" },
  options: [
    { key: "view", label: "View", type: "select", choices: [["bars", "Third-octave bars"], ["line", "Line"], ["waterfall", "Waterfall"]] },
    { key: "source", label: "Source", type: "select", choices: SOURCE_CHOICES },
    { key: "response", label: "Response", type: "select", choices: [["fast", "Fast"], ["medium", "Medium"], ["slow", "Slow"]] },
    { key: "floor", label: "Range", type: "select", choices: [[-60, "60 dB"], [-90, "90 dB"], [-120, "120 dB"]] },
    { key: "hold", label: "Peak hold", type: "check" },
  ],
  animated: () => true,
  audio: true,

  needs() {
    return MASK.STATS;
  },

  create() {
    return { lastData: null, bands: null, line: null, bandHold: null, lineHold: null, holdAt: 0, fall: null, source: null };
  },

  draw(canvas, _frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const audio = app.audio;
    audio.want({ source: s.source });
    const d = audio.data;
    if (!d) return drawMessage(ctx, w, h, dpr, audioIdle(app));

    const floor = Number(s.floor) || -90;
    const left = 40 * dpr, right = w - 10 * dpr, top = 12 * dpr, bottom = h - 22 * dpr;
    const toY = (v) => dbY(v, floor, 0, top, bottom);
    const toX = (hz) => freqX(hz, left, right);

    // Smooth and hold the new data (once per new snapshot).
    if (d !== state.lastData) {
      state.lastData = d;
      if (state.source !== s.source) {
        state.source = s.source;
        state.bands = state.line = state.bandHold = state.lineHold = null;
      }
      const k = { fast: 1, medium: 0.35, slow: 0.12 }[s.response] || 0.35;
      const smooth = (prev, next) => (prev ? Array.from(next, (v, i) => (v > prev[i] ? prev[i] + (v - prev[i]) * Math.min(1, k * 2) : prev[i] + (v - prev[i]) * k)) : Array.from(next));
      state.bands = smooth(state.bands, d.bands);
      state.line = smooth(state.line, d.spectrum);
      const now = performance.now();
      const decay = now - state.holdAt > 3000;
      const hold = (prev, next) => (prev ? next.map((v, i) => Math.max(v, decay ? prev[i] - 0.5 : prev[i])) : next.slice());
      state.bandHold = hold(state.bandHold, state.bands);
      state.lineHold = hold(state.lineHold, state.line);
      if (decay) state.holdAt = now - 2900;
      if (s.view === "waterfall") addWaterfallRow(state, d.spectrum, floor, w, h);
    }

    if (s.view === "waterfall") {
      if (state.fall) ctx.drawImage(state.fall, left, top, right - left, bottom - top);
      drawFreqAxis(ctx, left, right, top, bottom, dpr, toX, false);
      return;
    }

    // Level grid.
    ctx.font = font(dpr, 10);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const step = floor <= -120 ? 20 : floor <= -90 ? 10 : 6;
    for (let v = 0; v >= floor; v -= step) {
      hline(ctx, left, right, toY(v), v === 0 ? COLORS.gridMajor : COLORS.grid);
      ctx.fillStyle = COLORS.label;
      ctx.fillText(v === 0 ? "0" : `−${-v}`, left - 5 * dpr, toY(v));
    }
    drawFreqAxis(ctx, left, right, top, bottom, dpr, toX, true);

    if (s.view === "bars") {
      const n = BANDS.length;
      BANDS.forEach((hz, i) => {
        const x0 = toX(hz / 2 ** (1 / 6)), x1 = toX(hz * 2 ** (1 / 6));
        const pad = Math.max(1, (x1 - x0) * 0.12);
        const v = state.bands[i];
        if (v > floor) {
          const y = toY(v);
          ctx.fillStyle = v > -6 ? COLORS.warn : "#d0d0ca";
          ctx.fillRect(x0 + pad, y, x1 - x0 - 2 * pad, bottom - y);
        }
        if (s.hold && state.bandHold[i] > floor) {
          ctx.fillStyle = "#f0f0ea";
          ctx.fillRect(x0 + pad, Math.round(toY(state.bandHold[i])) - dpr, x1 - x0 - 2 * pad, 2 * dpr);
        }
        void n;
      });
    } else {
      const line = (arr, style, width, fill) => {
        ctx.beginPath();
        for (let i = 0; i < arr.length; i++) {
          const x = toX(pointHz(i)), y = toY(Math.max(floor, arr[i]));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (fill) {
          ctx.lineTo(right, bottom);
          ctx.lineTo(left, bottom);
          ctx.closePath();
          ctx.fillStyle = fill;
          ctx.fill();
        } else {
          ctx.strokeStyle = style;
          ctx.lineWidth = width;
          ctx.stroke();
        }
      };
      line(state.line, null, 0, "rgba(220,220,214,0.14)");
      line(state.line, "#e6e6df", 1.4 * dpr);
      if (s.hold) line(state.lineHold, "rgba(245,165,36,0.7)", dpr);
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillStyle = COLORS.label;
    const src = SOURCE_CHOICES.find(([v]) => v === s.source);
    ctx.fillText(src ? src[1] : "", right - 4 * dpr, top + 4 * dpr);
  },
};

function drawFreqAxis(ctx, left, right, top, bottom, dpr, toX, grid) {
  ctx.font = font(dpr, 10);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const [hz, label] of FREQ_LABELS) {
    const x = toX(hz);
    if (grid) vline(ctx, x, top, bottom, hz === 1000 ? COLORS.gridMajor : COLORS.grid);
    ctx.fillStyle = COLORS.label;
    ctx.fillText(label, x, bottom + 5 * dpr);
  }
  ctx.textAlign = "left";
  ctx.fillText("Hz", left, bottom + 5 * dpr);
}

/** Scroll the waterfall image down one row and draw the newest spectrum on top. */
function addWaterfallRow(state, spectrum, floor) {
  const W = POINTS, H = 256;
  if (!state.fall) {
    state.fall = document.createElement("canvas");
    state.fall.width = W;
    state.fall.height = H;
    const g = state.fall.getContext("2d");
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
  }
  const g = state.fall.getContext("2d");
  g.drawImage(state.fall, 0, 0, W, H - 1, 0, 1, W, H - 1);
  const row = g.createImageData(W, 1);
  for (let i = 0; i < W; i++) {
    const [r, gg, b] = heat((spectrum[i] - floor) / -floor);
    row.data[i * 4] = r;
    row.data[i * 4 + 1] = gg;
    row.data[i * 4 + 2] = b;
    row.data[i * 4 + 3] = 255;
  }
  g.putImageData(row, 0, 0);
}
