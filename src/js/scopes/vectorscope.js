// Vectorscope: Cb (horizontal) against Cr (vertical), with bar targets,
// skin tone line, degree ring and a saturation alert ring.

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, rgbToYcc, yccToRgb8, matrixIdFromName, Offscreen } from "./common.js";

const BARS = [
  ["R", 1, 0, 0],
  ["Mg", 1, 0, 1],
  ["B", 0, 0, 1],
  ["Cy", 0, 1, 1],
  ["G", 0, 1, 0],
  ["Yl", 1, 1, 0],
];
const SKIN_ANGLE = 123; // degrees from +Cb, counter-clockwise

/** Bar target positions in code offsets from the centre (512, 512). */
function targets(matrix, level) {
  return BARS.map(([name, r, g, b]) => {
    const c = rgbToYcc(r * level, g * level, b * level, matrix);
    return { name, cb: c.cb - 512, cr: c.cr - 512 };
  });
}

/** Chroma magnitude (in codes) of the 100 % bars; used as the 100 % saturation reference. */
export function fullSaturation(matrix) {
  return Math.max(...targets(matrix, 1).map((t) => Math.hypot(t.cb, t.cr)));
}

export default {
  id: "vectorscope",
  name: "Vectorscope",
  defaults: {
    standard: "auto",
    targets: "both",
    skinLine: true,
    degreeRing: true,
    colorize: true,
    zoom: 1,
    gain: 1,
    alertRing: false,
    alertLevel: 100,
    markers: [],
  },
  options: [
    { key: "standard", label: "Targets for", type: "select", choices: [["auto", "Auto (signal matrix)"], ["601", "Rec. 601"], ["709", "Rec. 709"], ["2020", "Rec. 2020"]] },
    { key: "targets", label: "Bar targets", type: "select", choices: [["both", "75 % and 100 %"], ["75", "75 %"], ["100", "100 %"], ["none", "None"]] },
    { key: "zoom", label: "Zoom", type: "select", choices: [[1, "1×"], [2, "2×"], [4, "4×"]] },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 4, step: 0.1 },
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "skinLine", label: "Skin tone line", type: "check" },
    { key: "degreeRing", label: "Degree ring", type: "check" },
    { key: "alertRing", label: "Saturation alert ring", type: "check" },
    { key: "alertLevel", label: "Alert ring level (% of 100 % bars)", type: "range", min: 50, max: 130, step: 5, when: (s) => s.alertRing },
    { label: "Double-click the scope to add a marker; right-click a marker to remove it.", type: "heading" },
    { label: "Clear markers", type: "action", when: (s) => s.markers && s.markers.length > 0, run: (p, app) => {
      p.settings.markers = [];
      app.layout.settingsChanged(p);
    } },
  ],

  pointer(kind, e, panel, app) {
    const g = panel.state.geom;
    if (!g) return false;
    const s = panel.settings;
    const cb = 512 + (e.x - g.cx) / g.k;
    const cr = 512 - (e.y - g.cy) / g.k;
    if (kind === "dblclick") {
      s.markers = [...(s.markers || []), { cb: Math.round(cb), cr: Math.round(cr) }];
      app.layout.settingsChanged(panel);
      return true;
    }
    if (kind === "contextmenu") {
      const tol = (8 * g.dpr) / g.k;
      const i = (s.markers || []).findIndex((m) => Math.hypot(m.cb - cb, m.cr - cr) <= tol);
      if (i < 0) return false;
      s.markers = s.markers.filter((_, j) => j !== i);
      app.layout.settingsChanged(panel);
      return true;
    }
    return false;
  },

  needs() {
    return MASK.VECTOR;
  },

  create() {
    return { off: null, colorKey: null };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const matrix = s.standard === "auto" ? matrixIdFromName(app.status && app.status.matrix) : s.standard;
    const zoom = Number(s.zoom) || 1;
    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) / 2 - 14 * dpr; // radius for +-512 codes at zoom 1
    if (R < 20) return;
    const k = (R * zoom) / 512; // pixels per code
    const full = fullSaturation(matrix);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();

    // Trace.
    const vec = frame && frame.vector;
    let beyond = null;
    if (vec) {
      const img = traceImage(state, vec, s, matrix);
      // Draw a few slightly offset copies with "lighten" so single bins
      // (e.g. colour bars) show up as visible dots rather than sub-pixel specks.
      ctx.save();
      ctx.globalCompositeOperation = "lighten";
      ctx.imageSmoothingEnabled = true;
      const d = 0.8 * dpr;
      for (const [ox, oy] of [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]]) {
        ctx.drawImage(img, cx - 512 * k + ox, cy - 512 * k + oy, 1024 * k, 1024 * k);
      }
      ctx.restore();
      if (s.alertRing) beyond = shareBeyond(vec, (full * s.alertLevel) / 100);
    }

    // Graticule.
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - full * k * 1.1, cy);
    ctx.lineTo(cx + full * k * 1.1, cy);
    ctx.moveTo(cx, cy - full * k * 1.1);
    ctx.lineTo(cx, cy + full * k * 1.1);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, full * k, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.arc(cx, cy, full * 0.75 * k, 0, Math.PI * 2);
    ctx.stroke();

    if (s.degreeRing) {
      ctx.strokeStyle = COLORS.gridMajor;
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 9);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let a = 0; a < 360; a += 5) {
        const t = (a * Math.PI) / 180;
        const len = (a % 30 === 0 ? 8 : a % 10 === 0 ? 5 : 2.5) * dpr;
        const r0 = full * k;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(t) * r0, cy - Math.sin(t) * r0);
        ctx.lineTo(cx + Math.cos(t) * (r0 + len), cy - Math.sin(t) * (r0 + len));
        ctx.stroke();
        if (a % 30 === 0 && zoom === 1 && R > 120 * dpr) {
          const rl = r0 + 16 * dpr;
          ctx.fillText(`${a}°`, cx + Math.cos(t) * rl, cy - Math.sin(t) * rl);
        }
      }
    }

    if (s.skinLine) {
      const t = (SKIN_ANGLE * Math.PI) / 180;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(t) * full * k * 1.1, cy - Math.sin(t) * full * k * 1.1);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const levels = s.targets === "both" ? [0.75, 1] : s.targets === "75" ? [0.75] : s.targets === "100" ? [1] : [];
    for (const level of levels) {
      const box = (level === 1 ? 28 : 24) * k; // target box size in codes
      ctx.strokeStyle = level === 1 ? "rgba(255,255,255,0.45)" : "rgba(255,255,255,0.75)";
      if (level === 1 && levels.length > 1) ctx.setLineDash([3 * dpr, 2 * dpr]);
      for (const t of targets(matrix, level)) {
        const x = cx + t.cb * k;
        const y = cy - t.cr * k;
        ctx.strokeRect(x - box / 2, y - box / 2, box, box);
      }
      ctx.setLineDash([]);
    }
    if (levels.length) {
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 10);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const t of targets(matrix, levels[levels.length - 1])) {
        const len = Math.hypot(t.cb, t.cr);
        const x = cx + (t.cb / len) * (len * k + 16 * dpr);
        const y = cy - (t.cr / len) * (len * k + 16 * dpr);
        ctx.fillText(t.name, x, y);
      }
    }

    // Markers: hue angle and saturation relative to the 100 % bars.
    state.geom = { cx, cy, k, dpr };
    for (const m of s.markers || []) {
      const x = cx + (m.cb - 512) * k;
      const y = cy - (m.cr - 512) * k;
      const a = 5 * dpr;
      ctx.strokeStyle = "rgba(0,0,0,0.8)";
      ctx.lineWidth = 3 * dpr;
      ctx.beginPath();
      ctx.moveTo(x - a, y); ctx.lineTo(x + a, y); ctx.moveTo(x, y - a); ctx.lineTo(x, y + a);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.25 * dpr;
      ctx.stroke();
      let hue = (Math.atan2(m.cr - 512, m.cb - 512) * 180) / Math.PI;
      if (hue < 0) hue += 360;
      const sat = (Math.hypot(m.cb - 512, m.cr - 512) / full) * 100;
      ctx.fillStyle = "#ffffff";
      ctx.font = font(dpr, 10);
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${Math.round(hue)}°, ${Math.round(sat)}%`, x + 7 * dpr, y - 4 * dpr);
    }

    if (s.alertRing) {
      ctx.strokeStyle = COLORS.warn;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.arc(cx, cy, ((full * s.alertLevel) / 100) * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // Labels.
    ctx.font = font(dpr, 10);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = COLORS.label;
    ctx.fillText(`Rec. ${matrix}`, 8 * dpr, 6 * dpr);
    if (zoom > 1) {
      ctx.textAlign = "right";
      ctx.fillText(`Zoom ${zoom}×`, w - 8 * dpr, 6 * dpr);
      ctx.textAlign = "left";
    }
    if (beyond !== null) {
      ctx.fillStyle = beyond > 0 ? COLORS.warn : COLORS.label;
      ctx.fillText(`Beyond ring: ${fmtShare(beyond)}`, 8 * dpr, 20 * dpr);
    }
    if (!vec) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};

const fmtShare = (p) => (p === 0 ? "0" : p < 0.01 ? "< 0.01 %" : `${p.toFixed(2)} %`);

/** Percentage of pixel pairs whose chroma magnitude exceeds `radius` codes. */
function shareBeyond(vec, radius) {
  const n = vec.size;
  let total = 0;
  let out = 0;
  const r2 = radius * radius;
  for (let j = 0; j < n; j++) {
    const dcr = j * 4 + 2 - 512;
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      if (!c) continue;
      total += c;
      const dcb = i * 4 + 2 - 512;
      if (dcb * dcb + dcr * dcr > r2) out += c;
    }
  }
  return total ? (out / total) * 100 : 0;
}

function traceImage(state, vec, s, matrix) {
  const n = vec.size;
  if (!state.off || state.off.image.width !== n) state.off = new Offscreen(n, n);
  // Per-bin colour for the colourised mode, cached per matrix.
  if (state.colorKey !== matrix) {
    state.colors = new Uint8Array(n * n * 3);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const cb = i * 4 + 2;
        const cr = j * 4 + 2;
        const [r, g, b] = yccToRgb8(560, cb, cr, matrix);
        const m = Math.max(r, g, b, 1);
        const o = (j * n + i) * 3;
        state.colors[o] = (r / m) * 255;
        state.colors[o + 1] = (g / m) * 255;
        state.colors[o + 2] = (b / m) * 255;
      }
    }
    state.colorKey = matrix;
  }
  let total = 0;
  for (let i = 0; i < vec.counts.length; i++) total += vec.counts[i];
  const reference = Math.max(2, total / 3000);
  const scale = (255 / Math.log1p(reference)) * s.gain;
  const px = state.off.image.data;
  for (let j = 0; j < n; j++) {
    const row = n - 1 - j; // +Cr up
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      const o = (row * n + i) * 4;
      if (!c) {
        px[o + 3] = 0;
        continue;
      }
      const a = Math.min(255, Math.max(40, Math.log1p(c) * scale));
      if (s.colorize) {
        const k = (j * n + i) * 3;
        px[o] = 60 + state.colors[k] * 0.77;
        px[o + 1] = 60 + state.colors[k + 1] * 0.77;
        px[o + 2] = 60 + state.colors[k + 2] * 0.77;
      } else {
        px[o] = 150;
        px[o + 1] = 255;
        px[o + 2] = 175;
      }
      px[o + 3] = a;
    }
  }
  return state.off.commit();
}
