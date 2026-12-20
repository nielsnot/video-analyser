// 3D colour space: every sampled pixel as a point in the RGB cube, in
// Y'CbCr (HectorScope: the vectorscope plane with luma as height), in an HSV
// cylinder or in CIE Lab. Rotate with the mouse; optional auto-rotation.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, rgbToYcc } from "./common.js";
import { SAMPLE_MASK, getSamples } from "../samples.js";
import { rgbToLab } from "../colormath.js";
import { camera, projector, orbit, Splat, line3, label3, HINT } from "./three.js";

const MAX_POINTS = 30000;

/** Position of a colour in each space, within -0.5 .. 0.5 (y up). */
const SPACES = {
  rgb: (r, g, b) => [r - 0.5, g - 0.5, b - 0.5],
  ycbcr: (r, g, b, ycc) => [(ycc.cb - 512) / 896, (ycc.y - 64) / 876 - 0.5, -(ycc.cr - 512) / 896],
  hsv: (r, g, b) => {
    const R = Math.max(0, Math.min(1, r)), G = Math.max(0, Math.min(1, g)), B = Math.max(0, Math.min(1, b));
    const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
    let h = 0;
    if (d > 0) {
      if (max === R) h = ((G - B) / d) % 6;
      else if (max === G) h = (B - R) / d + 2;
      else h = (R - G) / d + 4;
    }
    const a = (h * 60 * Math.PI) / 180, s = max > 0 ? d / max : 0;
    return [Math.cos(a) * s * 0.5, max - 0.5, -Math.sin(a) * s * 0.5];
  },
  lab: (r, g, b) => {
    const [L, A, B] = rgbToLab(r, g, b);
    return [A / 256, L / 100 - 0.5, -B / 256];
  },
};

export default {
  id: "view3d",
  graticule: true,
  resetView: true,
  name: "3D colour space",
  help: "Each sampled pixel is a point in a 3D colour space. RGB cube: the corners are black, white and the six primaries and secondaries; points outside the cube are illegal RGB. Y'CbCr (HectorScope): the vectorscope plane with luma as height. HSV: hue around, saturation outwards, value up. Lab: perceptual lightness up, a* and b* across. " + HINT + ".",
  hint: "Drag to rotate · scroll to zoom · double-click: fill the window",
  defaults: { space: "rgb", autoRotate: false, gain: 1, size: 2 },
  options: [
    { key: "space", label: "Colour space", type: "select", choices: [["rgb", "RGB cube"], ["ycbcr", "Y'CbCr (HectorScope)"], ["hsv", "HSV cylinder"], ["lab", "CIE Lab"]] },
    { key: "autoRotate", label: "Rotate automatically", type: "check" },
    { key: "size", label: "Point size", type: "range", min: 1, max: 4, step: 1 },
    { key: "gain", label: "Brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { label: HINT, type: "heading" },
  ],
  animated: (s) => s.autoRotate,

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return { splat: new Splat() };
  },

  pointer(kind, e, panel) {
    camera(panel.state);
    return orbit(kind, e, panel.state);
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const cam = camera(state);
    if (s.autoRotate && !state.drag) cam.yaw += 0.6;
    const P = projector(cam, w, h);
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    drawFrame(ctx, P, s.space, matrix, dpr);

    const smp = getSamples(frame, matrix);
    if (smp && smp.n) {
      const map = SPACES[s.space] || SPACES.rgb;
      const step = Math.max(1, Math.floor(smp.n / MAX_POINTS));
      const sp = state.splat;
      sp.begin(w, h);
      const ycc = { y: 0, cb: 0, cr: 0 };
      const k = (40 * s.gain) / Math.max(1, Math.sqrt(smp.n / step / 5000));
      for (let i = 0; i < smp.n; i += step) {
        const r = smp.r[i], g = smp.g[i], b = smp.b[i];
        ycc.y = smp.y[i];
        ycc.cb = smp.cb[i];
        ycc.cr = smp.cr[i];
        const [x, y, z] = map(r, g, b, ycc);
        const [px, py] = P(x, y, z);
        const cr = Math.max(0, Math.min(1, r)), cg = Math.max(0, Math.min(1, g)), cb = Math.max(0, Math.min(1, b));
        const m = Math.max(cr, cg, cb, 0.25);
        sp.add(px, py, (cr / m) * k, (cg / m) * k, (cb / m) * k, s.size * dpr > 1 ? Math.round(s.size * dpr) : 1);
      }
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.drawImage(sp.end(), 0, 0);
      ctx.restore();
    }
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const names = { rgb: "RGB cube", ycbcr: "Y'CbCr (HectorScope)", hsv: "HSV cylinder", lab: "CIE Lab" };
    ctx.fillText(names[s.space] || names.rgb, 8 * dpr, 6 * dpr);
    if (!smp) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};

function drawFrame(ctx, P, space, matrix, dpr) {
  ctx.save();
  const grid = COLORS.gridMajor;
  if (space === "rgb") {
    const c = [-0.5, 0.5];
    for (const a of c) for (const b of c) {
      line3(ctx, P, [-0.5, a, b], [0.5, a, b], grid);
      line3(ctx, P, [a, -0.5, b], [a, 0.5, b], grid);
      line3(ctx, P, [a, b, -0.5], [a, b, 0.5], grid);
    }
    const corners = [["K", 0, 0, 0], ["W", 1, 1, 1], ["R", 1, 0, 0], ["G", 0, 1, 0], ["B", 0, 0, 1], ["Cy", 0, 1, 1], ["Mg", 1, 0, 1], ["Yl", 1, 1, 0]];
    for (const [n, r, g, b] of corners) label3(ctx, P, [(r - 0.5) * 1.12, (g - 0.5) * 1.12, (b - 0.5) * 1.12], n, dpr);
  } else {
    // Cylinder / column: rings at the bottom, middle and top, plus the axis.
    const ring = (y, r) => {
      ctx.strokeStyle = grid;
      ctx.beginPath();
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        const [x, yy] = P(Math.cos(a) * r, y, Math.sin(a) * r);
        if (i) ctx.lineTo(x, yy); else ctx.moveTo(x, yy);
      }
      ctx.stroke();
    };
    const r = space === "lab" ? 0.45 : 0.5;
    for (const y of [-0.5, 0, 0.5]) ring(y, r);
    line3(ctx, P, [0, -0.5, 0], [0, 0.5, 0], COLORS.gridLimit);
    label3(ctx, P, [0, 0.58, 0], space === "lab" ? "L* 100" : space === "hsv" ? "V 1" : "Y 100 %", dpr);
    label3(ctx, P, [0, -0.58, 0], space === "lab" ? "L* 0" : space === "hsv" ? "V 0" : "Y 0 %", dpr);
    if (space === "ycbcr") {
      // Bar targets on the middle plane, as on a vectorscope.
      for (const [n, rr, gg, bb] of [["R", 1, 0, 0], ["Mg", 1, 0, 1], ["B", 0, 0, 1], ["Cy", 0, 1, 1], ["G", 0, 1, 0], ["Yl", 1, 1, 0]]) {
        const c = rgbToYcc(rr * 0.75, gg * 0.75, bb * 0.75, matrix);
        label3(ctx, P, [((c.cb - 512) / 896) * 1.25, (c.y - 64) / 876 - 0.5, (-(c.cr - 512) / 896) * 1.25], n, dpr);
      }
    }
  }
  ctx.restore();
}
