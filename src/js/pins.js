// Colour pins: points in the picture whose values are shown live, in the
// Picture panel and as numbered dots in the waveform and vectorscope, so you
// can see where that pixel sits in each scope. Also the value under the mouse
// in the Picture panel.
//
// Values come from the 10-bit preview (Y and Cb/Cr per pixel), averaged over
// 3 x 3 preview pixels so noise doesn't make them jump.

import { MATRICES } from "./scopes/common.js";

const MAX_PINS = 9;
const STORE = "videoAnalyser.pins.v1";

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || "[]");
    return Array.isArray(v) ? v.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).slice(0, MAX_PINS) : [];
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

  add(x, y) {
    if (this.list.length >= MAX_PINS) return false;
    this.list.push({ x, y });
    this.save();
    return true;
  },

  /** Remove the pin nearest to (x, y) within `tol` (fractions). */
  removeNear(x, y, tolX, tolY) {
    let best = -1, bd = Infinity;
    this.list.forEach((p, i) => {
      const d = Math.hypot((p.x - x) / tolX, (p.y - y) / tolY);
      if (d <= 1 && d < bd) {
        bd = d;
        best = i;
      }
    });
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
export function valuesAt(frame, x, y, matrix) {
  if (!frame || !frame.previewY || !frame.previewC) return null;
  const W = frame.previewY.width, H = frame.previewY.height;
  const Y = frame.previewY.values, C = frame.previewC.values;
  const px = Math.min(W - 1, Math.max(0, Math.floor(x * W)));
  const py = Math.min(H - 1, Math.max(0, Math.floor(y * H)));
  let sy = 0, sb = 0, sr = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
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

/** "Y 52.3 %  R 61  G 48  B 40" */
export function describeValues(v) {
  if (!v) return "";
  const f = (n) => {
    if (Math.abs(n) < 0.05) return "0.0";
    return (Math.abs(n) < 10 ? n.toFixed(1) : Math.round(n).toString()).replace("-", "\u2212");
  };
  return `Y ${f(v.luma)} %   R ${f(v.r)}  G ${f(v.g)}  B ${f(v.b)}`;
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
