// Loudness: EBU R128 read-outs and the loudness timeline.

import { MASK } from "../frame.js";
import { fitCanvas, font, COLORS, drawMessage, hline, vline } from "./common.js";
import { OVER, dbY, num, signedNum, bigValue, audioIdle } from "./audioplot.js";

export default {
  id: "loudness",
  graticule: true,
  name: "Loudness",
  help: "EBU R128 loudness of the channels chosen in Settings. M: momentary (400 ms), S: short-term (3 s), I: integrated over the whole programme since the start or the last reset (with the −70 LUFS and −10 LU gates), LRA: loudness range, the spread between quiet and loud parts. Max TP: highest true peak. The timeline shows short-term loudness (bright) and momentary loudness (grey) with the target and its ±1 LU tolerance.",
  defaults: { span: 300, momentary: true },
  options: [
    { key: "span", label: "Timeline", type: "select", choices: [[60, "1 minute"], [300, "5 minutes"], [600, "10 minutes"], [1800, "30 minutes"], [3600, "1 hour"]] },
    { key: "momentary", label: "Show momentary loudness", type: "check" },
    { key: "reset", label: "Reset the measurement", type: "action", run: (_p, app) => app.audio.resetLoudness() },
  ],
  animated: () => true,
  audio: true,

  needs() {
    return MASK.STATS;
  },

  create() {
    return {};
  },

  draw(canvas, _frame, s, _state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const audio = app.audio;
    audio.want({});
    const d = audio.data;
    if (!d) return drawMessage(ctx, w, h, dpr, audioIdle(app));
    const target = audio.settings.target;
    const tpLimit = audio.settings.tpLimit;

    // Read-outs.
    const big = Math.max(18, Math.min(34, h / (dpr * 9)));
    const cols = [
      ["Integrated", num(d.integrated), "LUFS", d.integrated != null && Math.abs(d.integrated - target) > 1],
      ["Short-term", num(d.shortTerm), "LUFS", false],
      ["Momentary", num(d.momentary), "LUFS", false],
      ["Range", num(d.range), "LU", false],
      ["Max true peak", num(d.maxTruePeak), "dBTP", d.maxTruePeak != null && d.maxTruePeak > tpLimit],
    ];
    const colW = (w - 16 * dpr) / cols.length;
    cols.forEach(([label, value, unit, warn], i) => {
      bigValue(ctx, 10 * dpr + i * colW, 18 * dpr, dpr, label, value, unit, { warn, size: i === 0 ? big : big * 0.75 });
    });
    ctx.font = font(dpr, 11);
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "left";
    const dev = d.integrated != null ? `${signedNum(d.integrated - target)} LU from the target (${num(target, 0)} LUFS)` : `Target ${num(target, 0)} LUFS`;
    const elapsed = d.seconds;
    const mins = Math.floor(elapsed / 60);
    ctx.fillText(`${dev}, measuring for ${mins}:${String(Math.floor(elapsed % 60)).padStart(2, "0")}`, 10 * dpr, 18 * dpr + (big + 22) * dpr);

    // Timeline.
    const top = 18 * dpr + (big + 38) * dpr;
    const bottom = h - 20 * dpr;
    if (bottom - top < 40 * dpr) return;
    const left = 40 * dpr, right = w - 10 * dpr;
    const lo = target - 27, hi = target + 9;
    const toY = (v) => dbY(v, lo, hi, top, bottom);
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(left, toY(target + 1), right - left, toY(target - 1) - toY(target + 1));
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.font = font(dpr, 10);
    for (let v = hi; v >= lo; v -= 3) {
      const y = toY(v);
      hline(ctx, left, right, y, v === target ? "rgba(255,255,255,0.45)" : COLORS.grid);
      if ((v - target) % 6 === 0 || v === target) {
        ctx.fillStyle = v === target ? "#d8d8d2" : COLORS.label;
        ctx.fillText(String(v).replace("-", "−"), left - 5 * dpr, y);
      }
    }
    const span = Number(s.span) || 300;
    const blocks = span * 10;
    // Time ticks.
    const tick = span <= 60 ? 10 : span <= 600 ? 60 : span <= 1800 ? 300 : 600;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let t = 0; t <= span; t += tick) {
      const x = right - (t / span) * (right - left);
      vline(ctx, x, top, bottom, COLORS.grid);
      ctx.fillStyle = COLORS.label;
      const label = t === 0 ? "now" : t < 60 ? `−${t} s` : `−${t / 60} min`;
      ctx.fillText(label, x, bottom + 4 * dpr);
    }
    const plot = (series, style, width) => {
      const n = series.length;
      if (!n) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, right - left, bottom - top);
      ctx.clip();
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.beginPath();
      const cols = Math.max(1, Math.round(right - left));
      let started = false;
      for (let px = 0; px <= cols; px++) {
        // Blocks covered by this pixel column; draw the loudest.
        const b1 = n - Math.round(((cols - px) / cols) * blocks);
        const b0 = n - Math.round(((cols - px + 1) / cols) * blocks);
        let v = -Infinity;
        for (let b = Math.max(0, b0); b < Math.min(n, Math.max(b1, b0 + 1)); b++) v = Math.max(v, series[b]);
        if (!Number.isFinite(v) || v < lo - 10) {
          started = false;
          continue;
        }
        const x = left + px, y = toY(v);
        if (started) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        started = true;
      }
      ctx.stroke();
      ctx.restore();
    };
    if (s.momentary) plot(audio.historyM, "rgba(160,160,155,0.55)", dpr);
    plot(audio.historyS, "#f0f0ea", 1.6 * dpr);
    if (d.integrated != null) hline(ctx, left, right, toY(d.integrated), d.integrated > target + 1 || d.integrated < target - 1 ? COLORS.warn : "rgba(255,255,255,0.8)", [5 * dpr, 4 * dpr]);
    if (d.maxTruePeak != null && d.maxTruePeak > tpLimit) {
      ctx.fillStyle = OVER;
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText("True peak over the limit", right - 4 * dpr, top + 4 * dpr);
    }
  },
};
