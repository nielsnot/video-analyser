// A per-frame set of pixel samples (the preview grid, 640 pixels wide) shared
// by the colour scopes. Only pixels inside the regions / qualifier are kept.

import { MASK } from "./frame.js";
import { MATRICES } from "./scopes/common.js";

/** Data a scope needs to use `getSamples`. */
export const SAMPLE_MASK = MASK.PREVIEW_Y | MASK.PREVIEW_C | MASK.PREVIEW_SEL;

/**
 * Samples of a frame, cached on the frame object.
 * y, cb, cr: 10-bit codes. r, g, b: normalised R'G'B' (0 = 0 %, 1 = 100 %, unclamped).
 * idx: index of the sample in the preview grid (for picture-shaped scopes).
 */
export function getSamples(frame, matrix) {
  if (!frame || !frame.previewY || !frame.previewC) return null;
  if (frame._samples && frame._samples.matrix === matrix) return frame._samples;
  const Y = frame.previewY.values;
  const C = frame.previewC.values;
  const S = frame.previewSel ? frame.previewSel.values : null;
  const total = Y.length;
  let n = 0;
  if (S) for (let i = 0; i < total; i++) n += S[i];
  else n = total;

  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const kg = 1 - kr - kb;
  const out = {
    matrix,
    n,
    total,
    width: frame.previewY.width,
    height: frame.previewY.height,
    y: new Float32Array(n),
    cb: new Float32Array(n),
    cr: new Float32Array(n),
    r: new Float32Array(n),
    g: new Float32Array(n),
    b: new Float32Array(n),
    idx: new Uint32Array(n),
  };
  let j = 0;
  for (let i = 0; i < total; i++) {
    if (S && !S[i]) continue;
    const y = Y[i], cb = C[i * 2], cr = C[i * 2 + 1];
    const yn = (y - 64) / 876, pb = (cb - 512) / 896, pr = (cr - 512) / 896;
    const r = yn + 2 * (1 - kr) * pr;
    const b = yn + 2 * (1 - kb) * pb;
    out.y[j] = y;
    out.cb[j] = cb;
    out.cr[j] = cr;
    out.r[j] = r;
    out.b[j] = b;
    out.g[j] = (yn - kr * r - kb * b) / kg;
    out.idx[j] = i;
    j++;
  }
  frame._samples = out;
  return out;
}

/** Vectorscope angle (degrees, counter-clockwise from +Cb) of a chroma pair. */
export function hueAngle(cb, cr) {
  const a = (Math.atan2(cr - 512, cb - 512) * 180) / Math.PI;
  return a < 0 ? a + 360 : a;
}

/** Smallest signed difference between two angles in degrees. */
export function angleDiff(a, b) {
  return ((a - b + 540) % 360) - 180;
}

/**
 * Point density on a grid, drawn as an image. `map(i, out)` puts the grid
 * position of sample i in out.x / out.y (0..1, y up) and returns false to skip
 * it. With `color(i, out)` the bins show the average colour of their samples.
 */
export class Density {
  render(w, h, n, map, color = null, gain = 1) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx = this.canvas.getContext("2d");
      this.image = this.ctx.createImageData(w, h);
      this.counts = new Float32Array(w * h);
      this.sums = new Float32Array(w * h * 3);
    }
    const counts = this.counts.fill(0);
    const sums = color ? this.sums.fill(0) : null;
    const p = { x: 0, y: 0 };
    const c = { r: 0, g: 0, b: 0 };
    for (let i = 0; i < n; i++) {
      if (!map(i, p)) continue;
      const gx = Math.floor(p.x * w);
      const gy = Math.floor((1 - p.y) * h);
      if (gx < 0 || gy < 0 || gx >= w || gy >= h) continue;
      const k = gy * w + gx;
      counts[k] += 1;
      if (sums) {
        color(i, c);
        sums[k * 3] += c.r;
        sums[k * 3 + 1] += c.g;
        sums[k * 3 + 2] += c.b;
      }
    }
    let max = 0;
    for (let k = 0; k < counts.length; k++) if (counts[k] > max) max = counts[k];
    const px = this.image.data;
    const lmax = Math.log1p(Math.max(2, max));
    for (let k = 0, o = 0; k < counts.length; k++, o += 4) {
      const v = counts[k];
      if (!v) {
        px[o + 3] = 0;
        continue;
      }
      if (sums) {
        // Average colour, normalised to full brightness so dark colours stay visible.
        const r = sums[k * 3] / v, g = sums[k * 3 + 1] / v, b = sums[k * 3 + 2] / v;
        const m = Math.max(r, g, b, 1e-3);
        px[o] = 50 + (r / m) * 205;
        px[o + 1] = 50 + (g / m) * 205;
        px[o + 2] = 50 + (b / m) * 205;
      } else {
        px[o] = 225;
        px[o + 1] = 230;
        px[o + 2] = 225;
      }
      px[o + 3] = Math.min(255, (60 + (195 * Math.log1p(v)) / lmax) * gain);
    }
    this.ctx.putImageData(this.image, 0, 0);
    return this.canvas;
  }
}

/**
 * Draw a density image with a little dilation, so isolated points (flat test
 * patterns, single colours) show as visible dots rather than sub-pixel specks.
 */
export function drawDensity(ctx, img, x, y, w, h, dpr) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalCompositeOperation = "lighten";
  const d = 0.9 * dpr;
  for (const [ox, oy] of [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]]) ctx.drawImage(img, x + ox, y + oy, w, h);
  ctx.restore();
}

/** Clamp to 0..1 and apply BT.1886 (gamma 2.4) to get linear light. */
export const toLinear = (v) => (v <= 0 ? 0 : Math.pow(Math.min(v, 1.2), 2.4));
