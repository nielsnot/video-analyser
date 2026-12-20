// Sat/Lum: saturation of each pixel against its luma. Shows whether bright
// or dark parts of the picture carry too much (or too little) colour.

import { COLORS, fitCanvas, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { SAMPLE_MASK, getSamples, Density, drawDensity } from "../samples.js";
import { fullSaturation } from "./vectorscope.js";
import { plotRect, grid, axisTitle, pct, px, py } from "./plot.js";

const LUMA = [-7, 109];
const SAT = [0, 150];

export default {
  id: "satlum",
  graticule: true,
  name: "Sat/Lum",
  help: "Saturation against luma for every sampled pixel. Shows whether very bright or very dark parts carry too much colour, which broadcast limits and some encoders don't like.",
  defaults: { colorize: true, gain: 1, limit: 100 },
  options: [
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { key: "limit", label: "Saturation limit line (%)", type: "range", min: 50, max: 150, step: 5 },
  ],

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return { density: new Density() };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const r = plotRect(w, h, dpr);
    // Out-of-range luma zones.
    ctx.fillStyle = COLORS.zone;
    ctx.fillRect(r.x, r.y, px(r, 0, ...LUMA) - r.x, r.h);
    ctx.fillRect(px(r, 100, ...LUMA), r.y, r.x + r.w - px(r, 100, ...LUMA), r.h);
    grid(ctx, r, "x", [0, 25, 50, 75, 100], ...LUMA, pct, dpr, [0, 100]);
    grid(ctx, r, "y", [0, 25, 50, 75, 100, 125, 150], ...SAT, pct, dpr, [100]);

    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const smp = getSamples(frame, matrix);
    if (smp && smp.n) {
      const full = fullSaturation(matrix);
      const map = (i, o) => {
        o.x = (((smp.y[i] - 64) / 876) * 100 - LUMA[0]) / (LUMA[1] - LUMA[0]);
        o.y = (Math.hypot(smp.cb[i] - 512, smp.cr[i] - 512) / full) * 100 / SAT[1];
        return true;
      };
      const color = s.colorize ? (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); } : null;
      const img = state.density.render(r.w / dpr, r.h / dpr, smp.n, map, color, s.gain);
      drawDensity(ctx, img, r.x, r.y, r.w, r.h, dpr);
    }

    const y = Math.round(py(r, s.limit, ...SAT)) + 0.5;
    ctx.save();
    ctx.strokeStyle = COLORS.limit;
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
    ctx.restore();
    axisTitle(ctx, r, "x", "Luma", dpr);
    axisTitle(ctx, r, "y", "Saturation (% of 100 % bars)", dpr);
    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
