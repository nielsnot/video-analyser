// Skin tone view: the picture in grey with skin-coloured pixels marked as on
// target, redder or more yellow than the skin tone line, plus statistics.

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, Offscreen } from "./common.js";
import { getSamples, hueAngle, angleDiff } from "../samples.js";
import { fullSaturation } from "./vectorscope.js";
import { infoBox } from "./plot.js";

const SKIN_ANGLE = 123;
const MARK = {
  on: [60, 207, 110],
  red: [255, 77, 109],
  yellow: [255, 214, 10],
};

export const skinRange = (s) => ({
  hueLo: SKIN_ANGLE - s.window,
  hueHi: SKIN_ANGLE + s.window,
  satLo: s.satLo,
  satHi: s.satHi,
  yLo: s.yLo,
  yHi: s.yHi,
});

export default {
  id: "skintone",
  graticule: true,
  name: "Skin tone",
  help: "Skin-coloured pixels on a grey picture: green is on the skin tone line, red is redder, yellow is more yellow. \"Measure only skin\" sets the qualifier to the skin range, so all scopes measure skin only.",
  defaults: { tolerance: 5, window: 25, satLo: 8, satHi: 65, yLo: 15, yHi: 95, stats: true },
  options: [
    { key: "tolerance", label: "On target within (± degrees)", type: "range", min: 1, max: 15, step: 1 },
    { key: "window", label: "Counts as skin within (± degrees)", type: "range", min: 10, max: 45, step: 1 },
    { key: "satLo", label: "Minimum saturation (%)", type: "range", min: 0, max: 40, step: 1 },
    { key: "satHi", label: "Maximum saturation (%)", type: "range", min: 30, max: 150, step: 5 },
    { key: "yLo", label: "Minimum luma (%)", type: "range", min: 0, max: 50, step: 1 },
    { key: "yHi", label: "Maximum luma (%)", type: "range", min: 50, max: 109, step: 1 },
    { key: "stats", label: "Show statistics", type: "check" },
    { label: "Measure only skin (set the qualifier)", type: "action", run: (p, app) => {
      app.selection.setQualifier({ ...skinRange(p.settings), enabled: true });
      app.notify("Qualifier set to the skin range. All scopes now measure skin only.");
    } },
  ],

  needs() {
    // The whole picture is shown, so no selection mask is needed.
    return MASK.PREVIEW_Y | MASK.PREVIEW_C;
  },

  create() {
    return { off: null };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    // Skin is judged on the whole picture (regions don't apply to this view).
    const Y = frame && frame.previewY && frame.previewY.values;
    const C = frame && frame.previewC && frame.previewC.values;
    if (!Y || !C) {
      drawMessage(ctx, w, h, dpr, idleText(frame));
      return;
    }
    const pw = frame.previewY.width, ph = frame.previewY.height, n = pw * ph;
    if (!state.off || state.off.image.width !== pw || state.off.image.height !== ph) state.off = new Offscreen(pw, ph);
    const px = state.off.image.data;
    const full = fullSaturation(matrix);
    const yLo = 64 + (s.yLo / 100) * 876, yHi = 64 + (s.yHi / 100) * 876;
    let skin = 0, on = 0, red = 0, yellow = 0, sumHue = 0, sumSat = 0, sumY = 0;
    for (let i = 0, o = 0; i < n; i++, o += 4) {
      const y = Y[i], cb = C[i * 2], cr = C[i * 2 + 1];
      const grey = Math.max(0, Math.min(255, ((y - 64) / 876) * 200));
      let col = null;
      if (y >= yLo && y <= yHi) {
        const sat = (Math.hypot(cb - 512, cr - 512) / full) * 100;
        if (sat >= s.satLo && sat <= s.satHi) {
          const d = angleDiff(hueAngle(cb, cr), SKIN_ANGLE);
          if (Math.abs(d) <= s.window) {
            skin++;
            sumHue += d;
            sumSat += sat;
            sumY += ((y - 64) / 876) * 100;
            // Smaller angle = towards red (about 103°), larger = towards yellow (about 167°).
            if (Math.abs(d) <= s.tolerance) { col = MARK.on; on++; }
            else if (d < 0) { col = MARK.red; red++; }
            else { col = MARK.yellow; yellow++; }
          }
        }
      }
      if (col) {
        px[o] = col[0]; px[o + 1] = col[1]; px[o + 2] = col[2];
      } else {
        px[o] = px[o + 1] = px[o + 2] = grey;
      }
      px[o + 3] = 255;
    }

    const aspect = frame.width / frame.height || pw / ph;
    const scale = Math.min(w / aspect, h);
    const rect = { x: (w - scale * aspect) / 2, y: (h - scale) / 2, w: scale * aspect, h: scale };
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(state.off.commit(), rect.x, rect.y, rect.w, rect.h);

    if (s.stats) {
      const share = (k) => (skin ? `${((k / skin) * 100).toFixed(0)}%` : "–");
      const lines = [
        ["Skin in picture", `${((skin / n) * 100).toFixed(1)}%`],
        ["On target", share(on)],
        ["Redder", share(red), skin && red / skin > 0.4],
        ["More yellow", share(yellow), skin && yellow / skin > 0.4],
      ];
      if (skin) {
        const d = sumHue / skin;
        lines.push(["Average hue", `${(SKIN_ANGLE + d).toFixed(1)}° (${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}°)`]);
        lines.push(["Average saturation", `${(sumSat / skin).toFixed(0)}%`]);
        lines.push(["Average luma", `${(sumY / skin).toFixed(0)}%`]);
      }
      infoBox(ctx, w, dpr, lines, "tl");
      // Legend.
      const items = [["On target", MARK.on], ["Redder", MARK.red], ["More yellow", MARK.yellow]];
      ctx.save();
      ctx.font = font(dpr, 11);
      ctx.textBaseline = "middle";
      let x = 8 * dpr;
      const y = h - 12 * dpr;
      for (const [label, [r, g, b]] of items) {
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(x, y - 5 * dpr, 10 * dpr, 10 * dpr);
        ctx.fillStyle = COLORS.label;
        ctx.textAlign = "left";
        ctx.fillText(label, x + 14 * dpr, y);
        x += ctx.measureText(label).width + 30 * dpr;
      }
      ctx.restore();
    }
  },
};
