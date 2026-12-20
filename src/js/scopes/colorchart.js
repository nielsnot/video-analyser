// Colour chart: place a grid over a chart in the picture (drag its corners)
// and compare every patch with reference values: published ColorChecker
// Classic values, or the same patches in the reference snapshot (another
// camera, or the same camera before a change). Snaps store the measured
// patches, so the live chart can be compared with an earlier state (after a
// change of light, white balance or camera settings).

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText } from "./common.js";
import { rgbToLab, deltaE2000 } from "../colormath.js";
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
const NEUTRALS = [19, 20, 21, 22]; // Neutral 8 .. 3.5 (0-based)
const PRIMARIES = [12, 13, 14, 15, 16, 17]; // Blue .. Cyan
const DEFAULT_CORNERS = [[0.2, 0.25], [0.8, 0.25], [0.8, 0.75], [0.2, 0.75]];

/** Bilinear point inside the quad (u, v in 0..1). */
function quad(c, u, v) {
  const top = [c[0][0] + (c[1][0] - c[0][0]) * u, c[0][1] + (c[1][1] - c[0][1]) * u];
  const bot = [c[3][0] + (c[2][0] - c[3][0]) * u, c[3][1] + (c[2][1] - c[3][1]) * u];
  return [top[0] + (bot[0] - top[0]) * v, top[1] + (bot[1] - top[1]) * v];
}

/** Average R'G'B' (0..1) of the middle half of each grid cell. */
function measure(preview, corners, cols, rows) {
  const out = [];
  const { width: W, height: H, rgb } = preview;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let R = 0, G = 0, B = 0, n = 0;
      for (let j = 0; j < 6; j++) {
        for (let i = 0; i < 6; i++) {
          const u = (c + 0.3 + (i / 5) * 0.4) / cols, v = (r + 0.3 + (j / 5) * 0.4) / rows;
          const [x, y] = quad(corners, u, v);
          const px = Math.min(W - 1, Math.max(0, Math.round(x * W))), py = Math.min(H - 1, Math.max(0, Math.round(y * H)));
          const k = (py * W + px) * 3;
          R += rgb[k]; G += rgb[k + 1]; B += rgb[k + 2]; n++;
        }
      }
      out.push([R / n / 255, G / n / 255, B / n / 255]);
    }
  }
  return out;
}

const chroma = ([, a, b]) => Math.hypot(a, b);
const hue = ([, a, b]) => ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;

export default {
  id: "colorchart",
  name: "Colour chart",
  help: "Drag the four corner handles onto the corners of the chart's patch area. ColorChecker Classic (24) is compared with published values: Delta E 2000 per patch, exposure and white balance from the grey patches, and saturation and hue of the six primaries. A grid of any size can be compared with the same patches in the reference snapshot, for example to match two cameras: take a snapshot of the chart on camera A, switch to camera B. Snap stores the measured patches: click a snap (A, B, ...) to compare the live chart with it (each patch then shows the snap's colour in its top-left corner and the Delta E between snap and now), click it again to stop, right-click to remove it.",
  defaults: { chart: "cc24", cols: 14, rows: 10, reference: "published", labels: "de", corners: DEFAULT_CORNERS },
  options: [
    { key: "chart", label: "Chart", type: "select", choices: [["cc24", "ColorChecker Classic (24)"], ["grid", "Grid (columns × rows)"]] },
    { key: "cols", label: "Columns", type: "range", min: 2, max: 20, step: 1, when: (s) => s.chart === "grid" },
    { key: "rows", label: "Rows", type: "range", min: 2, max: 20, step: 1, when: (s) => s.chart === "grid" },
    { key: "reference", label: "Compare with", type: "select", choices: [["published", "Published ColorChecker values"], ["snapshot", "Reference snapshot (another camera)"]] },
    { key: "labels", label: "Patch labels", type: "select", choices: [["de", "Delta E"], ["none", "None"]] },
    { label: "Remove all snaps", type: "action", run: (p, app) => { p.state.strip.clear(); app.dirty = true; } },
    { label: "Reset grid position", type: "action", run: (p, app) => { p.settings.corners = DEFAULT_CORNERS.map((c) => [...c]); app.layout.settingsChanged(p); } },
  ],

  needs() {
    return MASK.PREVIEW;
  },

  create() {
    return { strip: new SnapStrip() };
  },

  pointer(kind, e, panel, app) {
    const st = panel.state, s = panel.settings;
    if (st.strip.pointer(kind, e, () => takeSnap(st, app))) return true;
    const r = st.rect;
    if (!r) return false;
    const nx = (e.x - r.x) / r.w, ny = (e.y - r.y) / r.h;
    const corners = s.corners || DEFAULT_CORNERS;
    if (kind === "down" && e.button === 0) {
      const tol = (14 * st.dpr) / Math.min(r.w, r.h);
      const i = corners.findIndex(([x, y]) => Math.hypot(x - nx, y - ny) < tol * 1.5);
      if (i < 0) return false;
      st.dragCorner = i;
      return true;
    }
    if (st.dragCorner == null) return false;
    s.corners = corners.map((c, j) => (j === st.dragCorner ? [Math.max(0, Math.min(1, nx)), Math.max(0, Math.min(1, ny))] : [...c]));
    if (kind === "up") {
      st.dragCorner = null;
      app.layout.settingsChanged(panel);
    }
    return true;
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
    const cc = s.chart === "cc24";
    const cols = cc ? 6 : Number(s.cols), rows = cc ? 4 : Number(s.rows);
    const corners = s.corners || DEFAULT_CORNERS;

    // Picture on the left, results on the right.
    const side = Math.min(270 * dpr, w * 0.42);
    const aspect = frame.width / frame.height || p.width / p.height;
    const scale = Math.min((w - side - 16 * dpr) / aspect, h - 16 * dpr);
    const rect = { x: 8 * dpr, y: (h - scale) / 2, w: scale * aspect, h: scale };
    state.rect = rect;
    ctx.drawImage(previewCanvas(state, p), rect.x, rect.y, rect.w, rect.h);

    // Measurements and reference values.
    const measuredRgb = measure(p, corners, cols, rows);
    const measured = measuredRgb.map(([r, g, b]) => rgbToLab(r, g, b));
    let reference = null;
    if (s.reference === "snapshot") {
      const ref = app.reference && app.reference.preview;
      if (ref) reference = measure(ref, corners, cols, rows).map(([r, g, b]) => rgbToLab(r, g, b));
    } else if (cc) {
      reference = CC24.map(([, r, g, b]) => rgbToLab(r / 255, g / 255, b / 255));
    }
    const de = reference ? measured.map((m, i) => deltaE2000(m, reference[i])) : null;
    state.lastMeasure = { rgb: measuredRgb, lab: measured, cols, rows, cc };
    // Comparison with a snap (only when it has the same grid).
    const snapAll = state.strip.current;
    const snap = snapAll && snapAll.cols === cols && snapAll.rows === rows ? snapAll : null;
    const deSnap = snap ? measured.map((m, i) => deltaE2000(m, snap.lab[i])) : null;
    const labelDe = deSnap || de;

    // Grid overlay.
    const S = ([x, y]) => [rect.x + x * rect.w, rect.y + y * rect.h];
    ctx.save();
    ctx.lineWidth = 1 * dpr;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const pts = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]].map(([u, v]) => S(quad(corners, u / cols, v / rows)));
        const inner = [[c + 0.3, r + 0.3], [c + 0.7, r + 0.3], [c + 0.7, r + 0.7], [c + 0.3, r + 0.7]].map(([u, v]) => S(quad(corners, u / cols, v / rows)));
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
        if (snap) {
          // The snap's colour in the top-left half of the patch.
          const [sr, sg, sb] = snap.rgb[i].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255));
          ctx.fillStyle = `rgb(${sr},${sg},${sb})`;
          ctx.beginPath(); ctx.moveTo(...inner[0]); ctx.lineTo(...inner[1]); ctx.lineTo(...inner[3]); ctx.closePath(); ctx.fill();
        }
        const bad = labelDe && labelDe[i] > 5, warn = labelDe && labelDe[i] > 2;
        ctx.strokeStyle = bad ? COLORS.warn : warn ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.6)";
        ctx.beginPath(); inner.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
        if (labelDe && s.labels === "de") {
          const [cx, cy] = S(quad(corners, (c + 0.5) / cols, (r + 0.5) / rows));
          ctx.font = font(dpr, cols > 10 ? 9 : 11);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const text = labelDe[i].toFixed(1);
          const tw = ctx.measureText(text).width;
          ctx.fillStyle = "rgba(0,0,0,0.65)";
          ctx.fillRect(cx - tw / 2 - 3 * dpr, cy - 7 * dpr, tw + 6 * dpr, 14 * dpr);
          ctx.fillStyle = bad ? COLORS.warn : "#ffffff";
          ctx.fillText(text, cx, cy);
        }
      }
    }
    // Corner handles.
    for (const c of corners) {
      const [x, y] = S(c);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath(); ctx.arc(x, y, 6 * dpr, 0, Math.PI * 2); ctx.stroke(); ctx.fill();
    }
    ctx.restore();

    // Results.
    const x0 = w - side + 4 * dpr;
    let y = 16 * dpr;
    // Results stop above the snap buttons.
    const line = (label, value, warn = false) => {
      if (y > h - 42 * dpr) return;
      ctx.font = font(dpr, 11);
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillStyle = COLORS.label;
      ctx.fillText(label, x0, y);
      ctx.textAlign = "right";
      ctx.fillStyle = warn ? COLORS.warn : "#e0e0e0";
      ctx.fillText(value, w - 10 * dpr, y);
      y += 17 * dpr;
    };
    const heading = (t) => {
      if (y > h - 42 * dpr) return;
      ctx.font = font(dpr, 11);
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "left";
      ctx.fillText(t, x0, y);
      y += 18 * dpr;
    };
    // Snaps at the bottom of the results.
    const stripY = h - 30 * dpr;
    state.strip.draw(ctx, x0, stripY, w - x0 - 8 * dpr, dpr, true);
    const toY = (L) => (L > 8 ? ((L + 16) / 116) ** 3 : L / 903.3);
    if (snapAll && !snap) {
      heading(`Snap ${snapAll.letter} has another grid`);
    } else if (snap) {
      heading(`Now vs. snap ${snap.letter} (${snap.time})`);
      const avgS = deSnap.reduce((a, b) => a + b, 0) / deSnap.length;
      const maxS = Math.max(...deSnap);
      const worstS = deSnap.indexOf(maxS);
      line("Average Delta E", avgS.toFixed(2), avgS > 2);
      line("Maximum", `${maxS.toFixed(2)} (${cc ? CC24[worstS][0] : `row ${Math.floor(worstS / cols) + 1}, col ${(worstS % cols) + 1}`})`, maxS > 4);
      if (cc) {
        const stops = NEUTRALS.map((i) => Math.log2(toY(measured[i][0]) / toY(snap.lab[i][0]))).reduce((a, b) => a + b, 0) / NEUTRALS.length;
        const mean = (arr, k) => NEUTRALS.reduce((t, i) => t + arr[i][k], 0) / NEUTRALS.length;
        const db = mean(measured, 2) - mean(snap.lab, 2), da = mean(measured, 1) - mean(snap.lab, 1);
        line("Exposure", `${signed(stops, 2)} stop`, Math.abs(stops) > 0.17);
        line("Warmer / cooler", `b* ${signed(db)}${db > 0.5 ? " (warmer)" : db < -0.5 ? " (cooler)" : ""}`, Math.abs(db) > 2);
        line("Tint", `a* ${signed(da)}${da > 0.5 ? " (magenta)" : da < -0.5 ? " (green)" : ""}`, Math.abs(da) > 2);
      }
      y += 8 * dpr;
    }
    if (!de) {
      heading("No reference");
      ctx.font = font(dpr, 11);
      ctx.fillStyle = COLORS.label;
      ctx.fillText(s.reference === "snapshot" ? "Take a snapshot of the chart first." : "Published values exist", x0, y);
      y += 15 * dpr;
      if (s.reference !== "snapshot") ctx.fillText("only for the ColorChecker 24.", x0, y);
      return;
    }
    const avg = de.reduce((a, b) => a + b, 0) / de.length;
    const max = Math.max(...de);
    const worst = de.indexOf(max);
    heading("Delta E 2000");
    line("Average", avg.toFixed(2), avg > 3);
    line("Maximum", max.toFixed(2), max > 5);
    line("Worst patch", cc ? CC24[worst][0] : `Row ${Math.floor(worst / cols) + 1}, column ${(worst % cols) + 1}`);
    line("Patches under 2", `${de.filter((d) => d < 2).length} of ${de.length}`);
    if (cc) {
      y += 6 * dpr;
      heading("Greys");
      // Exposure from the neutral patches' lightness, in stops (Y ~ L* ^ 3 near mid-grey).
      const stops = NEUTRALS.map((i) => Math.log2(toY(measured[i][0]) / toY(reference[i][0]))).reduce((a, b) => a + b, 0) / NEUTRALS.length;
      line("Exposure", `${stops >= 0 ? "+" : "−"}${Math.abs(stops).toFixed(2)} stop`, Math.abs(stops) > 0.33);
      const a = NEUTRALS.reduce((s2, i) => s2 + measured[i][1], 0) / NEUTRALS.length;
      const b = NEUTRALS.reduce((s2, i) => s2 + measured[i][2], 0) / NEUTRALS.length;
      const warmCool = b > 0.5 ? `warm (b* +${b.toFixed(1)})` : b < -0.5 ? `cool (b* −${(-b).toFixed(1)})` : "neutral";
      const tint = a > 0.5 ? `magenta (a* +${a.toFixed(1)})` : a < -0.5 ? `green (a* −${(-a).toFixed(1)})` : "neutral";
      line("White balance", warmCool, Math.abs(b) > 2);
      line("Tint", tint, Math.abs(a) > 2);
      y += 6 * dpr;
      heading("Primaries");
      for (const i of PRIMARIES) {
        const satPct = (chroma(measured[i]) / Math.max(1e-6, chroma(reference[i]))) * 100;
        let dh = hue(measured[i]) - hue(reference[i]);
        if (dh > 180) dh -= 360;
        if (dh < -180) dh += 360;
        line(CC24[i][0], `${satPct.toFixed(0)}% sat, ${dh >= 0 ? "+" : "−"}${Math.abs(dh).toFixed(0)}°`, Math.abs(satPct - 100) > 15 || Math.abs(dh) > 8);
      }
    }
  },
};

/** Store the measured patches to compare with later. */
function takeSnap(state, app) {
  const m = state.lastMeasure;
  if (!m) return;
  const letter = state.strip.add({ rgb: m.rgb.map((c) => [...c]), lab: m.lab.map((c) => [...c]), cols: m.cols, rows: m.rows });
  app.notify(`Snap ${letter} stored. The chart is now compared with it; click ${letter} again to stop.`);
}

function previewCanvas(state, p) {
  if (!state.canvas || state.canvas.width !== p.width || state.canvas.height !== p.height) {
    state.canvas = document.createElement("canvas");
    state.canvas.width = p.width;
    state.canvas.height = p.height;
  }
  const c = state.canvas.getContext("2d");
  const img = c.createImageData(p.width, p.height);
  for (let i = 0, o = 0; i < p.width * p.height * 3; i += 3, o += 4) {
    img.data[o] = p.rgb[i]; img.data[o + 1] = p.rgb[i + 1]; img.data[o + 2] = p.rgb[i + 2]; img.data[o + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  return state.canvas;
}
