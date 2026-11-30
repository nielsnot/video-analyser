// Quad balance: the picture split into a grid; each cell shows its average
// colour, luma and colour cast compared with the whole picture. Useful for
// uneven lighting, vignetting and colour shifts across the frame.

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, yccToRgb8 } from "./common.js";
import { fullSaturation } from "./vectorscope.js";

export default {
  id: "quadbalance",
  name: "Quad balance",
  help: "The picture split into a grid. Each cell shows its average colour, how much brighter or darker it is than the whole picture, and the colour cast compared with the whole picture (arrow). Good for uneven lighting and vignetting.",
  defaults: { grid: 2, lumaTolerance: 5, castTolerance: 3 },
  options: [
    { key: "grid", label: "Grid", type: "select", choices: [[2, "2 × 2"], [3, "3 × 3"], [4, "4 × 4"]] },
    { key: "lumaTolerance", label: "Luma difference warning (%)", type: "range", min: 1, max: 20, step: 1 },
    { key: "castTolerance", label: "Cast difference warning (% saturation)", type: "range", min: 1, max: 15, step: 0.5 },
  ],

  needs() {
    return MASK.PREVIEW_Y | MASK.PREVIEW_C;
  },

  create() {
    return {};
  },

  draw(canvas, frame, s, _state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const Y = frame && frame.previewY && frame.previewY.values;
    const C = frame && frame.previewC && frame.previewC.values;
    if (!Y || !C) {
      drawMessage(ctx, w, h, dpr, idleText(frame));
      return;
    }
    const n = Number(s.grid) || 2;
    const pw = frame.previewY.width, ph = frame.previewY.height;
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const full = fullSaturation(matrix);

    // Sums per cell and for the whole picture.
    const cells = Array.from({ length: n * n }, () => [0, 0, 0, 0]);
    const all = [0, 0, 0, 0];
    for (let yy = 0; yy < ph; yy++) {
      const row = Math.min(n - 1, Math.floor((yy * n) / ph));
      for (let xx = 0; xx < pw; xx++) {
        const i = yy * pw + xx;
        const c = cells[row * n + Math.min(n - 1, Math.floor((xx * n) / pw))];
        const y = Y[i], cb = C[i * 2], cr = C[i * 2 + 1];
        c[0] += y; c[1] += cb; c[2] += cr; c[3] += 1;
        all[0] += y; all[1] += cb; all[2] += cr; all[3] += 1;
      }
    }
    const avg = (a) => ({ y: a[0] / a[3], cb: a[1] / a[3], cr: a[2] / a[3] });
    const whole = avg(all);
    const lumaPct = (y) => ((y - 64) / 876) * 100;

    // Layout with the picture's aspect ratio.
    const aspect = frame.width / frame.height || pw / ph;
    const scale = Math.min((w - 8 * dpr) / aspect, h - 8 * dpr);
    const rw = scale * aspect, rh = scale;
    const x0 = (w - rw) / 2, y0 = (h - rh) / 2;
    const cw = rw / n, ch = rh / n;

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const a = avg(cells[r * n + c]);
        const [R, G, B] = yccToRgb8(a.y, a.cb, a.cr, matrix);
        const x = x0 + c * cw, y = y0 + r * ch;
        ctx.fillStyle = `rgb(${R},${G},${B})`;
        ctx.fillRect(x + 1 * dpr, y + 1 * dpr, cw - 2 * dpr, ch - 2 * dpr);

        const dl = lumaPct(a.y) - lumaPct(whole.y);
        const dx = ((a.cb - whole.cb) / full) * 100, dy = ((a.cr - whole.cr) / full) * 100;
        const cast = Math.hypot(dx, dy);
        const warnL = Math.abs(dl) > s.lumaTolerance, warnC = cast > s.castTolerance;

        // Label plate.
        const lines = [
          [`Luma ${lumaPct(a.y).toFixed(1)}%`, `${dl >= 0 ? "+" : "−"}${Math.abs(dl).toFixed(1)}`, warnL],
          ["Cast vs. picture", `${cast.toFixed(1)}%`, warnC],
        ];
        ctx.font = font(dpr, 11);
        const pad = 6 * dpr, lh = 15 * dpr;
        const bw = Math.min(cw - 10 * dpr, 170 * dpr), bh = pad * 2 + lines.length * lh;
        const bx = x + 5 * dpr, by = y + 5 * dpr;
        ctx.fillStyle = "rgba(15,15,15,0.82)";
        ctx.fillRect(bx, by, bw, bh);
        ctx.textBaseline = "middle";
        lines.forEach(([label, value, warn], i) => {
          const ly = by + pad + i * lh + lh / 2;
          ctx.fillStyle = COLORS.label;
          ctx.textAlign = "left";
          ctx.fillText(label, bx + pad, ly);
          ctx.fillStyle = warn ? COLORS.warn : "#e0e0e0";
          ctx.textAlign = "right";
          ctx.fillText(value, bx + bw - pad, ly);
        });

        // Cast arrow from the cell centre (10 % saturation = a quarter of the cell).
        const k = Math.min(cw, ch) / 4 / 10;
        const cx = x + cw / 2, cy = y + ch / 2 + bh / 3;
        ctx.strokeStyle = "rgba(0,0,0,0.7)";
        ctx.lineWidth = 4 * dpr;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + dx * k, cy - dy * k); ctx.stroke();
        ctx.strokeStyle = warnC ? COLORS.warn : "#ffffff";
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + dx * k, cy - dy * k); ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath(); ctx.arc(cx, cy, 2.5 * dpr, 0, Math.PI * 2); ctx.fill();
      }
    }
  },
};
