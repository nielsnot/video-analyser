// Shared helpers for scope drawing.

import { HDR, fmtNits } from "../hdr.js";
export const BLACK = 64; // 10-bit code for 0 %
export const WHITE = 940; // 10-bit code for 100 %
export const MIN_CODE = 4; // lowest code a 10-bit signal can carry (-6.8 %)
export const MAX_CODE = 1019; // highest code (109 %)

export const pctToCode = (p) => BLACK + (p / 100) * (WHITE - BLACK);
export const codeToPct = (c) => ((c - BLACK) / (WHITE - BLACK)) * 100;

/**
 * Graticule colour and brightness: `color` and `base` come from Settings,
 * `level` from the panel being drawn (Grat in its quick bar; 1 = normal).
 */
export const GRAT = { color: [255, 255, 255], base: 1, level: 1 };
const grat = (a) => `rgba(${GRAT.color.join(",")},${Math.min(1, a * GRAT.base * GRAT.level).toFixed(3)})`;

export const COLORS = {
  // Trace colours per channel (Y, Cb, Cr, R, G, B). Luma is neutral: in this
  // app colour always means a colour channel or an alarm.
  channel: [
    [232, 232, 226],
    [100, 150, 255],
    [255, 95, 135],
    [255, 82, 72],
    [70, 232, 110],
    [82, 140, 255],
  ],
  warnTrace: [245, 165, 36],
  zone: "rgba(245, 165, 36, 0.07)",
  get grid() {
    return grat(0.07);
  },
  get gridMajor() {
    return grat(0.17);
  },
  get gridLimit() {
    return grat(0.42);
  },
  limit: "rgba(245, 165, 36, 0.75)",
  get r103() {
    return grat(0.32);
  },
  label: "#8f8f8f",
  warn: "#f5a524",
  // Reference (snapshot) traces.
  reference: [255, 95, 200],
};

/** Level scales for waveform and histogram labels. */
export const SCALES = {
  pct: { name: "%", fmt: (p) => `${signed(p)}%` },
  // IRE: percent of the 700 mV range, as on analogue scopes (no 7.5 setup).
  ire: { name: "IRE", fmt: (p) => signed(p) },
  mv: { name: "mV", fmt: (p) => signed(Math.round(p * 7)) },
  b8: { name: "8-bit", fmt: (p) => `${Math.round(pctToCode(p) / 4)}` },
  b10: { name: "10-bit", fmt: (p) => `${Math.round(pctToCode(p))}` },
  // HDR: display luminance in cd/m² (nits) through the PQ or HLG curve.
  pq: { name: "nits", hdr: "pq", fmt: (p) => fmtNits(HDR.pq.nits(p / 100)) },
  hlg: { name: "nits", hdr: "hlg", fmt: (p) => fmtNits(HDR.hlg.nits(p / 100)) },
};

export const GRID_LEVELS = [0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100];
export const MAJOR_LEVELS = [0, 25, 50, 75, 100];

/** Resize a canvas to its CSS size times devicePixelRatio. Returns drawing info. */
export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  let resized = false;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    resized = true;
  }
  return { ctx: canvas.getContext("2d"), w, h, dpr, resized };
}

/** Text size in the scopes, set in Settings (1 = normal). */
export const TEXT = { scale: 1 };

export function font(dpr, size = 11) {
  return `${size * TEXT.scale * dpr}px "Bahnschrift", "Avenir Next", "Segoe UI", system-ui, sans-serif`;
}

/** Map a 10-bit code to a y position inside `rect` (code 1023 at the top). */
export const codeY = (rect, code) => rect.y + ((1024 - code - 0.5) / 1024) * rect.h;
/** Map a 10-bit code to an x position inside `rect` (code 0 at the left). */
export const codeX = (rect, code) => rect.x + ((code + 0.5) / 1024) * rect.w;

export function hline(ctx, x0, x1, y, style, dash = null, width = 1) {
  ctx.save();
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  const yy = Math.round(y) + 0.5;
  ctx.moveTo(x0, yy);
  ctx.lineTo(x1, yy);
  ctx.stroke();
  ctx.restore();
}

export function vline(ctx, x, y0, y1, style, dash = null, width = 1) {
  ctx.save();
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  const xx = Math.round(x) + 0.5;
  ctx.moveTo(xx, y0);
  ctx.lineTo(xx, y1);
  ctx.stroke();
  ctx.restore();
}

/** Centered message, e.g. "No signal". */
export function drawMessage(ctx, w, h, dpr, text) {
  ctx.save();
  ctx.font = font(dpr, 12);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Long messages wrap to the panel's width.
  const lines = wrapText(ctx, text, Math.max(60 * dpr, w - 40 * dpr));
  const lh = 17 * dpr;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const bh = lines.length * lh + 6 * dpr;
  ctx.fillStyle = "rgba(0, 0, 0, 0.85)";
  ctx.fillRect(w / 2 - tw / 2 - 10 * dpr, h / 2 - bh / 2, tw + 20 * dpr, bh);
  ctx.fillStyle = "#8f8f8f";
  lines.forEach((l, i) => ctx.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * lh));
  ctx.restore();
}

/** Message for a panel without data: not started yet, or waiting for the first frame. */
export const idleText = (frame) => (frame ? "Waiting for the first frame" : "Press Start to measure");

/** Number with a real minus sign. */
export const signed = (v) => (v < 0 ? `\u2212${Math.abs(v)}` : `${v}`);

/** Luma coefficients (Kr, Kb) per matrix id. */
export const MATRICES = {
  601: [0.299, 0.114],
  709: [0.2126, 0.0722],
  2020: [0.2627, 0.0593],
};

/** Normalised RGB (0..1) to YCbCr code values for a matrix id. */
export function rgbToYcc(r, g, b, matrix) {
  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const y = kr * r + kg * g + kb * b;
  return {
    y: 64 + 876 * y,
    cb: 512 + (896 * (b - y)) / (2 * (1 - kb)),
    cr: 512 + (896 * (r - y)) / (2 * (1 - kr)),
  };
}

/** YCbCr codes to 8-bit display RGB for a matrix id. */
export function yccToRgb8(y, cb, cr, matrix) {
  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const yn = (y - 64) / 876;
  const pb = (cb - 512) / 896;
  const pr = (cr - 512) / 896;
  const r = yn + 2 * (1 - kr) * pr;
  const b = yn + 2 * (1 - kb) * pb;
  const g = (yn - kr * r - kb * b) / kg;
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return [c(r), c(g), c(b)];
}

/** Matrix id ("601" / "709" / "2020") from the status text, e.g. "Rec. 709". */
export function matrixIdFromName(name) {
  if (!name) return "709";
  if (name.includes("601")) return "601";
  if (name.includes("2020")) return "2020";
  return "709";
}

/** Draws an image (ImageData-backed canvas) into a rect with additive blending. */
export function blitAdditive(ctx, img, x, y, w, h) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, x, y, w, h);
  ctx.restore();
}

/** A reusable offscreen canvas + ImageData of a fixed size. */
export class Offscreen {
  constructor(w, h) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext("2d");
    this.image = this.ctx.createImageData(w, h);
  }
  commit() {
    this.ctx.putImageData(this.image, 0, 0);
    return this.canvas;
  }
}

/** A small pink label at the top of a scope that names the reference snapshot drawn in pink. */
export function drawReferenceTag(ctx, w, dpr, app) {
  if (!app || !app.referenceName) return;
  ctx.save();
  ctx.font = font(dpr, 10);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = `rgb(${COLORS.reference.join(",")})`;
  ctx.fillText(`Reference: ${app.referenceName}`, w / 2, 4 * dpr);
  ctx.restore();
}

/**
 * The frame's preview picture as a canvas, built once per frame and shared by
 * every scope that shows it (the canvas is cached on the frame object).
 */
export function previewCanvasOf(frame) {
  const p = frame && frame.preview;
  if (!p) return null;
  if (frame._previewCanvas) return frame._previewCanvas;
  const c = document.createElement("canvas");
  c.width = p.width;
  c.height = p.height;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(p.width, p.height);
  for (let i = 0, o = 0; i < p.width * p.height * 3; i += 3, o += 4) {
    img.data[o] = p.rgb[i];
    img.data[o + 1] = p.rgb[i + 1];
    img.data[o + 2] = p.rgb[i + 2];
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  frame._previewCanvas = c;
  return c;
}

/** Split text into lines that fit `width` with the context's current font. */
export function wrapText(ctx, text, width) {
  const words = text.split(" ");
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > width && line) {
      lines.push(line);
      line = word;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}
