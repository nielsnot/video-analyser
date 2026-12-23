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
  hot: [255, 255, 255],
};

export const skinRange = (s) => ({
  hueLo: SKIN_ANGLE - s.window,
  hueHi: SKIN_ANGLE + s.window,
  satLo: s.satLo,
  satHi: s.satHi,
  yLo: s.yLo,
  yHi: s.yHi,
});

/**
 * Fit the skin range to the followed or largest face: the hue, saturation and
 * luma of the pixels in the middle of the face (no hair, eyes or mouth edge),
 * with a little margin. Returns the new settings or a reason it couldn't.
 */
export function rangeFromFace(frame, app) {
  const f = app.faces && app.faces.current && app.faces.current();
  if (!f) return { error: "No face found. Face detection runs while a picture panel shows faces (⚙) or Faces only is on." };
  const Y = frame && frame.previewY && frame.previewY.values, C = frame && frame.previewC && frame.previewC.values;
  if (!Y || !C) return { error: "No picture yet." };
  const W = frame.previewY.width, H = frame.previewY.height;
  const matrix = matrixIdFromName(app.status && app.status.matrix);
  const full = fullSaturation(matrix);
  // Cheeks and nose: the middle of the face box.
  const cx = f.x + f.w / 2, cy = f.y + f.h * 0.58, rx = f.w * 0.3, ry = f.h * 0.25;
  const hues = [], sats = [], lumas = [];
  for (let py = Math.max(0, Math.floor((cy - ry) * H)); py <= Math.min(H - 1, Math.ceil((cy + ry) * H)); py++) {
    for (let px = Math.max(0, Math.floor((cx - rx) * W)); px <= Math.min(W - 1, Math.ceil((cx + rx) * W)); px++) {
      const dx = (px / W - cx) / rx, dy = (py / H - cy) / ry;
      if (dx * dx + dy * dy > 1) continue;
      const i = py * W + px;
      const sat = (Math.hypot(C[i * 2] - 512, C[i * 2 + 1] - 512) / full) * 100;
      if (sat < 3) continue; // greys are not skin
      hues.push(angleDiff(hueAngle(C[i * 2], C[i * 2 + 1]), SKIN_ANGLE));
      sats.push(sat);
      lumas.push(((Y[i] - 64) / 876) * 100);
    }
  }
  if (hues.length < 20) return { error: "The face is too small or too grey to measure." };
  const q = (a, p) => {
    const b = a.slice().sort((x, y) => x - y);
    return b[Math.min(b.length - 1, Math.max(0, Math.round(p * (b.length - 1))))];
  };
  const window = Math.round(Math.min(45, Math.max(10, Math.max(Math.abs(q(hues, 0.05)), Math.abs(q(hues, 0.95))) + 4)));
  return {
    settings: {
      window,
      satLo: Math.max(0, Math.round(q(sats, 0.05) - 3)),
      satHi: Math.min(150, Math.round(q(sats, 0.95) + 5)),
      yLo: Math.max(0, Math.round(q(lumas, 0.05) - 8)),
      yHi: Math.min(109, Math.round(q(lumas, 0.95) + 8)),
    },
    hue: SKIN_ANGLE + q(hues, 0.5),
  };
}

function autoRange(p, app) {
  const r = rangeFromFace(app.frame, app);
  if (r.error) {
    app.notify(r.error, { error: true });
    return false;
  }
  Object.assign(p.settings, r.settings);
  app.layout.settingsChanged(p);
  const st = r.settings;
  app.notify(`Skin range from the face: within ±${st.window}° of the skin line, saturation ${st.satLo}–${st.satHi} %, luma ${st.yLo}–${st.yHi} % (the face's hue is ${r.hue.toFixed(0)}°).`);
  return true;
}

export default {
  id: "skintone",
  graticule: true,
  name: "Skin tone",
  // Face detection runs while a skin tone view is shown, for "From face".
  usesFaces: true,
  help: "Skin-coloured pixels on a grey picture: green is on the skin tone line, red is redder, yellow is more yellow. \"From face\" fits the range to the detected face. The saturation alarm hatches skin that is too saturated. \"Measure only skin\" sets the qualifier to the skin range, so all scopes measure skin only.",
  defaults: { tolerance: 5, window: 25, satLo: 8, satHi: 65, yLo: 15, yHi: 95, stats: true, satAlarm: 0 },
  quick: [
    { type: "action", label: "Range", text: "From face", title: "Fit the skin range to the followed or largest face", run: (p, app) => autoRange(p, app) },
    { key: "satAlarm", label: "Alarm", type: "cycle", title: "Hatch skin that is more saturated than this", short: { 0: "Off", 35: "35 %", 45: "45 %", 55: "55 %" } },
  ],
  options: [
    { key: "tolerance", label: "On target within (± degrees)", type: "range", min: 1, max: 15, step: 1 },
    { key: "window", label: "Counts as skin within (± degrees)", type: "range", min: 10, max: 45, step: 1 },
    { key: "satLo", label: "Minimum saturation (%)", type: "range", min: 0, max: 40, step: 1 },
    { key: "satHi", label: "Maximum saturation (%)", type: "range", min: 30, max: 150, step: 5 },
    { key: "yLo", label: "Minimum luma (%)", type: "range", min: 0, max: 50, step: 1 },
    { key: "yHi", label: "Maximum luma (%)", type: "range", min: 50, max: 109, step: 1 },
    { key: "satAlarm", label: "Saturation alarm: hatch skin above", type: "select", choices: [[0, "Off"], [35, "35 %"], [45, "45 %"], [55, "55 %"], [65, "65 %"]] },
    { key: "stats", label: "Show statistics", type: "check" },
    { label: "Find the range from the face", type: "action", run: (p, app) => autoRange(p, app) },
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
    let skin = 0, on = 0, red = 0, yellow = 0, sumHue = 0, sumSat = 0, sumY = 0, hot = 0;
    const alarm = Number(s.satAlarm) || 0;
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
            if (alarm && sat > alarm) {
              hot++;
              // Diagonal white stripes over too saturated skin.
              if (((i % pw) + ((i / pw) | 0)) % 6 < 2) col = MARK.hot;
            }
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
      if (alarm) lines.push([`Above ${alarm} % saturation`, share(hot), hot > 0]);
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
