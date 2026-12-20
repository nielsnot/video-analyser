// CIE chromaticity diagram: the colours of the picture in CIE 1931 xy or
// CIE 1976 u'v', with gamut triangles, D65 and the Planckian locus.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { SAMPLE_MASK, getSamples, Density, toLinear, drawDensity } from "../samples.js";
import { squareRect, px, py } from "./plot.js";

// CIE 1931 2° spectral locus (x, y) with wavelengths in nm.
const LOCUS = [
  [380, 0.1741, 0.005], [400, 0.1733, 0.0048], [420, 0.1714, 0.0051], [440, 0.1644, 0.0109],
  [450, 0.1566, 0.0177], [460, 0.144, 0.0297], [470, 0.1241, 0.0578], [475, 0.1096, 0.0868],
  [480, 0.0913, 0.1327], [485, 0.0687, 0.2007], [490, 0.0454, 0.295], [495, 0.0235, 0.4127],
  [500, 0.0082, 0.5384], [505, 0.0039, 0.6548], [510, 0.0139, 0.7502], [515, 0.0389, 0.812],
  [520, 0.0743, 0.8338], [525, 0.1142, 0.8262], [530, 0.1547, 0.8059], [540, 0.2296, 0.7543],
  [550, 0.3016, 0.6923], [560, 0.3731, 0.6245], [570, 0.4441, 0.5547], [580, 0.5125, 0.4866],
  [590, 0.5752, 0.4242], [600, 0.627, 0.3725], [610, 0.6658, 0.334], [620, 0.6915, 0.3083],
  [630, 0.7079, 0.292], [640, 0.719, 0.2809], [650, 0.726, 0.274], [660, 0.73, 0.27],
  [680, 0.7334, 0.2666], [700, 0.7347, 0.2653],
];
const LABELLED = [460, 480, 490, 500, 520, 540, 560, 580, 600, 620, 700];

export const GAMUTS = {
  709: { name: "Rec. 709", p: [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]] },
  p3: { name: "DCI-P3", p: [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]] },
  2020: { name: "Rec. 2020", p: [[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]] },
  ap0: { name: "ACES AP0", p: [[0.7347, 0.2653], [0, 1], [0.0001, -0.077]] },
  ap1: { name: "ACES AP1", p: [[0.713, 0.293], [0.165, 0.83], [0.128, 0.044]] },
  prophoto: { name: "ProPhoto", p: [[0.7347, 0.2653], [0.1596, 0.8404], [0.0366, 0.0001]] },
  adobe: { name: "Adobe RGB", p: [[0.64, 0.33], [0.21, 0.71], [0.15, 0.06]] },
};
// Line styles keep the triangles apart without using colour for them.
const GAMUT_STYLE = {
  709: [[], 0.85], p3: [[6, 3], 0.7], 2020: [[2, 3], 0.7], ap0: [[10, 4, 2, 4], 0.5],
  ap1: [[10, 4], 0.5], prophoto: [[1, 4], 0.5], adobe: [[4, 2, 1, 2], 0.6],
};
const D65 = [0.3127, 0.329];

/** Planckian locus (Kim et al. cubic approximation), 1667 K .. 25000 K. */
export function planck(T) {
  const t = 1e3 / T, t2 = t * t, t3 = t2 * t;
  const x = T <= 4000
    ? -0.2661239 * t3 - 0.2343589 * t2 + 0.8776956 * t + 0.17991
    : -3.0258469 * t3 + 2.1070379 * t2 + 0.2226347 * t + 0.24039;
  const x2 = x * x, x3 = x2 * x;
  const y = T <= 2222
    ? -1.1063814 * x3 - 1.3481102 * x2 + 2.18555832 * x - 0.20219683
    : T <= 4000
      ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
      : 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

const toUv = ([x, y]) => {
  const d = -2 * x + 12 * y + 3;
  return [(4 * x) / d, (9 * y) / d];
};

/** RGB -> XYZ (D65) matrix for a set of primaries. */
export function rgbToXyzMatrix(prim) {
  const xyz = ([x, y]) => [x / y, 1, (1 - x - y) / y];
  const [R, G, B] = prim.map(xyz);
  const W = xyz(D65);
  // Solve [R G B] * S = W.
  const m = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]];
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const inv = [
    m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
    m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
    m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3],
  ].map((v) => v / det);
  const S = [0, 1, 2].map((i) => inv[i * 3] * W[0] + inv[i * 3 + 1] * W[1] + inv[i * 3 + 2] * W[2]);
  return [m[0] * S[0], m[1] * S[1], m[2] * S[2], m[3] * S[0], m[4] * S[1], m[5] * S[2], m[6] * S[0], m[7] * S[1], m[8] * S[2]];
}

export default {
  id: "cie",
  graticule: true,
  name: "CIE diagram",
  help: "The colours of the picture on a CIE chromaticity diagram: the horseshoe is every visible colour, the triangles are what each standard can show, and the curve through the middle is the colour of light sources from 2000 K (warm) to 10000 K (cool). Very dark pixels are left out.",
  defaults: { diagram: "xy", g709: true, gp3: true, g2020: true, gap0: false, gap1: false, gprophoto: false, gadobe: false, planck: true, colorize: true, gain: 1 },
  options: [
    { key: "diagram", label: "Diagram", type: "select", choices: [["xy", "CIE 1931 xy"], ["uv", "CIE 1976 u'v'"]] },
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { key: "planck", label: "Planckian locus with colour temperatures", type: "check" },
    { label: "Gamut triangles", type: "heading" },
    { key: "g709", label: "Rec. 709 (solid)", type: "check" },
    { key: "gp3", label: "DCI-P3 (dashed)", type: "check" },
    { key: "g2020", label: "Rec. 2020 (dotted)", type: "check" },
    { key: "gap0", label: "ACES AP0", type: "check" },
    { key: "gap1", label: "ACES AP1", type: "check" },
    { key: "gprophoto", label: "ProPhoto RGB", type: "check" },
    { key: "gadobe", label: "Adobe RGB", type: "check" },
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
    const uv = s.diagram === "uv";
    const xr = uv ? [0, 0.65] : [0, 0.8];
    const yr = uv ? [0, 0.65] : [0, 0.9];
    const r0 = squareRect(w, h, dpr, { left: 40, bottom: 24, top: 10, right: 12 });
    // Keep the aspect ratio of the diagram itself.
    const aspect = (xr[1] - xr[0]) / (yr[1] - yr[0]);
    const r = { ...r0, w: r0.h * aspect, x: r0.x + (r0.w - r0.h * aspect) / 2 };
    const P = (p) => {
      const [a, b] = uv ? toUv(p) : p;
      return [px(r, a, xr[0], xr[1]), py(r, b, yr[0], yr[1])];
    };

    // Grid.
    ctx.save();
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    for (let v = 0; v <= xr[1] + 1e-9; v += 0.1) {
      const x = px(r, v, xr[0], xr[1]);
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath(); ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); ctx.stroke();
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText(v.toFixed(1), x, r.y + r.h + 5 * dpr);
    }
    for (let v = 0; v <= yr[1] + 1e-9; v += 0.1) {
      const y = py(r, v, yr[0], yr[1]);
      ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
      ctx.textAlign = "right"; ctx.textBaseline = "middle";
      ctx.fillText(v.toFixed(1), r.x - 6 * dpr, y);
    }
    ctx.restore();

    // Trace.
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const smp = getSamples(frame, matrix);
    if (smp && smp.n) {
      const M = rgbToXyzMatrix(matrix === "2020" ? GAMUTS[2020].p : GAMUTS[709].p);
      const lin = new Float32Array(3);
      const map = (i, o) => {
        lin[0] = toLinear(smp.r[i]); lin[1] = toLinear(smp.g[i]); lin[2] = toLinear(smp.b[i]);
        const X = M[0] * lin[0] + M[1] * lin[1] + M[2] * lin[2];
        const Y = M[3] * lin[0] + M[4] * lin[1] + M[5] * lin[2];
        const Z = M[6] * lin[0] + M[7] * lin[1] + M[8] * lin[2];
        const sum = X + Y + Z;
        if (Y < 0.002 || sum <= 0) return false; // near black: no meaningful chromaticity
        let a = X / sum, b = Y / sum;
        if (uv) [a, b] = toUv([a, b]);
        o.x = (a - xr[0]) / (xr[1] - xr[0]);
        o.y = (b - yr[0]) / (yr[1] - yr[0]);
        return true;
      };
      const color = (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); };
      const img = state.density.render(r.w / dpr * 1.0, r.h / dpr * 1.0, smp.n, map, s.colorize ? color : null, s.gain);
      drawDensity(ctx, img, r.x, r.y, r.w, r.h, dpr);
    }

    // Spectral locus.
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.75)";
    ctx.lineWidth = 1.25 * dpr;
    ctx.beginPath();
    LOCUS.forEach(([, x, y], i) => {
      const [a, b] = P([x, y]);
      if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b);
    });
    ctx.closePath(); // line of purples
    ctx.stroke();
    ctx.font = font(dpr, 9);
    ctx.fillStyle = COLORS.label;
    const [cx, cy] = P(D65);
    for (const [nm, x, y] of LOCUS) {
      if (!LABELLED.includes(nm)) continue;
      const [a, b] = P([x, y]);
      const dx = a - cx, dy = b - cy, len = Math.hypot(dx, dy) || 1;
      ctx.textAlign = dx < 0 ? "right" : "left";
      ctx.textBaseline = "middle";
      ctx.fillText(String(nm), a + (dx / len) * 8 * dpr, b + (dy / len) * 8 * dpr);
    }

    // Gamut triangles.
    const legend = [];
    for (const id of Object.keys(GAMUTS)) {
      if (!s[`g${id}`]) continue;
      const [dash, alpha] = GAMUT_STYLE[id];
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
      ctx.lineWidth = 1.25 * dpr;
      ctx.setLineDash(dash.map((v) => v * dpr));
      ctx.beginPath();
      GAMUTS[id].p.forEach((p, i) => {
        const [a, b] = P(p);
        if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b);
      });
      ctx.closePath();
      ctx.stroke();
      legend.push([GAMUTS[id].name, dash, alpha]);
    }
    ctx.setLineDash([]);

    // Planckian locus.
    if (s.planck) {
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.beginPath();
      for (let T = 1700, i = 0; T <= 20000; T *= 1.03, i++) {
        const [a, b] = P(planck(T));
        if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b);
      }
      ctx.stroke();
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 9);
      for (const T of [2000, 3200, 5600, 10000]) {
        const [a, b] = P(planck(T));
        ctx.beginPath(); ctx.arc(a, b, 1.8 * dpr, 0, Math.PI * 2); ctx.fill();
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        ctx.fillText(`${T} K`, a + 3 * dpr, b + 3 * dpr);
      }
    }

    // D65.
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.25 * dpr;
    ctx.beginPath();
    ctx.moveTo(cx - 5 * dpr, cy); ctx.lineTo(cx + 5 * dpr, cy);
    ctx.moveTo(cx, cy - 5 * dpr); ctx.lineTo(cx, cy + 5 * dpr);
    ctx.stroke();
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "left"; ctx.textBaseline = "bottom";
    ctx.fillText("D65", cx + 5 * dpr, cy - 4 * dpr);

    // Legend.
    ctx.font = font(dpr, 10);
    legend.forEach(([name, dash, alpha], i) => {
      const y = r.y + 10 * dpr + i * 15 * dpr;
      const x = r.x + r.w - 110 * dpr;
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
      ctx.setLineDash(dash.map((v) => v * dpr));
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 22 * dpr, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.label;
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(name, x + 28 * dpr, y);
    });
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(uv ? "CIE 1976 u'v'" : "CIE 1931 xy", r.x + r.w - 4 * dpr, r.y + r.h - 4 * dpr);
    ctx.restore();

    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
