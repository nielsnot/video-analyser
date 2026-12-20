// Channel plot: one signal component against another (R/G, R/B, G/B, Y/Cb,
// Y/Cr or Cb/Cr), with the legal range and EBU R103 tolerance as boxes.

import { COLORS, fitCanvas, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { SAMPLE_MASK, getSamples, Density, drawDensity } from "../samples.js";
import { squareRect, grid, axisTitle, dataBox, pct } from "./plot.js";

const toPct = (code) => ((code - 64) / 876) * 100;
// Per pair: x and y accessors (in percent for levels, codes for chroma), axis ranges, labels.
const PAIRS = {
  rg: { x: ["G", (s, i) => s.g[i] * 100], y: ["R", (s, i) => s.r[i] * 100], kind: "rgb" },
  rb: { x: ["B", (s, i) => s.b[i] * 100], y: ["R", (s, i) => s.r[i] * 100], kind: "rgb" },
  gb: { x: ["B", (s, i) => s.b[i] * 100], y: ["G", (s, i) => s.g[i] * 100], kind: "rgb" },
  ycb: { x: ["Cb", (s, i) => s.cb[i]], y: ["Y", (s, i) => toPct(s.y[i])], kind: "yc" },
  ycr: { x: ["Cr", (s, i) => s.cr[i]], y: ["Y", (s, i) => toPct(s.y[i])], kind: "yc" },
  cbcr: { x: ["Cb", (s, i) => s.cb[i]], y: ["Cr", (s, i) => s.cr[i]], kind: "cc" },
};
const LEVEL = [-7, 109];
const CODE = [0, 1023];

export default {
  id: "channelplot",
  graticule: true,
  name: "Channel plot",
  help: "One component against another. With R against G, for example, a neutral grey ramp is a diagonal line; colour casts bend it away from the diagonal.",
  defaults: { pair: "rg", colorize: true, gain: 1, r103: true },
  options: [
    { key: "pair", label: "Channels", type: "select", choices: [["rg", "R against G"], ["rb", "R against B"], ["gb", "G against B"], ["ycb", "Y against Cb"], ["ycr", "Y against Cr"], ["cbcr", "Cr against Cb"]] },
    { key: "colorize", label: "Colourise trace", type: "check" },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { key: "r103", label: "EBU R103 box (−5 % / 105 %)", type: "check", when: (s) => (PAIRS[s.pair] || PAIRS.rg).kind === "rgb" },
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
    const pair = PAIRS[s.pair] || PAIRS.rg;
    const r = squareRect(w, h, dpr);
    const xr = pair.kind === "rgb" ? LEVEL : CODE;
    const yr = pair.kind === "cc" ? CODE : LEVEL;
    const codeFmt = (v) => String(v);
    if (pair.kind === "rgb") {
      grid(ctx, r, "x", [0, 25, 50, 75, 100], ...xr, pct, dpr, [0, 100]);
      grid(ctx, r, "y", [0, 25, 50, 75, 100], ...yr, pct, dpr, [0, 100]);
    } else {
      grid(ctx, r, "x", [64, 288, 512, 736, 960], ...xr, codeFmt, dpr, [512]);
      if (pair.kind === "cc") grid(ctx, r, "y", [64, 288, 512, 736, 960], ...yr, codeFmt, dpr, [512]);
      else grid(ctx, r, "y", [0, 25, 50, 75, 100], ...yr, pct, dpr, [0, 100]);
    }

    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const smp = getSamples(frame, matrix);
    if (smp && smp.n) {
      const fx = pair.x[1], fy = pair.y[1];
      const map = (i, o) => {
        o.x = (fx(smp, i) - xr[0]) / (xr[1] - xr[0]);
        o.y = (fy(smp, i) - yr[0]) / (yr[1] - yr[0]);
        return true;
      };
      const color = s.colorize ? (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); } : null;
      const img = state.density.render(r.w / dpr, r.h / dpr, smp.n, map, color, s.gain);
      drawDensity(ctx, img, r.x, r.y, r.w, r.h, dpr);
    }

    // Legal box (and R103 tolerance for RGB).
    const legalX = pair.kind === "rgb" ? [0, 100] : [64, 960];
    const legalY = pair.kind === "cc" ? [64, 960] : [0, 100];
    dataBox(ctx, r, legalX, legalY, xr, yr, "rgba(255,255,255,0.75)", [5, 3], dpr);
    if (pair.kind === "rgb" && s.r103) dataBox(ctx, r, [-5, 105], [-5, 105], xr, yr, COLORS.limit, [2, 3], dpr);
    axisTitle(ctx, r, "x", pair.x[0], dpr);
    axisTitle(ctx, r, "y", pair.y[0], dpr);
    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
