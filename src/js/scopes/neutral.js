// Neutral: how far the greys in the picture are from neutral, from black to
// white. Only pixels with little colour count (greys, white walls, a grey
// card), so coloured objects don't pull the result. For each luma level the
// red and blue channels are shown relative to green: on the zero line the
// greys are neutral; above it they lean to red or blue.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { SAMPLE_MASK, getSamples } from "../samples.js";

const BINS = 20;
const RED = "rgb(255, 96, 86)";
const BLUE = "rgb(96, 150, 255)";

export default {
  id: "neutral",
  graticule: true,
  name: "Neutral",
  hint: "Red and blue against green for the greys, from black (left) to white (right)",
  help: "Only near-grey pixels count (saturation below the limit in the settings). For each luma level the red line is R − G and the blue line B − G, in % of full scale: on the zero line the greys are neutral, above it they are too red or too blue, below it too little (green or yellow). Dots are larger where more of the picture is grey at that level. The text names the largest cast in the shadows, mid-tones and highlights.",
  quick: ["grat", { key: "range", label: "Range", type: "cycle", short: { 2: "±2", 5: "±5", 10: "±10", 20: "±20" } }],
  defaults: { maxSat: 15, range: 5, tolerance: 1 },
  options: [
    { key: "maxSat", label: "Count pixels below this saturation (%)", type: "range", min: 3, max: 40, step: 1 },
    { key: "range", label: "Vertical range (± %)", type: "select", choices: [[2, "± 2 %"], [5, "± 5 %"], [10, "± 10 %"], [20, "± 20 %"]] },
    { key: "tolerance", label: "Tolerance band (± %)", type: "range", min: 0, max: 5, step: 0.5 },
  ],

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return {};
  },

  draw(canvas, frame, s, _state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const smp = getSamples(frame, matrixIdFromName(app.status && app.status.matrix));

    // Per luma bin: count, sum of R−G and B−G (in %).
    const n = new Float64Array(BINS), rg = new Float64Array(BINS), bg = new Float64Array(BINS);
    let used = 0;
    if (smp && smp.n) {
      const limit = s.maxSat / 100;
      for (let i = 0; i < smp.n; i++) {
        const r = smp.r[i], g = smp.g[i], b = smp.b[i];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (max <= 0.02 || max >= 1.0) continue; // black and clipped pixels say nothing about balance
        if ((max - min) / max > limit) continue;
        const l = ((smp.y[i] - 64) / 876) * 100;
        const bin = Math.min(BINS - 1, Math.max(0, Math.floor((l / 100) * BINS)));
        n[bin]++;
        rg[bin] += (r - g) * 100;
        bg[bin] += (b - g) * 100;
        used++;
      }
    }

    const textW = w > 440 * dpr ? 190 * dpr : 0;
    const plot = { x: 40 * dpr, y: 12 * dpr, w: w - 40 * dpr - 10 * dpr - textW, h: h - 32 * dpr };
    if (plot.w < 40 || plot.h < 30) return;
    const range = Number(s.range) || 5;
    const yOf = (v) => plot.y + plot.h / 2 - (Math.max(-range, Math.min(range, v)) / range) * (plot.h / 2);
    const xOf = (bin) => plot.x + ((bin + 0.5) / BINS) * plot.w;

    // Graticule: tolerance band, zero line, range lines, luma ticks.
    if (s.tolerance > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
      ctx.fillRect(plot.x, yOf(s.tolerance), plot.w, yOf(-s.tolerance) - yOf(s.tolerance));
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    for (const v of [-range, -range / 2, range / 2, range]) {
      ctx.moveTo(plot.x, Math.round(yOf(v)) + 0.5);
      ctx.lineTo(plot.x + plot.w, Math.round(yOf(v)) + 0.5);
    }
    for (let p = 0; p <= 100; p += 25) {
      const x = Math.round(plot.x + (p / 100) * plot.w) + 0.5;
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
    }
    ctx.stroke();
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.beginPath();
    ctx.moveTo(plot.x, Math.round(yOf(0)) + 0.5);
    ctx.lineTo(plot.x + plot.w, Math.round(yOf(0)) + 0.5);
    ctx.stroke();
    ctx.fillStyle = COLORS.label;
    ctx.font = font(dpr, 9);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const v of [-range, 0, range]) ctx.fillText(`${v > 0 ? "+" : v < 0 ? "\u2212" : ""}${Math.abs(v)}`, plot.x - 5 * dpr, yOf(v));
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let p = 0; p <= 100; p += 25) ctx.fillText(`${p}%`, plot.x + (p / 100) * plot.w, plot.y + plot.h + 4 * dpr);

    // Lines through the bins that have enough grey pixels.
    const minCount = Math.max(20, used * 0.002);
    const draw = (sums, color) => {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      let pen = false;
      for (let b = 0; b < BINS; b++) {
        if (n[b] < minCount) {
          pen = false;
          continue;
        }
        const x = xOf(b), y = yOf(sums[b] / n[b]);
        if (pen) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        pen = true;
      }
      ctx.stroke();
      for (let b = 0; b < BINS; b++) {
        if (n[b] < minCount) continue;
        const r = (1.5 + Math.min(3, Math.sqrt(n[b] / used) * 8)) * dpr;
        ctx.beginPath();
        ctx.arc(xOf(b), yOf(sums[b] / n[b]), r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    draw(rg, RED);
    draw(bg, BLUE);

    // Summary per tonal range.
    if (textW && used) {
      const zone = (lo, hi) => {
        let c = 0, sr = 0, sb = 0;
        for (let b = lo; b < hi; b++) {
          c += n[b];
          sr += rg[b];
          sb += bg[b];
        }
        return c >= minCount ? { r: sr / c, b: sb / c } : null;
      };
      const x = w - textW + 6 * dpr;
      let y = plot.y;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = font(dpr, 11);
      ctx.fillStyle = "#e6e6e6";
      ctx.fillText(`Greys: ${((used / smp.n) * 100).toFixed(0)}% of the picture`, x, y);
      y += 20 * dpr;
      for (const [name, lo, hi] of [["Shadows", 0, 7], ["Mid-tones", 7, 13], ["Highlights", 13, BINS]]) {
        const z = zone(lo, hi);
        const [cast, values] = z ? describe(z, s.tolerance) : ["no greys", ""];
        ctx.fillStyle = COLORS.label;
        ctx.fillText(name, x, y);
        ctx.fillStyle = "#e6e6e6";
        ctx.fillText(cast, x + 76 * dpr, y);
        if (values) {
          ctx.fillStyle = COLORS.label;
          ctx.font = font(dpr, 10);
          ctx.fillText(values, x + 76 * dpr, y + 14 * dpr);
          ctx.font = font(dpr, 11);
        }
        y += 34 * dpr;
      }
      ctx.fillStyle = RED;
      ctx.fillText("R \u2212 G", x, y + 8 * dpr);
      ctx.fillStyle = BLUE;
      ctx.fillText("B \u2212 G", x + 56 * dpr, y + 8 * dpr);
    }

    if (!smp || !smp.n) drawMessage(ctx, w, h, dpr, idleText(frame));
    else if (!used) drawMessage(ctx, w, h, dpr, "No grey pixels: raise the saturation limit in the settings");
  },
};

/** The cast of a tonal range in words ("neutral", "warm", "blue", …) and its values. */
function describe({ r, b }, tolerance) {
  const tol = Math.max(0.25, tolerance);
  const values = `R ${sign(r)}  B ${sign(b)}`;
  if (Math.abs(r) <= tol && Math.abs(b) <= tol) return ["neutral", values];
  // Name the cast by the colour that is too strong.
  let name;
  if (r > tol && b > tol) name = "magenta";
  else if (r < -tol && b < -tol) name = "green";
  else if (Math.abs(r) >= Math.abs(b)) name = r > 0 ? (b < -tol ? "warm" : "red") : b > tol ? "cool" : "cyan";
  else name = b > 0 ? (r < -tol ? "cool" : "blue") : r > tol ? "warm" : "yellow";
  return [name, values];
}

const sign = (v) => `${v >= 0 ? "+" : "\u2212"}${Math.abs(v).toFixed(1)}`;
