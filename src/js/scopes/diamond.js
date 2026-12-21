// Diamond display: R, G and B against each other, to check that colours stay
// inside the legal RGB gamut. Upper diamond: B against G; lower: R against G.
// A pixel is legal when it stays inside both dashed diamonds. Optionally the
// outline of everything a legal YCbCr signal can reach is drawn too: the area
// between the two outlines is valid YCbCr that falls outside legal RGB (the
// gamut check of "diamond style" scopes such as OmniScope's Twin Peaks).

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, MATRICES } from "./common.js";
import { SAMPLE_MASK, getSamples, Density, drawDensity } from "../samples.js";

/**
 * Outline (convex hull) of the legal YCbCr range (Y 0..1, Cb and Cr
 * −0.5..0.5) in one diamond: points (c − G, c + G) for channel c = "r" or "b".
 * The legal range is a box in YCbCr, so in RGB it is a parallelepiped and its
 * projection is the hull of its eight corners.
 */
const hulls = new Map();
function ycbcrHull(matrix, ch) {
  const key = `${matrix}|${ch}`;
  if (hulls.has(key)) return hulls.get(key);
  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const pts = [];
  for (const y of [0, 1]) for (const cb of [-0.5, 0.5]) for (const cr of [-0.5, 0.5]) {
    const r = y + 2 * (1 - kr) * cr;
    const b = y + 2 * (1 - kb) * cb;
    const g = (y - kr * r - kb * b) / kg;
    const c = ch === "r" ? r : b;
    pts.push([c - g, c + g]);
  }
  // Monotone chain.
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  hulls.set(key, hull);
  return hull;
}

export default {
  id: "diamond",
  graticule: true,
  name: "Diamond",
  help: "R, G and B against each other: blue against green in the upper diamond, red against green in the lower one. A colour is legal RGB when its trace stays inside both dashed diamonds. The dotted outline shows everything a legal YCbCr signal (16–235 / 16–240) can reach: trace between the two outlines is valid YCbCr that turns into illegal RGB.",
  defaults: { colorize: true, gain: 1, r103: true, ycbcr: true },
  options: [
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { key: "r103", label: "EBU R103 limits (−5 % / 105 %)", type: "check" },
    { key: "ycbcr", label: "Outline of legal YCbCr", type: "check" },
  ],

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return { upper: new Density(), lower: new Density() };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    // One diamond is 2 units wide (difference -1..1) and 2 units tall (sum 0..2);
    // the two stack vertically, plus a margin for out-of-range values.
    const unit = Math.min((w - 20 * dpr) / 2.4, (h - 20 * dpr) / 4.4);
    const cx = w / 2, cy = h / 2;
    const toScreen = (diff, sum, upper) => [cx + diff * unit, upper ? cy - sum * unit : cy + sum * unit];

    const outline = (lo, hi, style, dash) => {
      for (const upper of [true, false]) {
        ctx.save();
        ctx.strokeStyle = style;
        ctx.lineWidth = 1.25 * dpr;
        if (dash) ctx.setLineDash(dash.map((v) => v * dpr));
        ctx.beginPath();
        // Corners of the legal square of (a, b) in lo..hi, mapped to (a - b, a + b).
        const corners = [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].map(([a, b]) => toScreen(a - b, a + b, upper));
        corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
    };

    // Grid: 25 % steps inside the legal diamond.
    ctx.save();
    ctx.strokeStyle = COLORS.grid;
    for (const upper of [true, false]) {
      for (let v = 0.25; v < 1; v += 0.25) {
        ctx.beginPath();
        let [x, y] = toScreen(v, v, upper); ctx.moveTo(x, y);
        [x, y] = toScreen(v - 1, v + 1, upper); ctx.lineTo(x, y);
        [x, y] = toScreen(-v, v, upper); ctx.moveTo(x, y);
        [x, y] = toScreen(1 - v, v + 1, upper); ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
    ctx.restore();

    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const smp = getSamples(frame, matrix);
    if (smp && smp.n) {
      const color = s.colorize ? (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); } : null;
      // Density grids span diff -1.2..1.2 and sum -0.2..2.2 (in units).
      const gw = (2.4 * unit) / dpr, gh = (2.4 * unit) / dpr;
      for (const upper of [true, false]) {
        const map = upper
          ? (i, o) => { o.x = (smp.b[i] - smp.g[i] + 1.2) / 2.4; o.y = (smp.b[i] + smp.g[i] + 0.2) / 2.4; return true; }
          : (i, o) => { o.x = (smp.r[i] - smp.g[i] + 1.2) / 2.4; o.y = (smp.r[i] + smp.g[i] + 0.2) / 2.4; return true; };
        const img = (upper ? state.upper : state.lower).render(gw, gh, smp.n, map, color, s.gain);
        ctx.save();
        if (!upper) {
          // Lower diamond grows downwards: flip vertically.
          ctx.translate(0, cy * 2);
          ctx.scale(1, -1);
        }
        drawDensity(ctx, img, cx - 1.2 * unit, cy - 2.2 * unit, 2.4 * unit, 2.4 * unit, dpr);
        ctx.restore();
      }
    }

    outline(0, 1, "rgba(255,255,255,0.75)", [5, 3]);
    if (s.ycbcr) {
      // Everything legal YCbCr reaches, projected into each diamond.
      for (const upper of [true, false]) {
        const hull = ycbcrHull(matrix, upper ? "b" : "r");
        ctx.save();
        // Each outline stays in its own half (the range is far larger than RGB).
        ctx.beginPath();
        ctx.rect(0, upper ? 0 : cy, w, upper ? cy : h - cy);
        ctx.clip();
        ctx.strokeStyle = COLORS.gridLimit;
        ctx.lineWidth = dpr;
        ctx.setLineDash([1.5 * dpr, 3 * dpr]);
        ctx.beginPath();
        hull.forEach(([d, sm], i) => {
          const [x, y] = toScreen(d, sm, upper);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        });
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
    }
    if (s.r103) outline(-0.05, 1.05, COLORS.limit, [2, 3]);

    ctx.save();
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillText("G", cx - unit - 6 * dpr, cy - unit);
    ctx.fillText("G", cx - unit - 6 * dpr, cy + unit);
    ctx.textAlign = "left";
    ctx.fillText("B", cx + unit + 6 * dpr, cy - unit);
    ctx.fillText("R", cx + unit + 6 * dpr, cy + unit);
    ctx.restore();

    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
