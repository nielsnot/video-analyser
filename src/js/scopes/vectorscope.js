// Vectorscope: Cb (horizontal) against Cr (vertical), with bar targets,
// skin tone line, degree ring and a saturation alert ring. Alternative
// projections (HSV, opponent colours) and layouts (semicircle, skin quadrant,
// rectangle) are available in the settings.

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, rgbToYcc, yccToRgb8, matrixIdFromName, Offscreen, MATRICES, drawReferenceTag } from "./common.js";
import { pins, valuesAt, drawPinMark, drawTag } from "../pins.js";
import { askText } from "../asktext.js";
import { SAMPLE_MASK, getSamples, Density, drawDensity, LineTrace } from "../samples.js";

const BARS = [
  ["R", 1, 0, 0],
  ["Mg", 1, 0, 1],
  ["B", 0, 0, 1],
  ["Cy", 0, 1, 1],
  ["G", 0, 1, 0],
  ["Yl", 1, 1, 0],
];
const SKIN_ANGLE = 123; // degrees from +Cb, counter-clockwise

/** Bar target positions in code offsets from the centre (512, 512). */
export function targets(matrix, level) {
  return BARS.map(([name, r, g, b]) => {
    const c = rgbToYcc(r * level, g * level, b * level, matrix);
    return { name, cb: c.cb - 512, cr: c.cr - 512 };
  });
}

/**
 * Position of a colour in the chosen projection, in the same units as Cb/Cr
 * code offsets so the graticule can be shared.
 *  - hsv: angle from the HSV hue (red where red sits on a Cb/Cr scope), radius = HSV saturation
 *  - opponent: red-green horizontally, yellow-blue vertically
 */
function project(projection, r, g, b, full) {
  if (projection === "hsv") {
    const R = Math.max(0, Math.min(1, r)), G = Math.max(0, Math.min(1, g)), B = Math.max(0, Math.min(1, b));
    const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
    if (max <= 0 || d <= 0) return [0, 0];
    let hue;
    if (max === R) hue = ((G - B) / d) % 6;
    else if (max === G) hue = (B - R) / d + 2;
    else hue = (R - G) / d + 4;
    const a = ((hue * 60 + 103 + 360) % 360) * (Math.PI / 180);
    const sat = d / max;
    return [Math.cos(a) * sat * full, Math.sin(a) * sat * full];
  }
  // Opponent colours.
  const k = full * 0.8;
  return [(r - g) * k, ((r + g) / 2 - b) * k];
}

function projectedTargets(projection, matrix, level, full) {
  return BARS.map(([name, r, g, b]) => {
    if (projection === "cbcr") {
      const c = rgbToYcc(r * level, g * level, b * level, matrix);
      return { name, cb: c.cb - 512, cr: c.cr - 512 };
    }
    const [x, y] = project(projection, r * level, g * level, b * level, full);
    return { name, cb: x, cr: y };
  });
}

/** Centre and radius (for +-512 codes at zoom 1) for a layout. */
function layoutGeometry(layout, w, h, dpr) {
  const m = 14 * dpr;
  // The 100 % ring lies at about 1.05 R, so 0.85 of the space keeps it and its labels inside.
  if (layout === "semicircle") return { cx: w / 2, cy: h - m, R: Math.min(w / 2 - m, h - 2 * m) * 0.85 };
  if (layout === "skin") return { cx: w - m, cy: h - m, R: (Math.min(w, h) - 2 * m) * 0.85 };
  return { cx: w / 2, cy: h / 2, R: Math.min(w, h) / 2 - m };
}

/** Chroma magnitude (in codes) of the 100 % bars; used as the 100 % saturation reference. */
export function fullSaturation(matrix) {
  return Math.max(...targets(matrix, 1).map((t) => Math.hypot(t.cb, t.cr)));
}

export default {
  id: "vectorscope",
  graticule: true,
  marks: true,
  markers: {
    list(s, panel) {
      const full = (panel && panel.state.geom && panel.state.geom.full) || fullSaturation("709");
      return (s.markers || []).map((m, i) => {
        let hue = (Math.atan2(m.cr - 512, m.cb - 512) * 180) / Math.PI;
        if (hue < 0) hue += 360;
        return {
          id: i,
          label: m.label || "",
          fields: [
            { value: Math.round(hue), unit: "°", step: 1, min: 0, max: 360, title: "Hue angle" },
            { value: Math.round((Math.hypot(m.cb - 512, m.cr - 512) / full) * 1000) / 10, unit: "%", step: 0.5, min: 0, max: 150, title: "Saturation (100 % = the 100 % colour bars)" },
          ],
        };
      });
    },
    edit(s, i, change, panel) {
      const markers = [...(s.markers || [])];
      if (!markers[i]) return;
      if (change === null) {
        markers.splice(i, 1);
      } else {
        let m = { ...markers[i] };
        if (change.label !== undefined) m.label = change.label;
        if (change.values) {
          const full = (panel && panel.state.geom && panel.state.geom.full) || fullSaturation("709");
          const a = (change.values[0] * Math.PI) / 180;
          const r = (change.values[1] / 100) * full;
          m = { ...m, cb: Math.round(512 + Math.cos(a) * r), cr: Math.round(512 + Math.sin(a) * r) };
        }
        markers[i] = m;
      }
      s.markers = markers;
    },
  },
  cursor: true,
  quick: [
    { type: "mark", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { key: "gain", label: "Intensity" },
    "grat",
    { key: "hueRing", label: "Colors", icon: "wheel", title: "Colour ring" },
    { key: "background", label: "Backdrop", short: { black: "Off", tint: "Tint", wheel: "Wheel" }, when: (s) => (s.projection || "cbcr") !== "opponent" },
    { key: "colorize", label: "Trace", type: "toggle", title: "Colourise the trace", when: (s) => s.style !== "lines" },
    { key: "style", label: "Style", short: { dots: "Dots", lines: "Lines" } },
    { key: "zoom", label: "Zoom", short: { 1: "1×", 2: "2×", 4: "4×" } },
  ],
  name: "Vectorscope",
  help: "Colour only: the angle is the hue, the distance from the centre is the saturation; greys sit in the centre. Solid boxes are the 75 % colour-bar targets, dashed boxes 100 %. The dashed diagonal line is the skin tone line. Mark (in the bar that appears while hovering) places a marker that shows its hue and saturation; hover Mark for the list of markers, to rename, move or remove them. Double-click to fill the window.",
  hint: (s) => ((s.projection || "cbcr") === "cbcr" ? "Mark: place a marker · right-click a marker: remove it · double-click: fill the window" : "Double-click: fill the window"),
  defaults: {
    standard: "auto",
    targets: "both",
    skinLine: true,
    degreeRing: true,
    colorize: true,
    zoom: 1,
    gain: 1,
    alertRing: false,
    alertLevel: 100,
    markers: [],
    projection: "cbcr",
    layout: "circle",
    showReference: true,
    style: "dots",
    hueRing: true,
    background: "tint",
    backgroundLevel: 35,
    skinBand: 10,
    iqLines: false,
    maxRing: false,
    percentRings: false,
  },
  options: [
    { key: "projection", label: "Projection", type: "select", choices: [["cbcr", "Cb / Cr (standard)"], ["hsv", "HSV hue and saturation"], ["opponent", "Opponent colours (R−G, Y−B)"]] },
    { key: "layout", label: "Layout", type: "select", choices: [["circle", "Circle"], ["semicircle", "Upper half"], ["skin", "Skin quadrant"], ["rectangle", "Rectangle with grid"]] },
    { key: "standard", label: "Targets for", type: "select", choices: [["auto", "Auto (signal matrix)"], ["601", "Rec. 601"], ["709", "Rec. 709"], ["2020", "Rec. 2020"]] },
    { key: "targets", label: "Bar targets", type: "select", choices: [["both", "75 % and 100 %"], ["75", "75 %"], ["100", "100 %"], ["none", "None"]] },
    { key: "zoom", label: "Zoom", type: "select", choices: [[1, "1×"], [2, "2×"], [4, "4×"]] },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 4, step: 0.1 },
    { key: "style", label: "Trace", type: "select", choices: [["dots", "Dots (one per pixel)"], ["lines", "Lines between neighbouring pixels, in their colours"]] },
    { key: "colorize", label: "Colourise trace", type: "check", when: (s) => s.style !== "lines" },
    { key: "hueRing", label: "Colour ring", type: "check", when: (s) => (s.layout || "circle") !== "rectangle" && (s.projection || "cbcr") !== "opponent" },
    { key: "background", label: "Background", type: "select", when: (s) => (s.projection || "cbcr") !== "opponent", choices: [["black", "Black"], ["tint", "Soft colour tint"], ["wheel", "Colour wheel"]] },
    { key: "backgroundLevel", label: "Background brightness (%)", type: "range", min: 5, max: 100, step: 5, when: (s) => s.background && s.background !== "black" && (s.projection || "cbcr") !== "opponent" },
    { key: "percentRings", label: "Rings at 25, 50, 75 and 100 % with labels", type: "check", when: (s) => (s.layout || "circle") !== "rectangle" },
    { key: "cursor", label: "Hue and saturation under the mouse", type: "check", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { key: "showReference", label: "Show the reference snapshot in pink", type: "check", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { key: "skinLine", label: "Skin tone line", type: "check" },
    { key: "skinBand", label: "Skin tone tolerance band", type: "select", when: (s) => s.skinLine, choices: [[0, "Off"], [5, "± 5°"], [10, "± 10°"], [15, "± 15°"], [20, "± 20°"]] },
    { key: "iqLines", label: "I and Q lines (123° and 33°)", type: "check", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { key: "maxRing", label: "Max ring: the farthest saturation of the last seconds", type: "check", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { key: "degreeRing", label: "Degree ring", type: "check" },
    { key: "alertRing", label: "Saturation alert ring", type: "check", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { key: "alertLevel", label: "Alert ring level (% of 100 % bars)", type: "range", min: 50, max: 130, step: 5, when: (s) => s.alertRing },
    { label: "Mark (in the bar at the bottom while hovering) places a marker; right-click a marker to remove it. Hover Mark to rename, move or remove markers.", type: "heading", when: (s) => (s.projection || "cbcr") === "cbcr" },
    { label: "Clear markers", type: "action", when: (s) => s.markers && s.markers.length > 0, run: (p, app) => {
      p.settings.markers = [];
      app.layout.settingsChanged(p);
    } },
  ],

  pointer(kind, e, panel, app) {
    const g = panel.state.geom;
    if (!g || (panel.settings.projection || "cbcr") !== "cbcr") return false;
    const s = panel.settings;
    const cb = 512 + (e.x - g.cx) / g.k;
    const cr = 512 - (e.y - g.cy) / g.k;
    if (kind === "mark") {
      // On an existing marker: name it. Elsewhere: a new marker.
      const tol = (8 * g.dpr) / g.k;
      const old = (s.markers || []).find((m) => Math.hypot(m.cb - cb, m.cr - cr) <= tol);
      if (old) {
        askText({ x: e.ev.clientX, y: e.ev.clientY, value: old.label || "", title: "Name this marker", placeholder: "e.g. Skin cam 1" }).then((label) => {
          if (label === null) return;
          s.markers = s.markers.map((m) => (m === old ? { ...m, label } : m));
          app.layout.settingsChanged(panel);
        });
        return true;
      }
      s.markers = [...(s.markers || []), { cb: Math.round(cb), cr: Math.round(cr) }];
      app.layout.settingsChanged(panel);
      return true;
    }
    if (kind === "contextmenu") {
      const tol = (8 * g.dpr) / g.k;
      const i = (s.markers || []).findIndex((m) => Math.hypot(m.cb - cb, m.cr - cr) <= tol);
      if (i < 0) return false;
      s.markers = s.markers.filter((_, j) => j !== i);
      app.layout.settingsChanged(panel);
      return true;
    }
    return false;
  },

  needs(s) {
    if (s.style === "lines") return SAMPLE_MASK | ((s.projection || "cbcr") === "cbcr" && (s.alertRing || s.maxRing) ? MASK.VECTOR : 0);
    return (s.projection || "cbcr") === "cbcr" ? MASK.VECTOR : SAMPLE_MASK;
  },

  create() {
    return { off: null, colorKey: null, density: new Density(), lines: new LineTrace() };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const matrix = s.standard === "auto" ? matrixIdFromName(app.status && app.status.matrix) : s.standard;
    const zoom = Number(s.zoom) || 1;
    const projection = s.projection || "cbcr";
    const layout = s.layout || "circle";
    const { cx, cy, R } = layoutGeometry(layout, w, h, dpr); // R: radius for +-512 codes at zoom 1
    if (R < 20) return;
    const k = (R * zoom) / 512; // pixels per code
    const full = fullSaturation(matrix);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();

    if (s.background && s.background !== "black" && projection !== "opponent") {
      drawBackdrop(ctx, state, cx, cy, full * k, layout === "rectangle" ? 1.3 : 1.12, s, projection, matrix);
    }
    if (s.hueRing && layout !== "rectangle" && projection !== "opponent") drawHueRing(ctx, cx, cy, R, dpr, projection, matrix);

    // Trace.
    const lines = s.style === "lines";
    const vec = projection === "cbcr" ? frame && frame.vector : null;
    const smp = projection !== "cbcr" || lines ? getSamples(frame, matrix) : null;
    let beyond = null;
    if (lines && smp && smp.n) {
      const span = 1024; // the image spans all codes; k (pixels per code) holds the zoom
      const pos = projection === "cbcr"
        ? (i, o) => { o.x = (smp.cb[i] - 512) / span + 0.5; o.y = (smp.cr[i] - 512) / span + 0.5; }
        : (i, o) => { const [x, y] = project(projection, smp.r[i], smp.g[i], smp.b[i], full); o.x = x / span + 0.5; o.y = y / span + 0.5; };
      const color = (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); };
      const size = Math.min((1024 * k) / dpr, 900);
      const img = state.lines.render(size, size, smp, pos, color, s.gain);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, cx - 512 * k, cy - 512 * k, 1024 * k, 1024 * k);
      ctx.restore();
      if (vec && s.alertRing) beyond = shareBeyond(vec, (full * s.alertLevel) / 100);
    } else if (smp && smp.n) {
      const span = 1024; // the image spans all codes; k (pixels per code) holds the zoom
      const map = (i, o) => {
        const [x, y] = project(projection, smp.r[i], smp.g[i], smp.b[i], full);
        o.x = x / span + 0.5;
        o.y = y / span + 0.5;
        return true;
      };
      const color = s.colorize ? (i, c) => { c.r = Math.max(0, smp.r[i]); c.g = Math.max(0, smp.g[i]); c.b = Math.max(0, smp.b[i]); } : null;
      const size = (1024 * k) / dpr;
      const img = state.density.render(Math.min(size, 1200), Math.min(size, 1200), smp.n, map, color, s.gain);
      drawDensity(ctx, img, cx - 512 * k, cy - 512 * k, 1024 * k, 1024 * k, dpr);
    }
    if (vec && !lines) {
      const img = traceImage(state, vec, s, matrix);
      // Draw a few slightly offset copies with "lighten" so single bins
      // (e.g. colour bars) show up as visible dots rather than sub-pixel specks.
      ctx.save();
      ctx.globalCompositeOperation = "lighten";
      ctx.imageSmoothingEnabled = true;
      const d = 0.8 * dpr;
      for (const [ox, oy] of [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]]) {
        ctx.drawImage(img, cx - 512 * k + ox, cy - 512 * k + oy, 1024 * k, 1024 * k);
      }
      ctx.restore();
      if (s.alertRing) beyond = shareBeyond(vec, (full * s.alertLevel) / 100);
    }
    const refVec = projection === "cbcr" && s.showReference && app.reference && app.reference.vector;
    if (refVec) {
      drawReferenceTag(ctx, w, dpr, app);
      const img = referenceImage(state, refVec, s);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const d = 0.8 * dpr;
      for (const [ox, oy] of [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]]) {
        ctx.drawImage(img, cx - 512 * k + ox, cy - 512 * k + oy, 1024 * k, 1024 * k);
      }
      ctx.restore();
    }

    // Graticule.
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - full * k * 1.1, cy);
    ctx.lineTo(cx + full * k * 1.1, cy);
    ctx.moveTo(cx, cy - full * k * 1.1);
    ctx.lineTo(cx, cy + full * k * 1.1);
    ctx.stroke();
    if (layout === "rectangle") {
      // Square grid every 25 % of the 100 % bars.
      ctx.strokeStyle = COLORS.grid;
      for (let f = -1.25; f <= 1.25001; f += 0.25) {
        if (Math.abs(f) < 1e-6) continue;
        ctx.beginPath();
        ctx.moveTo(cx + f * full * k, cy - full * k * 1.25); ctx.lineTo(cx + f * full * k, cy + full * k * 1.25);
        ctx.moveTo(cx - full * k * 1.25, cy - f * full * k); ctx.lineTo(cx + full * k * 1.25, cy - f * full * k);
        ctx.stroke();
      }
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, full * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = COLORS.grid;
      for (const f of s.percentRings ? [0.25, 0.5, 0.75] : [0.75]) {
        ctx.beginPath();
        ctx.arc(cx, cy, full * f * k, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (s.percentRings) {
        // Labels along the upper-right diagonal, between the R and Mg targets.
        ctx.fillStyle = COLORS.label;
        ctx.font = font(dpr, 9);
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        const t = Math.PI / 4;
        for (const f of [0.25, 0.5, 0.75, 1]) {
          const r = full * f * k;
          if (r < 18 * dpr) continue;
          ctx.fillText(`${f * 100}%`, cx + Math.cos(t) * r + 3 * dpr, cy - Math.sin(t) * r - 1 * dpr);
        }
      }
    }

    if (s.degreeRing && layout !== "rectangle" && projection !== "opponent") {
      ctx.strokeStyle = COLORS.gridMajor;
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 9);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let a = 0; a < 360; a += 5) {
        const t = (a * Math.PI) / 180;
        const len = (a % 30 === 0 ? 8 : a % 10 === 0 ? 5 : 2.5) * dpr;
        const r0 = full * k;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(t) * r0, cy - Math.sin(t) * r0);
        ctx.lineTo(cx + Math.cos(t) * (r0 + len), cy - Math.sin(t) * (r0 + len));
        ctx.stroke();
        if (a % 30 === 0 && zoom === 1 && R > 120 * dpr) {
          const rl = r0 + 16 * dpr;
          ctx.fillText(`${a}°`, cx + Math.cos(t) * rl, cy - Math.sin(t) * rl);
        }
      }
    }

    if (s.iqLines && projection === "cbcr") {
      // I (along the skin tones) and Q, through the centre.
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1 * dpr;
      ctx.font = font(dpr, 10);
      ctx.fillStyle = "rgba(255, 255, 255, 0.5)";
      for (const [deg, name] of [[123, "I"], [33, "Q"]]) {
        const t = (deg * Math.PI) / 180, r = full * k * 1.15;
        ctx.beginPath();
        ctx.moveTo(cx - Math.cos(t) * r, cy + Math.sin(t) * r);
        ctx.lineTo(cx + Math.cos(t) * r, cy - Math.sin(t) * r);
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(name, cx + Math.cos(t) * (r + 8 * dpr), cy - Math.sin(t) * (r + 8 * dpr));
      }
    }
    if (s.skinLine) {
      // The skin line follows typical skin colour in the chosen projection.
      let angle = SKIN_ANGLE;
      if (projection !== "cbcr") {
        const [x, y] = project(projection, 0.8, 0.6, 0.5, full);
        angle = (Math.atan2(y, x) * 180) / Math.PI;
      }
      const t = (angle * Math.PI) / 180;
      const band = Number(s.skinBand) || 0;
      if (band) {
        // Tolerance: skin tones within ± band degrees of the line.
        const a0 = -(angle + band) * (Math.PI / 180), a1 = -(angle - band) * (Math.PI / 180);
        ctx.fillStyle = "rgba(255, 196, 140, 0.10)";
        ctx.strokeStyle = "rgba(255, 196, 140, 0.35)";
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, full * k * 1.1, a0, a1);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(t) * full * k * 1.1, cy - Math.sin(t) * full * k * 1.1);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const levels = s.targets === "both" ? [0.75, 1] : s.targets === "75" ? [0.75] : s.targets === "100" ? [1] : [];
    for (const level of levels) {
      const box = (level === 1 ? 28 : 24) * k; // target box size in codes
      ctx.strokeStyle = level === 1 ? "rgba(255,255,255,0.45)" : "rgba(255,255,255,0.75)";
      if (level === 1 && levels.length > 1) ctx.setLineDash([3 * dpr, 2 * dpr]);
      for (const t of projectedTargets(projection, matrix, level, full)) {
        const x = cx + t.cb * k;
        const y = cy - t.cr * k;
        ctx.strokeRect(x - box / 2, y - box / 2, box, box);
      }
      ctx.setLineDash([]);
    }
    if (levels.length) {
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 10);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const t of projectedTargets(projection, matrix, levels[levels.length - 1], full)) {
        const len = Math.hypot(t.cb, t.cr) || 1;
        const x = cx + (t.cb / len) * (len * k + 16 * dpr);
        const y = cy - (t.cr / len) * (len * k + 16 * dpr);
        ctx.fillText(t.name, x, y);
      }
    }

    // Markers: hue angle and saturation relative to the 100 % bars.
    state.geom = { cx, cy, k, dpr, full };
    if (projection === "cbcr" && frame) {
      // Pins from the Picture panel at their colour.
      pins.list.forEach((pin, n) => {
        const v = valuesAt(frame, pin.x, pin.y, matrix);
        if (v) drawPinMark(ctx, cx + (v.cb - 512) * k, cy - (v.cr - 512) * k, n + 1, dpr, font);
      });
    }
    const cur = state.cursor;
    if (cur && projection === "cbcr" && s.cursor !== false && Math.hypot(cur.x - cx, cur.y - cy) <= R) {
      // Hue and saturation under the mouse.
      const dcb = (cur.x - cx) / k, dcr = -(cur.y - cy) / k;
      let hue = (Math.atan2(dcr, dcb) * 180) / Math.PI;
      if (hue < 0) hue += 360;
      const sat = (Math.hypot(dcb, dcr) / full) * 100;
      ctx.save();
      ctx.strokeStyle = "rgba(240,240,234,0.45)";
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();
      ctx.restore();
      drawTag(ctx, `${Math.round(hue)}°   ${sat.toFixed(sat < 10 ? 1 : 0)} %`, cur.x + 12 * dpr, cur.y - 22 * dpr, dpr, font, { bounds: { x: 0, y: 0, w, h } });
    }
    for (const m of projection === "cbcr" ? s.markers || [] : []) {
      const x = cx + (m.cb - 512) * k;
      const y = cy - (m.cr - 512) * k;
      const a = 5 * dpr;
      ctx.strokeStyle = "rgba(0,0,0,0.8)";
      ctx.lineWidth = 3 * dpr;
      ctx.beginPath();
      ctx.moveTo(x - a, y); ctx.lineTo(x + a, y); ctx.moveTo(x, y - a); ctx.lineTo(x, y + a);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.25 * dpr;
      ctx.stroke();
      let hue = (Math.atan2(m.cr - 512, m.cb - 512) * 180) / Math.PI;
      if (hue < 0) hue += 360;
      const sat = (Math.hypot(m.cb - 512, m.cr - 512) / full) * 100;
      ctx.fillStyle = "#ffffff";
      ctx.font = font(dpr, 10);
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${m.label ? `${m.label}  ` : ""}${Math.round(hue)}°, ${Math.round(sat)}%`, x + 7 * dpr, y - 4 * dpr);
    }

    if (s.maxRing && projection === "cbcr" && vec) {
      // The farthest saturation of the last three seconds.
      const now = performance.now();
      const far = farthest(vec, full);
      state.maxHistory = (state.maxHistory || []).filter((m) => now - m.t < 3000);
      if (far != null) state.maxHistory.push({ t: now, r: far });
      const r = Math.max(0, ...state.maxHistory.map((m) => m.r));
      if (r > 0) {
        ctx.strokeStyle = "rgba(90, 210, 255, 0.85)";
        ctx.setLineDash([2 * dpr, 3 * dpr]);
        ctx.beginPath();
        ctx.arc(cx, cy, r * k, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = font(dpr, 10);
        ctx.fillStyle = "rgba(90, 210, 255, 0.95)";
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(`Max ${Math.round((r / full) * 100)} %`, cx + r * k * 0.71 + 4 * dpr, cy - r * k * 0.71);
      }
    }
    if (s.alertRing && projection === "cbcr") {
      ctx.strokeStyle = COLORS.warn;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.arc(cx, cy, ((full * s.alertLevel) / 100) * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // Labels.
    ctx.font = font(dpr, 10);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = COLORS.label;
    const projName = { cbcr: `Rec. ${matrix}`, hsv: "HSV", opponent: "Opponent" }[projection];
    ctx.fillText(projName, 8 * dpr, 6 * dpr);
    if (zoom > 1) {
      ctx.textAlign = "right";
      ctx.fillText(`Zoom ${zoom}×`, w - 8 * dpr, 6 * dpr);
      ctx.textAlign = "left";
    }
    if (beyond !== null) {
      ctx.fillStyle = beyond > 0 ? COLORS.warn : COLORS.label;
      ctx.fillText(`Beyond ring: ${fmtShare(beyond)}`, 8 * dpr, 20 * dpr);
    }
    if (!vec && !(smp && smp.n)) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};

/** Distance (in codes) of the farthest vectorscope bin with a few pixels in it. */
function farthest(vec, full) {
  const n = vec.size, c = vec.counts;
  let total = 0;
  for (let i = 0; i < c.length; i++) total += c[i];
  if (!total) return null;
  const min = Math.max(2, total * 0.00002); // ignore lone noise pixels
  let best = 0;
  for (let j = 0; j < n; j++) {
    const dcr = j * 4 + 2 - 512;
    for (let i = 0; i < n; i++) {
      if (c[j * n + i] < min) continue;
      const d = Math.hypot(i * 4 + 2 - 512, dcr);
      if (d > best) best = d;
    }
  }
  return Math.min(best, full * 1.6);
}

const fmtShare = (p) => (p === 0 ? "0" : p < 0.01 ? "< 0.01 %" : `${p.toFixed(2)} %`);

/** Percentage of pixel pairs whose chroma magnitude exceeds `radius` codes. */
/**
 * The fully saturated colour that belongs to direction `a` (radians,
 * counter-clockwise from +Cb) in a projection, as [r, g, b] in 0..1.
 */
export function hueAt(a, projection, kr, kb) {
  if (projection === "hsv") {
    const hue = (((a * 180) / Math.PI - 103 + 360) % 360) / 60;
    const x = 1 - Math.abs((hue % 2) - 1);
    return [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(hue) % 6];
  }
  const kg = 1 - kr - kb;
  const pb = Math.cos(a) * 0.3, pr = Math.sin(a) * 0.3;
  let r = 0.5 + 2 * (1 - kr) * pr;
  let b = 0.5 + 2 * (1 - kb) * pb;
  let g = (0.5 - kr * r - kb * b) / kg;
  const lo = Math.min(r, g, b), hi = Math.max(r, g, b) - lo || 1;
  return [(r - lo) / hi, (g - lo) / hi, (b - lo) / hi];
}

/**
 * Coloured background behind the trace: each direction in its own hue, so
 * you can read colours off the scope.
 *  - tint: dark at the centre, stronger towards the 100 % ring
 *  - wheel: the same at every distance, like a colour wheel
 * Rendered once per size and setting; the trace is drawn over it with
 * "lighten", so it never hides or changes the measurement.
 */
function drawBackdrop(ctx, state, cx, cy, ringPx, extent, s, projection, matrix) {
  const size = Math.max(16, Math.min(700, Math.round(2 * ringPx * extent)));
  const key = `${size}|${s.background}|${s.backgroundLevel}|${projection}|${matrix}`;
  if (state.backdropKey !== key) {
    const [kr, kb] = MATRICES[matrix] || MATRICES[709];
    const off = state.backdrop || document.createElement("canvas");
    off.width = off.height = size;
    const c = off.getContext("2d");
    const img = c.createImageData(size, size);
    const half = size / 2, ring = half / extent;
    const level = (s.backgroundLevel ?? 40) / 100;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x + 0.5 - half, dy = half - (y + 0.5);
        const d = Math.hypot(dx, dy) / ring; // 1 at the 100 % ring
        if (d > extent) continue;
        // Fade out just beyond the ring so the edge isn't hard.
        const edge = Math.min(1, (extent - d) / (extent - 1));
        const strength = (s.background === "wheel" ? 0.55 : 0.5 * Math.min(1, d) ** 0.7) * level * edge;
        const [r, g, b] = hueAt(Math.atan2(dy, dx), projection, kr, kb);
        const o = (y * size + x) * 4;
        img.data[o] = r * 255 * strength;
        img.data[o + 1] = g * 255 * strength;
        img.data[o + 2] = b * 255 * strength;
        img.data[o + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
    state.backdrop = off;
    state.backdropKey = key;
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.globalCompositeOperation = "lighten";
  const r = ringPx * extent;
  ctx.drawImage(state.backdrop, cx - r, cy - r, 2 * r, 2 * r);
  ctx.restore();
}

/**
 * A ring around the scope in the colour that belongs to each direction, so the
 * hues can be read at a glance.
 */
export function drawHueRing(ctx, cx, cy, R, dpr, projection, matrix) {
  const [kr, kb] = MATRICES[matrix] || MATRICES[709];
  const width = 5 * dpr;
  const radius = R - width / 2 - dpr;
  ctx.save();
  ctx.lineWidth = width;
  const steps = 180;
  for (let i = 0; i < steps; i++) {
    const a0 = (i / steps) * Math.PI * 2, a1 = ((i + 1.15) / steps) * Math.PI * 2;
    const [r, g, b] = hueAt((a0 + a1) / 2, projection, kr, kb);
    ctx.strokeStyle = `rgb(${Math.round(r * 235)}, ${Math.round(g * 235)}, ${Math.round(b * 235)})`;
    ctx.beginPath();
    // Canvas angles run clockwise; the scope's run counter-clockwise.
    ctx.arc(cx, cy, radius, -a1, -a0);
    ctx.stroke();
  }
  ctx.restore();
}

function shareBeyond(vec, radius) {
  const n = vec.size;
  let total = 0;
  let out = 0;
  const r2 = radius * radius;
  for (let j = 0; j < n; j++) {
    const dcr = j * 4 + 2 - 512;
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      if (!c) continue;
      total += c;
      const dcb = i * 4 + 2 - 512;
      if (dcb * dcb + dcr * dcr > r2) out += c;
    }
  }
  return total ? (out / total) * 100 : 0;
}

/** The reference snapshot's trace in pink. */
function referenceImage(state, vec, s) {
  const n = vec.size;
  if (!state.refOff || state.refOff.image.width !== n) state.refOff = new Offscreen(n, n);
  let total = 0;
  for (let i = 0; i < vec.counts.length; i++) total += vec.counts[i];
  const scale = (255 / Math.log1p(Math.max(2, total / 3000))) * s.gain * 0.7;
  const px = state.refOff.image.data;
  const [r, g, b] = COLORS.reference;
  for (let j = 0; j < n; j++) {
    const row = n - 1 - j;
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      const o = (row * n + i) * 4;
      px[o] = r; px[o + 1] = g; px[o + 2] = b;
      px[o + 3] = c ? Math.min(255, Math.max(40, Math.log1p(c) * scale)) : 0;
    }
  }
  return state.refOff.commit();
}

function traceImage(state, vec, s, matrix) {
  const n = vec.size;
  if (!state.off || state.off.image.width !== n) state.off = new Offscreen(n, n);
  // Per-bin colour for the colourised mode, cached per matrix.
  if (state.colorKey !== matrix) {
    state.colors = new Uint8Array(n * n * 3);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const cb = i * 4 + 2;
        const cr = j * 4 + 2;
        const [r, g, b] = yccToRgb8(560, cb, cr, matrix);
        const m = Math.max(r, g, b, 1);
        const o = (j * n + i) * 3;
        state.colors[o] = (r / m) * 255;
        state.colors[o + 1] = (g / m) * 255;
        state.colors[o + 2] = (b / m) * 255;
      }
    }
    state.colorKey = matrix;
  }
  let total = 0;
  for (let i = 0; i < vec.counts.length; i++) total += vec.counts[i];
  const reference = Math.max(2, total / 3000);
  const scale = (255 / Math.log1p(reference)) * s.gain;
  const px = state.off.image.data;
  for (let j = 0; j < n; j++) {
    const row = n - 1 - j; // +Cr up
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      const o = (row * n + i) * 4;
      if (!c) {
        px[o + 3] = 0;
        continue;
      }
      const a = Math.min(255, Math.max(40, Math.log1p(c) * scale));
      if (s.colorize) {
        const k = (j * n + i) * 3;
        px[o] = 60 + state.colors[k] * 0.77;
        px[o + 1] = 60 + state.colors[k + 1] * 0.77;
        px[o + 2] = 60 + state.colors[k + 2] * 0.77;
      } else {
        px[o] = 150;
        px[o + 1] = 255;
        px[o + 2] = 175;
      }
      px[o + 3] = a;
    }
  }
  return state.off.commit();
}
