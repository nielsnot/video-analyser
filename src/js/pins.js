// Colour pins: points in the picture whose values are shown live, in the
// Picture panel and as numbered dots in the waveform and vectorscope, so you
// can see where that pixel sits in each scope. Also the value under the mouse
// in the Picture panel.
//
// Values come from the 10-bit preview (Y and Cb/Cr per pixel), averaged over
// a small square of preview pixels (1x1 to 9x9, 3x3 by default) so noise
// doesn't make them jump. Pins can have a name.

import { MATRICES } from "./scopes/common.js";
import { pqNits, hlgNits } from "./hdr.js";

const MAX_PINS = 30;
const STORE = "videoAnalyser.pins.v1";

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || "[]");
    return Array.isArray(v)
      ? v.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).slice(0, MAX_PINS).map((p) => ({ x: p.x, y: p.y, label: typeof p.label === "string" ? p.label.slice(0, 40) : "" }))
      : [];
  } catch {
    return [];
  }
}

export const pins = {
  /** Pins as fractions of the picture: { x, y }. */
  list: load(),
  /** The mouse is over a picture: its values are wanted too. */
  hover: false,

  /** The preview data the values need (see the scopes' needs()). */
  wanted() {
    return this.list.length > 0 || this.hover;
  },

  /** Side of the square the values are averaged over (preview pixels). */
  size: 3,

  add(x, y) {
    if (this.list.length >= MAX_PINS) return false;
    this.list.push({ x, y, label: "" });
    this.save();
    return true;
  },

  /** Index of the pin nearest to (x, y) within `tol` (fractions), or -1. */
  near(x, y, tolX, tolY) {
    let best = -1, bd = Infinity;
    this.list.forEach((p, i) => {
      const d = Math.hypot((p.x - x) / tolX, (p.y - y) / tolY);
      if (d <= 1 && d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  },

  setLabel(i, label) {
    if (!this.list[i]) return;
    this.list[i].label = String(label || "").slice(0, 40);
    this.save();
  },

  remove(i) {
    if (!this.list[i]) return;
    this.list.splice(i, 1);
    this.save();
  },

  move(i, x, y) {
    if (!this.list[i]) return;
    this.list[i].x = Math.min(1, Math.max(0, x));
    this.list[i].y = Math.min(1, Math.max(0, y));
    this.save();
  },

  /** Remove the pin nearest to (x, y) within `tol` (fractions). */
  removeNear(x, y, tolX, tolY) {
    const best = this.near(x, y, tolX, tolY);
    if (best < 0) return false;
    this.list.splice(best, 1);
    this.save();
    return true;
  },

  clear() {
    this.list = [];
    this.save();
  },

  /** Pins changed in another window (they share localStorage). */
  onStorage(key) {
    if (key !== STORE) return false;
    this.list = load();
    return true;
  },

  save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(this.list));
    } catch {
      // Not remembered then.
    }
  },
};

/**
 * Values at a point (fractions of the picture) of a frame: 10-bit Y, Cb, Cr,
 * luma in %, and R, G, B in % (may go below 0 and above 100). Null without
 * the 10-bit preview.
 */
export function valuesAt(frame, x, y, matrix, size = pins.size) {
  if (!frame || !frame.previewY || !frame.previewC) return null;
  const W = frame.previewY.width, H = frame.previewY.height;
  const Y = frame.previewY.values, C = frame.previewC.values;
  const px = Math.min(W - 1, Math.max(0, Math.floor(x * W)));
  const py = Math.min(H - 1, Math.max(0, Math.floor(y * H)));
  const rad = Math.max(0, Math.min(4, (size - 1) >> 1));
  let sy = 0, sb = 0, sr = 0, n = 0;
  for (let dy = -rad; dy <= rad; dy++) {
    for (let dx = -rad; dx <= rad; dx++) {
      const xx = px + dx, yy = py + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const i = yy * W + xx;
      sy += Y[i];
      sb += C[i * 2];
      sr += C[i * 2 + 1];
      n++;
    }
  }
  const y10 = sy / n, cb = sb / n, cr = sr / n;
  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const yn = (y10 - 64) / 876, pb = (cb - 512) / 896, pr = (cr - 512) / 896;
  const r = yn + 2 * (1 - kr) * pr;
  const b = yn + 2 * (1 - kb) * pb;
  const g = (yn - kr * r - kb * b) / kg;
  return { y10, cb, cr, luma: yn * 100, r: r * 100, g: g * 100, b: b * 100 };
}

// RGB (linear) to CIE XYZ for the signal's primaries (D65).
const TO_XYZ = {
  709: [0.4124, 0.3576, 0.1805, 0.2126, 0.7152, 0.0722, 0.0193, 0.1192, 0.9505],
  601: [0.4306, 0.3415, 0.1784, 0.2220, 0.7067, 0.0713, 0.0202, 0.1296, 0.9393],
  2020: [0.6370, 0.1446, 0.1689, 0.2627, 0.6780, 0.0593, 0.0, 0.0281, 1.0610],
};

/** How pin values can be shown. */
export const PIN_FORMATS = [
  ["pct", "Y and R, G, B in %"],
  ["b10", "10-bit codes (64–940)"],
  ["b8", "8-bit codes (16–235)"],
  ["hex", "HEX (full range)"],
  ["hsv", "HSV"],
  ["xy", "CIE xy"],
  ["nits", "Nits (with an HDR source)"],
];

/**
 * The values as text, e.g. "Y 52.3 %   R 61  G 48  B 40". `opts`: format
 * (PIN_FORMATS), matrix ("709", "601", "2020") and transfer ("sdr", "pq",
 * "hlg") for CIE xy and nits.
 */
export function describeValues(v, opts = {}) {
  if (!v) return "";
  const { format = "pct", matrix = "709", transfer = "sdr" } = opts;
  const f = (n) => {
    if (Math.abs(n) < 0.05) return "0.0";
    return (Math.abs(n) < 10 ? n.toFixed(1) : Math.round(n).toString()).replace("-", "\u2212");
  };
  const c01 = (n) => Math.max(0, Math.min(1, n / 100));
  const lin = (n) => {
    const e = c01(n);
    return transfer === "pq" ? pqNits(e) / 100 : transfer === "hlg" ? hlgNits(e) / 100 : e ** 2.4;
  };
  switch (format) {
    case "b10":
      return `Y ${Math.round(v.y10)}   R ${Math.round(64 + v.r * 8.76)}  G ${Math.round(64 + v.g * 8.76)}  B ${Math.round(64 + v.b * 8.76)}`;
    case "b8":
      return `Y ${Math.round(16 + v.luma * 2.19)}   R ${Math.round(16 + v.r * 2.19)}  G ${Math.round(16 + v.g * 2.19)}  B ${Math.round(16 + v.b * 2.19)}`;
    case "hex": {
      const h = (n) => Math.round(c01(n) * 255).toString(16).padStart(2, "0").toUpperCase();
      return `#${h(v.r)}${h(v.g)}${h(v.b)}`;
    }
    case "hsv": {
      const r = c01(v.r), g = c01(v.g), b = c01(v.b);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      let hue = 0;
      if (d > 0) hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      hue = (hue * 60 + 360) % 360;
      return `H ${Math.round(hue)}°  S ${Math.round(max ? (d / max) * 100 : 0)} %  V ${Math.round(max * 100)} %`;
    }
    case "xy": {
      const M = TO_XYZ[matrix] || TO_XYZ[709];
      const R = lin(v.r), G = lin(v.g), B = lin(v.b);
      const X = M[0] * R + M[1] * G + M[2] * B, Y = M[3] * R + M[4] * G + M[5] * B, Z = M[6] * R + M[7] * G + M[8] * B;
      const sum = X + Y + Z;
      return sum > 0 ? `x ${(X / sum).toFixed(4)}  y ${(Y / sum).toFixed(4)}` : "x –  y –";
    }
    case "nits": {
      if (transfer === "sdr") return `${describeValues(v, { format: "pct" })}   (nits: set an HDR source)`;
      const nit = (n) => (transfer === "pq" ? pqNits(c01(n)) : hlgNits(c01(n)));
      const fmt = (n) => (n >= 100 ? Math.round(n) : n.toFixed(1));
      return `Y ${fmt(nit(v.luma))} nits   R ${fmt(nit(v.r))}  G ${fmt(nit(v.g))}  B ${fmt(nit(v.b))}`;
    }
    default:
      return `Y ${f(v.luma)} %   R ${f(v.r)}  G ${f(v.g)}  B ${f(v.b)}`;
  }
}

/** A numbered pin marker. */
export function drawPinMark(ctx, x, y, n, dpr, font) {
  const r = 7 * dpr;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0,0,0,0.75)";
  ctx.fill();
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = "#f0f0ea";
  ctx.stroke();
  ctx.fillStyle = "#f0f0ea";
  ctx.font = font(dpr, 10);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(n), x, y + 0.5 * dpr);
  ctx.restore();
}

/** A small text box with a dark background, e.g. a readout under the mouse. */
export function drawTag(ctx, text, x, y, dpr, font, { align = "left", bounds, flipAt = null } = {}) {
  ctx.save();
  ctx.font = font(dpr, 11);
  const tw = ctx.measureText(text).width;
  const pad = 5 * dpr, h = 18 * dpr;
  let bx = align === "right" ? x - tw - 2 * pad : x;
  let by = y;
  // No room on the right: put it on the left of the point instead of over it.
  if (bounds && align === "left" && bx + tw + 2 * pad > bounds.x + bounds.w && flipAt != null) {
    bx = flipAt - tw - 2 * pad;
  }
  if (bounds) {
    bx = Math.max(bounds.x, Math.min(bounds.x + bounds.w - tw - 2 * pad, bx));
    by = Math.max(bounds.y, Math.min(bounds.y + bounds.h - h, by));
  }
  ctx.fillStyle = "rgba(0,0,0,0.78)";
  ctx.fillRect(bx, by, tw + 2 * pad, h);
  ctx.fillStyle = "#f0f0ea";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, bx + pad, by + h / 2);
  ctx.restore();
}
