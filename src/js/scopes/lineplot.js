// Line plot: R, G, B and/or luma along one picture line at full resolution.
// The line is chosen with the slider in this panel's settings and shown as a
// dotted line on the picture panels.

import { MASK, CH } from "../frame.js";
import { COLORS, fitCanvas, drawMessage, idleText, matrixIdFromName, MATRICES } from "./common.js";
import { plotRect, grid, axisTitle, pct, py } from "./plot.js";

const LEVEL = [-7, 109];
const SETS = {
  luma: [CH.Y],
  rgb: [CH.R, CH.G, CH.B],
  yrgb: [CH.Y, CH.R, CH.G, CH.B],
  ycbcr: [CH.Y, CH.CB, CH.CR],
};

export default {
  id: "lineplot",
  graticule: true,
  name: "Line plot",
  help: "R, G, B and/or luma along one line of the picture, at full resolution. The line is shown dotted on the picture panels; move it with the slider in the settings.",
  defaults: { channels: "yrgb", position: 50 },
  options: [
    { key: "channels", label: "Channels", type: "select", choices: [["yrgb", "Luma and RGB"], ["rgb", "RGB"], ["luma", "Luma"], ["ycbcr", "YCbCr"]] },
    { key: "position", label: "Line position (% from the top)", type: "range", min: 0, max: 100, step: 0.5 },
    { label: "The line is shown as a dotted line on the picture panels.", type: "heading" },
  ],

  needs() {
    return MASK.LINE;
  },

  create() {
    return {};
  },

  draw(canvas, frame, s, _state, _isNew, app) {
    // Keep the backend's probe line where this panel wants it.
    if (app.probeLine !== s.position) {
      app.probeLine = s.position;
      app.invoke("set_probe_line", { position: s.position / 100 }).catch(() => {});
    }
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const r = plotRect(w, h, dpr);
    ctx.fillStyle = COLORS.zone;
    ctx.fillRect(r.x, r.y, r.w, py(r, 100, ...LEVEL) - r.y);
    ctx.fillRect(r.x, py(r, 0, ...LEVEL), r.w, r.y + r.h - py(r, 0, ...LEVEL));
    grid(ctx, r, "y", [0, 25, 50, 75, 100], ...LEVEL, pct, dpr, [0, 100]);
    // Horizontal position ticks at 0, 25, 50, 75 and 100 % of the width.
    grid(ctx, r, "x", [0, 25, 50, 75, 100], 0, 100, (v) => `${v}%`, dpr);

    const line = frame && frame.line;
    if (line) {
      const n = line.width;
      const [kr, kb] = MATRICES[matrixIdFromName(app.status && app.status.matrix)] || MATRICES[709];
      const kg = 1 - kr - kb;
      const value = (c, x) => {
        const y = line.y[x], cb = line.cb[x], cr = line.cr[x];
        if (c === CH.Y) return ((y - 64) / 876) * 100;
        if (c === CH.CB) return ((cb - 64) / 876) * 100;
        if (c === CH.CR) return ((cr - 64) / 876) * 100;
        const yn = (y - 64) / 876, pb = (cb - 512) / 896, pr = (cr - 512) / 896;
        const R = yn + 2 * (1 - kr) * pr, B = yn + 2 * (1 - kb) * pb;
        if (c === CH.R) return R * 100;
        if (c === CH.B) return B * 100;
        return ((yn - kr * R - kb * B) / kg) * 100;
      };
      // One point per device pixel: min and max of the source pixels it covers.
      const cols = Math.max(1, Math.round(r.w));
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineWidth = 1.25 * dpr;
      for (const c of SETS[s.channels] || SETS.yrgb) {
        const [cr, cg, cb] = COLORS.channel[c];
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},0.9)`;
        ctx.beginPath();
        for (let col = 0; col < cols; col++) {
          const x0 = Math.floor((col * n) / cols), x1 = Math.max(x0 + 1, Math.floor(((col + 1) * n) / cols));
          let lo = Infinity, hi = -Infinity;
          for (let x = x0; x < x1 && x < n; x++) {
            const v = value(c, x);
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
          const X = r.x + col + 0.5;
          const clampV = (v) => Math.max(LEVEL[0], Math.min(LEVEL[1], v));
          if (col === 0) ctx.moveTo(X, py(r, clampV(lo), ...LEVEL));
          ctx.lineTo(X, py(r, clampV(lo), ...LEVEL));
          if (hi !== lo) ctx.lineTo(X, py(r, clampV(hi), ...LEVEL));
        }
        ctx.stroke();
      }
      ctx.restore();
      axisTitle(ctx, r, "x", `Line ${line.row + 1} of ${frame.height}`, dpr);
    }
    if (!line) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
