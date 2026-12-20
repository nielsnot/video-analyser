// Colour chart for matching cameras. The chart (any grid of uniform patches)
// is found in the picture automatically and followed, or placed by dragging
// its corners. Snap the chart on camera A, switch to camera B, and every live
// patch is compared with the same patch in the snap: colour vectors show where
// each patch has to go, a tone plot compares the levels, and written
// instructions say what to change (exposure, contrast, black and white level,
// white balance, saturation, hue per colour). The live chart can also be
// compared with the published ColorChecker Classic values instead of a snap.

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, rgbToYcc, previewCanvasOf, wrapText, TEXT } from "./common.js";
import { rgbToLab, deltaE2000 } from "../colormath.js";
import { targets } from "./vectorscope.js";
import { SnapStrip, signed } from "./snapstrip.js";

// ColorChecker Classic (post-2014 formulation), published sRGB values.
const CC24 = [
  ["Dark skin", 115, 82, 68], ["Light skin", 194, 150, 130], ["Blue sky", 98, 122, 157], ["Foliage", 87, 108, 67],
  ["Blue flower", 133, 128, 177], ["Bluish green", 103, 189, 170], ["Orange", 214, 126, 44], ["Purplish blue", 80, 91, 166],
  ["Moderate red", 193, 90, 99], ["Purple", 94, 60, 108], ["Yellow green", 157, 188, 64], ["Orange yellow", 224, 163, 46],
  ["Blue", 56, 61, 150], ["Green", 70, 148, 73], ["Red", 175, 54, 60], ["Yellow", 231, 199, 31],
  ["Magenta", 187, 86, 149], ["Cyan", 8, 133, 161], ["White 9.5", 243, 243, 242], ["Neutral 8", 200, 200, 200],
  ["Neutral 6.5", 160, 160, 160], ["Neutral 5", 122, 122, 121], ["Neutral 3.5", 85, 85, 85], ["Black 2", 52, 52, 52],
];
const DEFAULT_CORNERS = [[0.2, 0.25], [0.8, 0.25], [0.8, 0.75], [0.2, 0.75]];
/** Look for the chart every this many frames while following. */
const FIND_EVERY = 12;
const pct = (y) => ((y - 64) / 876) * 100;

/** Bilinear point inside the quad (u, v in 0..1). */
function quad(c, u, v) {
  const top = [c[0][0] + (c[1][0] - c[0][0]) * u, c[0][1] + (c[1][1] - c[0][1]) * u];
  const bot = [c[3][0] + (c[2][0] - c[3][0]) * u, c[3][1] + (c[2][1] - c[3][1]) * u];
  return [top[0] + (bot[0] - top[0]) * v, top[1] + (bot[1] - top[1]) * v];
}

// ---------- finding the chart ----------

/**
 * Find a chart: a grid of uniform, similar-sized, roughly rectangular patches.
 * Works on the preview picture; returns { corners, cols, rows } (corners of
 * the patch area, normalised) or null.
 */
export function findChart(preview) {
  const { width: W, height: H, rgb } = preview;
  // A lightly blurred copy, so sensor noise doesn't break up the patches.
  const n = W * H;
  const lum = new Float32Array(n * 3);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      for (let c = 0; c < 3; c++) {
        let t = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) t += rgb[((y + dy) * W + x + dx) * 3 + c];
        lum[i * 3 + c] = t / 9;
      }
    }
  }
  const close = (a, b) =>
    Math.abs(lum[a * 3] - lum[b * 3]) < 7 && Math.abs(lum[a * 3 + 1] - lum[b * 3 + 1]) < 7 && Math.abs(lum[a * 3 + 2] - lum[b * 3 + 2]) < 7;
  // Regions of similar colour; each region's mean colour must also stay close
  // to its seed, so slow gradients don't become one region.
  const label = new Int32Array(n).fill(-1);
  const regions = [];
  const stack = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    const sx = s % W, sy = (s - sx) / W;
    if (label[s] >= 0 || sx === 0 || sy === 0 || sx === W - 1 || sy === H - 1) continue;
    const id = regions.length;
    let top = 0;
    stack[top++] = s;
    label[s] = id;
    let count = 0, x0 = sx, x1 = sx, y0 = sy, y1 = sy, sumX = 0, sumY = 0;
    const seed = [lum[s * 3], lum[s * 3 + 1], lum[s * 3 + 2]];
    while (top) {
      const k = stack[--top];
      const kx = k % W, ky = (k - kx) / W;
      count++;
      sumX += kx;
      sumY += ky;
      if (kx < x0) x0 = kx; if (kx > x1) x1 = kx; if (ky < y0) y0 = ky; if (ky > y1) y1 = ky;
      for (const j of [k + 1, k - 1, k + W, k - W]) {
        const jx = j % W, jy = (j - jx) / W;
        if (label[j] >= 0 || jx === 0 || jy === 0 || jx === W - 1 || jy === H - 1) continue;
        if (!close(k, j)) continue;
        if (Math.abs(lum[j * 3] - seed[0]) > 22 || Math.abs(lum[j * 3 + 1] - seed[1]) > 22 || Math.abs(lum[j * 3 + 2] - seed[2]) > 22) continue;
        label[j] = id;
        stack[top++] = j;
      }
    }
    regions.push({ count, x0, x1, y0, y1, cx: sumX / count, cy: sumY / count });
  }
  // Patch candidates: not too small or large, well filled, not too stretched.
  const cands = regions.filter((r) => {
    const bw = r.x1 - r.x0 + 1, bh = r.y1 - r.y0 + 1;
    const fill = r.count / (bw * bh);
    const aspect = bw / bh;
    return r.count > n * 0.0003 && r.count < n * 0.06 && fill > 0.72 && aspect > 0.4 && aspect < 2.5;
  });
  if (cands.length < 6) return null;
  // The biggest family of similar-sized patches that lie close together.
  let best = null;
  for (const seed of cands) {
    const fam = cands.filter((c) => c.count > seed.count * 0.5 && c.count < seed.count * 2);
    const size = Math.sqrt(seed.count);
    // Keep those with a neighbour in the family at most ~2.2 patch sizes away.
    const near = fam.filter((c) => fam.some((d) => d !== c && Math.hypot(d.cx - c.cx, d.cy - c.cy) < size * 2.2));
    if (!best || near.length > best.length) best = near;
  }
  if (!best || best.length < 6) return null;
  const size = Math.sqrt(best.reduce((t, c) => t + c.count, 0) / best.length);
  // Columns and rows: cluster the centres.
  const cluster = (vals) => {
    const sorted = [...vals].sort((a, b) => a - b);
    const groups = [[sorted[0]]];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] > size * 0.5) groups.push([]);
      groups[groups.length - 1].push(sorted[i]);
    }
    return groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
  };
  const xs = cluster(best.map((c) => c.cx));
  const ys = cluster(best.map((c) => c.cy));
  const cols = xs.length, rows = ys.length;
  if (cols < 2 || rows < 2 || cols * rows > 400) return null;
  // Most grid cells must hold a patch.
  if (best.length < cols * rows * 0.6) return null;
  const px = (xs[cols - 1] - xs[0]) / (cols - 1), py = (ys[rows - 1] - ys[0]) / (rows - 1);
  const X0 = (xs[0] - px / 2) / W, X1 = (xs[cols - 1] + px / 2) / W;
  const Y0 = (ys[0] - py / 2) / H, Y1 = (ys[rows - 1] + py / 2) / H;
  return { cols, rows, corners: [[X0, Y0], [X1, Y0], [X1, Y1], [X0, Y1]] };
}

// ---------- measuring ----------

/** Per patch: R'G'B' (0..1), Lab, and the average Y (percent), Cb and Cr codes. */
function measure(frame, corners, cols, rows) {
  const p = frame.preview, Yv = frame.previewY, Cv = frame.previewC;
  const { width: W, height: H, rgb } = p;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let R = 0, G = 0, B = 0, y = 0, cb = 0, cr = 0, n = 0;
      for (let j = 0; j < 6; j++) {
        for (let i = 0; i < 6; i++) {
          const u = (c + 0.3 + (i / 5) * 0.4) / cols, v = (r + 0.3 + (j / 5) * 0.4) / rows;
          const [x, yy] = quad(corners, u, v);
          const px = Math.min(W - 1, Math.max(0, Math.round(x * W))), py = Math.min(H - 1, Math.max(0, Math.round(yy * H)));
          const k = py * W + px;
          R += rgb[k * 3]; G += rgb[k * 3 + 1]; B += rgb[k * 3 + 2];
          if (Yv && Cv) {
            y += Yv.values[k]; cb += Cv.values[k * 2]; cr += Cv.values[k * 2 + 1];
          }
          n++;
        }
      }
      const rgbN = [R / n / 255, G / n / 255, B / n / 255];
      out.push({ rgb: rgbN, lab: rgbToLab(...rgbN), y: Yv ? pct(y / n) : rgbN[0] * 21.26 + rgbN[1] * 71.52 + rgbN[2] * 7.22, cb: Cv ? cb / n : 512, cr: Cv ? cr / n : 512 });
    }
  }
  return out;
}

/** The published ColorChecker values as patches, for comparing with a "perfect" chart. */
function publishedPatches(matrix) {
  return CC24.map(([, r, g, b]) => {
    const rgb = [r / 255, g / 255, b / 255];
    const c = rgbToYcc(...rgb, matrix);
    return { rgb, lab: rgbToLab(...rgb), y: pct(c.y), cb: c.cb, cr: c.cr };
  });
}

// ---------- matching instructions ----------

const FAMILIES = [["Reds", 30], ["Yellows", 90], ["Greens", 140], ["Cyans", 200], ["Blues", 275], ["Magentas", 330]];
const labHue = ([, a, b]) => ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
const chromaOf = ([, a, b]) => Math.hypot(a, b);
/** Saturation as a camera sees it: chroma relative to lightness, so exposure doesn't change it. */
const satOf = ([L, a, b]) => Math.hypot(a, b) / Math.max(L, 5);
const hueDiff = (a, b) => ((a - b + 540) % 360) - 180;
const toLinear = (pc) => Math.pow(Math.max(0.001, pc / 100), 2.4);

/**
 * Compare live patches with target patches. Returns overall numbers and a
 * list of { topic, text, size } instructions (size: 0 small, 1 notable, 2 large).
 */
export function matchAdvice(target, measured) {
  let live = measured;
  const n = Math.min(target.length, live.length);
  const de = [];
  for (let i = 0; i < n; i++) de.push(deltaE2000(live[i].lab, target[i].lab));
  const avgDe = de.reduce((a, b) => a + b, 0) / n;
  const out = [];
  const say = (topic, text, size) => out.push({ topic, text, size });

  // Tone: exposure from the mid-tones, then contrast, blacks and whites.
  const idx = [...Array(n).keys()];
  const mids = idx.filter((i) => target[i].y > 15 && target[i].y < 85);
  const stops = mids.length ? mids.reduce((t, i) => t + Math.log2(toLinear(live[i].y) / toLinear(target[i].y)), 0) / mids.length : 0;
  if (Math.abs(stops) >= 0.08) {
    say("Exposure", `The picture is ${Math.abs(stops).toFixed(1)} stop ${stops < 0 ? "darker" : "brighter"}: ${stops < 0 ? "open up" : "close down"} by about ${Math.abs(stops).toFixed(1)} stop (iris, ND, shutter or gain).`, Math.abs(stops) > 0.33 ? 2 : 1);
  } else say("Exposure", "Exposure matches.", 0);
  // Contrast: slope of live against target levels.
  const mx = idx.reduce((t, i) => t + target[i].y, 0) / n, my = idx.reduce((t, i) => t + live[i].y, 0) / n;
  let sxx = 0, sxy = 0;
  for (const i of idx) {
    sxx += (target[i].y - mx) ** 2;
    sxy += (target[i].y - mx) * (live[i].y - my);
  }
  const slope = sxx > 1e-6 ? sxy / sxx : 1;
  const contrast = (slope - 1) * 100;
  if (Math.abs(contrast) >= 4) {
    say("Contrast", `Contrast is ${Math.abs(contrast).toFixed(0)}% ${contrast > 0 ? "higher" : "lower"}: ${contrast > 0 ? "lower" : "raise"} contrast (or use a ${contrast > 0 ? "flatter" : "steeper"} gamma / picture profile).`, Math.abs(contrast) > 10 ? 2 : 1);
  }
  const darkest = idx.reduce((a, i) => (target[i].y < target[a].y ? i : a), 0);
  const brightest = idx.reduce((a, i) => (target[i].y > target[a].y ? i : a), 0);
  const blackDiff = live[darkest].y - target[darkest].y;
  const whiteDiff = live[brightest].y - target[brightest].y;
  if (Math.abs(blackDiff) >= 1.5) {
    say("Blacks", `The darkest patch is ${Math.abs(blackDiff).toFixed(1)}% ${blackDiff > 0 ? "higher (lifted)" : "lower (crushed)"}: ${blackDiff > 0 ? "lower" : "raise"} the black level (pedestal / lift) by about ${Math.abs(blackDiff).toFixed(1)}%.`, Math.abs(blackDiff) > 4 ? 2 : 1);
  }
  if (Math.abs(whiteDiff) >= 2) {
    say("Whites", `The brightest patch is ${Math.abs(whiteDiff).toFixed(1)}% ${whiteDiff > 0 ? "higher" : "lower"}: ${whiteDiff > 0 ? "lower" : "raise"} the highlights / white level by about ${Math.abs(whiteDiff).toFixed(1)}%.`, Math.abs(whiteDiff) > 6 ? 2 : 1);
  }

  // White balance from the neutral patches.
  const neutrals = idx.filter((i) => chromaOf(target[i].lab) < 8 && target[i].y > 8);
  if (neutrals.length) {
    const da = neutrals.reduce((t, i) => t + live[i].lab[1] - target[i].lab[1], 0) / neutrals.length;
    const db = neutrals.reduce((t, i) => t + live[i].lab[2] - target[i].lab[2], 0) / neutrals.length;
    if (Math.abs(db) >= 1) {
      say("White balance", `Greys are ${db < 0 ? "cooler (bluer)" : "warmer (yellower)"} (b* ${signed(db)}): ${db < 0 ? "warm up: set a higher white balance (more Kelvin)" : "cool down: set a lower white balance (fewer Kelvin)"}.`, Math.abs(db) > 3 ? 2 : 1);
    }
    if (Math.abs(da) >= 1) {
      say("Tint", `Greys lean ${da > 0 ? "magenta" : "green"} (a* ${signed(da)}): add ${da > 0 ? "green" : "magenta"} (tint ${da > 0 ? "towards green" : "towards magenta"}).`, Math.abs(da) > 3 ? 2 : 1);
    }
    if (Math.abs(db) < 1 && Math.abs(da) < 1) say("White balance", "White balance matches.", 0);
    // Different colour casts in shadows and highlights.
    if (neutrals.length >= 3) {
      const sorted = [...neutrals].sort((a, b) => target[a].y - target[b].y);
      const half = Math.floor(sorted.length / 2);
      const castB = (list) => list.reduce((t, i) => t + live[i].lab[2] - target[i].lab[2], 0) / list.length;
      const lo = castB(sorted.slice(0, half)), hi = castB(sorted.slice(-half));
      if (Math.abs(lo - hi) >= 2) {
        say("Shadows", `The colour cast differs between shadows (b* ${signed(lo)}) and highlights (b* ${signed(hi)}): balance the shadows separately (black balance or lift colour).`, 1);
      }
    }
  } else {
    say("White balance", "No grey patches found: white balance can't be judged on its own.", 0);
  }

  // Saturation and hue of the coloured patches, judged after taking the grey
  // patches' colour cast out (the white balance is fixed first), so a cast
  // doesn't look like a saturation or hue change.
  let castA = 0, castB = 0;
  if (neutrals.length) {
    castA = neutrals.reduce((t, i) => t + (live[i].lab[1] - target[i].lab[1]) / Math.max(live[i].lab[0], 5), 0) / neutrals.length;
    castB = neutrals.reduce((t, i) => t + (live[i].lab[2] - target[i].lab[2]) / Math.max(live[i].lab[0], 5), 0) / neutrals.length;
  }
  const corrected = live.map((p) => ({ ...p, lab: [p.lab[0], p.lab[1] - castA * p.lab[0], p.lab[2] - castB * p.lab[0]] }));
  const chromatic = idx.filter((i) => chromaOf(target[i].lab) >= 15);
  if (chromatic.length) {
    live = corrected;
    const ratios = chromatic.map((i) => satOf(live[i].lab) / satOf(target[i].lab)).sort((a, b) => a - b);
    const ratio = ratios[Math.floor(ratios.length / 2)];
    const satPct = (ratio - 1) * 100;
    if (Math.abs(satPct) >= 5) {
      say("Saturation", `Colours are ${Math.abs(satPct).toFixed(0)}% ${satPct > 0 ? "more" : "less"} saturated: ${satPct > 0 ? "lower" : "raise"} saturation by about ${Math.abs((1 - 1 / ratio) * 100).toFixed(0)}%.`, Math.abs(satPct) > 12 ? 2 : 1);
    } else say("Saturation", "Saturation matches.", 0);
    // Per colour family: hue rotation and saturation beyond the overall change.
    FAMILIES.forEach(([name, centre], f) => {
      const members = chromatic.filter((i) => {
        const h = labHue(target[i].lab);
        return FAMILIES.every(([, c2]) => Math.abs(hueDiff(h, centre)) <= Math.abs(hueDiff(h, c2)));
      });
      if (!members.length) return;
      const dh = members.reduce((t, i) => t + hueDiff(labHue(live[i].lab), labHue(target[i].lab)), 0) / members.length;
      const fr = members.reduce((t, i) => t + satOf(live[i].lab) / satOf(target[i].lab), 0) / members.length / ratio;
      const parts = [];
      if (Math.abs(dh) >= 4) {
        const towards = FAMILIES[(f + (dh > 0 ? 1 : 5)) % 6][0].toLowerCase();
        const back = FAMILIES[(f + (dh > 0 ? 5 : 1)) % 6][0].toLowerCase();
        parts.push(`lean ${Math.abs(dh).toFixed(0)}° towards ${towards}: shift their hue towards ${back}`);
      }
      if (Math.abs(fr - 1) >= 0.1) {
        parts.push(`are ${Math.abs((fr - 1) * 100).toFixed(0)}% ${fr > 1 ? "more" : "less"} saturated than the rest: ${fr > 1 ? "lower" : "raise"} their saturation`);
      }
      if (parts.length) say(name, `${name} ${parts.join("; they ")}.`, Math.abs(dh) > 8 || Math.abs(fr - 1) > 0.2 ? 2 : 1);
    });
  }
  return { de, avgDe, maxDe: Math.max(...de), stops, contrast, slope, intercept: my - slope * mx, advice: out };
}

// ---------- drawing ----------

/** Colour vectors: every patch in the Cb/Cr plane, an arrow from live to target. */
function drawVectors(ctx, r, target, live, dpr, matrix) {
  ctx.save();
  ctx.fillStyle = "#050505";
  ctx.fillRect(r.x, r.y, r.w, r.h);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2 + 6 * dpr;
  let maxR = 40;
  for (const p of [...target, ...live]) maxR = Math.max(maxR, Math.hypot(p.cb - 512, p.cr - 512));
  const R = Math.min(r.w, r.h - 14 * dpr) / 2 - 10 * dpr;
  const k = R / (maxR * 1.1);
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = dpr;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
  ctx.stroke();
  // Colour directions.
  ctx.font = font(dpr, 9);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = COLORS.label;
  for (const t of targets(matrix, 0.75)) {
    const l = Math.hypot(t.cb, t.cr) || 1;
    ctx.fillText(t.name, cx + (t.cb / l) * (R + 2 * dpr) * 0.92, cy - (t.cr / l) * (R + 2 * dpr) * 0.92);
  }
  const col = (p) => `rgb(${p.rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)).join(",")})`;
  for (let i = 0; i < Math.min(target.length, live.length); i++) {
    const tx = cx + (target[i].cb - 512) * k, ty = cy - (target[i].cr - 512) * k;
    const lx = cx + (live[i].cb - 512) * k, ly = cy - (live[i].cr - 512) * k;
    const len = Math.hypot(tx - lx, ty - ly);
    // Target: ring in the target's colour.
    ctx.strokeStyle = col(target[i]);
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.arc(tx, ty, 4.5 * dpr, 0, Math.PI * 2);
    ctx.stroke();
    // Arrow from live to target.
    if (len > 3 * dpr) {
      const ux = (tx - lx) / len, uy = (ty - ly) / len;
      const ex = tx - ux * 5 * dpr, ey = ty - uy * 5 * dpr;
      ctx.strokeStyle = "rgba(240,240,234,0.85)";
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(ex, ey);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * 5 * dpr - uy * 3 * dpr, ey - uy * 5 * dpr + ux * 3 * dpr);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * 5 * dpr + uy * 3 * dpr, ey - uy * 5 * dpr - ux * 3 * dpr);
      ctx.stroke();
    }
    // Live: filled dot.
    ctx.fillStyle = col(live[i]);
    ctx.beginPath();
    ctx.arc(lx, ly, 3 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.font = font(dpr, 10);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#d8d8d2";
  ctx.fillText("Colour: now → target ring", r.x + 6 * dpr, r.y + 4 * dpr);
  ctx.restore();
}

/** Tone plot: live level against target level per patch. */
function drawTone(ctx, r, target, live, fit, dpr) {
  ctx.save();
  ctx.fillStyle = "#050505";
  ctx.fillRect(r.x, r.y, r.w, r.h);
  const pad = { l: 30 * dpr, r: 8 * dpr, t: 18 * dpr, b: 18 * dpr };
  const x0 = r.x + pad.l, x1 = r.x + r.w - pad.r, y0 = r.y + r.h - pad.b, y1 = r.y + pad.t;
  const X = (v) => x0 + (Math.max(-5, Math.min(110, v)) / 105) * (x1 - x0);
  const Y = (v) => y0 - (Math.max(-5, Math.min(110, v)) / 105) * (y0 - y1);
  ctx.font = font(dpr, 9);
  ctx.fillStyle = COLORS.label;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of [0, 25, 50, 75, 100]) {
    ctx.strokeStyle = v === 0 || v === 100 ? COLORS.gridMajor : COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(x0, Y(v)); ctx.lineTo(x1, Y(v));
    ctx.moveTo(X(v), y0); ctx.lineTo(X(v), y1);
    ctx.stroke();
    ctx.fillText(`${v}`, x0 - 4 * dpr, Y(v));
  }
  // Identical levels.
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.beginPath();
  ctx.moveTo(X(0), Y(0)); ctx.lineTo(X(105), Y(105));
  ctx.stroke();
  // Fitted line through the live levels.
  ctx.strokeStyle = COLORS.warn;
  ctx.setLineDash([4 * dpr, 3 * dpr]);
  ctx.beginPath();
  ctx.moveTo(X(0), Y(fit.intercept)); ctx.lineTo(X(105), Y(fit.intercept + fit.slope * 105));
  ctx.stroke();
  ctx.setLineDash([]);
  for (let i = 0; i < Math.min(target.length, live.length); i++) {
    const x = X(target[i].y), yl = Y(live[i].y), yt = Y(target[i].y);
    ctx.strokeStyle = "rgba(240,240,234,0.5)";
    ctx.beginPath(); ctx.moveTo(x, yl); ctx.lineTo(x, yt); ctx.stroke();
    ctx.fillStyle = `rgb(${live[i].rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)).join(",")})`;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.beginPath(); ctx.arc(x, yl, 3 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.fillStyle = "#d8d8d2";
  ctx.font = font(dpr, 10);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("Levels %: now ↑, target →", r.x + 6 * dpr, r.y + 4 * dpr);
  ctx.restore();
}


export default {
  id: "colorchart",
  graticule: true,
  name: "Colour chart",
  help: "For matching cameras. Point camera A at a chart with coloured and grey patches (any chart, any number of patches). The chart is found automatically and followed (or drag the four corners yourself). Press Store chart, then switch to camera B: every live patch is compared with the same patch in the stored chart (A, B, ...; click one to compare with it, right-click to remove it). The colour plot shows an arrow per patch from where camera B puts it to where camera A had it; the level plot compares the brightness of every patch; the instructions say what to change, starting with exposure and white balance. The numbers in the patches are the Delta E 2000 differences. You can also compare with the published ColorChecker Classic values.",
  hint: "Drag a white corner to place the grid by hand · click a stored chart (A, B, …) to compare with it, right-click to remove it",
  defaults: { compare: "snap", follow: true, cols: 6, rows: 4, labels: "de", corners: DEFAULT_CORNERS, vectors: true, tone: true, advice: true },
  options: [
    { key: "compare", label: "Compare with", type: "select", choices: [["snap", "A stored chart (camera matching)"], ["published", "Published ColorChecker Classic values (6 × 4)"]] },
    { key: "follow", label: "Find and follow the chart automatically", type: "check" },
    { key: "cols", label: "Columns", type: "range", min: 2, max: 20, step: 1, when: (s) => !s.follow },
    { key: "rows", label: "Rows", type: "range", min: 2, max: 20, step: 1, when: (s) => !s.follow },
    { key: "labels", label: "Patch labels", type: "select", choices: [["de", "Delta E"], ["none", "None"]] },
    { key: "vectors", label: "Show colour vectors", type: "check" },
    { key: "tone", label: "Show levels", type: "check" },
    { key: "advice", label: "Show instructions", type: "check" },
    { label: "Remove all stored charts", type: "action", run: (p, app) => { p.state.strip.clear(); app.dirty = true; } },
    { label: "Reset grid position", type: "action", run: (p, app) => { p.settings.corners = DEFAULT_CORNERS.map((c) => [...c]); app.layout.settingsChanged(p); } },
  ],

  needs() {
    return MASK.PREVIEW | MASK.PREVIEW_Y | MASK.PREVIEW_C;
  },

  create() {
    return { strip: new SnapStrip(), frameCount: 0, lastFound: null };
  },

  pointer(kind, e, panel, app) {
    const st = panel.state, s = panel.settings;
    if (st.strip.pointer(kind, e, () => takeSnap(st, s, app), (id) => {
      if (id === "find") runFind(panel, app, true);
      if (id === "follow") {
        s.follow = !s.follow;
        app.layout.settingsChanged(panel);
      }
    })) return true;
    const r = st.rect;
    if (!r) return false;
    const nx = (e.x - r.x) / r.w, ny = (e.y - r.y) / r.h;
    if (kind === "down" && e.button === 0) {
      const g = activeGrid(s, st);
      const tol = (14 * st.dpr) / Math.min(r.w, r.h);
      const i = g.corners.findIndex(([x, y]) => Math.hypot(x - nx, y - ny) < tol * 1.5);
      if (i < 0) return false;
      st.dragCorner = i;
      // Placing the grid by hand stops the automatic following; it starts
      // from the grid that was being followed.
      if (s.follow) {
        s.follow = false;
        s.corners = g.corners.map((c) => [...c]);
        if (s.compare !== "published") {
          s.cols = g.cols;
          s.rows = g.rows;
        }
        app.notify("Following the chart is off while you place the grid yourself. Turn it on again with Follow.");
      }
      return true;
    }
    const corners = s.corners || DEFAULT_CORNERS;
    if (st.dragCorner == null) return false;
    s.corners = corners.map((c, j) => (j === st.dragCorner ? [Math.max(0, Math.min(1, nx)), Math.max(0, Math.min(1, ny))] : [...c]));
    if (kind === "up") {
      st.dragCorner = null;
      app.layout.settingsChanged(panel);
    }
    return true;
  },

  /** Look for the chart in new frames while following, however often the scope is drawn. */
  onFrame(frame, s, state) {
    state.frame = frame;
    if (!s.follow || !frame.preview || state.frameCount++ % FIND_EVERY !== 0) return;
    const found = findChart(frame.preview);
    state.lastFound = found;
    if (found) state.autoGrid = mergeFound(state.autoGrid, found);
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    state.dpr = dpr;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const p = frame && frame.preview;
    if (!p) {
      state.rect = null;
      drawMessage(ctx, w, h, dpr, idleText(frame));
      return;
    }
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    state.frame = frame;
    const published = s.compare === "published";
    const { corners, cols, rows } = activeGrid(s, state);
    const live = measure(frame, corners, cols, rows);
    state.lastMeasure = { patches: live, cols, rows };

    // Target: the published values or the selected snap with the same grid.
    const snapAll = state.strip.current;
    let target = null, problem = null;
    if (published) target = publishedPatches(matrix);
    else if (snapAll && snapAll.cols === cols && snapAll.rows === rows) target = snapAll.patches;
    else if (snapAll) problem = `The live chart has ${cols} × ${rows} patches, stored chart ${snapAll.letter} has ${snapAll.cols} × ${snapAll.rows}. Frame the same chart, or set the grid by hand.`;
    const result = target ? matchAdvice(target, live) : null;

    // Layout: picture with the grid on the left, plots on the right, instructions below the picture.
    const showSide = result && (s.vectors || s.tone);
    const sideW = showSide ? Math.min(w * 0.36, h * 0.62) : 0;
    const stripH = 22 * dpr * TEXT.scale;
    const leftW = w - sideW - (showSide ? 24 : 16) * dpr;
    const aspect = frame.width / frame.height || p.width / p.height;
    const textH = s.advice ? Math.max(90 * dpr, h * 0.34) : 0;
    const picH = Math.max(60 * dpr, h - textH - stripH - 28 * dpr);
    const scale = Math.min(leftW / aspect, picH);
    const rect = { x: 8 * dpr + (leftW - scale * aspect) / 2, y: 8 * dpr, w: scale * aspect, h: scale };
    state.rect = rect;
    ctx.drawImage(previewCanvasOf(frame), rect.x, rect.y, rect.w, rect.h);
    drawGrid(ctx, rect, corners, cols, rows, s, result, snapAll && target === snapAll.patches ? snapAll : null, dpr);

    // Buttons.
    const stripY = rect.y + rect.h + 8 * dpr;
    state.strip.draw(ctx, 8 * dpr, stripY, leftW, dpr, true, [
      { id: "find", label: "Find chart" },
      { id: "follow", label: s.follow ? "Following" : "Follow", active: s.follow },
    ], "Store chart");

    // Plots.
    if (showSide) {
      const sx = w - sideW - 8 * dpr;
      const both = s.vectors && s.tone;
      const ph = both ? (h - 24 * dpr) / 2 : h - 16 * dpr;
      let py = 8 * dpr;
      if (s.vectors) {
        drawVectors(ctx, { x: sx, y: py, w: sideW, h: ph }, target, live, dpr, matrix);
        py += ph + 8 * dpr;
      }
      if (s.tone) drawTone(ctx, { x: sx, y: py, w: sideW, h: ph }, target, live, result, dpr);
    }

    // Instructions.
    if (s.advice) {
      let y = stripY + stripH + 14 * dpr;
      const x = 10 * dpr, tw = leftW - 4 * dpr;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = font(dpr, 11);
      const lineH = 15 * dpr * TEXT.scale;
      const put = (text, color = "#cfcfcf") => {
        ctx.fillStyle = color;
        for (const l of wrapText(ctx, text, tw)) {
          if (y > h - 8 * dpr) return;
          ctx.fillText(l, x, y);
          y += lineH;
        }
      };
      if (problem) {
        put(problem, COLORS.warn);
      } else if (!result) {
        ctx.fillStyle = "#ffffff";
        put(published ? "Place the grid over a ColorChecker Classic (6 × 4)." : "Match a camera in three steps:", "#ffffff");
        if (!published) {
          put(`1. Point camera A at the chart. ${state.lastFound ? `Found: ${state.lastFound.cols} × ${state.lastFound.rows} patches.` : s.follow ? "Looking for the chart…" : "Press Find chart, or drag the corners."}`);
          put("2. Press Store chart.");
          put("3. Switch to camera B. Its patches are compared with the stored chart and the instructions appear here.");
        }
      } else {
        const verdict = result.avgDe < 2 ? "Good match" : result.avgDe < 4 ? "Close" : "Noticeably different";
        ctx.font = font(dpr, 12);
        put(`${verdict}: average Delta E ${result.avgDe.toFixed(1)}, largest ${result.maxDe.toFixed(1)}${published ? " (against the published values)" : ` (against stored chart ${snapAll.letter})`}.`, "#ffffff");
        ctx.font = font(dpr, 11);
        y += 3 * dpr;
        // The biggest problems first, things that already match last.
        const sorted = [...result.advice].sort((a, b) => b.size - a.size);
        for (const a of sorted) put(`${a.topic}: ${a.text}`, a.size === 2 ? COLORS.warn : a.size === 1 ? "#e6e6df" : COLORS.label);
      }
    }
  },
};

/** Grid overlay with corner handles and, when comparing, Delta E and the target's colour per patch. */
function drawGrid(ctx, rect, corners, cols, rows, s, result, snap, dpr) {
  const S = ([x, y]) => [rect.x + x * rect.w, rect.y + y * rect.h];
  ctx.save();
  ctx.lineWidth = dpr;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const pts = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]].map(([u, v]) => S(quad(corners, u / cols, v / rows)));
      const inner = [[c + 0.3, r + 0.3], [c + 0.7, r + 0.3], [c + 0.7, r + 0.7], [c + 0.3, r + 0.7]].map(([u, v]) => S(quad(corners, u / cols, v / rows)));
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
      if (snap) {
        // The target's colour in the top-left half of the measured area.
        const [sr, sg, sb] = snap.patches[i].rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255));
        ctx.fillStyle = `rgb(${sr},${sg},${sb})`;
        ctx.beginPath(); ctx.moveTo(...inner[0]); ctx.lineTo(...inner[1]); ctx.lineTo(...inner[3]); ctx.closePath(); ctx.fill();
      }
      const de = result && result.de[i];
      const bad = de > 5, warn = de > 2;
      ctx.strokeStyle = bad ? COLORS.warn : warn ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.6)";
      ctx.beginPath(); inner.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
      if (de != null && s.labels === "de") {
        const [cx, cy] = S(quad(corners, (c + 0.5) / cols, (r + 0.5) / rows));
        ctx.font = font(dpr, cols > 10 ? 9 : 11);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const text = de.toFixed(1);
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = "rgba(0,0,0,0.65)";
        ctx.fillRect(cx - tw / 2 - 3 * dpr, cy - 7 * dpr, tw + 6 * dpr, 14 * dpr);
        ctx.fillStyle = bad ? COLORS.warn : "#ffffff";
        ctx.fillText(text, cx, cy);
      }
    }
  }
  for (const c of corners) {
    const [x, y] = S(c);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.arc(x, y, 6 * dpr, 0, Math.PI * 2); ctx.stroke(); ctx.fill();
  }
  ctx.restore();
}

/**
 * The grid in use: the followed chart while following (kept in the panel
 * state, not in the saved settings, as it changes all the time), otherwise
 * the grid placed by hand. The published chart is always 6 × 4.
 */
function activeGrid(s, state) {
  const auto = s.follow && state.autoGrid;
  const corners = auto ? state.autoGrid.corners : s.corners || DEFAULT_CORNERS;
  if (s.compare === "published") return { corners, cols: 6, rows: 4 };
  return auto ? state.autoGrid : { corners, cols: Number(s.cols), rows: Number(s.rows) };
}

/** Take over a found chart: same grid size moves smoothly, a new size jumps. */
function mergeFound(old, found) {
  if (old && old.cols === found.cols && old.rows === found.rows) {
    return { ...old, corners: old.corners.map((c, i) => [c[0] + (found.corners[i][0] - c[0]) * 0.5, c[1] + (found.corners[i][1] - c[1]) * 0.5]) };
  }
  return { cols: found.cols, rows: found.rows, corners: found.corners };
}

/** Look for the chart now (the Find chart button). */
function runFind(panel, app, notify) {
  const st = panel.state, s = panel.settings;
  const p = st.frame && st.frame.preview;
  if (!p) return;
  const found = findChart(p);
  st.lastFound = found;
  if (found) {
    if (s.follow) {
      st.autoGrid = { cols: found.cols, rows: found.rows, corners: found.corners };
    } else {
      s.cols = found.cols;
      s.rows = found.rows;
      s.corners = found.corners;
    }
    if (s.compare === "published" && (found.cols !== 6 || found.rows !== 4)) s.compare = "snap";
    app.layout.settingsChanged(panel);
    if (notify) app.notify(`Chart found: ${found.cols} × ${found.rows} patches.`);
  } else if (notify) {
    app.notify("No chart found. Fill more of the picture with the chart, or drag the corners yourself.");
  }
}

/** Store the measured patches (camera A) to match against. */
function takeSnap(state, s, app) {
  const m = state.lastMeasure;
  if (!m) return;
  const letter = state.strip.add({ patches: m.patches.map((p) => ({ ...p, rgb: [...p.rgb], lab: [...p.lab] })), cols: m.cols, rows: m.rows });
  if (s.compare !== "snap") s.compare = "snap";
  app.notify(`Chart stored as ${letter} (${m.cols} × ${m.rows} patches). Now switch to the camera you want to match; click ${letter} to stop comparing.`);
}

