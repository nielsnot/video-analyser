// Colour balance: the average colour cast of the shadows, mid-tones and
// highlights, on a magnified vectorscope target with a tolerance circle.
// Recent positions are kept as fading trails.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { SAMPLE_MASK, getSamples, hueAngle } from "../samples.js";
import { fullSaturation, targets } from "./vectorscope.js";

const ZONES = [
  { id: "s", name: "Shadows", lo: -Infinity, hi: 33 },
  { id: "m", name: "Mid-tones", lo: 33, hi: 66 },
  { id: "h", name: "Highlights", lo: 66, hi: Infinity },
];
const ZONE_SHADE = { s: 110, m: 180, h: 255 };

export default {
  id: "colorbalance",
  graticule: true,
  name: "Colour balance",
  help: "The average colour cast of the shadows (S), mid-tones (M) and highlights (H) on a magnified vectorscope. Neutral is the centre; the dashed circle is the tolerance. Trails show where the casts have been.",
  defaults: { range: 10, tolerance: 2, trail: 30 },
  options: [
    { key: "range", label: "Scale: edge of the circle (% saturation)", type: "range", min: 2, max: 40, step: 1 },
    { key: "tolerance", label: "Tolerance circle (% saturation)", type: "range", min: 0.5, max: 10, step: 0.5 },
    { key: "trail", label: "Trail length (frames)", type: "range", min: 0, max: 120, step: 5 },
  ],

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return { trails: { s: [], m: [], h: [] }, lastSeq: -1 };
  },

  draw(canvas, frame, s, state, isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const full = fullSaturation(matrix);
    const smp = getSamples(frame, matrix);

    // Average Cb / Cr offset per zone, in % of the 100 % bars.
    const result = {};
    if (smp && smp.n) {
      const acc = { s: [0, 0, 0, 0], m: [0, 0, 0, 0], h: [0, 0, 0, 0] };
      for (let i = 0; i < smp.n; i++) {
        const l = ((smp.y[i] - 64) / 876) * 100;
        const z = l < 33 ? acc.s : l < 66 ? acc.m : acc.h;
        z[0] += smp.cb[i] - 512;
        z[1] += smp.cr[i] - 512;
        z[2] += l;
        z[3] += 1;
      }
      for (const zone of ZONES) {
        const a = acc[zone.id];
        if (a[3] > 0) result[zone.id] = { x: (a[0] / a[3] / full) * 100, y: (a[1] / a[3] / full) * 100, luma: a[2] / a[3], share: (a[3] / smp.n) * 100 };
      }
      if (isNew && frame.seq !== state.lastSeq) {
        state.lastSeq = frame.seq;
        for (const zone of ZONES) {
          const t = state.trails[zone.id];
          if (result[zone.id]) t.push(result[zone.id]);
          while (t.length > s.trail) t.shift();
        }
      }
    }

    // Target.
    const plotW = w - 190 * dpr;
    const cx = Math.max(plotW, w * 0.5) / 2, cy = h / 2;
    const R = Math.min(cx, cy) - 16 * dpr;
    const k = R / s.range; // pixels per % saturation
    ctx.save();
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
    ctx.stroke();
    ctx.strokeStyle = COLORS.grid;
    for (const f of [0.25, 0.5, 0.75]) { ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, Math.PI * 2); ctx.stroke(); }
    // Tolerance.
    ctx.strokeStyle = "rgba(255,255,255,0.7)";
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(R, s.tolerance * k), 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // Direction labels: where the colours of the bars lie.
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const dirs = targets(matrix, 1).map((t) => [t.name, hueAngle(512 + t.cb, 512 + t.cr)]);
    for (const [name, a] of dirs) {
      const t = (a * Math.PI) / 180;
      ctx.fillText(name, cx + Math.cos(t) * (R + 9 * dpr), cy - Math.sin(t) * (R + 9 * dpr));
    }
    ctx.fillText(`±${s.range}%`, cx + R * 0.72, cy + R * 0.72);

    // Trails and dots.
    const clampPt = (p) => {
      const d = Math.hypot(p.x, p.y) * k;
      const f = d > R ? R / d : 1;
      return [cx + p.x * k * f, cy - p.y * k * f, d > R];
    };
    for (const zone of ZONES) {
      const shade = ZONE_SHADE[zone.id];
      const trail = state.trails[zone.id];
      trail.forEach((p, i) => {
        const [x, y] = clampPt(p);
        ctx.fillStyle = `rgba(${shade},${shade},${shade},${((i + 1) / trail.length) * 0.35})`;
        ctx.beginPath(); ctx.arc(x, y, 2 * dpr, 0, Math.PI * 2); ctx.fill();
      });
      const p = result[zone.id];
      if (!p) continue;
      const [x, y, clipped] = clampPt(p);
      const outside = Math.hypot(p.x, p.y) > s.tolerance;
      ctx.fillStyle = outside ? COLORS.warn : `rgb(${shade},${shade},${shade})`;
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath(); ctx.arc(x, y, 6 * dpr, 0, Math.PI * 2); ctx.stroke(); ctx.fill();
      ctx.fillStyle = "#000";
      ctx.font = font(dpr, 9);
      ctx.fillText(zone.id.toUpperCase(), x, y + 0.5 * dpr);
      if (clipped) {
        ctx.strokeStyle = COLORS.warn;
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath(); ctx.arc(x, y, 9 * dpr, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.restore();

    // Readout.
    ctx.save();
    const x0 = Math.max(plotW, w * 0.5) + 6 * dpr;
    let y = 18 * dpr;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const zone of ZONES) {
      const p = result[zone.id];
      ctx.font = font(dpr, 11);
      ctx.fillStyle = "#e0e0e0";
      ctx.fillText(zone.name, x0, y);
      ctx.font = font(dpr, 10);
      y += 15 * dpr;
      if (p) {
        const mag = Math.hypot(p.x, p.y);
        const outside = mag > s.tolerance;
        ctx.fillStyle = outside ? COLORS.warn : COLORS.label;
        const hue = hueAngle(512 + p.x, 512 + p.y);
        ctx.fillText(mag < 0.05 ? "Neutral" : `Cast ${mag.toFixed(1)}% at ${Math.round(hue)}°`, x0, y);
        y += 14 * dpr;
        ctx.fillStyle = COLORS.label;
        ctx.fillText(`Luma ${p.luma.toFixed(0)}%, ${p.share.toFixed(0)}% of pixels`, x0, y);
      } else {
        ctx.fillStyle = COLORS.label;
        ctx.fillText("No pixels in this range", x0, y);
      }
      y += 22 * dpr;
    }
    ctx.restore();

    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
