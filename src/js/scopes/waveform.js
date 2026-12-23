// Waveform scope: luma, RGB, chroma, YCbCr or YRGB; overlay, parade or stack.

import { CH, MASK, WF_MASK, CHANNEL_NAMES, histChannel } from "../frame.js";
import {
  BLACK, WHITE, MIN_CODE, MAX_CODE, COLORS, SCALES, GRID_LEVELS, MAJOR_LEVELS,
  pctToCode, codeY, fitCanvas, font, hline, drawMessage, idleText, Offscreen, drawReferenceTag,
  matrixIdFromName,
} from "./common.js";
import { pins, valuesAt, drawPinMark, drawTag } from "../pins.js";
import { HDR, HDR_TARGETS, fmtNits } from "../hdr.js";
import { askText } from "../asktext.js";

const CHANNEL_SETS = {
  luma: [CH.Y],
  rgb: [CH.R, CH.G, CH.B],
  chroma: [CH.CB, CH.CR],
  yuv: [CH.Y, CH.CB, CH.CR],
  yrgb: [CH.Y, CH.R, CH.G, CH.B],
};

export default {
  id: "waveform",
  graticule: true,
  marks: true,
  markers: {
    list(s) {
      const labels = s.markerLabels || {};
      return (s.markers || []).map((code, i) => ({
        id: i,
        label: labels[code] || "",
        fields: [{ value: Math.round(((code - BLACK) / (WHITE - BLACK)) * 1000) / 10, unit: "%", step: 0.1, min: -6.8, max: 109, title: "Level (0 % = black, 100 % = white)" }],
      }));
    },
    edit(s, i, change) {
      const markers = [...(s.markers || [])];
      const code = markers[i];
      if (code == null) return;
      const labels = { ...(s.markerLabels || {}) };
      const label = labels[code];
      delete labels[code];
      if (change === null) {
        markers.splice(i, 1);
      } else {
        const next = change.values ? Math.max(MIN_CODE, Math.min(MAX_CODE, Math.round(BLACK + (change.values[0] / 100) * (WHITE - BLACK)))) : code;
        markers[i] = next;
        const name = change.label !== undefined ? change.label : label;
        if (name) labels[next] = name;
      }
      s.markers = markers;
      s.markerLabels = labels;
    },
  },
  cursor: true,
  quick: [
    "mark",
    { key: "gain", label: "Intensity" },
    "grat",
    { key: "channels", label: "Show", seg: true, short: { luma: "Y", rgb: "RGB", chroma: "CbCr", yuv: "YCbCr", yrgb: "YRGB" } },
    { key: "arrangement", label: "Layout", when: (s) => s.channels !== "luma" },
    { key: "traceColor", label: "Colour", title: "Luma trace in white or in the pixels' own colours", short: { channel: "Off", source: "On" }, when: (s) => (CHANNEL_SETS[s.channels] || CHANNEL_SETS.luma).includes(CH.Y) },
    { key: "zoom", label: "Zoom", title: "Zoom in on the blacks or the whites", short: { off: "1×", black20: "0–20", black10: "0–10", white: "80–109" } },
    { key: "scale", label: "Scale", seg: true, short: { pct: "%", ire: "IRE", mv: "mV", b8: "8-bit", b10: "10-bit", pq: "PQ", hlg: "HLG" } },
  ],
  name: "Waveform",
  help: "Signal level (vertical) against horizontal position in the picture. 0 % is black (code 64), 100 % is white (code 940); the tinted zones above and below are super-whites and super-blacks, drawn in the warning colour. Dashed lines: EBU R103 tolerance (−5 % / 105 %) and the absolute limits (−7 % / 109 %). Mark (in the bar that appears while hovering) places a level marker; right-click a marker to remove it. Hover Mark for the list of markers, to rename, move or remove them. Double-click to fill the window.",
  hint: "Mark: place a level marker · right-click a marker: remove it · double-click: fill the window",
  defaults: {
    channels: "luma",
    arrangement: "parade",
    scale: "pct",
    ruler: true,
    zoom: "off",
    traceColor: "channel",
    gain: 1,
    persistence: 0,
    highlight: true,
    r103: true,
    peaks: false,
    hold: 0,
    edgeHistogram: false,
    markers: [],
    showReference: true,
  },
  options: [
    { key: "channels", label: "Channels", type: "select", choices: [["luma", "Luma (Y)"], ["rgb", "RGB"], ["chroma", "Chroma (Cb/Cr)"], ["yuv", "YCbCr"], ["yrgb", "YRGB"]] },
    { key: "arrangement", label: "Arrangement", type: "select", choices: [["parade", "Parade"], ["overlay", "Overlay"], ["stack", "Stack"]] },
    { key: "scale", label: "Scale", type: "select", choices: [["pct", "Percent"], ["ire", "IRE"], ["mv", "Millivolts"], ["b8", "8-bit codes"], ["b10", "10-bit codes"], ["pq", "HDR PQ (nits)"], ["hlg", "HDR HLG (nits, 1000-nit display)"]] },
    { key: "hdrTargets", label: "HDR reference levels (BT.2408: 18 % grey, reference white)", type: "check", when: (s) => s.scale === "pq" || s.scale === "hlg" },
    { key: "zoom", label: "Zoom", type: "select", choices: [["off", "Off (whole range)"], ["black20", "Blacks: 0–20 % (5×)"], ["black10", "Blacks: 0–10 % (10×)"], ["white", "Whites: 80–109 % (3.5×)"]] },
    { key: "ruler", label: "Pixel ruler along the top", type: "check" },
    { key: "cursor", label: "Value under the mouse", type: "check" },
    { key: "traceColor", label: "Luma trace colour", type: "select", when: (s) => (CHANNEL_SETS[s.channels] || CHANNEL_SETS.luma).includes(CH.Y), choices: [["channel", "White"], ["source", "The pixels' own colours"]] },
    { key: "gain", label: "Trace brightness", type: "range", min: 0.3, max: 4, step: 0.1 },
    { key: "persistence", label: "Persistence", type: "range", min: 0, max: 0.95, step: 0.05 },
    { key: "highlight", label: "Highlight out-of-range trace", type: "check" },
    { key: "r103", label: "EBU R103 lines (-5 % / 105 %)", type: "check" },
    { key: "peaks", label: "Min / max lines per channel", type: "check" },
    { key: "hold", label: "Peak hold: the highest and lowest level per column, held for", type: "select", choices: [[0, "Off"], [1, "1 second"], [3, "3 seconds"], [10, "10 seconds"], [-1, "Until changed (reset: switch off and on)"]] },
    { key: "edgeHistogram", label: "Histogram along the edge", type: "check" },
    { key: "showReference", label: "Show the reference snapshot in pink", type: "check" },
    { label: "Mark (in the bar at the bottom while hovering) places a level marker; right-click a marker to remove it. Hover Mark to rename, move or remove markers.", type: "heading" },
    { label: "Clear markers", type: "action", when: (s) => s.markers && s.markers.length > 0, run: (p, app) => {
      p.settings.markers = [];
      p.settings.markerLabels = {};
      app.layout.settingsChanged(p);
    } },
  ],

  needs(s) {
    let m = 0;
    const set = CHANNEL_SETS[s.channels] || CHANNEL_SETS.luma;
    for (const c of set) m |= WF_MASK[c];
    if (s.traceColor === "source" && set.includes(CH.Y)) m |= MASK.WF_COLOR;
    if (s.edgeHistogram) m |= MASK.HISTOGRAM;
    return m;
  },

  create() {
    return { images: {}, trace: null };
  },

  pointer(kind, e, panel, app) {
    const s = panel.settings;
    const hit = codeAt(panel.state, e.x, e.y);
    if (!hit) return false;
    if (kind === "mark") {
      // On an existing marker: name it. Elsewhere: a new marker.
      const tol = (6 * panel.state.geom.dpr * 1024) / hit.rect.h;
      const old = (s.markers || []).find((m) => Math.abs(m - hit.code) <= tol);
      if (old != null) {
        const labels = s.markerLabels || {};
        askText({ x: e.ev.clientX, y: e.ev.clientY, value: labels[old] || "", title: "Name this marker", placeholder: "e.g. Skin cam 1" }).then((label) => {
          if (label === null) return;
          s.markerLabels = { ...(s.markerLabels || {}), [old]: label };
          if (!label) delete s.markerLabels[old];
          app.layout.settingsChanged(panel);
        });
        return true;
      }
      s.markers = [...(s.markers || []), hit.code];
      app.layout.settingsChanged(panel);
      return true;
    }
    if (kind === "contextmenu") {
      const tol = (6 * panel.state.geom.dpr * 1024) / hit.rect.h; // 6 px in codes
      const i = (s.markers || []).findIndex((m) => Math.abs(m - hit.code) <= tol);
      if (i < 0) return false;
      if (s.markerLabels) delete s.markerLabels[s.markers[i]];
      s.markers = s.markers.filter((_, j) => j !== i);
      app.layout.settingsChanged(panel);
      return true;
    }
    return false;
  },

  draw(canvas, frame, s, state, isNew, app) {
    const { ctx, w, h, dpr, resized } = fitCanvas(canvas);
    const channels = CHANNEL_SETS[s.channels] || CHANNEL_SETS.luma;
    const arrangement = channels.length === 1 ? "overlay" : s.arrangement;
    const edge = s.edgeHistogram ? 34 * dpr : 0;
    const top = (s.ruler ? 24 : 8) * dpr;
    const plot = { x: 46 * dpr, y: top, w: w - 46 * dpr - 8 * dpr - edge, h: h - top - 8 * dpr };
    if (plot.w < 20 || plot.h < 20) return;

    // Sub-areas, one per channel (or one shared for overlay).
    const gap = 6 * dpr;
    const n = channels.length;
    const rects = channels.map((_, i) => {
      if (arrangement === "parade") {
        const cw = (plot.w - gap * (n - 1)) / n;
        return { x: plot.x + i * (cw + gap), y: plot.y, w: cw, h: plot.h };
      }
      if (arrangement === "stack") {
        const ch = (plot.h - gap * (n - 1)) / n;
        return { x: plot.x, y: plot.y + i * (ch + gap), w: plot.w, h: ch };
      }
      return plot;
    });
    // Zoomed on the blacks or whites: draw in a taller rect, clipped to the plot.
    const zr = arrangement === "stack" ? null : ZOOM_RANGES[s.zoom];
    if (zr) {
      const [p0, p1] = zr;
      const c0 = pctToCode(p0), c1 = pctToCode(p1);
      rects.forEach((r, i) => {
        const H = (r.h * 1024) / (c1 - c0);
        rects[i] = { x: r.x, w: r.w, h: H, y: r.y - ((1024 - c1 - 0.5) / 1024) * H, view: r, zoom: [p0, p1] };
      });
    }
    const clipPlot = (c) => {
      if (!zr) return;
      c.beginPath();
      c.rect(0, plot.y, w, plot.h);
      c.clip();
    };

    // Trace layer (keeps previous frames when persistence is on).
    if (!state.trace || resized || state.trace.width !== w || state.trace.height !== h) {
      state.trace = document.createElement("canvas");
      state.trace.width = w;
      state.trace.height = h;
    }
    const tctx = state.trace.getContext("2d");
    const keep = isNew ? s.persistence : 0;
    tctx.globalCompositeOperation = "source-over";
    tctx.fillStyle = `rgba(0,0,0,${1 - keep})`;
    tctx.fillRect(0, 0, w, h);
    let any = false;
    if (frame) {
      channels.forEach((c, i) => {
        const wf = frame.wf[c];
        if (!wf) return;
        any = true;
        const img = channelImage(state, c, wf, s, null, `${c}`, 1, c === CH.Y && s.traceColor === "source" ? frame.wfColor : null);
        tctx.save();
        clipPlot(tctx);
        tctx.globalCompositeOperation = "lighter";
        tctx.imageSmoothingEnabled = true;
        tctx.drawImage(img, rects[i].x, rects[i].y, rects[i].w, rects[i].h);
        tctx.restore();
      });
    }

    // Compose.
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    // Everything up to the readouts stays inside the plot while zoomed.
    ctx.save();
    clipPlot(ctx);
    const seen = new Set();
    rects.forEach((r) => {
      const key = `${r.x},${r.y}`;
      if (seen.has(key)) return;
      seen.add(key);
      drawZones(ctx, r);
    });
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(state.trace, 0, 0);
    ctx.restore();

    // Reference snapshot in pink, on top of the live trace.
    const ref = s.showReference && app && app.reference;
    if (ref) {
      channels.forEach((c, i) => {
        const wf = ref.wf[c];
        if (!wf) return;
        const img = channelImage(state, c, wf, s, COLORS.reference, `ref${c}`, 0.7);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, rects[i].x, rects[i].y, rects[i].w, rects[i].h);
        ctx.restore();
      });
    }
    if (ref) drawReferenceTag(ctx, w, dpr, app);
    seen.clear();
    rects.forEach((r, i) => {
      const key = `${r.x},${r.y}`;
      const first = !seen.has(key);
      seen.add(key);
      if (first) drawGraticule(ctx, r, s, dpr, i === 0 || arrangement === "stack");
      if (arrangement !== "overlay" && n > 1) {
        ctx.fillStyle = `rgb(${COLORS.channel[channels[i]].join(",")})`;
        ctx.font = font(dpr, 10);
        ctx.textAlign = "right";
        ctx.textBaseline = "top";
        ctx.fillText(CHANNEL_NAMES[channels[i]], r.x + r.w - 4 * dpr, r.y + 3 * dpr);
      }
    });

    const hold = Number(s.hold) || 0;
    if (hold && frame) {
      channels.forEach((c, i) => {
        const wf = frame.wf[c];
        if (!wf) return;
        const env = updateHold(state, c, wf, hold, isNew);
        drawHold(ctx, rects[i], env, c, dpr);
      });
    } else if (state.hold) state.hold = null;

    if (s.peaks && frame) {
      channels.forEach((c, i) => {
        const range = frame.ranges[c];
        if (!range) return;
        const col = `rgba(${COLORS.channel[c].join(",")},0.8)`;
        const r = rects[i];
        hline(ctx, r.x, r.x + r.w, codeY(r, clampCode(range.max)), col, [2 * dpr, 3 * dpr]);
        hline(ctx, r.x, r.x + r.w, codeY(r, clampCode(range.min)), col, [2 * dpr, 3 * dpr]);
      });
    }

    ctx.restore(); // end of the zoom clip

    if (s.ruler) {
      const width = (frame && frame.width) || (app.status && app.status.width) || 1920;
      const seenX = new Set();
      for (const r of rects) {
        if (seenX.has(r.x)) continue;
        seenX.add(r.x);
        drawRuler(ctx, r.view || r, width, dpr);
      }
    }

    state.geom = { rects, dpr, channels };
    ctx.save();
    clipPlot(ctx);
    drawMarkers(ctx, rects, s, dpr);
    drawPins(ctx, frame, rects, channels, s, dpr, app);
    ctx.restore();
    drawCursor(ctx, state, rects, s, dpr, frame && frame.width);

    if (edge && frame) drawEdgeHistogram(ctx, frame, { x: plot.x + plot.w + 4 * dpr, y: plot.y, w: edge - 6 * dpr, h: plot.h });

    if (!frame || !any) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};

const clampCode = (c) => Math.max(0, Math.min(1023, c));

/**
 * Picture positions above a waveform area: labels in source pixels (0, 192,
 * 384 … 1920 for HD), at a spacing that keeps them readable.
 */
function drawRuler(ctx, r, width, dpr) {
  const minGap = 46 * dpr;
  const steps = [width / 40, width / 20, width / 10, width / 8, width / 5, width / 4, width / 2, width];
  const step = steps.find((st) => (st / width) * r.w >= minGap) || width;
  const fine = step / 4;
  const y = r.y - 4 * dpr;
  ctx.save();
  ctx.strokeStyle = COLORS.gridMajor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let px = 0; px <= width + 0.5; px += fine) {
    const x = Math.round(r.x + (px / width) * r.w) + 0.5;
    const major = Math.abs(px / step - Math.round(px / step)) < 1e-6;
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - (major ? 5 : 2.5) * dpr);
  }
  ctx.stroke();
  ctx.fillStyle = COLORS.label;
  ctx.font = font(dpr, 9);
  ctx.textBaseline = "bottom";
  for (let px = 0; px <= width + 0.5; px += step) {
    const x = r.x + (px / width) * r.w;
    ctx.textAlign = px === 0 ? "left" : px >= width - 0.5 ? "right" : "center";
    ctx.fillText(String(Math.round(px)), x, y - 6 * dpr);
  }
  ctx.restore();
}

/** 10-bit code at a y position inside one of the waveform rects, or null. */
function codeAt(state, x, y) {
  const g = state.geom;
  if (!g) return null;
  // While zoomed, only the visible part of the taller rect counts.
  const r = g.rects.find((r) => {
    const v = r.view || r;
    return x >= r.x && x <= r.x + r.w && y >= v.y && y <= v.y + v.h;
  });
  if (!r) return null;
  return { code: clampCode(Math.round(1024 - ((y - r.y) / r.h) * 1024 - 0.5)), rect: r };
}

/** Pins from the Picture panel: a numbered dot at their position and level. */
function drawPins(ctx, frame, rects, channels, s, dpr, app) {
  if (!pins.list.length || !frame) return;
  const matrix = matrixIdFromName(app.status && app.status.matrix);
  pins.list.forEach((pin, n) => {
    const v = valuesAt(frame, pin.x, pin.y, matrix);
    if (!v) return;
    rects.forEach((r, i) => {
      const ch = channels[i];
      // The pin's value in this area's channel, as a 10-bit code.
      const code = ch === CH.Y ? v.y10 : ch === CH.CB ? v.cb : ch === CH.CR ? v.cr
        : 64 + ({ [CH.R]: v.r, [CH.G]: v.g, [CH.B]: v.b }[ch] / 100) * 876;
      if (code == null || !Number.isFinite(code)) return;
      const x = r.x + pin.x * r.w;
      const y = r.y + r.h * (1 - (code + 0.5) / 1024);
      if (y < r.y || y > r.y + r.h) return;
      drawPinMark(ctx, x, y, n + 1, dpr, font);
    });
  });
}

/** The level and picture position under the mouse. */
function drawCursor(ctx, state, rects, s, dpr, width) {
  const c = state.cursor;
  if (!c || s.cursor === false) return;
  const hit = codeAt(state, c.x, c.y);
  if (!hit) return;
  const r = hit.rect;
  ctx.save();
  ctx.strokeStyle = "rgba(240,240,234,0.55)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3 * dpr, 3 * dpr]);
  ctx.beginPath();
  ctx.moveTo(r.x, Math.round(c.y) + 0.5);
  ctx.lineTo(r.x + r.w, Math.round(c.y) + 0.5);
  ctx.stroke();
  ctx.restore();
  const scale = SCALES[s.scale] || SCALES.pct;
  const pct = Math.round(((hit.code - 64) / 876) * 1000) / 10;
  const px = width ? `   x ${Math.round(((c.x - r.x) / r.w) * width)}` : "";
  const unit = { pct: "", ire: " IRE", mv: " mV", b8: " (8-bit)", b10: " (10-bit)", pq: " nits (PQ)", hlg: " nits (HLG)" }[s.scale] ?? "";
  drawTag(ctx, `${scale.fmt(pct)}${unit}${px}`, c.x + 12 * dpr, c.y - 22 * dpr, dpr, font, { bounds: r.view || r });
}

/**
 * Peak hold: per waveform column the highest and lowest code with any trace,
 * held for `seconds` (or until switched off, -1) and then following the
 * signal again.
 */
function updateHold(state, c, wf, seconds, isNew) {
  const { cols, rows, data } = wf;
  if (!state.hold) state.hold = {};
  let env = state.hold[c];
  if (!env || env.cols !== cols || env.seconds !== seconds) {
    env = state.hold[c] = { cols, seconds, hi: new Float32Array(cols).fill(-1), lo: new Float32Array(cols).fill(2000), hiAt: new Float64Array(cols), loAt: new Float64Array(cols) };
  }
  if (!isNew) return env;
  const now = performance.now();
  const life = seconds < 0 ? Infinity : seconds * 1000;
  const step = 1024 / rows;
  for (let x = 0; x < cols; x++) {
    let top = -1, bottom = -1;
    for (let r = 0; r < rows; r++) {
      if (data[r * cols + x]) {
        top = r;
        break;
      }
    }
    if (top < 0) continue;
    for (let r = rows - 1; r >= top; r--) {
      if (data[r * cols + x]) {
        bottom = r;
        break;
      }
    }
    const hi = 1023 - top * step, lo = 1023 - bottom * step;
    if (hi >= env.hi[x] || now - env.hiAt[x] > life) {
      env.hi[x] = hi;
      env.hiAt[x] = now;
    }
    if (lo <= env.lo[x] || now - env.loAt[x] > life) {
      env.lo[x] = lo;
      env.loAt[x] = now;
    }
  }
  return env;
}

function drawHold(ctx, r, env, c, dpr) {
  const line = (arr, valid) => {
    ctx.beginPath();
    let on = false;
    for (let x = 0; x < env.cols; x++) {
      const v = arr[x];
      if (!valid(v)) {
        on = false;
        continue;
      }
      const px = r.x + ((x + 0.5) / env.cols) * r.w;
      const py = codeY(r, clampCode(v));
      if (on) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      on = true;
    }
    ctx.stroke();
  };
  ctx.save();
  ctx.lineWidth = 1.25 * dpr;
  const [cr, cg, cb] = COLORS.channel[c];
  ctx.strokeStyle = `rgba(${Math.round((cr + 255) / 2)},${Math.round((cg + 255) / 2)},${Math.round((cb + 255) / 2)},0.9)`;
  line(env.hi, (v) => v >= 0);
  ctx.strokeStyle = `rgba(${cr},${cg},${cb},0.55)`;
  line(env.lo, (v) => v < 2000);
  ctx.restore();
}

function drawMarkers(ctx, rects, s, dpr) {
  const markers = s.markers || [];
  if (!markers.length) return;
  const scale = SCALES[s.scale] || SCALES.pct;
  const seen = new Set();
  ctx.save();
  ctx.font = font(dpr, 10);
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  for (const r of rects) {
    const key = `${r.x},${r.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const code of markers) {
      const y = codeY(r, code);
      hline(ctx, r.x, r.x + r.w, y, "rgba(255,255,255,0.85)", [8 * dpr, 3 * dpr, 2 * dpr, 3 * dpr], 1.25 * dpr);
      const pct = ((code - BLACK) / (WHITE - BLACK)) * 100;
      const label = s.scale === "pct" ? `${pct < 0 ? "\u2212" : ""}${Math.abs(pct).toFixed(1)}%` : scale.fmt(Math.round(pct * 10) / 10);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, r.x + r.w - 4 * dpr, y - 2 * dpr);
      const name = s.markerLabels && s.markerLabels[code];
      if (name) {
        ctx.textAlign = "left";
        ctx.fillText(name, r.x + 4 * dpr, y - 2 * dpr);
        ctx.textAlign = "right";
      }
    }
  }
  ctx.restore();
}

/** Builds (and caches) the coloured trace image of one channel. */
function channelImage(state, c, wf, s, color = null, key = `${c}`, alpha = 1, tint = null) {
  let off = state.images[key];
  if (!off || off.image.width !== wf.cols || off.image.height !== wf.rows) {
    off = state.images[key] = new Offscreen(wf.cols, wf.rows);
  }
  const px = off.image.data;
  const [cr, cg, cb] = color || COLORS.channel[c];
  const [wr, wg, wb] = color || COLORS.warnTrace;
  const gain = s.gain * alpha;
  const levelChannel = c === CH.Y || c >= CH.R;
  const whiteRow = (1023 - WHITE) >> 1;
  const blackRow = (1023 - BLACK) >> 1;
  const rows = wf.rows;
  const cols = wf.cols;
  const data = wf.data;
  for (let r = 0; r < rows; r++) {
    const out = s.highlight && levelChannel && (r < whiteRow || r > blackRow);
    const R = out ? wr : cr, G = out ? wg : cg, B = out ? wb : cb;
    let i = r * cols;
    let o = i * 4;
    if (tint && !out) {
      // In the pixels' own colour, like a colourised vectorscope.
      const n = tint.size, rgb = tint.rgb;
      const tr = Math.min(n - 1, (r * n / rows) | 0) * n;
      for (let x = 0; x < cols; x++, i++, o += 4) {
        const v = data[i] * gain;
        const t = (tr + Math.min(n - 1, (x * n / cols) | 0)) * 3;
        // An empty colour cell (e.g. a dropped frame) falls back to white.
        const any = rgb[t] | rgb[t + 1] | rgb[t + 2];
        px[o] = any ? rgb[t] : 235;
        px[o + 1] = any ? rgb[t + 1] : 235;
        px[o + 2] = any ? rgb[t + 2] : 235;
        px[o + 3] = v > 255 ? 255 : v;
      }
      continue;
    }
    for (let x = 0; x < cols; x++, i++, o += 4) {
      const v = data[i] * gain;
      px[o] = R;
      px[o + 1] = G;
      px[o + 2] = B;
      px[o + 3] = v > 255 ? 255 : v;
    }
  }
  return off.commit();
}

function drawZones(ctx, r) {
  ctx.fillStyle = COLORS.zone;
  const top = codeY(r, WHITE);
  const bottom = codeY(r, BLACK);
  ctx.fillRect(r.x, r.y, r.w, top - r.y);
  ctx.fillRect(r.x, bottom, r.w, r.y + r.h - bottom);
}

/** Grid for the HDR scales: lines at round luminances, labelled in nits. */
function drawHdrGraticule(ctx, r, s, dpr, labels, curve) {
  const c = HDR[curve];
  ctx.font = font(dpr, 10);
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const n of c.grid) {
    const y = codeY(r, pctToCode(c.signal(n) * 100));
    const major = c.major.includes(n);
    hline(ctx, r.x, r.x + r.w, y, major ? COLORS.gridMajor : COLORS.grid);
    if (labels && (major || r.h > 200 * dpr)) {
      ctx.fillStyle = COLORS.label;
      ctx.fillText(fmtNits(n), r.x - 6 * dpr, y);
    }
  }
  for (const p of [0, 100]) hline(ctx, r.x, r.x + r.w, codeY(r, pctToCode(p)), COLORS.gridLimit);
  if (labels) {
    ctx.fillStyle = COLORS.label;
    ctx.fillText("0", r.x - 6 * dpr, codeY(r, pctToCode(0)));
  }
  if (s.hdrTargets !== false) {
    // BT.2408 reference levels, as on a camera shading monitor.
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    for (const t of HDR_TARGETS) {
      const sig = c.signal(t.nits);
      const y = codeY(r, pctToCode(sig * 100));
      hline(ctx, r.x, r.x + r.w, y, "rgba(120, 200, 255, 0.75)", [10 * dpr, 4 * dpr]);
      if (labels && r.h > 100 * dpr) {
        ctx.fillStyle = "rgba(140, 210, 255, 0.95)";
        ctx.fillText(`${t.label} ${t.nits} nits (${Math.round(sig * 100)} %)`, r.x + 6 * dpr, y - 2 * dpr);
      }
    }
  }
  for (const code of [MAX_CODE, MIN_CODE]) {
    hline(ctx, r.x, r.x + r.w, codeY(r, code), COLORS.limit, [3 * dpr, 3 * dpr]);
  }
}

/** Waveform zoom ranges in percent: [bottom, top]. */
const ZOOM_RANGES = { black20: [-2, 20], black10: [-2, 10], white: [80, 109.5] };

function drawGraticule(ctx, r, s, dpr, labels) {
  const scale = SCALES[s.scale] || SCALES.pct;
  if (scale.hdr) return drawHdrGraticule(ctx, r, s, dpr, labels, scale.hdr);
  ctx.font = font(dpr, 10);
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  if (r.zoom) {
    // Zoomed in: a line every 1 % (every 2 % on the whites), labelled every 5 %.
    const [p0, p1] = r.zoom;
    const step = p1 - p0 > 25 ? 2 : 1;
    for (let p = Math.ceil(p0); p <= p1; p += step) {
      if (GRID_LEVELS.includes(p)) continue;
      const y = codeY(r, pctToCode(p));
      hline(ctx, r.x, r.x + r.w, y, p % 5 === 0 ? COLORS.gridMajor : COLORS.grid);
      if (labels && p % 5 === 0) {
        ctx.fillStyle = COLORS.label;
        ctx.fillText(scale.fmt(p), r.x - 6 * dpr, y);
      }
    }
  }
  for (const p of GRID_LEVELS) {
    const y = codeY(r, pctToCode(p));
    const major = MAJOR_LEVELS.includes(p);
    const style = p === 0 || p === 100 ? COLORS.gridLimit : major ? COLORS.gridMajor : COLORS.grid;
    hline(ctx, r.x, r.x + r.w, y, style);
    if ((major || r.zoom) && labels && r.h > 120 * dpr) {
      ctx.fillStyle = COLORS.label;
      ctx.fillText(scale.fmt(p), r.x - 6 * dpr, y);
    } else if ((p === 0 || p === 100) && labels) {
      ctx.fillStyle = COLORS.label;
      ctx.fillText(scale.fmt(p), r.x - 6 * dpr, y);
    }
  }
  if (s.r103) {
    for (const p of [-5, 105]) hline(ctx, r.x, r.x + r.w, codeY(r, pctToCode(p)), COLORS.r103, [6 * dpr, 4 * dpr]);
  }
  for (const code of [MAX_CODE, MIN_CODE]) {
    hline(ctx, r.x, r.x + r.w, codeY(r, code), COLORS.limit, [3 * dpr, 3 * dpr]);
  }
  if (labels && r.h > 160 * dpr) {
    ctx.fillStyle = COLORS.warn;
    ctx.fillText(scale.fmt(109), r.x - 6 * dpr, codeY(r, MAX_CODE));
    ctx.fillText(scale.fmt(-7), r.x - 6 * dpr, codeY(r, MIN_CODE));
  }
}

function drawEdgeHistogram(ctx, frame, r) {
  const hist = histChannel(frame, CH.Y);
  if (!hist) return;
  const rows = Math.max(1, Math.round(r.h));
  const sums = new Float64Array(rows);
  for (let code = 0; code < hist.length; code++) {
    const row = Math.min(rows - 1, Math.floor(((1023 - code) / 1024) * rows));
    sums[row] += hist[code];
  }
  let max = 0;
  for (const v of sums) max = Math.max(max, v);
  if (!max) return;
  const lmax = Math.log1p(max);
  ctx.save();
  ctx.fillStyle = "rgba(230, 230, 230, 0.5)";
  for (let i = 0; i < rows; i++) {
    if (!sums[i]) continue;
    const len = (Math.log1p(sums[i]) / lmax) * r.w;
    ctx.fillRect(r.x, r.y + i, len, 1);
  }
  ctx.restore();
}
