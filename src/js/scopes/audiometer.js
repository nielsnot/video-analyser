// Audio meters: a bar per channel with peak hold, plus momentary, short-term
// and integrated loudness bars on the EBU +9 scale.

import { MASK } from "../frame.js";
import { fitCanvas, font, COLORS, drawMessage, hline } from "./common.js";
import { FLOOR } from "../audio.js";
import { OVER, BAR, BAR_HOT, dbY, num, audioIdle } from "./audioplot.js";

/** Alignment level (EBU R68): -18 dBFS. Permitted maximum level (EBU R68 / PPM +9): -9 dBFS. */
const ALIGN = -18;
const PML = -9;

function visibleChannels(s, d) {
  const all = d.channels.map((_, i) => i);
  switch (s.show) {
    case "1-8": return all.slice(0, 8);
    case "9-16": return all.slice(8, 16);
    case "loudness": {
      if (d.layout === "5.1") return all.slice(0, 6);
      if (d.layout === "7.1") return all.slice(0, 8);
      return all.slice(d.layoutPair * 2, d.layoutPair * 2 + 2);
    }
    default: return all;
  }
}

export default {
  id: "audiometer",
  graticule: true,
  name: "Audio meters",
  help: "A bar per audio channel. The bar shows the peak level (true peak by default: the level between the samples, as it will be after conversion), the small line above it the highest peak of the last two seconds. Grey lines: alignment level (−18 dBFS) and permitted maximum level (−9 dBFS). Red: above the true-peak limit set in Settings; the number on top counts these overs. On the right, loudness: momentary (M, 400 ms), short-term (S, 3 s) and integrated (I, since the start or the last reset), on the EBU +9 scale around the target set in Settings.",
  defaults: { show: "all", peak: "true", loudness: true, scale: "dbfs", floor: -60 },
  options: [
    { key: "show", label: "Channels", type: "select", choices: [["all", "All"], ["1-8", "1–8"], ["9-16", "9–16"], ["loudness", "The loudness channels"]] },
    { key: "peak", label: "Peak", type: "select", choices: [["true", "True peak (dBTP)"], ["sample", "Sample peak (dBFS)"]] },
    { key: "scale", label: "Scale labels", type: "select", choices: [["dbfs", "dBFS"], ["align", "Relative to alignment (−18 dBFS = 0)"]] },
    { key: "floor", label: "Range", type: "select", choices: [[-60, "60 dB"], [-90, "90 dB"], [-40, "40 dB"]] },
    { key: "loudness", label: "Show loudness bars", type: "check" },
    { key: "reset", label: "Reset overs and loudness", type: "action", run: (_p, app) => app.audio.resetLoudness() },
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

    const tpLimit = audio.settings.tpLimit;
    const target = audio.settings.target;
    const chans = visibleChannels(s, d);
    const floor = Number(s.floor) || -60;
    const ceil = 0;
    const top = 26 * dpr, bottom = h - 22 * dpr;
    const left = 40 * dpr;
    const loudW = s.loudness ? Math.min(150 * dpr, w * 0.32) : 0;
    const right = w - loudW - 8 * dpr;
    const toY = (db) => dbY(db, floor, ceil, top, bottom);

    // Scale.
    ctx.font = font(dpr, 10);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const step = floor <= -90 ? 10 : floor <= -60 ? 6 : 3;
    for (let v = 0; v >= floor; v -= step) {
      const y = toY(v);
      hline(ctx, left - 3 * dpr, right, y, v === ALIGN || v === PML ? COLORS.gridMajor : COLORS.grid);
      ctx.fillStyle = COLORS.label;
      const label = s.scale === "align" ? v - ALIGN : v;
      ctx.fillText(label > 0 ? `+${label}` : label < 0 ? `−${-label}` : "0", left - 6 * dpr, y);
    }
    if (ALIGN % step !== 0) hline(ctx, left, right, toY(ALIGN), COLORS.gridMajor);
    if (PML % step !== 0) hline(ctx, left, right, toY(PML), COLORS.gridMajor);
    hline(ctx, left, right, toY(tpLimit), "rgba(255, 82, 72, 0.6)", [3 * dpr, 3 * dpr]);

    // Bars.
    const n = Math.max(1, chans.length);
    const slot = (right - left) / n;
    const bw = Math.max(3 * dpr, Math.min(28 * dpr, slot * 0.62));
    const usingTp = s.peak !== "sample";
    chans.forEach((c, k) => {
      const m = audio.meters[c];
      if (!m) return;
      const x = left + slot * k + (slot - bw) / 2;
      const level = usingTp ? m.tp : m.level;
      const hold = usingTp ? m.tpHold : m.hold;
      ctx.fillStyle = "rgba(255,255,255,0.04)";
      ctx.fillRect(x, top, bw, bottom - top);
      if (level > floor) {
        const zones = [
          [floor, ALIGN, BAR],
          [ALIGN, PML, BAR_HOT],
          [PML, tpLimit, COLORS.warn],
          [tpLimit, ceil, OVER],
        ];
        for (const [lo, hi, color] of zones) {
          if (level <= lo) break;
          const y0 = toY(Math.min(level, hi)), y1 = toY(lo);
          ctx.fillStyle = color;
          ctx.fillRect(x, y0, bw, y1 - y0);
        }
      }
      if (hold > floor) {
        ctx.fillStyle = hold > tpLimit ? OVER : hold > PML ? COLORS.warn : "#f0f0ea";
        ctx.fillRect(x, Math.round(toY(hold)) - dpr, bw, 2 * dpr);
      }
      // Hold value and overs on top, channel name below.
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = font(dpr, slot > 34 * dpr ? 10 : 8);
      ctx.fillStyle = m.overs > 0 ? OVER : COLORS.label;
      const topText = m.overs > 0 ? `${m.overs > 99 ? "99+" : m.overs} over` : hold > FLOOR + 1 ? num(hold) : "";
      // Only when it fits above its bar.
      if (ctx.measureText(topText).width < slot - 2 * dpr) ctx.fillText(topText, x + bw / 2, top - 12 * dpr);
      ctx.fillStyle = "#d8d8d2";
      ctx.font = font(dpr, 10);
      ctx.fillText(audio.channelName(c), x + bw / 2, bottom + 11 * dpr);
    });

    ctx.textAlign = "left";
    ctx.font = font(dpr, 10);
    ctx.fillStyle = COLORS.label;
    ctx.fillText(usingTp ? "dBTP" : "dBFS", 6 * dpr, 12 * dpr);

    if (s.loudness) drawLoudness(ctx, d, w - loudW, top, w - 6 * dpr, bottom, dpr, target);
  },
};

/** M, S and I bars on the EBU +9 scale (target -18 LU .. target +9 LU). */
function drawLoudness(ctx, d, x0, top, x1, bottom, dpr, target) {
  const lo = target - 18, hi = target + 9;
  const toY = (v) => dbY(v, lo, hi, top, bottom);
  const labelW = 26 * dpr;
  const bx0 = x0 + labelW;
  ctx.font = font(dpr, 10);
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let lu = 9; lu >= -18; lu -= 3) {
    const y = toY(target + lu);
    hline(ctx, bx0 - 3 * dpr, x1, y, lu === 0 ? "rgba(255,255,255,0.5)" : COLORS.grid);
    ctx.fillStyle = lu === 0 ? "#d8d8d2" : COLORS.label;
    ctx.fillText(lu > 0 ? `+${lu}` : lu < 0 ? `−${-lu}` : "0", bx0 - 6 * dpr, y);
  }
  // ±1 LU tolerance around the target.
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(bx0, toY(target + 1), x1 - bx0, toY(target - 1) - toY(target + 1));
  const items = [["M", d.momentary], ["S", d.shortTerm], ["I", d.integrated]];
  const slot = (x1 - bx0) / items.length;
  const bw = Math.min(22 * dpr, slot * 0.6);
  items.forEach(([name, v], k) => {
    const x = bx0 + slot * k + (slot - bw) / 2;
    ctx.fillStyle = "rgba(255,255,255,0.04)";
    ctx.fillRect(x, top, bw, bottom - top);
    if (v != null && v > lo) {
      const y = toY(Math.min(v, hi));
      ctx.fillStyle = v > target + 1 ? COLORS.warn : name === "I" ? "#f0f0ea" : BAR;
      ctx.fillRect(x, y, bw, bottom - y);
    }
    ctx.textAlign = "center";
    ctx.fillStyle = "#d8d8d2";
    ctx.fillText(name, x + bw / 2, bottom + 11 * dpr);
    ctx.fillStyle = COLORS.label;
    ctx.font = font(dpr, 9);
    ctx.fillText(v == null ? "–" : num(v - target), x + bw / 2, top - 12 * dpr);
    ctx.font = font(dpr, 10);
  });
  ctx.textAlign = "left";
  ctx.fillStyle = COLORS.label;
  ctx.fillText("LU", x0 + 4 * dpr, top - 12 * dpr);
}
