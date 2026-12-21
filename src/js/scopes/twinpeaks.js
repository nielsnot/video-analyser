// Split compare: the histograms of two halves of the picture against each other,
// one pointing up and one pointing down on the same level axis. Handy for a
// split screen (two cameras side by side on a multiviewer) or to compare the
// left and right of one shot.

import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, SCALES } from "./common.js";
import { SAMPLE_MASK, getSamples } from "../samples.js";

const BINS = 116; // one per percent from −7 to 109
const LO = -7, HI = 109;
// Light and mid grey: colour in this app means a colour channel or an alarm.
const A_COLOR = [230, 230, 226];
const B_COLOR = [150, 150, 146];

export default {
  id: "twinpeaks",
  graticule: true,
  // The id stays "twinpeaks" so saved layouts keep working; the name was
  // wrong: OmniScope's Twin Peaks is a diamond-style gamut scope (see Diamond).
  name: "Split compare",
  hint: "Histogram of one half pointing up, the other pointing down",
  help: "The picture is split in two halves (left and right, or top and bottom). The histogram of the first half points up, the second points down, on the same level axis, so you can see at a glance whether two cameras on a split screen expose and balance the same. The text gives the average level of each half and the difference; in RGB mode per channel.",
  quick: [
    "grat",
    { key: "split", label: "Split", seg: true, short: { lr: "Left | Right", tb: "Top | Bottom" } },
    { key: "channel", label: "Show", seg: true, short: { luma: "Y", rgb: "RGB" } },
  ],
  defaults: { split: "lr", channel: "luma", scale: "pct", height: "sqrt" },
  options: [
    { key: "split", label: "Split", type: "select", choices: [["lr", "Left and right"], ["tb", "Top and bottom"]] },
    { key: "channel", label: "Show", type: "select", choices: [["luma", "Luma"], ["rgb", "R, G and B"]] },
    { key: "scale", label: "Scale", type: "select", choices: [["pct", "Percent"], ["ire", "IRE"], ["mv", "Millivolts"], ["b8", "8-bit codes"], ["b10", "10-bit codes"]] },
    { key: "height", label: "Height", type: "select", choices: [["linear", "Linear"], ["sqrt", "Square root (small peaks stay visible)"], ["log", "Logarithmic"]] },
  ],

  needs() {
    return SAMPLE_MASK;
  },

  create() {
    return {};
  },

  draw(canvas, frame, s, _state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const smp = getSamples(frame, matrixIdFromName(app.status && app.status.matrix));
    const chans = s.channel === "rgb" ? ["r", "g", "b"] : ["y"];
    const names = s.split === "tb" ? ["Top", "Bottom"] : ["Left", "Right"];

    // Histograms and means per half and channel.
    const hist = [0, 1].map(() => chans.map(() => new Float64Array(BINS)));
    const sum = [0, 1].map(() => chans.map(() => 0));
    const count = [0, 0];
    if (smp && smp.n) {
      const W = smp.width, H = smp.height;
      for (let i = 0; i < smp.n; i++) {
        const idx = smp.idx[i];
        const half = s.split === "tb" ? (Math.floor(idx / W) < H / 2 ? 0 : 1) : idx % W < W / 2 ? 0 : 1;
        count[half]++;
        chans.forEach((c, ci) => {
          const v = c === "y" ? ((smp.y[i] - 64) / 876) * 100 : smp[c][i] * 100;
          sum[half][ci] += v;
          const bin = Math.floor(v - LO);
          if (bin >= 0 && bin < BINS) hist[half][ci][bin]++;
        });
      }
    }

    const textH = 34 * dpr;
    const plot = { x: 12 * dpr, y: 18 * dpr, w: w - 24 * dpr, h: h - 18 * dpr - 18 * dpr - textH };
    if (plot.w < 40 || plot.h < 30) return;
    const mid = plot.y + plot.h / 2;
    const xOf = (v) => plot.x + ((v - LO) / (HI - LO)) * plot.w;

    // Graticule: legal range, level lines.
    ctx.fillStyle = "rgba(245, 165, 36, 0.06)";
    ctx.fillRect(xOf(LO), plot.y, xOf(0) - xOf(LO), plot.h);
    ctx.fillRect(xOf(100), plot.y, xOf(HI) - xOf(100), plot.h);
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let p = 0; p <= 100; p += 10) {
      const x = Math.round(xOf(p)) + 0.5;
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
    }
    ctx.stroke();
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.beginPath();
    for (const p of [0, 100]) {
      const x = Math.round(xOf(p)) + 0.5;
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
    }
    ctx.moveTo(plot.x, Math.round(mid) + 0.5);
    ctx.lineTo(plot.x + plot.w, Math.round(mid) + 0.5);
    ctx.stroke();
    const scale = SCALES[s.scale] || SCALES.pct;
    ctx.fillStyle = COLORS.label;
    ctx.font = font(dpr, 9);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const p of [0, 25, 50, 75, 100]) ctx.fillText(scale.fmt(p), xOf(p), plot.y + plot.h + 3 * dpr);

    // The two histograms, scaled together so their heights compare.
    let peak = 1;
    for (const half of hist) for (const hc of half) for (let b = 1; b < BINS - 1; b++) peak = Math.max(peak, hc[b]);
    const curve = { linear: (c) => c / peak, sqrt: (c) => Math.sqrt(c / peak), log: (c) => Math.log1p(c) / Math.log1p(peak) }[s.height] || ((c) => Math.sqrt(c / peak));
    const height = (c) => Math.min(1, curve(c)) * (plot.h / 2 - 2 * dpr);
    const bw = plot.w / BINS;
    [0, 1].forEach((half) => {
      chans.forEach((c, ci) => {
        const col = chans.length > 1 ? COLORS.channel[{ r: 3, g: 4, b: 5 }[c]] : half === 0 ? A_COLOR : B_COLOR;
        ctx.fillStyle = `rgba(${col.join(",")}, ${chans.length > 1 ? 0.5 : 0.75})`;
        ctx.globalCompositeOperation = "lighter";
        for (let b = 0; b < BINS; b++) {
          const v = hist[half][ci][b];
          if (!v) continue;
          const hh = height(v);
          const x = plot.x + b * bw;
          if (half === 0) ctx.fillRect(x, mid - hh, Math.max(1, bw), hh);
          else ctx.fillRect(x, mid, Math.max(1, bw), hh);
        }
        ctx.globalCompositeOperation = "source-over";
      });
    });

    // Labels of the halves.
    ctx.font = font(dpr, 11);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = `rgb(${A_COLOR.join(",")})`;
    ctx.fillText(`\u25B2 ${names[0]}`, plot.x, 3 * dpr);
    ctx.fillStyle = `rgb(${B_COLOR.join(",")})`;
    ctx.textBaseline = "bottom";
    ctx.fillText(`\u25BC ${names[1]}`, plot.x, plot.y + plot.h - 2 * dpr);

    // Averages and differences.
    if (count[0] && count[1]) {
      const parts = chans.map((c, ci) => {
        const a = sum[0][ci] / count[0], b = sum[1][ci] / count[1];
        const d = b - a;
        const label = c === "y" ? "Luma" : c.toUpperCase();
        return `${label} ${a.toFixed(1)} / ${b.toFixed(1)} (${d >= 0 ? "+" : "\u2212"}${Math.abs(d).toFixed(1)})`;
      });
      ctx.font = font(dpr, 11);
      ctx.fillStyle = "#e6e6e6";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`Average % (${names[0].toLowerCase()} / ${names[1].toLowerCase()}, difference): ${parts.join("   ")}`, plot.x, h - 6 * dpr);
    }

    if (!smp || !smp.n) drawMessage(ctx, w, h, dpr, idleText(frame));
  },
};
