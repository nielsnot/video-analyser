// Colour inspector: a magnified vectorscope around one target (skin or one of
// the six bar colours), plus a table with the share, hue error and saturation
// of the picture near each target.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, rgbToYcc } from "./common.js";
import { SAMPLE_MASK, getSamples, hueAngle, Density, drawDensity } from "../samples.js";
import { fullSaturation } from "./vectorscope.js";

const BAR_RGB = { R: [1, 0, 0], Mg: [1, 0, 1], B: [0, 0, 1], Cy: [0, 1, 1], G: [0, 1, 0], Yl: [1, 1, 0] };
const NAMES = { skin: "Skin", R: "Red", Mg: "Magenta", B: "Blue", Cy: "Cyan", G: "Green", Yl: "Yellow" };

/** Target hue angles for the current matrix (skin is fixed at 123°). */
function targetAngles(matrix) {
  const out = { skin: 123 };
  for (const [k, [r, g, b]] of Object.entries(BAR_RGB)) {
    const c = rgbToYcc(r * 0.75, g * 0.75, b * 0.75, matrix);
    out[k] = hueAngle(c.cb, c.cr);
  }
  return out;
}

const HUE_BINS = 3600; // 0.1° each

/**
 * Per 0.1° of hue: pixel count, sum of hue and sum of saturation (% of the
 * 100 % bars). Greys (below 5 % saturation) have no hue and are left out.
 */
function hueHistogram(smp, full, reuse) {
  const h = reuse || { n: new Float64Array(HUE_BINS), hue: new Float64Array(HUE_BINS), sat: new Float64Array(HUE_BINS) };
  h.n.fill(0);
  h.hue.fill(0);
  h.sat.fill(0);
  const minSq = (0.05 * full) ** 2;
  for (let i = 0; i < smp.n; i++) {
    const dcb = smp.cb[i] - 512, dcr = smp.cr[i] - 512;
    const sq = dcb * dcb + dcr * dcr;
    if (sq < minSq) continue;
    let a = (Math.atan2(dcr, dcb) * 180) / Math.PI;
    if (a < 0) a += 360;
    const bin = Math.min(HUE_BINS - 1, (a * (HUE_BINS / 360)) | 0);
    h.n[bin]++;
    h.hue[bin] += a;
    h.sat[bin] += (Math.sqrt(sq) / full) * 100;
  }
  return h;
}

/** Count, summed hue error and summed saturation of the pixels within ±window of a target. */
function windowStats(h, target, window) {
  const st = { n: 0, dh: 0, sat: 0 };
  const per = HUE_BINS / 360;
  const first = Math.floor((target - window) * per), last = Math.floor((target + window) * per);
  for (let b = first; b <= last; b++) {
    const bin = ((b % HUE_BINS) + HUE_BINS) % HUE_BINS;
    const c = h.n[bin];
    if (!c) continue;
    // The bin's hues relative to the target, unwrapped across 0°/360°.
    const shift = b < 0 ? -360 : b >= HUE_BINS ? 360 : 0;
    const dh = h.hue[bin] + c * (shift - target);
    const mean = dh / c;
    if (Math.abs(mean) > window) continue; // edge bin mostly outside the window
    st.n += c;
    st.dh += dh;
    st.sat += h.sat[bin];
  }
  return st;
}

export default {
  id: "colorinspector",
  graticule: true,
  name: "Colour inspector",
  help: "A magnified vectorscope around skin or one of the six bar colours, plus a table with how much of the picture is near each colour, its average hue error and its saturation.",
  defaults: { target: "skin", window: 15, zoom: 3, gain: 1 },
  options: [
    { key: "target", label: "Magnify", type: "select", choices: Object.entries(NAMES) },
    { key: "window", label: "Counts as this colour within (± degrees)", type: "range", min: 5, max: 30, step: 1 },
    { key: "zoom", label: "Magnification", type: "select", choices: [[2, "2×"], [3, "3×"], [5, "5×"], [8, "8×"]] },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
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
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const full = fullSaturation(matrix);
    const angles = targetAngles(matrix);
    const smp = getSamples(frame, matrix);

    // Statistics per target, from a hue histogram (once per frame) instead of
    // comparing every pixel with every target.
    if (smp && (state.histFor !== smp || state.histMatrix !== matrix)) {
      state.hist = hueHistogram(smp, full, state.hist);
      state.histFor = smp;
      state.histMatrix = matrix;
    }
    const stats = {};
    for (const k of Object.keys(NAMES)) stats[k] = smp ? windowStats(state.hist, angles[k], s.window) : { n: 0, dh: 0, sat: 0 };

    // Magnified view around the target direction, centred at 50 % saturation.
    const tableW = 230 * dpr;
    const vw = Math.max(w - tableW, w * 0.45);
    const cx = vw / 2, cy = h / 2;
    const R = Math.min(cx, cy) - 12 * dpr;
    const zoom = Number(s.zoom) || 3;
    const a = (angles[s.target] * Math.PI) / 180;
    const centreSat = s.target === "skin" ? 35 : 75;
    const centre = { cb: Math.cos(a) * (centreSat / 100) * full, cr: Math.sin(a) * (centreSat / 100) * full };
    const k = (R / 512) * zoom; // pixels per code
    const toScreen = (dcb, dcr) => [cx + (dcb - centre.cb) * k, cy - (dcr - centre.cr) * k];

    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - R, cy - R, 2 * R, 2 * R);
    ctx.clip();
    ctx.strokeStyle = COLORS.grid;
    for (let sat = 25; sat <= 150; sat += 25) {
      const [ox, oy] = toScreen(0, 0);
      ctx.beginPath(); ctx.arc(ox, oy, (sat / 100) * full * k, 0, Math.PI * 2); ctx.stroke();
    }
    // Hue window lines and the target direction.
    const [ox, oy] = toScreen(0, 0);
    const far = 2 * full;
    for (const d of [-s.window, 0, s.window]) {
      const t = a + (d * Math.PI) / 180;
      ctx.strokeStyle = d === 0 ? "rgba(255,255,255,0.6)" : COLORS.gridMajor;
      ctx.setLineDash(d === 0 ? [5 * dpr, 3 * dpr] : []);
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(...toScreen(Math.cos(t) * far, Math.sin(t) * far));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (smp && smp.n) {
      const span = 1024 / zoom; // codes across the view
      const map = (i, o) => {
        o.x = (smp.cb[i] - 512 - centre.cb) / span + 0.5;
        o.y = (smp.cr[i] - 512 - centre.cr) / span + 0.5;
        return true;
      };
      const color = (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); };
      const img = state.density.render((2 * R) / dpr, (2 * R) / dpr, smp.n, map, color, s.gain);
      drawDensity(ctx, img, cx - R, cy - R, 2 * R, 2 * R, dpr);
    }
    // Bar targets (75 % and 100 %) when inspecting a bar colour.
    if (s.target !== "skin") {
      ctx.strokeStyle = "rgba(255,255,255,0.75)";
      for (const level of [0.75, 1]) {
        const [r, g, b] = BAR_RGB[s.target];
        const c = rgbToYcc(r * level, g * level, b * level, matrix);
        const [x, y] = toScreen(c.cb - 512, c.cr - 512);
        const box = 24 * k;
        ctx.setLineDash(level === 1 ? [3 * dpr, 2 * dpr] : []);
        ctx.strokeRect(x - box / 2, y - box / 2, box, box);
      }
      ctx.setLineDash([]);
    }
    ctx.restore();
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.strokeRect(cx - R + 0.5, cy - R + 0.5, 2 * R, 2 * R);
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(`${NAMES[s.target]}, ${zoom}×, ±${s.window}°`, cx - R + 6 * dpr, cy - R + 6 * dpr);

    // Table.
    const x0 = vw + 4 * dpr;
    const cols = [x0, x0 + 82 * dpr, x0 + 140 * dpr, x0 + 200 * dpr];
    let y = 16 * dpr;
    ctx.textBaseline = "middle";
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ["Colour", "Share", "Hue error", "Sat."].forEach((t, i) => {
      ctx.textAlign = i ? "right" : "left";
      ctx.fillText(t, i ? cols[i] + 26 * dpr : cols[0], y);
    });
    y += 18 * dpr;
    ctx.font = font(dpr, 11);
    for (const key of Object.keys(NAMES)) {
      const st = stats[key];
      const share = smp && smp.n ? (st.n / smp.n) * 100 : 0;
      const dh = st.n ? st.dh / st.n : 0;
      const sat = st.n ? st.sat / st.n : 0;
      const selected = key === s.target;
      if (selected) {
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.fillRect(x0 - 4 * dpr, y - 9 * dpr, cols[3] + 30 * dpr - x0, 18 * dpr);
      }
      ctx.fillStyle = selected ? "#ffffff" : "#d0d0d0";
      ctx.textAlign = "left";
      ctx.fillText(NAMES[key], cols[0], y);
      ctx.textAlign = "right";
      ctx.fillText(st.n ? `${share.toFixed(1)}%` : "–", cols[1] + 26 * dpr, y);
      ctx.fillStyle = st.n && Math.abs(dh) > 5 ? COLORS.warn : selected ? "#ffffff" : "#d0d0d0";
      ctx.fillText(st.n ? `${dh >= 0 ? "+" : "−"}${Math.abs(dh).toFixed(1)}°` : "–", cols[2] + 26 * dpr, y);
      ctx.fillStyle = selected ? "#ffffff" : "#d0d0d0";
      ctx.fillText(st.n ? `${sat.toFixed(0)}%` : "–", cols[3] + 26 * dpr, y);
      y += 18 * dpr;
    }
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.faint || COLORS.label;
    ctx.textAlign = "left";
    ctx.fillText("Hue error: + is towards the next colour", x0, y + 6 * dpr);
    ctx.fillText("counter-clockwise on the vectorscope.", x0, y + 20 * dpr);

    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
