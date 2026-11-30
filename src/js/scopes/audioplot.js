// Shared drawing helpers for the audio scopes.

import { COLORS, font, hline } from "./common.js";

/** Red for overs and true-peak violations (the same red as the R channel). */
export const OVER = "rgb(255, 82, 72)";
export const BAR = "rgb(196, 196, 190)";
export const BAR_HOT = "rgb(236, 236, 230)";

/** Choices for a stereo pair, up to 16 channels. */
export const PAIR_CHOICES = Array.from({ length: 8 }, (_, i) => [i, `Channels ${i * 2 + 1}–${i * 2 + 2}`]);

/** Choices for a spectrum source: mono sum of a pair, or a single channel. */
export const SOURCE_CHOICES = [
  ...PAIR_CHOICES.map(([i, label]) => [`pair:${i}`, `${label} (mono sum)`]),
  ...Array.from({ length: 16 }, (_, i) => [`ch:${i}`, `Channel ${i + 1}`]),
];

/** Vertical position of `db` in [top, bottom] for a scale from `floor` to `ceil`. */
export const dbY = (db, floor, ceil, top, bottom) => {
  const t = Math.max(0, Math.min(1, (db - floor) / (ceil - floor)));
  return bottom - t * (bottom - top);
};

/** X position of `hz` on a log axis from 20 Hz to 20 kHz. */
export const freqX = (hz, x0, x1) => x0 + (Math.log10(hz / 20) / 3) * (x1 - x0);

export const FREQ_LABELS = [[50, "50"], [100, "100"], [200, "200"], [500, "500"], [1000, "1k"], [2000, "2k"], [5000, "5k"], [10000, "10k"]];

/** Horizontal grid lines with labels on the left. `fmt` turns a value into a label. */
export function drawLevelGrid(ctx, values, toY, x0, x1, dpr, fmt, strong = []) {
  ctx.save();
  ctx.font = font(dpr, 10);
  ctx.fillStyle = COLORS.label;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of values) {
    const y = toY(v);
    hline(ctx, x0, x1, y, strong.includes(v) ? COLORS.gridMajor : COLORS.grid);
    ctx.fillText(fmt(v), x0 - 4 * dpr, y);
  }
  ctx.restore();
}

/** A label above a large value with a small unit after it, left aligned at `x`. */
export function bigValue(ctx, x, y, dpr, label, value, unit, { warn = false, size = 26 } = {}) {
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = font(dpr, 11);
  ctx.fillStyle = COLORS.label;
  ctx.fillText(label, x, y);
  ctx.font = `600 ${size * dpr}px "Bahnschrift", "Avenir Next", "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = warn ? COLORS.warn : "#f0f0ea";
  const vy = y + (size + 2) * dpr;
  ctx.fillText(value, x, vy);
  if (unit) {
    const tw = ctx.measureText(value).width;
    ctx.font = font(dpr, 11);
    ctx.fillStyle = COLORS.label;
    ctx.fillText(unit, x + tw + 4 * dpr, vy);
  }
  ctx.restore();
}

/** Number with a real minus sign and fixed decimals; "–" for null. */
export const num = (v, digits = 1) => (v == null || !Number.isFinite(v) ? "–" : `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`);

/** Signed number with an explicit plus. */
export const signedNum = (v, digits = 1) => (v == null || !Number.isFinite(v) ? "–" : `${v < 0 ? "−" : v > 0 ? "+" : "±"}${Math.abs(v).toFixed(digits)}`);

/** Message used when the source has no audio. */
export function audioIdle(app) {
  if (!app.running) return "Press Start to measure";
  if (app.status && app.status.audioChannels === 0) return "This source has no audio";
  return "Waiting for audio";
}
