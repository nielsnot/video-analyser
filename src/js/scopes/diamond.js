// Diamond display: R, G and B against each other, to check that colours stay
// inside the legal RGB gamut. Upper diamond: B against G; lower: R against G.
// A pixel is legal when it stays inside both dashed diamonds.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { SAMPLE_MASK, getSamples, Density, drawDensity } from "../samples.js";

export default {
  id: "diamond",
  graticule: true,
  name: "Diamond",
  help: "R, G and B against each other: blue against green in the upper diamond, red against green in the lower one. A colour is legal RGB when its trace stays inside both dashed diamonds.",
  defaults: { colorize: true, gain: 1, r103: true },
  options: [
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { key: "r103", label: "EBU R103 limits (−5 % / 105 %)", type: "check" },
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
