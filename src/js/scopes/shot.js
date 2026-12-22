// Shot evaluator: a quick read of the current picture as traffic lights —
// exposure, highlights, shadows, contrast, white balance, saturation and
// (with Faces only) skin tone. A guide for a quick check before going on
// air, not a verdict: a night scene is allowed to be dark.

import { MASK, CH, histChannel } from "../frame.js";
import { fitCanvas, font, drawMessage, idleText, matrixIdFromName } from "./common.js";
import { fullSaturation } from "./vectorscope.js";
import { LIGHT, fit } from "./qc.js";

const SKIN_ANGLE = 123; // the skin tone line on the vectorscope (degrees)
const codePct = (code) => ((code - 64) / 876) * 100;

/** Luma percentiles and mean from the Y histogram (1024 bins of 10-bit codes). */
function lumaStats(hist) {
  let total = 0, sum = 0;
  for (let i = 0; i < hist.length; i++) {
    total += hist[i];
    sum += hist[i] * i;
  }
  if (!total) return null;
  const at = (q) => {
    const target = q * total;
    let acc = 0;
    for (let i = 0; i < hist.length; i++) {
      acc += hist[i];
      if (acc >= target) return codePct(i);
    }
    return codePct(hist.length - 1);
  };
  let above = 0, below = 0;
  for (let i = 941; i < hist.length; i++) above += hist[i];
  for (let i = 0; i < 64; i++) below += hist[i];
  return { mean: codePct(sum / total), p02: at(0.02), p98: at(0.98), above: (above / total) * 100, below: (below / total) * 100 };
}

/**
 * Colour cast of the near-neutral pixels, and the mean hue of the coloured
 * ones, from the vectorscope counts.
 */
function chromaStats(vec, matrix) {
  const n = vec.size;
  const full = fullSaturation(matrix);
  let nn = 0, ncb = 0, ncr = 0, cn = 0, ccb = 0, ccr = 0, satSum = 0, total = 0;
  for (let j = 0; j < n; j++) {
    const dcr = j * 4 + 2 - 512;
    for (let i = 0; i < n; i++) {
      const c = vec.counts[j * n + i];
      if (!c) continue;
      const dcb = i * 4 + 2 - 512;
      const sat = Math.hypot(dcb, dcr) / full;
      total += c;
      satSum += c * sat;
      if (sat < 0.1) {
        nn += c;
        ncb += c * dcb;
        ncr += c * dcr;
      } else {
        cn += c;
        ccb += c * dcb;
        ccr += c * dcr;
      }
    }
  }
  if (!total) return null;
  const hue = (cb, cr) => ((Math.atan2(cr, cb) * 180) / Math.PI + 360) % 360;
  const cast = nn > total * 0.02 ? { sat: (Math.hypot(ncb / nn, ncr / nn) / full) * 100, hue: hue(ncb / nn, ncr / nn) } : null;
  return {
    cast,
    meanSat: (satSum / total) * 100,
    colourHue: cn ? hue(ccb / cn, ccr / cn) : null,
  };
}

/** Name of a cast direction on the vectorscope. */
function castName(h) {
  // Vectorscope angles: red ≈ 103°, yellow ≈ 167°, green ≈ 241°, cyan ≈ 283°, blue ≈ 347°, magenta ≈ 61°.
  if (h >= 80 && h < 190) return "warm (orange)";
  if (h >= 190 && h < 262) return "green";
  if (h >= 262 || h < 20) return "cool (blue)";
  return "magenta";
}

const angleDiff = (a, b) => ((a - b + 540) % 360) - 180;

export default {
  id: "shot",
  name: "Shot evaluator",
  help: "A quick read of the picture as traffic lights: exposure (average level), highlights and shadows (clipping), contrast, white balance (the colour of the near-neutral parts), saturation and gamut, and with Faces only the skin tone. Green is within the usual range, amber worth a look, red likely a problem. It is a guide, not a verdict: a night scene may well be dark.",
  defaults: { exposureLo: 35, exposureHi: 60 },
  options: [
    { key: "exposureLo", label: "Average level from (%)", type: "range", min: 10, max: 50, step: 1 },
    { key: "exposureHi", label: "Average level up to (%)", type: "range", min: 40, max: 80, step: 1 },
  ],

  needs() {
    return MASK.HISTOGRAM | MASK.VECTOR | MASK.STATS;
  },

  create() {
    return {};
  },

  /** The checks for one frame: [{ name, level, text }]. */
  evaluate(frame, s, app) {
    const out = [];
    const hist = histChannel(frame, CH.Y);
    const L = hist && lumaStats(hist);
    if (L) {
      const lo = Number(s.exposureLo), hi = Number(s.exposureHi);
      const m = L.mean;
      const exp = m < lo - 10 || m > hi + 12 ? "fail" : m < lo || m > hi ? "warn" : "ok";
      out.push({ name: "Exposure", level: exp, text: `Average ${m.toFixed(0)} %${m < lo ? ", dark" : m > hi ? ", bright" : ""}` });
      out.push({ name: "Highlights", level: L.above > 1 ? "fail" : L.above > 0.1 ? "warn" : "ok", text: L.above > 0.01 ? `${L.above.toFixed(1)} % above 100 %` : `Brightest 2 % from ${L.p98.toFixed(0)} %` });
      const lifted = L.p02 > 12;
      out.push({ name: "Shadows", level: L.below > 1 ? "fail" : L.below > 0.1 || lifted ? "warn" : "ok", text: L.below > 0.01 ? `${L.below.toFixed(1)} % below 0 %` : lifted ? `Lifted blacks: darkest 2 % at ${L.p02.toFixed(0)} %` : `Darkest 2 % at ${L.p02.toFixed(0)} %` });
      const range = L.p98 - L.p02;
      out.push({ name: "Contrast", level: range < 30 ? "fail" : range < 45 ? "warn" : "ok", text: `${range.toFixed(0)} % between the darkest and brightest 2 %${range < 45 ? ", flat" : ""}` });
    }
    const matrix = matrixIdFromName(app.status && app.status.matrix);
    const C = frame.vector && chromaStats(frame.vector, matrix);
    if (C) {
      if (C.cast) {
        const c = C.cast.sat;
        out.push({ name: "White balance", level: c > 4 ? "fail" : c > 2 ? "warn" : "ok", text: c > 1 ? `Neutrals ${c.toFixed(1)} % ${castName(C.cast.hue)}` : "Neutrals are neutral" });
      } else out.push({ name: "White balance", level: "off", text: "Too little grey or white in the picture" });
      const g = app.status && app.status.rgbOutsideR103Pct;
      const satText = `Average saturation ${C.meanSat.toFixed(0)} %`;
      if (g != null && g > 1) out.push({ name: "Saturation", level: "fail", text: `${satText}, ${g.toFixed(1)} % outside RGB gamut` });
      else if ((g != null && g > 0) || C.meanSat > 60) out.push({ name: "Saturation", level: "warn", text: g > 0 ? `${satText}, ${g.toFixed(2)} % outside RGB gamut` : `${satText}, very saturated` });
      else out.push({ name: "Saturation", level: "ok", text: satText });
      if (app.facesOnly && app.faces && app.faces.list.length && C.colourHue != null) {
        const d = angleDiff(C.colourHue, SKIN_ANGLE);
        const dir = d > 0 ? "towards yellow/green" : "towards red/magenta";
        out.push({ name: "Skin tone", level: Math.abs(d) > 15 ? "fail" : Math.abs(d) > 8 ? "warn" : "ok", text: Math.abs(d) < 3 ? "On the skin tone line" : `${Math.abs(d).toFixed(0)}° from the skin tone line, ${dir}` });
      } else out.push({ name: "Skin tone", level: "off", text: "Turn on Faces only to judge the skin" });
    }
    return out;
  },

  draw(canvas, frame, s, _state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    if (!frame) return drawMessage(ctx, w, h, dpr, idleText(frame));
    const checks = this.evaluate(frame, s, app);
    if (!checks.length) return drawMessage(ctx, w, h, dpr, "Waiting for the picture…");
    const pad = 12 * dpr;
    const rowH = Math.min(46 * dpr, (h - pad * 2) / checks.length);
    const r = Math.min(10 * dpr, rowH * 0.28);
    const nameW = Math.min(120 * dpr, w * 0.3);
    ctx.textBaseline = "middle";
    checks.forEach((c, i) => {
      const y = pad + i * rowH + rowH / 2;
      ctx.fillStyle = LIGHT[c.level];
      ctx.beginPath();
      ctx.arc(pad + r, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = "left";
      ctx.font = font(dpr, 13);
      ctx.fillStyle = c.level === "off" ? "rgba(220,220,214,0.45)" : "rgba(240,240,234,0.95)";
      ctx.fillText(c.name, pad + r * 2 + 10 * dpr, y);
      ctx.font = font(dpr, 11);
      ctx.fillStyle = "rgba(220,220,214,0.65)";
      const x = pad + r * 2 + 10 * dpr + nameW;
      ctx.fillText(fit(ctx, c.text, w - x - pad), x, y);
    });
  },
};
