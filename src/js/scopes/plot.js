// Helpers for x/y plots (scatter scopes, line plot).

import { COLORS, font } from "./common.js";

export function plotRect(w, h, dpr, m = {}) {
  const left = (m.left ?? 46) * dpr, right = (m.right ?? 12) * dpr;
  const top = (m.top ?? 10) * dpr, bottom = (m.bottom ?? 26) * dpr;
  return { x: left, y: top, w: Math.max(1, w - left - right), h: Math.max(1, h - top - bottom) };
}

/** Square plot rect centred in the available space. */
export function squareRect(w, h, dpr, m = {}) {
  const r = plotRect(w, h, dpr, m);
  const s = Math.min(r.w, r.h);
  return { x: r.x + (r.w - s) / 2, y: r.y + (r.h - s) / 2, w: s, h: s };
}

export const px = (r, v, lo, hi) => r.x + ((v - lo) / (hi - lo)) * r.w;
export const py = (r, v, lo, hi) => r.y + r.h - ((v - lo) / (hi - lo)) * r.h;

/** Grid lines with labels. axis = "x" (vertical lines, labels below) or "y". */
export function grid(ctx, r, axis, values, lo, hi, fmt, dpr, strong = []) {
  ctx.save();
  ctx.font = font(dpr, 10);
  ctx.fillStyle = COLORS.label;
  for (const v of values) {
    const s = strong.includes(v);
    ctx.strokeStyle = s ? COLORS.gridLimit : COLORS.gridMajor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (axis === "x") {
      const x = Math.round(px(r, v, lo, hi)) + 0.5;
      ctx.moveTo(x, r.y);
      ctx.lineTo(x, r.y + r.h);
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(fmt(v), x, r.y + r.h + 5 * dpr);
    } else {
      const y = Math.round(py(r, v, lo, hi)) + 0.5;
      ctx.moveTo(r.x, y);
      ctx.lineTo(r.x + r.w, y);
      ctx.stroke();
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(fmt(v), r.x - 6 * dpr, y);
    }
  }
  ctx.restore();
}

/** Axis title. */
export function axisTitle(ctx, r, axis, text, dpr) {
  ctx.save();
  ctx.font = font(dpr, 10);
  ctx.fillStyle = COLORS.label;
  if (axis === "x") {
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(text, r.x + r.w, r.y + r.h - 3 * dpr);
  } else {
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(text, r.x + 4 * dpr, r.y + 3 * dpr);
  }
  ctx.restore();
}

/** Rectangle in data coordinates. */
export function dataBox(ctx, r, [x0, x1], [y0, y1], xr, yr, style, dash = null, dpr = 1) {
  const a = px(r, x0, xr[0], xr[1]), b = px(r, x1, xr[0], xr[1]);
  const c = py(r, y1, yr[0], yr[1]), d = py(r, y0, yr[0], yr[1]);
  ctx.save();
  ctx.strokeStyle = style;
  ctx.lineWidth = 1.25 * dpr;
  if (dash) ctx.setLineDash(dash.map((v) => v * dpr));
  ctx.strokeRect(Math.round(a) + 0.5, Math.round(c) + 0.5, Math.round(b - a), Math.round(d - c));
  ctx.restore();
}

export const pct = (v) => (v < 0 ? `−${-v}%` : `${v}%`);

/** Small text box in a corner of the canvas. lines: [label, value, warn?]. */
export function infoBox(ctx, w, dpr, lines, corner = "tl") {
  if (!lines.length) return;
  ctx.save();
  ctx.font = font(dpr, 11);
  const lh = 16 * dpr, pad = 7 * dpr;
  const lw = Math.max(...lines.map((l) => ctx.measureText(l[0]).width));
  const vw = Math.max(...lines.map((l) => ctx.measureText(l[1]).width));
  const bw = pad * 3 + lw + vw, bh = pad * 2 + lines.length * lh - 3 * dpr;
  const x = corner === "tr" ? w - bw - 6 * dpr : 6 * dpr;
  const y = 6 * dpr;
  ctx.fillStyle = "rgba(20,20,20,0.85)";
  ctx.fillRect(x, y, bw, bh);
  ctx.textBaseline = "middle";
  lines.forEach(([label, value, warn], i) => {
    const cy = y + pad + i * lh + 5 * dpr;
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "left";
    ctx.fillText(label, x + pad, cy);
    ctx.fillStyle = warn ? COLORS.warn : "#e0e0e0";
    ctx.textAlign = "right";
    ctx.fillText(value, x + bw - pad, cy);
  });
  ctx.restore();
}
