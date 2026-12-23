// Histogram: RGB, luma, YCbCr, hue or saturation; horizontal or vertical.

import { CH, MASK, CHANNEL_NAMES, histChannel } from "../frame.js";
import { BLACK, WHITE, COLORS, SCALES, MAJOR_LEVELS, pctToCode, fitCanvas, font, drawMessage, idleText, matrixIdFromName, drawReferenceTag } from "./common.js";
import { HDR, HDR_TARGETS } from "../hdr.js";
import { fullSaturation } from "./vectorscope.js";

const CHANNEL_SETS = {
  rgb: [CH.R, CH.G, CH.B],
  luma: [CH.Y],
  yuv: [CH.Y, CH.CB, CH.CR],
};

export default {
  id: "histogram",
  graticule: true,
  name: "Histogram",
  help: "How many pixels there are at each level. In hue or saturation mode, drag across the histogram to measure only that range (this sets the qualifier).",
  hint: (s) => (s.channels === "hue" || s.channels === "sat" ? "Drag across the histogram to measure only that range" : ""),
  defaults: { channels: "rgb", orientation: "horizontal", log: true, scale: "pct", showReference: true },
  options: [
    { key: "channels", label: "Channels", type: "select", choices: [["rgb", "RGB"], ["luma", "Luma (Y)"], ["yuv", "YCbCr"], ["hue", "Hue"], ["sat", "Saturation"]] },
    { key: "orientation", label: "Orientation", type: "select", choices: [["horizontal", "Horizontal"], ["vertical", "Vertical"]] },
    { key: "scale", label: "Scale", type: "select", choices: [["pct", "Percent"], ["ire", "IRE"], ["mv", "Millivolts"], ["b8", "8-bit codes"], ["b10", "10-bit codes"], ["pq", "HDR PQ (nits)"], ["hlg", "HDR HLG (nits)"]] },
    { key: "log", label: "Logarithmic counts", type: "check" },
    { key: "showReference", label: "Show the reference snapshot in pink", type: "check" },
    { label: "In hue or saturation mode, drag across the histogram to measure only that range (sets the qualifier).", type: "heading", when: (s) => s.channels === "hue" || s.channels === "sat" },
  ],

  pointer(kind, e, panel, app) {
    const g = panel.state.geom;
    if (!g || (g.kind !== "hue" && g.kind !== "sat")) return false;
    const { r, vertical } = g;
    const t = vertical ? 1 - (e.y - r.y) / r.h : (e.x - r.x) / r.w;
    const max = g.kind === "hue" ? 360 : 150;
    const v = Math.max(0, Math.min(max, Math.round(t * max)));
    const st = panel.state;
    if (kind === "down" && e.button === 0) {
      st.drag = { from: v, to: v };
      return true;
    }
    if (!st.drag) return false;
    st.drag.to = v;
    if (kind === "up") {
      const lo = Math.min(st.drag.from, st.drag.to);
      const hi = Math.max(st.drag.from, st.drag.to);
      st.drag = null;
      if (hi - lo >= 1) {
        const patch = g.kind === "hue" ? { hueLo: lo, hueHi: hi } : { satLo: lo, satHi: hi };
        app.selection.setQualifier({ ...patch, enabled: true });
      }
    }
    return true;
  },

  needs(s) {
    return s.channels === "hue" || s.channels === "sat" ? MASK.VECTOR : MASK.HISTOGRAM;
  },

  create() {
    return {};
  },

  draw(canvas, frame, s, _state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const vertical = s.orientation === "vertical";
    // Plot rect; the "level" axis runs along x (horizontal) or y (vertical).
    const r = vertical
      ? { x: 8 * dpr, y: 8 * dpr, w: w - 54 * dpr, h: h - 16 * dpr }
      : { x: 10 * dpr, y: 8 * dpr, w: w - 20 * dpr, h: h - 26 * dpr };
    if (r.w < 20 || r.h < 20) return;

    let series = null;
    let axis;
    if (s.channels === "hue" || s.channels === "sat") {
      const matrix = matrixIdFromName(app.status && app.status.matrix);
      series = frame && frame.vector ? chromaSeries(frame.vector, s.channels, matrix) : null;
      axis = s.channels === "hue" ? hueAxis : satAxis;
    } else {
      const chans = CHANNEL_SETS[s.channels] || CHANNEL_SETS.rgb;
      if (frame && frame.histogram) {
        series = chans.map((c) => ({ counts: histChannel(frame, c), color: COLORS.channel[c], name: CHANNEL_NAMES[c] }));
      }
      axis = levelAxis(SCALES[s.scale] || SCALES.pct);
    }

    panelGeom(_state, r, vertical, s.channels);
    axis.background(ctx, r, vertical, dpr);
    if (s.channels === "hue" || s.channels === "sat") drawRange(ctx, r, vertical, s.channels, app.selection, _state, dpr);
    if (series) {
      for (const ser of series) drawSeries(ctx, r, vertical, ser, s.log, axis);
    }
    // Reference snapshot as a pink outline.
    const ref = s.showReference && app.reference;
    if (ref) {
      let refSeries = null;
      if (s.channels === "hue" || s.channels === "sat") {
        if (ref.vector) refSeries = chromaSeries(ref.vector, s.channels, matrixIdFromName(app.status && app.status.matrix));
      } else if (ref.histogram) {
        refSeries = (CHANNEL_SETS[s.channels] || CHANNEL_SETS.rgb).map((c) => ({ counts: histChannel(ref, c) }));
      }
      for (const ser of refSeries || []) drawSeries(ctx, r, vertical, { counts: ser.counts, color: COLORS.reference, outline: true }, s.log, axis);
      if (refSeries) drawReferenceTag(ctx, w, dpr, app);
    }
    axis.labels(ctx, r, vertical, dpr);
    if (!series) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};

function panelGeom(state, r, vertical, kind) {
  state.geom = { r, vertical, kind };
}

/** Shade the qualifier range (or the range being dragged) on a hue / sat histogram. */
function drawRange(ctx, r, vertical, kind, selection, state, dpr) {
  const max = kind === "hue" ? 360 : 150;
  let range = null;
  if (state.drag) range = [Math.min(state.drag.from, state.drag.to), Math.max(state.drag.from, state.drag.to)];
  else if (selection && selection.qualifier.enabled) {
    const q = selection.qualifier;
    range = kind === "hue" ? [Number(q.hueLo), Number(q.hueHi)] : [Number(q.satLo), Number(q.satHi)];
    if (kind === "hue" && range[1] - range[0] >= 360) range = null;
  }
  if (!range) return;
  const segs = range[0] <= range[1] ? [range] : [[range[0], max], [0, range[1]]];
  ctx.save();
  for (const [a, b] of segs) {
    const p0 = along(r, vertical, a / max);
    const p1 = along(r, vertical, b / max);
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.strokeStyle = "rgba(255,255,255,0.7)";
    ctx.lineWidth = 1 * dpr;
    if (vertical) {
      ctx.fillRect(r.x, Math.min(p0, p1), r.w, Math.abs(p1 - p0));
      ctx.strokeRect(r.x + 0.5, Math.min(p0, p1) + 0.5, r.w - 1, Math.abs(p1 - p0));
    } else {
      ctx.fillRect(Math.min(p0, p1), r.y, Math.abs(p1 - p0), r.h);
      ctx.strokeRect(Math.min(p0, p1) + 0.5, r.y + 0.5, Math.abs(p1 - p0), r.h - 1);
    }
  }
  ctx.restore();
}

/** Position along the level axis, 0..1, for bin index i of n. */
function along(r, vertical, t) {
  return vertical ? r.y + (1 - t) * r.h : r.x + t * r.w;
}

function drawSeries(ctx, r, vertical, ser, log, axis) {
  const counts = ser.counts;
  if (!counts) return;
  const n = counts.length;
  const px = Math.max(1, Math.round(vertical ? r.h : r.w));
  // Rebin to one bucket per device pixel along the axis.
  const buckets = new Float64Array(px);
  for (let i = 0; i < n; i++) {
    const t = axis.position(i, n);
    const b = Math.min(px - 1, Math.max(0, Math.floor(t * px)));
    buckets[b] += counts[i];
  }
  let max = 0;
  for (const v of buckets) max = Math.max(max, v);
  if (!max) return;
  const f = log ? (v) => Math.log1p(v) / Math.log1p(max) : (v) => v / max;
  const depth = vertical ? r.w : r.h;

  ctx.save();
  if (ser.hueColors && !ser.outline) {
    for (let b = 0; b < px; b++) {
      if (!buckets[b]) continue;
      const len = f(buckets[b]) * depth;
      ctx.fillStyle = `hsl(${ser.hueColors((b + 0.5) / px)}, 80%, 60%)`;
      if (vertical) ctx.fillRect(r.x, r.y + (px - 1 - b), len, 1);
      else ctx.fillRect(r.x + b, r.y + r.h - len, 1, len);
    }
    ctx.restore();
    return;
  }
  const [cr, cg, cb] = ser.color;
  ctx.beginPath();
  if (vertical) {
    ctx.moveTo(r.x, r.y + r.h);
    for (let b = 0; b < px; b++) ctx.lineTo(r.x + f(buckets[b]) * depth, r.y + r.h - b - 0.5);
    ctx.lineTo(r.x, r.y);
  } else {
    ctx.moveTo(r.x, r.y + r.h);
    for (let b = 0; b < px; b++) ctx.lineTo(r.x + b + 0.5, r.y + r.h - f(buckets[b]) * depth);
    ctx.lineTo(r.x + r.w, r.y + r.h);
  }
  ctx.closePath();
  ctx.globalCompositeOperation = "lighter";
  if (!ser.outline) {
    ctx.fillStyle = `rgba(${cr},${cg},${cb},0.28)`;
    ctx.fill();
  }
  ctx.strokeStyle = `rgba(${cr},${cg},${cb},0.9)`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

/** Axis for 10-bit level channels (Y, Cb, Cr, R, G, B). */
function levelAxis(scale) {
  const t = (code) => (code + 0.5) / 1024;
  return {
    position: (i, n) => (i + 0.5) / n,
    background(ctx, r, vertical) {
      ctx.fillStyle = COLORS.zone;
      const a = along(r, vertical, t(BLACK));
      const b = along(r, vertical, t(WHITE));
      if (vertical) {
        ctx.fillRect(r.x, r.y, r.w, b - r.y);
        ctx.fillRect(r.x, a, r.w, r.y + r.h - a);
      } else {
        ctx.fillRect(r.x, r.y, a - r.x, r.h);
        ctx.fillRect(b, r.y, r.x + r.w - b, r.h);
      }
      // HDR scales: lines at round luminances, BT.2408 reference levels in blue.
      const hdr = scale.hdr ? HDR[scale.hdr] : null;
      const levels = hdr ? [0, 100, ...hdr.grid.map((n) => hdr.signal(n) * 100)] : MAJOR_LEVELS;
      if (hdr) {
        for (const t26 of HDR_TARGETS) {
          const pos = along(r, vertical, t(pctToCode(hdr.signal(t26.nits) * 100)));
          ctx.save();
          ctx.strokeStyle = "rgba(120, 200, 255, 0.75)";
          ctx.setLineDash([6, 3]);
          ctx.beginPath();
          if (vertical) {
            ctx.moveTo(r.x, Math.round(pos) + 0.5);
            ctx.lineTo(r.x + r.w, Math.round(pos) + 0.5);
          } else {
            ctx.moveTo(Math.round(pos) + 0.5, r.y);
            ctx.lineTo(Math.round(pos) + 0.5, r.y + r.h);
          }
          ctx.stroke();
          ctx.restore();
        }
      }
      for (const p of levels) {
        const pos = along(r, vertical, t(pctToCode(p)));
        ctx.strokeStyle = p === 0 || p === 100 ? COLORS.gridLimit : COLORS.grid;
        ctx.beginPath();
        if (vertical) {
          ctx.moveTo(r.x, Math.round(pos) + 0.5);
          ctx.lineTo(r.x + r.w, Math.round(pos) + 0.5);
        } else {
          ctx.moveTo(Math.round(pos) + 0.5, r.y);
          ctx.lineTo(Math.round(pos) + 0.5, r.y + r.h);
        }
        ctx.stroke();
      }
    },
    labels(ctx, r, vertical, dpr) {
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 10);
      const hdr = scale.hdr ? HDR[scale.hdr] : null;
      const marks = hdr ? [0, ...hdr.major.map((n) => hdr.signal(n) * 100), hdr.signal(203) * 100] : [-7, 0, 25, 50, 75, 100, 109];
      for (const p of marks) {
        const pos = along(r, vertical, t(pctToCode(p)));
        if (vertical) {
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(scale.fmt(p), r.x + r.w + 6 * dpr, pos);
        } else if (p !== -7 && p !== 109 && !(hdr && p >= 99.99 && hdr.major.length > 2)) {
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(scale.fmt(p), pos, r.y + r.h + 4 * dpr);
        }
      }
    },
  };
}

const HUE_BINS = 360;
const SAT_BINS = 150; // 0..150 % of the 100 % bars

/** Hue or saturation histogram derived from the vectorscope counts. */
function chromaSeries(vec, kind, matrix) {
  const n = vec.size;
  const full = fullSaturation(matrix);
  const out = new Float64Array(kind === "hue" ? HUE_BINS : SAT_BINS);
  for (let j = 0; j < n; j++) {
    const dcr = j * 4 + 2 - 512;
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      if (!c) continue;
      const dcb = i * 4 + 2 - 512;
      const sat = Math.hypot(dcb, dcr) / full;
      if (kind === "hue") {
        if (sat < 0.03) continue; // neutral greys have no meaningful hue
        let a = (Math.atan2(dcr, dcb) * 180) / Math.PI;
        if (a < 0) a += 360;
        out[Math.min(HUE_BINS - 1, Math.floor(a))] += c;
      } else {
        out[Math.min(SAT_BINS - 1, Math.floor(sat * 100))] += c;
      }
    }
  }
  const series = { counts: out, color: [200, 200, 200] };
  if (kind === "hue") {
    // Map vectorscope angle to a display hue: red sits near 103° on the scope
    // and hue increases counter-clockwise (red → yellow → green → cyan → blue).
    series.hueColors = (t) => (t * 360 - 103 + 360) % 360;
  }
  return [series];
}

function simpleAxis(maxLabel, ticks, unit) {
  return {
    position: (i, n) => (i + 0.5) / n,
    background(ctx, r, vertical) {
      for (const v of ticks) {
        const pos = along(r, vertical, v / maxLabel);
        ctx.strokeStyle = COLORS.grid;
        ctx.beginPath();
        if (vertical) {
          ctx.moveTo(r.x, Math.round(pos) + 0.5);
          ctx.lineTo(r.x + r.w, Math.round(pos) + 0.5);
        } else {
          ctx.moveTo(Math.round(pos) + 0.5, r.y);
          ctx.lineTo(Math.round(pos) + 0.5, r.y + r.h);
        }
        ctx.stroke();
      }
    },
    labels(ctx, r, vertical, dpr) {
      ctx.fillStyle = COLORS.label;
      ctx.font = font(dpr, 10);
      for (const v of ticks) {
        const pos = along(r, vertical, v / maxLabel);
        if (vertical) {
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(`${v}${unit}`, r.x + r.w + 6 * dpr, pos);
        } else {
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(`${v}${unit}`, pos, r.y + r.h + 4 * dpr);
        }
      }
    },
  };
}

const hueAxis = simpleAxis(360, [0, 60, 120, 180, 240, 300, 360], "°");
const satAxis = simpleAxis(150, [0, 25, 50, 75, 100, 125, 150], "%");
