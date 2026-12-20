// Surround sound (room) meter for 5.1 and 7.1: the level of every speaker
// at its position around the listener, plus the phase of the speaker pairs.

import { MASK } from "../frame.js";
import { fitCanvas, font, COLORS, drawMessage } from "./common.js";
import { OVER, num, audioIdle } from "./audioplot.js";
import { drawCorrelation } from "./goniometer.js";

// Speaker angles (degrees, 0 = front, clockwise), SMPTE channel order.
const SPEAKERS = {
  "5.1": [["L", -30, 0], ["R", 30, 1], ["C", 0, 2], ["Ls", -110, 4], ["Rs", 110, 5]],
  "7.1": [["L", -30, 0], ["R", 30, 1], ["C", 0, 2], ["Ls", -90, 4], ["Rs", 90, 5], ["Lrs", -150, 6], ["Rrs", 150, 7]],
};

export default {
  id: "surround",
  graticule: true,
  name: "Surround (room)",
  help: "For 5.1 and 7.1 (channels in SMPTE order: L R C LFE Ls Rs, then Lrs Rrs). Each speaker is drawn at its place around the listener; the shape connects their levels, so you see at a glance where the sound comes from and whether a channel is missing. LFE has its own bar. The bars below show the phase correlation of the front and surround pairs.",
  defaults: { layout: "auto", floor: -60 },
  options: [
    { key: "layout", label: "Layout", type: "select", choices: [["auto", "As set for loudness (else 5.1)"], ["5.1", "5.1"], ["7.1", "7.1"]] },
    { key: "floor", label: "Range", type: "select", choices: [[-60, "60 dB"], [-40, "40 dB"]] },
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
    const layout = s.layout === "auto" ? (d.layout === "7.1" ? "7.1" : "5.1") : s.layout;
    const needed = layout === "7.1" ? 8 : 6;
    if (d.channelCount < needed) return drawMessage(ctx, w, h, dpr, `${layout} needs ${needed} channels; the source has ${d.channelCount}`);

    const floor = Number(s.floor) || -60;
    const meterH = 72 * dpr;
    const lfeW = 46 * dpr;
    const r = Math.min((w - lfeW - 40 * dpr) / 2, (h - meterH - 30 * dpr) / 2);
    const cx = (w - lfeW) / 2, cy = 16 * dpr + r;
    const frac = (db) => Math.max(0, Math.min(1, (db - floor) / -floor));

    // Rings at 0, -10, -20, ... dB.
    ctx.lineWidth = dpr;
    ctx.font = font(dpr, 9);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let db = 0; db >= floor; db -= floor <= -60 ? 20 : 10) {
      ctx.strokeStyle = db === 0 ? COLORS.gridMajor : COLORS.grid;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, r * frac(db)), 0, Math.PI * 2);
      ctx.stroke();
      if (db > floor) {
        ctx.fillStyle = COLORS.label;
        // Below the centre, where no speaker sits.
        ctx.fillText(db === 0 ? "0 dB" : `−${-db}`, cx + 3 * dpr, cy + r * frac(db) - 6 * dpr);
      }
    }

    const speakers = SPEAKERS[layout].slice().sort((a, b) => a[1] - b[1]);
    const point = (angle, f) => {
      const rad = (angle * Math.PI) / 180;
      return [cx + Math.sin(rad) * r * f, cy - Math.cos(rad) * r * f];
    };
    // Speaker directions.
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    for (const [, angle] of speakers) {
      ctx.moveTo(cx, cy);
      ctx.lineTo(...point(angle, 1));
    }
    ctx.stroke();
    // Level shape.
    const levels = speakers.map(([, , ch]) => audio.meters[ch] ? audio.meters[ch].tp : -200);
    ctx.beginPath();
    speakers.forEach(([, angle], i) => {
      const [x, y] = point(angle, frac(levels[i]));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = "rgba(230, 230, 222, 0.16)";
    ctx.fill();
    ctx.strokeStyle = "#e6e6df";
    ctx.lineWidth = 1.5 * dpr;
    ctx.stroke();
    // Speaker labels and levels.
    ctx.font = font(dpr, 10);
    ctx.textAlign = "center";
    speakers.forEach(([name, angle, ch], i) => {
      const [x, y] = point(angle, frac(levels[i]));
      const over = levels[i] > audio.settings.tpLimit;
      ctx.fillStyle = over ? OVER : "#f0f0ea";
      ctx.fillRect(x - 2.5 * dpr, y - 2.5 * dpr, 5 * dpr, 5 * dpr);
      const [lx, ly] = point(angle, 1.12);
      ctx.fillStyle = "#d8d8d2";
      ctx.fillText(name, lx, ly - 5 * dpr);
      ctx.fillStyle = over ? OVER : COLORS.label;
      ctx.fillText(levels[i] > -199 ? num(levels[i]) : "–", lx, ly + 7 * dpr);
      void ch;
    });

    // LFE bar.
    const lfe = audio.meters[3] ? audio.meters[3].tp : -200;
    const bx = w - lfeW + 12 * dpr, bw = 16 * dpr, top = cy - r, bottom = cy + r;
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(bx, top, bw, bottom - top);
    const y = bottom - frac(lfe) * (bottom - top);
    ctx.fillStyle = lfe > audio.settings.tpLimit ? OVER : "#c4c4be";
    ctx.fillRect(bx, y, bw, bottom - y);
    ctx.fillStyle = "#d8d8d2";
    ctx.fillText("LFE", bx + bw / 2, bottom + 10 * dpr);
    ctx.fillStyle = COLORS.label;
    ctx.fillText(lfe > -199 ? num(lfe) : "–", bx + bw / 2, top - 8 * dpr);

    // Pair correlations.
    const pairs = layout === "7.1" ? [["L / R", 0], ["Ls / Rs", 2], ["Lrs / Rrs", 3]] : [["L / R", 0], ["Ls / Rs", 2]];
    const mw = (w - 24 * dpr) / pairs.length;
    pairs.forEach(([label, p], i) => {
      const c = d.correlation[p];
      drawCorrelation(ctx, 12 * dpr + i * mw + 6 * dpr, h - meterH + 26 * dpr, mw - 18 * dpr, dpr, Number.isFinite(c) ? c : null, label);
    });
  },
};
