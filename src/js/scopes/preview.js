// Picture panel: the incoming signal with optional false colour, zebra,
// focus peaking and gamut overlays. Regions of interest are drawn here.

import { MASK, CH, histChannel } from "../frame.js";
import { fitCanvas, font, drawMessage, idleText, COLORS, Offscreen, pctToCode, matrixIdFromName } from "./common.js";
import { PRESETS, DEFAULT_CUSTOM, bandsFor, codeTable, bandShares, cubeLut, gamutMatrix, outOfGamut, presetChoices, presetName } from "../falsecolor.js";
import { openLegendEditor, drawGradient } from "../legend-editor.js";
import { drawRegions, personRegions, PARTS } from "../selection.js";
import { pins, valuesAt, describeValues, drawPinMark, drawTag, PIN_FORMATS } from "../pins.js";
import { askText } from "../asktext.js";
import { isZoomed, zoomedRect, zoomAround, nextStep, pan, sendZoom } from "../zoom.js";
import { sdrView, HDR } from "../hdr.js";

/** The source's HDR transfer from Settings: "sdr", "pq" or "hlg". */
const transferOf = (app) => (app && app.hdr ? app.hdr() : "sdr");

/** Grey value of one pixel for the channel view (Y uses Rec. 709 weights). */
const CHANNEL_PICK = {
  r: (r) => r,
  g: (_r, g) => g,
  b: (_r, _g, b) => b,
  luma: (r, g, b) => Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b),
};

const PEAKING_COLORS = {
  red: [255, 59, 48],
  green: [60, 230, 100],
  blue: [70, 140, 255],
  yellow: [255, 214, 10],
  white: [255, 255, 255],
};

const isFalse = (s) => s.view === "false";

/** Corner brackets around a box: what's inside stays visible. */
function drawBrackets(ctx, x, y, fw, fh, dpr, strength = 1) {
  const c = Math.min(fw, fh) * 0.22;
  ctx.save();
  ctx.beginPath();
  for (const [px, py, dx, dy] of [[x, y, 1, 1], [x + fw, y, -1, 1], [x, y + fh, 1, -1], [x + fw, y + fh, -1, -1]]) {
    ctx.moveTo(px + dx * c, py);
    ctx.lineTo(px, py);
    ctx.lineTo(px, py + dy * c);
  }
  ctx.globalAlpha = strength;
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.lineWidth = 3.5 * dpr;
  ctx.stroke();
  ctx.strokeStyle = "#f0f0ea";
  ctx.lineWidth = (strength >= 1 ? 1.5 : 1) * dpr;
  ctx.stroke();
  ctx.restore();
}

export default {
  id: "preview",
  name: "Picture",
  help: "The incoming picture (640 pixels wide). In the settings: zebra for over- and underexposure, focus peaking, false colour with a share per band and .cube export, a gamut warning, and comparison with the reference snapshot (wipe or blend). Draw regions here with the Rectangle and Ellipse tools; right-click a region to remove it.",
  hint: (s, app) => (app && app.selection && app.selection.tool !== "none" ? "Drag to draw a region (Shift: square / circle) · right-click a region: remove it" : s.compare === "wipe" ? "Drag the divider to wipe between the reference and live · right-click a region: remove it" : "Pin (bottom bar): show a point's values live · right-click a pin or region: remove it"),
  // Value under the mouse, and pins placed with Pin in the quick bar.
  cursor: true,
  marks: true,
  markers: {
    noun: "pin",
    list() {
      return pins.list.map((pin, i) => ({
        id: i,
        tag: String(i + 1),
        label: pin.label || "",
        fields: [
          { value: Math.round(pin.x * 1000) / 10, unit: "%", step: 0.1, min: 0, max: 100, title: "Across the picture (0 % = left)" },
          { value: Math.round(pin.y * 1000) / 10, unit: "%", step: 0.1, min: 0, max: 100, title: "Down the picture (0 % = top)" },
        ],
      }));
    },
    edit(s, i, change) {
      if (!pins.list[i]) return;
      if (change === null) return pins.remove(i);
      if (change.label !== undefined) pins.setLabel(i, change.label);
      if (change.values) pins.move(i, change.values[0] / 100, change.values[1] / 100);
    },
  },
  quick: [
    {
      type: "action",
      label: "Zoom",
      text: "Zoom",
      title: "Zoom in steps (2×, 4×, 8×, back to 1×) on the followed face, or the upper third of the picture. Mouse wheel: zoom where the mouse is. Drag: move. Middle click: back to 1×.",
      run: (p, app) => {
        p.state.zoom = nextStep(p.state.zoom, app);
        sendZoom(app, p.state.zoom);
        app.dirty = true;
        return true;
      },
    },
    { type: "action", label: "False", text: "Legend", title: "Make or edit your own false colour legend (e.g. mark the pitch around 50 %)", run: (p, app) => (openLegendEditor(p, app), false) },
    { key: "channel", label: "Ch", type: "cycle", title: "Show one channel in grey", short: { rgb: "RGB", r: "R", g: "G", b: "B", luma: "Y" } },
    { key: "safe", label: "Safe", type: "cycle", title: "Safe areas", short: { off: "Off", both: "Both", action: "Action", title: "Title" } },
    { type: "mark", label: "Pin", title: "Click in the picture to pin a point and see its values live, also in the waveform and vectorscope (Shift: several); click a pin in Pin mode to name it; right-click a pin to remove it. Hover here for the list of pins" },
  ],
  onCursor(cursor) {
    pins.hover = !!cursor;
  },
  defaults: {
    faces: true,
    safe: "off",
    channel: "rgb",
    pinFormat: "pct",
    pinSize: 3,
    aspect: "off",
    thirds: false,
    centre: false,
    fit: "contain",
    info: true,
    view: "picture",
    falsePreset: "exposure",
    falseOpacity: 1,
    falseCustom: DEFAULT_CUSTOM,
    falseTable: true,
    falseBar: true,
    zebraHigh: false,
    zebraHighLevel: 100,
    zebraLow: false,
    zebraLowLevel: 2,
    peaking: false,
    peakingColor: "red",
    peakingLevel: 40,
    gamut: "none",
    hdrView: "sdr",
    nitsAbove: 0,
    compare: "off",
    wipe: 50,
    blend: 0.5,
  },
  options: [
    { key: "fit", label: "Fit", type: "select", choices: [["contain", "Whole picture"], ["cover", "Fill panel"]] },
    { key: "info", label: "Show format", type: "check" },
    { key: "view", label: "View", type: "select", choices: [["picture", "Picture"], ["false", "False colour"]] },
    {
      key: "falsePreset", label: "False colour preset", type: "select", when: isFalse,
      // Built-in presets and your own legends (read when the settings open).
      get choices() { return presetChoices(); },
    },
    { label: "Make or edit your own legend…", type: "action", when: isFalse, run: (p, app) => openLegendEditor(p, app) },
    { key: "falseBar", label: "Show the colour bar", type: "check", when: isFalse },
    {
      key: "falseCustom", label: "Custom bands", type: "textarea", rows: 5,
      when: (s) => isFalse(s) && s.falsePreset === "custom",
      help: "One band per line: from %, to %, colour, name. Example: 95 100 #ffd60a Near clip",
    },
    { key: "falseOpacity", label: "False colour opacity", type: "range", min: 0.1, max: 1, step: 0.05, when: isFalse },
    { key: "falseTable", label: "Show share per band", type: "check", when: (s) => isFalse(s) && s.falsePreset !== "spectrum" },
    { label: "Export false colour as .cube", type: "action", when: isFalse, run: exportCube },
    { key: "faces", label: "Show detected faces (click one to follow it)", type: "check" },
    { key: "safe", label: "Safe areas", type: "select", choices: [["off", "Off"], ["both", "Action (93 %) and title (90 %)"], ["action", "Action safe (93 %)"], ["title", "Title safe (90 %)"]] },
    { key: "aspect", label: "Aspect ratio marker", type: "select", choices: [["off", "Off"], ["4:3", "4:3"], ["14:9", "14:9"], ["1.85", "1.85:1"], ["2.39", "2.39:1"], ["1:1", "1:1"], ["9:16", "9:16 (vertical)"], ["4:5", "4:5"]] },
    { key: "thirds", label: "Rule of thirds", type: "check" },
    { key: "centre", label: "Centre cross", type: "check" },
    { key: "zebraHigh", label: "Zebra: overexposure", type: "check" },
    { key: "zebraHighLevel", label: "Overexposure from (%)", type: "range", min: 50, max: 109, step: 1, when: (s) => s.zebraHigh },
    { key: "pinFormat", label: "Pin and mouse values as", type: "select", choices: PIN_FORMATS },
    { key: "pinSize", label: "Pin values averaged over", type: "select", choices: [[1, "1 × 1 pixel"], [3, "3 × 3 pixels"], [5, "5 × 5 pixels"], [7, "7 × 7 pixels"], [9, "9 × 9 pixels"]] },
    { key: "channel", label: "Channel", type: "select", choices: [["rgb", "RGB"], ["r", "Red only"], ["g", "Green only"], ["b", "Blue only"], ["luma", "Luma (Y) only"]] },
    { key: "zebraLow", label: "Zebra: underexposure", type: "check" },
    { key: "zebraLowLevel", label: "Underexposure below (%)", type: "range", min: -7, max: 20, step: 1, when: (s) => s.zebraLow },
    { key: "peaking", label: "Focus peaking", type: "check" },
    { key: "peakingColor", label: "Peaking colour", type: "select", when: (s) => s.peaking, choices: [["red", "Red"], ["green", "Green"], ["blue", "Blue"], ["yellow", "Yellow"], ["white", "White"]] },
    { key: "peakingLevel", label: "Peaking threshold (lower = more edges)", type: "range", min: 5, max: 150, step: 5, when: (s) => s.peaking },
    { key: "gamut", label: "Mark colours outside gamut", type: "select", choices: [["none", "Off"], ["709", "Rec. 709"], ["p3", "DCI-P3 (D65), e.g. P3 inside a Rec. 2020 HDR signal"]] },
    { key: "hdrView", label: "HDR source on this screen (Settings › HDR source)", type: "select", choices: [["sdr", "Converted to SDR (reference white near SDR white)"], ["raw", "The raw signal"]] },
    { key: "nitsAbove", label: "HDR: mark brighter than", type: "select", choices: [[0, "Off"], [203, "203 nits (reference white)"], [400, "400 nits"], [600, "600 nits"], [1000, "1000 nits"]] },
    { key: "compare", label: "Compare with the reference snapshot", type: "select", choices: [["off", "Off"], ["wipe", "Wipe (reference on the left)"], ["blend", "Blend"]] },
    { key: "wipe", label: "Wipe position (%) — or drag on the picture", type: "range", min: 0, max: 100, step: 1, when: (s) => s.compare === "wipe" },
    { key: "blend", label: "Reference opacity", type: "range", min: 0, max: 1, step: 0.05, when: (s) => s.compare === "blend" },
  ],

  needs(s, state) {
    let m = MASK.PREVIEW;
    if (state && isZoomed(state.zoom)) m |= MASK.ZOOM;
    if (pins.wanted()) m |= MASK.PREVIEW_Y | MASK.PREVIEW_C;
    if (isFalse(s) || s.zebraHigh || s.zebraLow) m |= MASK.PREVIEW_Y;
    if (isFalse(s) && s.falseTable) m |= MASK.HISTOGRAM;
    if (s.peaking) m |= MASK.DETAIL;
    if (s.gamut !== "none") m |= MASK.PREVIEW_Y | MASK.PREVIEW_C;
    if (Number(s.nitsAbove)) m |= MASK.PREVIEW_Y;
    return m;
  },

  create() {
    return { off: null, masks: {}, stripes: {}, rect: null, drag: null };
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const p = frame && frame.preview;
    if (!p) {
      state.rect = null;
      drawMessage(ctx, w, h, dpr, idleText(frame));
      return;
    }

    // Picture rect with the real frame aspect ratio (the preview is downscaled).
    const aspect = frame.width && frame.height ? frame.width / frame.height : p.width / p.height;
    const fit = s.fit === "cover" ? Math.max : Math.min;
    const scale = fit(w / aspect, h);
    const outer = { x: (w - scale * aspect) / 2, y: (h - scale) / 2, w: scale * aspect, h: scale };
    // Zoomed in: everything below is drawn in the zoomed rect, clipped to the panel.
    const zoom = isZoomed(state.zoom) ? state.zoom : null;
    const rect = zoomedRect(outer, zoom);
    state.rect = rect;
    state.outer = outer;
    ctx.save();
    ctx.beginPath();
    ctx.rect(outer.x, outer.y, outer.w, outer.h);
    ctx.clip();

    const pw = p.width, ph = p.height, n = pw * ph;
    if (!state.off || state.off.image.width !== pw || state.off.image.height !== ph) state.off = new Offscreen(pw, ph);
    const px = state.off.image.data;
    const Y = frame.previewY && frame.previewY.values;

    if (isFalse(s) && Y) {
      // Keyed on the bands themselves, so an edited legend shows at once.
      const bands = bandsFor(s);
      const key = `${s.falsePreset}|${JSON.stringify(bands)}`;
      if (state.tableKey !== key) {
        state.table = codeTable(bands);
        state.tableKey = key;
        state.bands = bands;
      }
      const t = state.table;
      const a = s.falseOpacity;
      for (let i = 0, o = 0; i < n; i++, o += 4) {
        const c = Math.min(1023, Y[i]) * 4;
        // Bands are mixed over the grey picture by the opacity; grey stays grey.
        const grey = Math.max(0, Math.min(255, Math.round(((Y[i] - 64) / 876) * 255)));
        const mix = t[c + 3] ? a : 1;
        px[o] = t[c] * mix + grey * (1 - mix);
        px[o + 1] = t[c + 1] * mix + grey * (1 - mix);
        px[o + 2] = t[c + 2] * mix + grey * (1 - mix);
        px[o + 3] = 255;
      }
    } else {
      fillRgb(px, p.rgb, n, s.channel);
      toScreen(state, px, n, s, app);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(state.off.commit(), rect.x, rect.y, rect.w, rect.h);

    // The sharp cut-out on top while zoomed in.
    const zc = zoom && frame.zoom;
    if (zc && zc.width && frame.width) {
      if (!state.zoomOff || state.zoomOff.image.width !== zc.width || state.zoomOff.image.height !== zc.height) {
        state.zoomOff = new Offscreen(zc.width, zc.height);
      }
      const zp = state.zoomOff.image.data, zn = zc.width * zc.height;
      if (isFalse(s) && state.table) {
        const t = state.table, a = s.falseOpacity;
        for (let i = 0, o = 0; i < zn; i++, o += 4) {
          const c = Math.min(1023, zc.y[i]) * 4;
          const grey = Math.max(0, Math.min(255, Math.round(((zc.y[i] - 64) / 876) * 255)));
          const mix = t[c + 3] ? a : 1;
          zp[o] = t[c] * mix + grey * (1 - mix);
          zp[o + 1] = t[c + 1] * mix + grey * (1 - mix);
          zp[o + 2] = t[c + 2] * mix + grey * (1 - mix);
          zp[o + 3] = 255;
        }
      } else {
        fillRgb(zp, zc.rgb, zn, s.channel);
        toScreen(state, zp, zn, s, app);
      }
      const zx = rect.x + (zc.x0 / frame.width) * rect.w, zy = rect.y + (zc.y0 / frame.height) * rect.h;
      const zw = (zc.w / frame.width) * rect.w, zh = (zc.h / frame.height) * rect.h;
      // Enlarged: show the source pixels as squares.
      ctx.imageSmoothingEnabled = zw < zc.width;
      ctx.drawImage(state.zoomOff.commit(), zx, zy, zw, zh);
      ctx.imageSmoothingEnabled = true;
    }

    // Comparison with the reference snapshot.
    const ref = s.compare !== "off" && app.reference && app.reference.preview;
    if (ref) {
      if (state.refFrame !== app.reference) {
        state.refFrame = app.reference;
        state.refOff = new Offscreen(ref.width, ref.height);
        const d = state.refOff.image.data;
        for (let i = 0, o = 0; i < ref.width * ref.height * 3; i += 3, o += 4) {
          d[o] = ref.rgb[i]; d[o + 1] = ref.rgb[i + 1]; d[o + 2] = ref.rgb[i + 2]; d[o + 3] = 255;
        }
        state.refOff.commit();
      }
      ctx.save();
      if (s.compare === "wipe") {
        const x = rect.x + (rect.w * s.wipe) / 100;
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, x - rect.x, rect.h);
        ctx.clip();
        ctx.drawImage(state.refOff.canvas, rect.x, rect.y, rect.w, rect.h);
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = "rgba(0,0,0,0.7)";
        ctx.lineWidth = 3 * dpr;
        ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, rect.y); ctx.lineTo(Math.round(x) + 0.5, rect.y + rect.h); ctx.stroke();
        ctx.strokeStyle = `rgb(${COLORS.reference.join(",")})`;
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        ctx.font = font(dpr, 11);
        ctx.textBaseline = "bottom";
        const label = (text, lx, align) => {
          ctx.textAlign = align;
          const tw = ctx.measureText(text).width;
          const bx = align === "right" ? lx - tw - 8 * dpr : lx;
          ctx.fillStyle = "rgba(0,0,0,0.6)";
          ctx.fillRect(bx, rect.y + rect.h - 22 * dpr, tw + 8 * dpr, 18 * dpr);
          ctx.fillStyle = "#e0e0e0";
          ctx.fillText(text, align === "right" ? lx - 4 * dpr : lx + 4 * dpr, rect.y + rect.h - 7 * dpr);
        };
        if (s.wipe > 8) label("Reference", x - 6 * dpr, "right");
        if (s.wipe < 92) label("Live", x + 6 * dpr, "left");
      } else {
        ctx.globalAlpha = s.blend;
        ctx.drawImage(state.refOff.canvas, rect.x, rect.y, rect.w, rect.h);
      }
      ctx.restore();
    }

    // Overlays.
    if (s.gamut !== "none" && Y && frame.previewC) {
      const matrix = matrixIdFromName(app.status && app.status.matrix);
      const key = `${matrix}|${s.gamut}`;
      if (state.gamutKey !== key) {
        state.gamutM = gamutMatrix(matrix, s.gamut);
        state.gamutKey = key;
      }
      const C = frame.previewC.values;
      const M = state.gamutM;
      const mask = maskFor(state, "gamut", pw, ph, (i) => outOfGamut(Y[i], C[i * 2], C[i * 2 + 1], matrix, M, transferOf(app)));
      drawStriped(ctx, state, "gamut", mask, rect, COLORS.warnTrace, 0, dpr);
    }
    const nitsLimit = Number(s.nitsAbove);
    if (nitsLimit && Y && transferOf(app) !== "sdr") {
      // Brighter than the limit: amber, turning red towards the peak.
      const curve = HDR[transferOf(app)];
      const peak = 1000; // a common mastering peak (and the HLG display peak)
      const off = maskCanvas(state, "nits", pw, ph);
      const d = off.image.data;
      if (!state.nitsTable || state.nitsKey !== `${transferOf(app)}|${nitsLimit}`) {
        state.nitsKey = `${transferOf(app)}|${nitsLimit}`;
        state.nitsTable = new Uint8Array(1024 * 4);
        for (let c = 0; c < 1024; c++) {
          const nits = curve.nits((c - 64) / 876);
          if (nits <= nitsLimit) continue;
          const t = Math.min(1, Math.log(nits / nitsLimit) / Math.log(Math.max(2, peak / nitsLimit)));
          state.nitsTable.set([255, Math.round(190 * (1 - t) + 40 * t), 30, 200], c * 4);
        }
      }
      const T = state.nitsTable;
      for (let i = 0, o = 0; i < n; i++, o += 4) {
        const c = Math.min(1023, Y[i]) * 4;
        d[o] = T[c]; d[o + 1] = T[c + 1]; d[o + 2] = T[c + 2]; d[o + 3] = T[c + 3];
      }
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off.commit(), rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    }
    if (s.zebraHigh && Y) {
      const lim = pctToCode(s.zebraHighLevel);
      const mask = maskFor(state, "zhigh", pw, ph, (i) => Y[i] >= lim);
      // Black and white stripes, so they show on white as well as on grey.
      drawStriped(ctx, state, "zhigh", mask, rect, [255, 255, 255], 1, dpr, [0, 0, 0]);
    }
    if (s.zebraLow && Y) {
      const lim = pctToCode(s.zebraLowLevel);
      const mask = maskFor(state, "zlow", pw, ph, (i) => Y[i] < lim);
      drawStriped(ctx, state, "zlow", mask, rect, [70, 140, 255], -1, dpr);
    }
    if (s.peaking && frame.detail) {
      const D = frame.detail.values;
      const [r, g, b] = PEAKING_COLORS[s.peakingColor] || PEAKING_COLORS.red;
      const off = maskCanvas(state, "peak", pw, ph);
      const d = off.image.data;
      for (let i = 0, o = 0; i < n; i++, o += 4) {
        d[o] = r;
        d[o + 1] = g;
        d[o + 2] = b;
        d[o + 3] = D[i] >= s.peakingLevel ? 255 : 0;
      }
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off.commit(), rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    }

    // Faces only on hair, clothing or the background: show that area instead of the drawn regions.
    const part = app.autoPart ? app.autoPart() : "skin";
    if (app.facesOnly && part !== "skin" && app.faces && app.faces.list.length) {
      drawRegions(ctx, rect, { shapes: personRegions(app.faces.list, part), draft: null }, dpr);
    } else if (!app.facesOnly) {
      drawRegions(ctx, rect, app.selection, dpr);
    }

    // Detected faces (while face detection runs): the followed or measured one
    // bright with its label, the others dim. A click on a head follows it.
    if (s.faces !== false && app.faces && app.faces.list.length) {
      const current = app.faces.current();
      for (const f of app.faces.list) {
        const main = current && f.id === current.id;
        drawBrackets(ctx, rect.x + f.x * rect.w, rect.y + f.y * rect.h, f.w * rect.w, f.h * rect.h, dpr, main ? 1 : 0.45);
        if (main) {
          const measured = part === "skin" ? "Measured" : `Measuring ${PARTS[part].split(" (")[0].toLowerCase()}`;
          const label = app.facesOnly ? measured : app.faces.isFollowed(f) ? "Following" : "Face";
          ctx.font = font(dpr, 10);
          ctx.fillStyle = "#f0f0ea";
          ctx.textBaseline = "bottom";
          ctx.textAlign = "left";
          ctx.fillText(app.facesOnly && app.faces.list.length > 1 ? `${measured} (${app.faces.list.length} ${part === "skin" ? "faces" : "people"})` : label, rect.x + f.x * rect.w, rect.y + f.y * rect.h - 3 * dpr);
        }
      }
    }
    if (app.facesOnly && app.faces && app.faces.available && !app.faces.list.length && frame && frame.preview) {
      drawMessage(ctx, w, h, dpr, app.faces.error
        ? `Faces only: face detection doesn't work (${app.faces.error}), so nothing is measured`
        : "Faces only: no face in the picture, so nothing is measured");
    }

    // Outlines from other scopes, such as the face followed by Faces.
    for (const o of app.overlays ? app.overlays.values() : []) {
      if (performance.now() - o.at > 1000) continue;
      const x = rect.x + o.x0 * rect.w, y = rect.y + o.y0 * rect.h;
      const fw = (o.x1 - o.x0) * rect.w, fh = (o.y1 - o.y0) * rect.h;
      ctx.save();
      // Corner brackets rather than a full box, so what's inside stays visible.
      const c = Math.min(fw, fh) * 0.22;
      ctx.beginPath();
      for (const [px, py, dx, dy] of [[x, y, 1, 1], [x + fw, y, -1, 1], [x, y + fh, 1, -1], [x + fw, y + fh, -1, -1]]) {
        ctx.moveTo(px + dx * c, py);
        ctx.lineTo(px, py);
        ctx.lineTo(px, py + dy * c);
      }
      ctx.strokeStyle = "rgba(0,0,0,0.6)";
      ctx.lineWidth = 3.5 * dpr;
      ctx.stroke();
      ctx.strokeStyle = "#f0f0ea";
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
      ctx.font = font(dpr, 10);
      ctx.fillStyle = "#f0f0ea";
      ctx.textBaseline = "bottom";
      ctx.textAlign = "left";
      ctx.fillText(o.label, x, y - 3 * dpr);
      ctx.restore();
    }

    // Line plot position.
    if (app.layout && app.layout.panels.some((q) => q.type === "lineplot") && app.probeLine != null) {
      const y = Math.round(rect.y + (app.probeLine / 100) * rect.h) + 0.5;
      ctx.save();
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.lineWidth = 3 * dpr;
      ctx.beginPath(); ctx.moveTo(rect.x, y); ctx.lineTo(rect.x + rect.w, y); ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.25 * dpr;
      ctx.setLineDash([2 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.moveTo(rect.x, y); ctx.lineTo(rect.x + rect.w, y); ctx.stroke();
      ctx.restore();
    }

    if (isFalse(s) && s.falseBar !== false) drawColourBar(ctx, outer, state.bands === undefined ? bandsFor(s) : state.bands, presetName(s), dpr);
    if (isFalse(s) && s.falseTable && s.falsePreset !== "spectrum") {
      drawBandTable(ctx, bandShares(histChannel(frame, CH.Y), state.bands || bandsFor(s)), w, h, dpr);
    }

    if (app.paused) {
      // Plain, in the top right corner: what you see is not live.
      const text = "Paused";
      ctx.font = font(dpr, 11);
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(w - tw - 18 * dpr, 6 * dpr, tw + 12 * dpr, 18 * dpr);
      ctx.fillStyle = "#f0f0ea";
      ctx.fillText(text, w - 12 * dpr, 9 * dpr);
    }

    drawGuides(ctx, rect, s, dpr, frame);

    // Pins and the value under the mouse.
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    pins.size = Number(s.pinSize) || 3;
    const fmt = { format: s.pinFormat || "pct", matrix, transfer: transferOf(app) };
    pins.list.forEach((pin, i) => {
      const px = rect.x + pin.x * rect.w, py = rect.y + pin.y * rect.h;
      drawPinMark(ctx, px, py, i + 1, dpr, font);
      const v = valuesAt(frame, pin.x, pin.y, matrix);
      const text = `${pin.label ? `${pin.label}   ` : ""}${v ? describeValues(v, fmt) : ""}`;
      if (text) drawTag(ctx, text, px + 11 * dpr, py - 9 * dpr, dpr, font, { bounds: outer, flipAt: px - 11 * dpr });
    });
    const cur = state.cursor;
    if (cur && app.selection.tool === "none" && cur.x >= rect.x && cur.x <= rect.x + rect.w && cur.y >= rect.y && cur.y <= rect.y + rect.h) {
      const fx = (cur.x - rect.x) / rect.w, fy = (cur.y - rect.y) / rect.h;
      const v = valuesAt(frame, fx, fy, matrix);
      const pos = `${Math.floor(fx * frame.width)}, ${Math.floor(fy * frame.height)}`;
      drawTag(ctx, v ? `${pos}   ${describeValues(v, fmt)}` : pos, cur.x + 14 * dpr, cur.y + 14 * dpr, dpr, font, { bounds: outer, flipAt: cur.x - 8 * dpr });
    }

    ctx.restore(); // end of the zoom clip
    if (zoom) drawOverview(ctx, outer, zoom, state.off.canvas, dpr);

    if (s.info) {
      const text = `${frame.width}×${frame.height}`;
      ctx.font = font(dpr, 11);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = "rgba(0,0,0,0.6)";
      ctx.fillRect(6 * dpr, 6 * dpr, tw + 12 * dpr, 18 * dpr);
      ctx.fillStyle = COLORS.label;
      ctx.fillText(text, 12 * dpr, 9 * dpr);
    }
  },

  /** Draw regions with the rectangle / ellipse tool; right-click removes one. */
  pointer(kind, e, panel, app) {
    const sel = app.selection;
    const r = panel.state.rect;
    if (!r) return false;
    const nx = Math.max(0, Math.min(1, (e.x - r.x) / r.w));
    const ny = Math.max(0, Math.min(1, (e.y - r.y) / r.h));
    const st = panel.state;
    // Zoom: the mouse wheel zooms where the mouse is, the middle button resets.
    if (kind === "wheel") {
      const z = st.zoom || { k: 1, cx: 0.5, cy: 0.5 };
      st.zoom = zoomAround(z, Math.exp(-e.ev.deltaY * 0.0015), nx, ny);
      sendZoom(app, st.zoom);
      app.dirty = true;
      return true;
    }
    if (kind === "down" && e.button === 1) {
      st.zoom = null;
      app.dirty = true;
      return true;
    }
    // Zoomed in, nothing to draw: drag to move around (a click still follows a face).
    if (st.panning) {
      if (kind === "move") {
        const dx = e.x - st.panning.x, dy = e.y - st.panning.y;
        if (Math.abs(dx) + Math.abs(dy) > 3 * (window.devicePixelRatio || 1)) st.panning.moved = true;
        if (st.panning.moved) {
          st.zoom = pan(st.zoom, st.panning, dx, dy, st.outer);
          sendZoom(app, st.zoom);
        }
        return true;
      }
      if (kind === "up") {
        const moved = st.panning.moved;
        st.panning = null;
        if (!moved && app.faces && app.faces.followAt(nx, ny)) app.dirty = true;
        return true;
      }
    }
    if (kind === "down" && e.button === 0 && isZoomed(st.zoom) && sel.tool === "none" && panel.settings.compare !== "wipe") {
      st.panning = { x: e.x, y: e.y, cx: st.zoom.cx, cy: st.zoom.cy, moved: false };
      return true;
    }
    if (kind === "mark") {
      // On an existing pin: name it. Elsewhere: a new pin.
      const tol = 10 * (window.devicePixelRatio || 1);
      const i = pins.near(nx, ny, tol / r.w, tol / r.h);
      if (i >= 0) {
        askText({ x: e.ev.clientX, y: e.ev.clientY, value: pins.list[i].label, title: `Name pin ${i + 1}`, placeholder: "e.g. Face cam 1" }).then((label) => {
          if (label === null) return;
          pins.setLabel(i, label);
          app.dirty = true;
        });
        return true;
      }
      pins.add(nx, ny);
      app.dirty = true;
      return true;
    }
    if (kind === "contextmenu") {
      // A pin first (they sit on top), then a region.
      const tol = 10 * (window.devicePixelRatio || 1);
      if (pins.removeNear(nx, ny, tol / r.w, tol / r.h)) {
        app.dirty = true;
        return true;
      }
      return sel.removeShapeAt(nx, ny);
    }
    if (sel.tool === "none") {
      // A click on a detected face follows that face (Faces scope, outline).
      if (kind === "down" && e.button === 0 && app.faces && app.faces.followAt(nx, ny)) {
        app.dirty = true;
        return true;
      }
      // Drag the wipe divider.
      const s = panel.settings;
      if (s.compare !== "wipe" || !app.reference) return false;
      if (kind === "down" && e.button === 0) panel.state.wiping = true;
      if (!panel.state.wiping) return false;
      s.wipe = Math.round(nx * 1000) / 10;
      if (kind === "up") {
        panel.state.wiping = false;
        app.layout.settingsChanged(panel);
      }
      return true;
    }
    if (sel.tool === "polygon") return polygonPointer(kind, e, sel, r, nx, ny);
    if (kind === "down" && e.button === 0) {
      panel.state.drag = { x0: nx, y0: ny };
      sel.draft = { ellipse: sel.tool === "ellipse", x0: nx, y0: ny, x1: nx, y1: ny };
      return true;
    }
    const drag = panel.state.drag;
    if (!drag) return false;
    let x1 = nx, y1 = ny;
    if (e.shift) {
      // Square / circle in screen pixels.
      const side = Math.max(Math.abs(nx - drag.x0) * r.w, Math.abs(ny - drag.y0) * r.h);
      x1 = drag.x0 + Math.sign(nx - drag.x0 || 1) * (side / r.w);
      y1 = drag.y0 + Math.sign(ny - drag.y0 || 1) * (side / r.h);
    }
    sel.draft = { ellipse: sel.tool === "ellipse", x0: drag.x0, y0: drag.y0, x1, y1 };
    if (kind === "up") {
      const shape = sel.draft;
      sel.draft = null;
      panel.state.drag = null;
      if (Math.abs(shape.x1 - shape.x0) > 0.005 && Math.abs(shape.y1 - shape.y0) > 0.005) sel.addShape(shape);
    }
    return true;
  },
};

/**
 * Polygon tool: each click adds a corner; click the first corner, double-click
 * or press Enter to close it; Backspace takes the last corner back, Esc
 * cancels.
 */
function polygonPointer(kind, e, sel, r, nx, ny) {
  const d = sel.draft && sel.draft.polygon ? sel.draft : null;
  if (kind === "move") {
    if (!d) return false;
    d.cursor = [nx, ny];
    return true;
  }
  if (kind !== "down" || e.button !== 0) return !!d;
  if (!d) {
    sel.draft = { polygon: [[nx, ny]], cursor: [nx, ny] };
    return true;
  }
  const near = (pt, px) => Math.hypot((pt[0] - nx) * r.w, (pt[1] - ny) * r.h) <= px * (window.devicePixelRatio || 1);
  const pts = d.polygon;
  if (pts.length >= 3 && (near(pts[0], 9) || near(pts[pts.length - 1], 4))) {
    sel.finishPolygon();
    return true;
  }
  if (pts.length < 64) pts.push([nx, ny]);
  return true;
}

const ASPECTS = { "4:3": 4 / 3, "14:9": 14 / 9, "1.85": 1.85, "2.39": 2.39, "1:1": 1, "9:16": 9 / 16, "4:5": 4 / 5 };

/**
 * Framing guides over the picture: safe areas (SMPTE ST 2046-1 / EBU R 95:
 * action 93 %, title 90 % of width and height), an aspect ratio marker,
 * thirds and a centre cross.
 */
function drawGuides(ctx, rect, s, dpr, frame) {
  const safe = s.safe || "off";
  const aspect = ASPECTS[s.aspect];
  if (safe === "off" && !aspect && !s.thirds && !s.centre) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  // A light line with a dark edge shows on any picture.
  const stroke = (path, dash = []) => {
    ctx.setLineDash([]);
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.stroke(path);
    ctx.setLineDash(dash);
    ctx.lineWidth = 1.25 * dpr;
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.stroke(path);
    ctx.setLineDash([]);
  };
  const box = (f) => {
    const p = new Path2D();
    const mx = (rect.w * (1 - f)) / 2, my = (rect.h * (1 - f)) / 2;
    p.rect(Math.round(rect.x + mx) + 0.5, Math.round(rect.y + my) + 0.5, Math.round(rect.w - 2 * mx), Math.round(rect.h - 2 * my));
    return { p, right: rect.x + rect.w - mx, y: rect.y + my };
  };
  // Labels: from the left at x, or ending at -x (from the right).
  const label = (text, x, y) => {
    ctx.font = font(dpr, 10);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    const tw = ctx.measureText(text).width;
    if (x < 0) x = -x - tw - 8 * dpr;
    ctx.fillRect(x, y, tw + 8 * dpr, 15 * dpr);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillText(text, x + 4 * dpr, y + 2 * dpr);
  };
  if (aspect && frame) {
    // The area a different aspect ratio keeps; the rest is shaded.
    const pic = frame.width / frame.height;
    let w = rect.w, h = rect.h;
    if (aspect < pic) w = rect.w * (aspect / pic);
    else h = rect.h * (pic / aspect);
    const x = rect.x + (rect.w - w) / 2, y = rect.y + (rect.h - h) / 2;
    const shade = new Path2D();
    shade.rect(rect.x, rect.y, rect.w, rect.h);
    shade.rect(x, y, w, h);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fill(shade, "evenodd");
    const p = new Path2D();
    p.rect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
    stroke(p);
    label(s.aspect.includes(":") ? s.aspect : `${s.aspect}:1`, x + 4 * dpr, y + h - 19 * dpr);
  }
  if (safe === "both" || safe === "action") {
    const b = box(0.93);
    stroke(b.p);
    // Labels sit inside the innermost box so no line crosses them.
    const inner = box(0.9);
    label("Action safe", -(inner.right - 4 * dpr), inner.y + 4 * dpr);
  }
  if (safe === "both" || safe === "title") {
    const b = box(0.9);
    stroke(b.p, [6 * dpr, 4 * dpr]);
    label("Title safe", -(b.right - 4 * dpr), b.y + (safe === "both" ? 23 : 4) * dpr);
  }
  if (s.thirds) {
    const p = new Path2D();
    for (const f of [1 / 3, 2 / 3]) {
      const x = Math.round(rect.x + rect.w * f) + 0.5, y = Math.round(rect.y + rect.h * f) + 0.5;
      p.moveTo(x, rect.y);
      p.lineTo(x, rect.y + rect.h);
      p.moveTo(rect.x, y);
      p.lineTo(rect.x + rect.w, y);
    }
    stroke(p, [2 * dpr, 4 * dpr]);
  }
  if (s.centre) {
    const cx = Math.round(rect.x + rect.w / 2) + 0.5, cy = Math.round(rect.y + rect.h / 2) + 0.5;
    const arm = Math.min(rect.w, rect.h) * 0.04;
    const p = new Path2D();
    p.moveTo(cx - arm, cy);
    p.lineTo(cx + arm, cy);
    p.moveTo(cx, cy - arm);
    p.lineTo(cx, cy + arm);
    stroke(p);
  }
  ctx.restore();
}

/** An HDR source converted for this (SDR) screen, unless the raw signal is wanted. */
function toScreen(state, px, n, s, app) {
  const t = transferOf(app);
  if (t === "sdr" || s.hdrView === "raw" || s.channel !== "rgb") return;
  const matrix = app.status && app.status.matrix;
  const key = `${t}|${matrix}`;
  if (state.sdrKey !== key) {
    state.sdrKey = key;
    state.sdr = sdrView(t, /2020/.test(String(matrix)));
  }
  state.sdr(px, n);
}

/** RGB to RGBA, or one channel as grey. */
function fillRgb(px, rgb, n, channel) {
  const pick = CHANNEL_PICK[channel];
  if (!pick) {
    for (let i = 0, o = 0; i < n * 3; i += 3, o += 4) {
      px[o] = rgb[i];
      px[o + 1] = rgb[i + 1];
      px[o + 2] = rgb[i + 2];
      px[o + 3] = 255;
    }
    return;
  }
  for (let i = 0, o = 0; i < n * 3; i += 3, o += 4) {
    const v = pick(rgb[i], rgb[i + 1], rgb[i + 2]);
    px[o] = px[o + 1] = px[o + 2] = v;
    px[o + 3] = 255;
  }
}

/** While zoomed in: a small picture of the whole frame with the visible part marked. */
function drawOverview(ctx, outer, zoom, image, dpr) {
  const w = Math.min(outer.w * 0.22, 220 * dpr), h = (w * outer.h) / outer.w;
  const x = outer.x + outer.w - w - 10 * dpr, y = outer.y + outer.h - h - 10 * dpr;
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.drawImage(image, x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = 3 * dpr;
  ctx.strokeRect(x, y, w, h);
  ctx.strokeStyle = "rgba(240,240,234,0.6)";
  ctx.lineWidth = 1 * dpr;
  ctx.strokeRect(x, y, w, h);
  const vw = w / zoom.k, vh = h / zoom.k;
  ctx.strokeStyle = "#ffd60a";
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeRect(x + zoom.cx * w - vw / 2, y + zoom.cy * h - vh / 2, vw, vh);
  ctx.font = font(dpr, 11);
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  const label = `${zoom.k < 10 ? zoom.k.toFixed(1) : Math.round(zoom.k)}×`;
  const tw = ctx.measureText(label).width;
  ctx.fillStyle = "rgba(0,0,0,0.6)";
  ctx.fillRect(x + w - tw - 10 * dpr, y - 20 * dpr, tw + 10 * dpr, 17 * dpr);
  ctx.fillStyle = "#f0f0ea";
  ctx.fillText(label, x + w - 5 * dpr, y - 6 * dpr);
  ctx.restore();
}

function maskCanvas(state, key, w, h) {
  let off = state.masks[key];
  if (!off || off.image.width !== w || off.image.height !== h) off = state.masks[key] = new Offscreen(w, h);
  return off;
}

/** Build a preview-sized alpha mask from a per-pixel test. */
function maskFor(state, key, w, h, test) {
  const off = maskCanvas(state, key, w, h);
  const d = off.image.data;
  for (let i = 0, o = 0; i < w * h; i++, o += 4) d[o + 3] = test(i) ? 255 : 0;
  return off.commit();
}

/**
 * Fill the masked area with diagonal stripes (direction 1 or -1; 0 = solid
 * tint). An optional second colour is drawn between the stripes.
 */
function drawStriped(ctx, state, key, mask, rect, [r, g, b], direction, dpr, second = null) {
  const w = Math.max(1, Math.round(rect.w));
  const h = Math.max(1, Math.round(rect.h));
  let layer = state.stripes[key];
  if (!layer || layer.width !== w || layer.height !== h) {
    layer = state.stripes[key] = document.createElement("canvas");
    layer.width = w;
    layer.height = h;
  }
  const lc = layer.getContext("2d");
  lc.globalCompositeOperation = "source-over";
  lc.clearRect(0, 0, w, h);
  if (direction === 0) {
    lc.fillStyle = `rgba(${r},${g},${b},0.7)`;
  } else {
    const size = Math.round(8 * dpr);
    const tile = document.createElement("canvas");
    tile.width = tile.height = size;
    const t = tile.getContext("2d");
    const stripes = (color, shift) => {
      t.strokeStyle = color;
      t.lineWidth = 2.2 * dpr;
      t.beginPath();
      for (const base of [-size, 0, size]) {
        const o = base + shift;
        if (direction > 0) {
          t.moveTo(o, size);
          t.lineTo(o + size, 0);
        } else {
          t.moveTo(o, 0);
          t.lineTo(o + size, size);
        }
      }
      t.stroke();
    };
    if (second) stripes(`rgba(${second.join(",")},0.9)`, size / 2);
    stripes(`rgba(${r},${g},${b},0.9)`, 0);
    lc.fillStyle = lc.createPattern(tile, "repeat");
  }
  lc.fillRect(0, 0, w, h);
  lc.globalCompositeOperation = "destination-in";
  lc.imageSmoothingEnabled = false;
  lc.drawImage(mask, 0, 0, w, h);
  ctx.drawImage(layer, Math.round(rect.x), Math.round(rect.y));
}

function drawBandTable(ctx, rows, w, h, dpr) {
  if (!rows || !rows.length) return;
  ctx.save();
  ctx.font = font(dpr, 11);
  const lineH = 17 * dpr;
  const pad = 8 * dpr;
  const fmt = (v) => (v === 0 ? "0" : v < 0.01 ? "< 0.01%" : `${v.toFixed(v < 10 ? 2 : 1)}%`);
  const nameW = Math.max(...rows.map((r) => ctx.measureText(r.name).width));
  const valW = ctx.measureText("100.0%").width;
  const boxW = pad * 3 + 10 * dpr + nameW + valW + 8 * dpr;
  const boxH = pad * 2 + rows.length * lineH - 4 * dpr;
  const x = w - boxW - 8 * dpr;
  const y = h - boxH - 8 * dpr;
  ctx.fillStyle = "rgba(20,20,20,0.85)";
  ctx.fillRect(x, y, boxW, boxH);
  ctx.textBaseline = "middle";
  rows.forEach((r, i) => {
    const cy = y + pad + i * lineH + 5 * dpr;
    ctx.fillStyle = r.color;
    ctx.fillRect(x + pad, cy - 5 * dpr, 10 * dpr, 10 * dpr);
    ctx.fillStyle = "#cfcfcf";
    ctx.textAlign = "left";
    ctx.fillText(r.name, x + pad * 2 + 10 * dpr, cy);
    ctx.textAlign = "right";
    ctx.fillText(fmt(r.share), x + boxW - pad, cy);
  });
  ctx.restore();
}

/** The false colour levels as a bar along the bottom of the picture: band colours, grey between. */
function drawColourBar(ctx, outer, bands, name, dpr) {
  const w = Math.round(Math.min(320 * dpr, outer.w * 0.5)), h = Math.round(9 * dpr);
  const x = Math.round(outer.x + 10 * dpr), y = Math.round(outer.y + outer.h - h - 22 * dpr);
  ctx.save();
  ctx.fillStyle = "rgba(20,20,20,0.85)";
  ctx.fillRect(x - 6 * dpr, y - 18 * dpr, w + 12 * dpr, h + 36 * dpr);
  drawGradient(ctx, x, y, w, h, bands);
  ctx.font = font(dpr, 10);
  ctx.fillStyle = "#cfcfcf";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  ctx.fillText(name, x, y - 4 * dpr);
  ctx.textBaseline = "top";
  ctx.fillStyle = "#9a9a9a";
  for (const p of [0, 50, 100]) {
    const px = x + ((p + 7) / 116) * w;
    ctx.fillRect(Math.round(px), y + h, 1, 3 * dpr);
    ctx.textAlign = "center";
    ctx.fillText(`${p}`, px, y + h + 4 * dpr);
  }
  ctx.restore();
}

async function exportCube(panel, app) {
  const s = panel.settings;
  const name = presetName(s);
  const bands = bandsFor(s);
  const matrix = matrixIdFromName(app.status && app.status.matrix);
  const file = `false-colour-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.cube`;
  try {
    const path = await app.invoke("save_text_file", { name: file, contents: cubeLut(bands, name, matrix) });
    app.notify(`Saved ${path}`);
  } catch (e) {
    app.notify(`Could not save the LUT: ${e}`);
  }
}
