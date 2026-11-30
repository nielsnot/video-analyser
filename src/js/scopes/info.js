// Info: time-of-day timecode, clock, date, video format or your own text,
// as large type for a monitor wall.

import { MASK } from "../frame.js";
import { fitCanvas, COLORS } from "./common.js";

const pad = (n, l = 2) => String(n).padStart(l, "0");

/** Time-of-day timecode at the signal's frame rate (drop-frame separator for 29.97 / 59.94). */
export function timecode(date, fps) {
  const nominal = Math.round(fps || 25);
  const drop = Math.abs(fps - 29.97) < 0.01 || Math.abs(fps - 59.94) < 0.01;
  const frames = Math.floor((date.getMilliseconds() / 1000) * nominal);
  const sep = drop ? ";" : ":";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sep}${pad(frames)}`;
}

export default {
  id: "info",
  name: "Info and timecode",
  help: "Large text for a monitor wall: time-of-day timecode at the signal's frame rate (the time of this computer, not timecode embedded in the signal), a clock, the date, the video format, or your own text.",
  defaults: { show: "timecode", text: "", second: "format" },
  options: [
    { key: "show", label: "Show", type: "select", choices: [["timecode", "Time-of-day timecode"], ["clock", "Clock"], ["date", "Date"], ["format", "Video format"], ["text", "Own text"]] },
    { key: "text", label: "Own text", type: "textarea", rows: 2, when: (s) => s.show === "text" || s.second === "text" },
    { key: "second", label: "Second line", type: "select", choices: [["none", "None"], ["format", "Video format"], ["date", "Date"], ["clock", "Clock"], ["text", "Own text"]] },
  ],
  animated: () => true,

  needs() {
    return MASK.STATS;
  },

  create() {
    return {};
  },

  draw(canvas, _frame, s, _state, _isNew, app) {
    const { ctx, w, h } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const now = new Date();
    const st = app.status || {};
    const value = (kind) => {
      switch (kind) {
        case "timecode": return timecode(now, st.fps || 25);
        case "clock": return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        case "date": return now.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
        case "format": {
          if (!st.running) return "Not measuring";
          if (st.noSignal) return "No signal";
          const parts = [st.mode, st.width ? `${st.width}×${st.height}` : null, st.fps ? `${st.fps.toFixed(2)} fps` : null, st.sourceBitDepth ? `${st.sourceBitDepth}-bit` : null];
          return parts.filter(Boolean).join(", ");
        }
        case "text": return s.text || "";
        default: return "";
      }
    };
    const main = value(s.show);
    const second = s.second && s.second !== "none" && s.second !== s.show ? value(s.second) : "";
    // Fit the main line to the panel.
    const family = getComputedStyle(document.body).fontFamily;
    let size = h * (second ? 0.42 : 0.55);
    ctx.font = `600 ${size}px ${family}`;
    const tw = ctx.measureText(main).width;
    if (tw > w * 0.92) size *= (w * 0.92) / tw;
    ctx.font = `600 ${size}px ${family}`;
    ctx.fillStyle = st.noSignal && s.show === "format" ? COLORS.warn : "#f0f0f0";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cy = second ? h * 0.42 : h / 2;
    ctx.fillText(main, w / 2, cy);
    if (second) {
      let s2 = Math.min(size * 0.38, h * 0.16);
      ctx.font = `${s2}px ${family}`;
      const t2 = ctx.measureText(second).width;
      if (t2 > w * 0.92) s2 *= (w * 0.92) / t2;
      ctx.font = `${s2}px ${family}`;
      ctx.fillStyle = COLORS.label;
      ctx.fillText(second, w / 2, cy + size * 0.55 + s2 * 0.6);
    }
  },
};
