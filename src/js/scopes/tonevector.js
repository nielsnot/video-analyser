// Vectorscope by tone: three vectorscopes side by side, for the shadows,
// mid-tones and highlights. A colour cast that only lives in one tonal range
// (blue shadows, warm highlights) shows up as a trace that leaves the centre
// in that circle only, which a single vectorscope mixes away.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, MATRICES } from "./common.js";
import { SAMPLE_MASK, getSamples, Density, drawDensity } from "../samples.js";
import { targets, fullSaturation, hueAt } from "./vectorscope.js";

const TONES = [
  { id: "lows", name: "Lows" },
  { id: "mids", name: "Mids" },
  { id: "highs", name: "Highs" },
];
const SKIN_ANGLE = 123;

/** Luma (%) of a 10-bit code. */
const pct = (code) => ((code - 64) / 876) * 100;

export default {
  id: "tonevector",
  graticule: true,
  name: "Vectorscope by tone",
  hint: "Lows, mids and highs each in their own vectorscope · double-click: fill the window",
  help: "Three vectorscopes: pixels darker than the first split (Lows), between the splits (Mids) and brighter than the second split (Highs). A cast that only lives in one tonal range shows as a trace that leaves the centre in that circle only. The share of the picture in each range is shown under its name.",
  quick: [
    { key: "gain", label: "Intensity" },
    "grat",
    { key: "zoom", label: "Zoom", short: { 1: "1×", 2: "2×", 4: "4×" } },
    { key: "colorize", label: "Trace", type: "toggle", title: "Colourise the trace" },
  ],
  defaults: {
    standard: "auto",
    zoom: 2,
    gain: 1.2,
    colorize: false,
    lowSplit: 33,
    highSplit: 66,
    skinLine: true,
    targets: "75",
  },
  options: [
    { key: "lowSplit", label: "Lows up to (% luma)", type: "range", min: 10, max: 50, step: 1 },
    { key: "highSplit", label: "Highs from (% luma)", type: "range", min: 50, max: 90, step: 1 },
    { key: "standard", label: "Targets for", type: "select", choices: [["auto", "Auto (signal matrix)"], ["601", "Rec. 601"], ["709", "Rec. 709"], ["2020", "Rec. 2020"]] },
    { key: "zoom", label: "Zoom", type: "select", choices: [[1, "1×"], [2, "2×"], [4, "4×"]] },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 4, step: 0.1 },
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "targets", label: "Bar targets", type: "select", choices: [["75", "75 %"], ["100", "100 %"], ["none", "None"]] },
    { key: "skinLine", label: "Skin tone line", type: "check" },
  ],

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return { density: TONES.map(() => new Density()) };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const smp = getSamples(frame, s.standard === "auto" ? matrixIdFromName(app.status && app.status.matrix) : s.standard);
    const matrix = s.standard === "auto" ? matrixIdFromName(app.status && app.status.matrix) : s.standard;
    const [kr, kb] = MATRICES[matrix] || MATRICES[709];
    const full = fullSaturation(matrix);
    const zoom = Number(s.zoom) || 1;

    // Side by side when the panel is wide, stacked when it is tall.
    const across = w >= h;
    const cell = across ? Math.min(w / 3, h) : Math.min(w, h / 3);
    const R = cell * 0.42; // radius of the colour ring
    if (R < 16 * dpr) return;
    const k = (R * 0.92 * zoom) / full; // pixels per code (the 100 % ring sits just inside the coloured ring at 1×)
    const lo = Math.min(s.lowSplit, s.highSplit), hi = Math.max(s.lowSplit, s.highSplit);
    const counts = [0, 0, 0];
    const tone = smp
      ? (i) => {
        const p = pct(smp.y[i]);
        return p < lo ? 0 : p >= hi ? 2 : 1;
      }
      : null;
    if (smp) for (let i = 0; i < smp.n; i++) counts[tone(i)]++;

    TONES.forEach((t, ti) => {
      const cx = across ? (ti + 0.5) * (w / 3) : w / 2;
      const cy = across ? h / 2 + 6 * dpr : (ti + 0.5) * (h / 3) + 6 * dpr;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.clip();

      if (smp && smp.n) {
        // The image spans all 1024 codes; k (pixels per code) holds the zoom.
        const span = 1024;
        const map = (i, o) => {
          if (tone(i) !== ti) return false;
          o.x = (smp.cb[i] - 512) / span + 0.5;
          o.y = (smp.cr[i] - 512) / span + 0.5;
          return true;
        };
        const color = s.colorize ? (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); } : null;
        const size = Math.min((1024 * k) / dpr, 700);
        const img = state.density[ti].render(size, size, smp.n, map, color, s.gain);
        drawDensity(ctx, img, cx - 512 * k, cy - 512 * k, 1024 * k, 1024 * k, dpr);
      }

      // Graticule: cross, 75 % and 100 % rings.
      ctx.strokeStyle = COLORS.gridMajor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
      ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
      ctx.stroke();
      ctx.strokeStyle = COLORS.grid;
      for (const f of [0.75, 1]) {
        ctx.beginPath();
        ctx.arc(cx, cy, full * f * k, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (s.skinLine) {
        const a = (SKIN_ANGLE * Math.PI) / 180;
        ctx.strokeStyle = COLORS.gridMajor;
        ctx.setLineDash([3 * dpr, 3 * dpr]);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (s.targets !== "none") {
        const level = s.targets === "100" ? 1 : 0.75;
        const box = 3.5 * dpr;
        for (const tg of targets(matrix, level)) {
          const x = cx + tg.cb * k, y = cy - tg.cr * k;
          if (Math.hypot(x - cx, y - cy) > R) continue;
          const a = Math.atan2(tg.cr, tg.cb);
          const [r, g, b] = hueAt(a, "cbcr", kr, kb);
          ctx.strokeStyle = `rgb(${Math.round(r * 220)},${Math.round(g * 220)},${Math.round(b * 220)})`;
          ctx.strokeRect(x - box, y - box, box * 2, box * 2);
        }
      }
      ctx.restore();

      // Ring in the hue of each direction, brighter for brighter tones.
      const bright = [0.45, 0.7, 1][ti];
      const steps = 120;
      ctx.save();
      ctx.lineWidth = 3 * dpr;
      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * Math.PI * 2, a1 = ((i + 1.2) / steps) * Math.PI * 2;
        const [r, g, b] = hueAt((a0 + a1) / 2, "cbcr", kr, kb);
        ctx.strokeStyle = `rgb(${Math.round(r * 230 * bright)},${Math.round(g * 230 * bright)},${Math.round(b * 230 * bright)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, R, -a1, -a0);
        ctx.stroke();
      }
      ctx.restore();

      // Name and share of the picture.
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 11);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const lx = cx - R, ly = cy - R - 2 * dpr;
      ctx.fillText(t.name, lx, Math.max(2 * dpr, ly - 12 * dpr));
      if (smp && smp.n) {
        ctx.textAlign = "right";
        ctx.fillText(`${Math.round((counts[ti] / smp.n) * 100)}%`, cx + R, Math.max(2 * dpr, ly - 12 * dpr));
      }
    });

    if (!smp || !smp.n) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
