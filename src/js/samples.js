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
  const buf = takeBuffers(n);
  const out = {
    matrix,
    n,
    total,
    width: frame.previewY.width,
    height: frame.previewY.height,
    y: buf.y.subarray(0, n),
    cb: buf.cb.subarray(0, n),
    cr: buf.cr.subarray(0, n),
    r: buf.r.subarray(0, n),
    g: buf.g.subarray(0, n),
    b: buf.b.subarray(0, n),
    idx: buf.idx.subarray(0, n),
    buf,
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

// Sample arrays are about 6 MB per frame for a 640 x 360 preview. Instead of
// allocating them for every frame (and leaving the rest to the garbage
// collector, which shows as the odd stutter), the arrays of a frame that is no
// longer used come back here (recycleSamples) and are filled again.
const spare = [];

function takeBuffers(n) {
  const i = spare.findIndex((b) => b.y.length >= n);
  if (i >= 0) return spare.splice(i, 1)[0];
  return {
    y: new Float32Array(n),
    cb: new Float32Array(n),
    cr: new Float32Array(n),
    r: new Float32Array(n),
    g: new Float32Array(n),
    b: new Float32Array(n),
    idx: new Uint32Array(n),
  };
}

/**
 * Give the sample arrays of a frame back for reuse. Only for a frame that
 * nothing looks at any more (not the current frame, not a snapshot).
 */
export function recycleSamples(frame) {
  const smp = frame && frame._samples;
  if (!smp) return;
  frame._samples = null;
  if (spare.length < 2) spare.push(smp.buf);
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

// BT.1886 as a table over 0..1.2 with linear interpolation: Math.pow for
// three channels of every pixel was half the time of the CIE diagram. The
// table is within 1e-5 of the exact curve.
const LIN_STEPS = 4096;
const LIN_MAX = 1.2;
const LIN = new Float32Array(LIN_STEPS + 2);
for (let i = 0; i <= LIN_STEPS + 1; i++) LIN[i] = Math.pow(Math.min(LIN_MAX, (i / LIN_STEPS) * LIN_MAX), 2.4);

/** Clamp to 0..1.2 and apply BT.1886 (gamma 2.4) to get linear light. */
export function toLinear(v) {
  if (v <= 0) return 0;
  if (v >= LIN_MAX) return LIN[LIN_STEPS];
  const x = (v / LIN_MAX) * LIN_STEPS;
  const i = x | 0;
  return LIN[i] + (LIN[i + 1] - LIN[i]) * (x - i);
}

/**
 * "Line" trace: every pixel is connected to its right-hand neighbour in the
 * picture, and the segment is drawn in the colours of its two ends. Each
 * segment carries the same weight whatever its length, so smooth areas give
 * bright, dense strokes and edges thin streaks, which shows how the colours in
 * the picture flow into each other. `pos(i, out)` puts sample i at out.x /
 * out.y (0..1, y up); `color(i, out)` gives its colour.
 */
export class LineTrace {
  render(w, h, smp, pos, color, gain = 1) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx = this.canvas.getContext("2d");
      this.image = this.ctx.createImageData(w, h);
      this.acc = new Float32Array(w * h * 4);
    }
    const acc = this.acc.fill(0);
    const n = smp.n;
    if (!this.px || this.px.length < n) {
      this.px = new Float32Array(n);
      this.py = new Float32Array(n);
      this.cr = new Float32Array(n * 3);
    }
    const PX = this.px, PY = this.py, CC = this.cr;
    const p = { x: 0, y: 0 };
    const c = { r: 0, g: 0, b: 0 };
    const width = smp.width;
    const idx = smp.idx;
    for (let i = 0; i < n; i++) {
      if (((idx[i] / width) | 0) & 1) continue; // odd rows are skipped below
      pos(i, p);
      PX[i] = p.x * w;
      PY[i] = (1 - p.y) * h;
      color(i, c);
      const m = Math.max(c.r, c.g, c.b, 1e-3);
      CC[i * 3] = c.r / m;
      CC[i * 3 + 1] = c.g / m;
      CC[i * 3 + 2] = c.b / m;
    }
    for (let i = 0; i + 1 < n; i++) {
      const a = idx[i];
      // Every other picture row is enough for the look and halves the work.
      if (((a / width) | 0) & 1) continue;
      const x0 = PX[i], y0 = PY[i];
      const c3 = i * 3;
      const r0 = CC[c3], g0 = CC[c3 + 1], b0 = CC[c3 + 2];
      // Only real neighbours: the next sample in the same picture row.
      if (idx[i + 1] !== a + 1 || (a + 1) % width === 0) {
        const gx = x0 | 0, gy = y0 | 0;
        if (gx >= 0 && gy >= 0 && gx < w && gy < h) {
          const k = (gy * w + gx) * 4;
          acc[k] += 1; acc[k + 1] += r0; acc[k + 2] += g0; acc[k + 3] += b0;
        }
        continue;
      }
      const dx = PX[i + 1] - x0, dy = PY[i + 1] - y0;
      const adx = dx < 0 ? -dx : dx, ady = dy < 0 ? -dy : dy;
      const steps = Math.max(1, Math.ceil(adx > ady ? adx : ady));
      const wt = 1 / steps;
      const dr = (CC[c3 + 3] - r0) * wt, dg = (CC[c3 + 4] - g0) * wt, db = (CC[c3 + 5] - b0) * wt;
      const sx = dx * wt, sy = dy * wt;
      let x = x0, y = y0, r = r0, g = g0, bb = b0;
      for (let st = 0; st <= steps; st++) {
        const gx = x | 0, gy = y | 0;
        if (gx >= 0 && gy >= 0 && gx < w && gy < h) {
          const k = (gy * w + gx) * 4;
          acc[k] += wt; acc[k + 1] += wt * r; acc[k + 2] += wt * g; acc[k + 3] += wt * bb;
        }
        x += sx; y += sy; r += dr; g += dg; bb += db;
      }
    }
    let max = 0;
    for (let k = 0; k < acc.length; k += 4) if (acc[k] > max) max = acc[k];
    // Log tone mapping with a gentle curve, so even a single thin line shows
    // while dense areas glow without clipping to one flat colour.
    const K = 40;
    const lmax = Math.log1p(Math.max(1, max) * K);
    const out = this.image.data;
    for (let k = 0; k < acc.length; k += 4) {
      const v = acc[k];
      if (v <= 0) {
        out[k + 3] = 0;
        continue;
      }
      const level = Math.min(1, Math.pow(Math.log1p(v * K) / lmax, 0.55) * gain * 1.15);
      // Dense areas also get lighter, towards white, as in a glowing trace.
      const white = Math.max(0, level - 0.8) * 2.5;
      out[k] = (30 + (acc[k + 1] / v) * 225) * (1 - white) + 255 * white;
      out[k + 1] = (30 + (acc[k + 2] / v) * 225) * (1 - white) + 255 * white;
      out[k + 2] = (30 + (acc[k + 3] / v) * 225) * (1 - white) + 255 * white;
      out[k + 3] = 255 * level;
    }
    this.ctx.putImageData(this.image, 0, 0);
    return this.canvas;
  }
}
