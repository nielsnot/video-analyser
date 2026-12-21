// 3D views over the picture and over time:
//  - 3D waveform: the waveform of every picture row, stacked from top to bottom
//  - Picture relief: luma as height over the picture, in the picture's colours
//  - Histogram over time: luma histograms of recent frames as a landscape

import { MASK, CH, histChannel } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { getSamples } from "../samples.js";
import { camera, projector, orbit, Splat, line3, label3, HINT } from "./three.js";

const HISTORY = 90; // frames kept for the histogram over time
const level = (y) => (y - 64) / 876; // 0 = 0 %, 1 = 100 %

export default {
  id: "terrain",
  graticule: true,
  resetView: true,
  name: "3D views",
  help: "3D waveform: the luma waveform of each picture row, stacked from the top of the picture (back) to the bottom (front). Picture relief: luma as height over the picture, drawn in the picture's colours. Histogram over time: the luma histogram of recent frames as a landscape, newest in front. " + HINT + ".",
  hint: "Drag to rotate · scroll to zoom · double-click: fill the window",
  defaults: { view: "waveform", gain: 1, autoRotate: false },
  options: [
    { key: "view", label: "View", type: "select", choices: [["waveform", "3D waveform"], ["relief", "Picture relief"], ["history", "Histogram over time"]] },
    { key: "autoRotate", label: "Rotate automatically", type: "check" },
    { key: "gain", label: "Brightness", type: "range", min: 0.3, max: 3, step: 0.1 },
    { label: HINT, type: "heading" },
  ],
  animated: (s) => s.autoRotate,

  needs(s) {
    if (s.view === "history") return MASK.HISTOGRAM;
    return MASK.PREVIEW_Y | MASK.PREVIEW_C;
  },

  create() {
    return { splat: new Splat(), history: [], lastSeq: -1 };
  },

  pointer(kind, e, panel) {
    camera(panel.state);
    return orbit(kind, e, panel.state);
  },

  draw(canvas, frame, s, state, isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const cam = camera(state, { yaw: -28, pitch: 28 });
    if (s.autoRotate && !state.drag) cam.yaw += 0.6;
    const P = projector(cam, w, h);
    const matrix = matrixIdFromName(app.status && app.status.matrix);

    // Base box: x = picture width (or level for history), z = picture height (or time), y = level.
    ctx.save();
    for (const y of [-0.5, 0.5]) {
      line3(ctx, P, [-0.5, y, -0.5], [0.5, y, -0.5], COLORS.grid);
      line3(ctx, P, [-0.5, y, 0.5], [0.5, y, 0.5], COLORS.grid);
      line3(ctx, P, [-0.5, y, -0.5], [-0.5, y, 0.5], COLORS.grid);
      line3(ctx, P, [0.5, y, -0.5], [0.5, y, 0.5], COLORS.grid);
    }
    for (const x of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) line3(ctx, P, [x, -0.5, z], [x, 0.5, z], COLORS.grid);
    ctx.restore();

    let ok = false;
    if (s.view === "history") {
      ok = drawHistory(ctx, P, frame, s, state, isNew, dpr);
    } else {
      const smp = getSamples(frame, matrix);
      if (smp && smp.n) {
        ok = true;
        const sp = state.splat;
        sp.begin(w, h);
        const W = smp.width, H = smp.height;
        // Use a coarser grid for the relief so it reads as a surface.
        const stride = s.view === "relief" ? 2 : 1;
        const k = (s.view === "relief" ? 90 : 26) * s.gain;
        const size = Math.max(1, Math.round(dpr));
        for (let i = 0; i < smp.n; i++) {
          const idx = smp.idx[i];
          const px = idx % W, py = Math.floor(idx / W);
          if (stride > 1 && (px % stride || py % stride)) continue;
          const x = px / W - 0.5, z = py / H - 0.5;
          const y = Math.max(-0.56, Math.min(0.56, level(smp.y[i]) - 0.5));
          const [sx, sy] = P(x, y, z);
          if (s.view === "relief") {
            const r = Math.max(0, Math.min(1, smp.r[i])), g = Math.max(0, Math.min(1, smp.g[i])), b = Math.max(0, Math.min(1, smp.b[i]));
            sp.add(sx, sy, r * k + 20, g * k + 20, b * k + 20, size + 1);
          } else {
            const out = smp.y[i] > 940 || smp.y[i] < 64;
            const [r, g, b] = out ? COLORS.warnTrace : COLORS.channel[CH.Y];
            sp.add(sx, sy, (r / 255) * k, (g / 255) * k, (b / 255) * k, size);
          }
        }
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.drawImage(sp.end(), 0, 0);
        ctx.restore();
      }
      label3(ctx, P, [-0.62, 0.5, -0.5], "100%", dpr);
      label3(ctx, P, [-0.62, -0.5, -0.5], "0%", dpr);
      label3(ctx, P, [0, -0.62, 0.62], "Picture width", dpr);
      label3(ctx, P, [0.68, -0.55, 0], "Top → bottom", dpr);
    }

    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText({ waveform: "3D waveform", relief: "Picture relief", history: "Histogram over time" }[s.view] || "", 8 * dpr, 6 * dpr);
    if (!ok) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};

function drawHistory(ctx, P, frame, s, state, isNew, dpr) {
  const hist = frame && histChannel(frame, CH.Y);
  if (hist && isNew && frame.seq !== state.lastSeq) {
    state.lastSeq = frame.seq;
    // Rebin to 128 levels.
    const bins = new Float32Array(128);
    for (let c = 0; c < hist.length; c++) bins[Math.min(127, c >> 3)] += hist[c];
    let max = 0;
    for (const v of bins) max = Math.max(max, v);
    const lmax = Math.log1p(max || 1);
    state.history.unshift(bins.map((v) => Math.log1p(v) / lmax));
    if (state.history.length > HISTORY) state.history.pop();
  }
  if (!state.history.length) return false;
  ctx.save();
  // Oldest at the back, newest in front.
  for (let t = state.history.length - 1; t >= 0; t--) {
    const row = state.history[t];
    const z = (t / (HISTORY - 1)) - 0.5;
    const alpha = Math.min(1, (0.25 + 0.75 * (1 - t / HISTORY)) * s.gain);
    ctx.beginPath();
    for (let i = 0; i < row.length; i++) {
      const code = i * 8 + 4;
      const x = (code / 1024) - 0.5;
      const [sx, sy] = P(x, row[i] - 0.5, -z);
      if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
    }
    ctx.strokeStyle = t === 0 ? "#ffffff" : `rgba(200,205,200,${alpha * 0.6})`;
    ctx.lineWidth = (t === 0 ? 1.5 : 1) * dpr;
    ctx.stroke();
  }
  ctx.restore();
  label3(ctx, P, [(64 / 1024) - 0.5, -0.6, 0.55], "0%", dpr);
  label3(ctx, P, [(940 / 1024) - 0.5, -0.6, 0.55], "100%", dpr);
  label3(ctx, P, [0.62, -0.55, -0.5], "Older", dpr);
  label3(ctx, P, [0.62, -0.55, 0.5], "Now", dpr);
  return true;
}
