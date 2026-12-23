// False colour: map luma levels to colour bands, plus band shares and .cube export.

import { BLACK, WHITE, MATRICES, codeToPct } from "./scopes/common.js";
import { pqSignal, linearFor } from "./hdr.js";

const pqPct = (nits) => Math.round(pqSignal(nits) * 1000) / 10;

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/**
 * Presets as bands of [from %, to %, colour, name]. Levels outside every band
 * are shown as grey luma. "from" is inclusive, "to" exclusive (the last band
 * includes its upper edge).
 */
export const PRESETS = {
  exposure: {
    name: "Exposure",
    bands: [
      [-7, 0, "#2b4bff", "Super-black"],
      [0, 2.5, "#7b2cbf", "Black clip"],
      [2.5, 10, "#1f6feb", "Deep shadow"],
      [38, 42, "#2ea043", "Mid grey"],
      [52, 58, "#ff8fab", "Skin, one stop over grey"],
      [95, 100.01, "#ffd60a", "Near white clip"],
      [100.01, 109.1, "#ff3b30", "Super-white"],
    ],
  },
  clipping: {
    name: "Clipping only",
    bands: [
      [-7, 0, "#2b4bff", "Below 0 %"],
      [100.01, 109.1, "#ff3b30", "Above 100 %"],
    ],
  },
  skin: {
    name: "Skin and mid grey",
    bands: [
      [38, 42, "#2ea043", "Mid grey"],
      [52, 62, "#ff8fab", "Skin"],
    ],
  },
  // HDR (BT.2408 levels): 18 % grey 26 cd/m², reference white 203 cd/m².
  hlg: {
    name: "HDR HLG (BT.2408)",
    bands: [
      [-7, 0, "#2b4bff", "Below 0 %"],
      [0, 3, "#7b2cbf", "Black"],
      [35, 41, "#22c3d6", "18 % grey (38 %, 26 nits)"],
      [45, 60, "#ff8fab", "Skin (45–60 %)"],
      [72, 78, "#2ea043", "Reference white (75 %, 203 nits)"],
      [88, 100.01, "#ffd60a", "Highlights (from 88 %, 460 nits)"],
      [100.01, 109.1, "#ff3b30", "Above 100 % (1000 nits)"],
    ],
  },
  pq: {
    name: "HDR PQ (BT.2408, 1000-nit master)",
    bands: [
      [-7, 0, "#2b4bff", "Below 0 %"],
      [0, pqPct(0.5), "#7b2cbf", "Black (below 0.5 nits)"],
      [pqPct(22), pqPct(30), "#22c3d6", "18 % grey (about 26 nits)"],
      [pqPct(40), pqPct(85), "#ff8fab", "Skin (40–85 nits)"],
      [pqPct(180), pqPct(230), "#2ea043", "Reference white (203 nits)"],
      [pqPct(500), pqPct(900), "#ffd60a", "Highlights (500–900 nits)"],
      [pqPct(900), pqPct(1000), "#ff9500", "Near the 1000-nit peak"],
      [pqPct(1000), 109.1, "#ff3b30", "Above 1000 nits"],
    ],
  },
  football: {
    name: "Football (pitch around 50 %)",
    bands: [
      [-7, 0, "#2b4bff", "Below 0 %"],
      [45, 55, "#33d17a", "Pitch (45–55 %)"],
      [95, 100.01, "#ffd60a", "Near white clip"],
      [100.01, 109.1, "#ff3b30", "Above 100 %"],
    ],
  },
  spectrum: { name: "Spectrum", bands: null },
  custom: { name: "Custom", bands: [] },
};

export const DEFAULT_CUSTOM = "-7 0 #2b4bff Super-black\n95 100.01 #ffd60a Near clip\n100.01 109.1 #ff3b30 Super-white";

/** Parse custom bands: one per line, "from to #rrggbb [name]". */
export function parseBands(text) {
  const bands = [];
  for (const line of String(text || "").split("\n")) {
    const m = line.trim().match(/^(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(#[0-9a-fA-F]{6})\s*(.*)$/);
    if (m) bands.push([Number(m[1]), Number(m[2]), m[3], m[4] || `${m[1]} to ${m[2]} %`]);
  }
  return bands;
}

// ---------- your own legends ----------

const LEGENDS_KEY = "videoAnalyser.falseLegends.v1";

const validBand = (b) => Array.isArray(b) && Number.isFinite(b[0]) && Number.isFinite(b[1]) && /^#[0-9a-fA-F]{6}$/.test(b[2]);

/** Legends you made: [{ id, name, bands: [[from %, to %, "#rrggbb", name], ...] }]. */
export function loadLegends() {
  try {
    const v = JSON.parse(localStorage.getItem(LEGENDS_KEY) || "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((l) => l && typeof l.id === "string" && Array.isArray(l.bands))
      .map((l) => ({ id: l.id, name: String(l.name || "My legend").slice(0, 60), bands: l.bands.filter(validBand).map((b) => [b[0], b[1], b[2], String(b[3] || "")]) }));
  } catch {
    return [];
  }
}

export function saveLegends(list) {
  try {
    localStorage.setItem(LEGENDS_KEY, JSON.stringify(list));
  } catch {
    // Not kept then.
  }
}

/** The preset choices: built in, then your own as "user:<id>". */
export function presetChoices() {
  return [...Object.entries(PRESETS).map(([id, p]) => [id, p.name]), ...loadLegends().map((l) => [`user:${l.id}`, `Mine: ${l.name}`])];
}

/** The name of the chosen preset or legend. */
export function presetName(settings) {
  const id = String(settings.falsePreset || "");
  if (id.startsWith("user:")) {
    const l = loadLegends().find((x) => `user:${x.id}` === id);
    return l ? l.name : "My legend";
  }
  return (PRESETS[id] || PRESETS.exposure).name;
}

export function bandsFor(settings) {
  const id = String(settings.falsePreset || "");
  if (id === "custom") return parseBands(settings.falseCustom);
  if (id.startsWith("user:")) {
    const l = loadLegends().find((x) => `user:${x.id}` === id);
    return l ? l.bands : [];
  }
  const p = PRESETS[id] || PRESETS.exposure;
  return p.bands;
}

function spectrumColor(pct) {
  if (pct < 0) return [43, 75, 255];
  if (pct > 100) return [255, 79, 216];
  // Blue (0 %) through cyan, green, yellow to red (100 %).
  const h = (1 - pct / 100) * 240;
  return hslToRgb(h, 0.9, 0.52);
}

function hslToRgb(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/** Colour for a level in percent, or null for "show grey". */
export function colorFor(pct, bands) {
  if (bands === null) return spectrumColor(pct);
  for (let i = 0; i < bands.length; i++) {
    const [from, to, color] = bands[i];
    const last = i === bands.length - 1;
    if (pct >= from && (pct < to || (last && pct <= to))) return hex(color);
  }
  return null;
}

/** 1024-entry table: 10-bit luma code -> [r, g, b, isBand] (grey luma when not in a band). */
export function codeTable(bands) {
  const table = new Uint8Array(1024 * 4);
  for (let c = 0; c < 1024; c++) {
    const pct = codeToPct(c);
    const col = colorFor(pct, bands);
    const grey = Math.max(0, Math.min(255, Math.round(((c - BLACK) / (WHITE - BLACK)) * 255)));
    table[c * 4] = col ? col[0] : grey;
    table[c * 4 + 1] = col ? col[1] : grey;
    table[c * 4 + 2] = col ? col[2] : grey;
    table[c * 4 + 3] = col ? 1 : 0;
  }
  return table;
}

/** Share of the measured pixels in each band, from the luma histogram. */
export function bandShares(hist, bands) {
  if (!hist || !bands) return null;
  let total = 0;
  for (let c = 0; c < hist.length; c++) total += hist[c];
  if (!total) return null;
  return bands.map(([from, to, color, name], i) => {
    const last = i === bands.length - 1;
    let n = 0;
    for (let c = 0; c < hist.length; c++) {
      const p = codeToPct(c);
      if (p >= from && (p < to || (last && p <= to))) n += hist[c];
    }
    return { name, color, share: (n / total) * 100 };
  });
}

/**
 * A 33-point .cube 3D LUT that applies the false colour to normalised R'G'B'
 * (0.0 = 0 %, 1.0 = 100 %). Levels outside 0..100 % cannot be represented in a
 * normalised LUT, so the super-black and super-white bands only show at 0 and 1.
 */
export function cubeLut(bands, presetName, matrix = "709") {
  const n = 33;
  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const lines = [
    `TITLE "Video Analyser false colour: ${presetName}"`,
    `# Luma weights: Rec. ${matrix}. Input is normalised R'G'B' (0 = 0 %, 1 = 100 %).`,
    `LUT_3D_SIZE ${n}`,
    "DOMAIN_MIN 0.0 0.0 0.0",
    "DOMAIN_MAX 1.0 1.0 1.0",
  ];
  for (let bi = 0; bi < n; bi++) {
    for (let gi = 0; gi < n; gi++) {
      for (let ri = 0; ri < n; ri++) {
        const r = ri / (n - 1), g = gi / (n - 1), b = bi / (n - 1);
        const y = kr * r + kg * g + kb * b;
        const col = colorFor(y * 100, bands);
        const out = col ? col.map((v) => v / 255) : [y, y, y];
        lines.push(out.map((v) => v.toFixed(6)).join(" "));
      }
    }
  }
  return lines.join("\n") + "\n";
}

// ---------- gamut ----------

const PRIMARIES = {
  709: [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]],
  p3: [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]],
  2020: [[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]],
};
const D65 = [0.3127, 0.329];

function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

function mul3(m, n) {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out[r * 3 + c] += m[r * 3 + k] * n[k * 3 + c];
  return out;
}

function rgbToXyz(prim) {
  const xyz = ([x, y]) => [x / y, 1, (1 - x - y) / y];
  const [R, G, B] = prim.map(xyz);
  const m = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]];
  const W = xyz(D65);
  const mi = inv3(m);
  const S = [0, 1, 2].map((r) => mi[r * 3] * W[0] + mi[r * 3 + 1] * W[1] + mi[r * 3 + 2] * W[2]);
  return [m[0] * S[0], m[1] * S[1], m[2] * S[2], m[3] * S[0], m[4] * S[1], m[5] * S[2], m[6] * S[0], m[7] * S[1], m[8] * S[2]];
}

/** Linear-light conversion matrix from the signal's primaries to a target gamut. */
export function gamutMatrix(signalMatrix, target) {
  const src = signalMatrix === "2020" ? PRIMARIES[2020] : PRIMARIES[709];
  const dst = PRIMARIES[target] || PRIMARIES[709];
  return mul3(inv3(rgbToXyz(dst)), rgbToXyz(src));
}

const LIN = {};

/**
 * Is a YCbCr pixel outside the target gamut? Illegal R'G'B' (outside 0..100 %)
 * always counts. Otherwise the colour is linearised (BT.1886, gamma 2.4) and
 * converted to the target primaries.
 */
export function outOfGamut(y, cb, cr, signalMatrix, M, transfer = "sdr") {
  const [kr, kb] = MATRICES[signalMatrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const yn = (y - 64) / 876;
  const pb = (cb - 512) / 896;
  const pr = (cr - 512) / 896;
  const r = yn + 2 * (1 - kr) * pr;
  const b = yn + 2 * (1 - kb) * pb;
  const g = (yn - kr * r - kb * b) / kg;
  const tol = 0.005;
  if (r < -tol || g < -tol || b < -tol || r > 1 + tol || g > 1 + tol || b > 1 + tol) return true;
  // Linear light through the source's curve (PQ, HLG, or gamma 2.4 for SDR).
  const curve = LIN[transfer] || (LIN[transfer] = linearFor(transfer));
  const lin = (v) => curve(Math.max(0, Math.min(1, v)));
  const R = lin(r), G = lin(g), B = lin(b);
  for (let i = 0; i < 3; i++) {
    const v = M[i * 3] * R + M[i * 3 + 1] * G + M[i * 3 + 2] * B;
    if (v < -0.002 || v > 1.002) return true;
  }
  return false;
}
