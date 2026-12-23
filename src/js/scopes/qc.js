// QC: the continuous checks (see qc.js) as traffic lights, a timeline of the
// session and the latest problems. Report saves the whole log as HTML.

import { MASK } from "../frame.js";
import { fitCanvas, font } from "./common.js";
import { QC_CHECKS, QC_DEFAULTS } from "../qc.js";

export const LIGHT = { off: "#4a4a4a", ok: "#35b267", warn: "#e3a32a", fail: "#e24848", cut: "#4f8ff0" };
const SPANS = { 300: "5 min", 900: "15 min", 3600: "1 hour", 0: "All" };

/** Save the QC log: "html" (report), "csv" or "edl" (markers for Resolve). */
async function saveLog(app, kind) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const what = { html: "QC report", csv: "QC log", edl: "QC markers" }[kind];
  const name = `${what} ${stamp}.${kind}`;
  try {
    app.qc.filtered = !!(app.lowpass && app.lowpass());
    const contents = kind === "html" ? app.qc.report() : kind === "csv" ? app.qc.csv() : app.qc.edl();
    const path = await app.invoke("save_text_file", { name, contents });
    app.notify(`${what} saved: ${path}`);
  } catch (e) {
    app.notify(`Could not save the ${what.toLowerCase()}: ${e}`, { error: true });
  }
}

export default {
  id: "qc",
  name: "QC",
  help: "Checks that run all the time the source runs, also without this panel: signal, luma range and RGB gamut (EBU R 103, as a share of the picture), a black picture, black borders, a frozen picture, loudness and true peak (EBU R 128, targets from Settings) and audio silence. Every problem is logged with its start, duration and worst value; the bar shows the session (green fine, amber warning, red error). Keys 1–8 add a camera cut marker. Report saves an HTML page, CSV a spreadsheet log and EDL markers for DaVinci Resolve, all in Downloads. Pause stops logging for a moment.",
  defaults: { ...QC_DEFAULTS, span: 900 },
  options: [
    { key: "span", label: "Timeline", type: "select", choices: Object.entries(SPANS).map(([v, l]) => [Number(v), l]) },
    { key: "lumaLo", label: "Luma lowest allowed (%)", type: "range", min: -7, max: 5, step: 0.5 },
    { key: "lumaHi", label: "Luma highest allowed (%)", type: "range", min: 95, max: 109, step: 0.5 },
    { key: "errorShare", label: "Error when outside the luma limits (% of the picture)", type: "range", min: 0, max: 2, step: 0.01 },
    { key: "warnShare", label: "Warning when outside the luma limits (% of the picture)", type: "range", min: 0, max: 1, step: 0.01 },
    { key: "blankingMin", label: "Black borders from (pixels)", type: "range", min: 1, max: 40, step: 1 },
    { key: "freezeSeconds", label: "Frozen picture after (s)", type: "range", min: 0.5, max: 10, step: 0.5 },
    { key: "cllLimit", label: "HDR: brightest pixel at most (MaxCLL, nits)", type: "range", min: 100, max: 10000, step: 50 },
    { key: "fallLimit", label: "HDR: frame average at most (MaxFALL, nits; 0 = no limit)", type: "range", min: 0, max: 4000, step: 10 },
    { key: "gamutShare", label: "RGB outside -5–105 % allowed for (% of the picture)", type: "range", min: 0, max: 5, step: 0.1 },
    { key: "blackBelow", label: "Black picture: everything below (%)", type: "range", min: 1, max: 20, step: 1 },
    { key: "loudnessTolerance", label: "Loudness tolerance (± LU)", type: "range", min: 0.5, max: 3, step: 0.5 },
    { key: "silenceDb", label: "Silence below (dBFS)", type: "range", min: -90, max: -30, step: 5 },
    { key: "silenceSeconds", label: "Silence after (s)", type: "range", min: 1, max: 30, step: 1 },
  ],
  quick: [
    {
      type: "action",
      label: "Log",
      text: "Pause",
      title: "Pause or resume logging (the checks keep showing the current state)",
      run: (_p, app) => {
        app.qc.paused = !app.qc.paused;
        app.notify(app.qc.paused ? "QC logging paused." : "QC logging resumed.");
        return true;
      },
    },
    { type: "action", label: "Save", text: "Report", title: "Save the QC log as an HTML report in Downloads", run: (_p, app) => (saveLog(app, "html"), false) },
    { type: "action", label: "", text: "CSV", title: "Save the QC log as CSV (for a spreadsheet) in Downloads", run: (_p, app) => (saveLog(app, "csv"), false) },
    { type: "action", label: "", text: "EDL", title: "Save the problems and camera cuts as EDL markers for DaVinci Resolve (Timeline > Import > Timeline Markers from EDL), at time-of-day timecode", run: (_p, app) => (saveLog(app, "edl"), false) },
    { type: "action", label: "", text: "Clear", title: "Start a new QC log", run: (_p, app) => (app.qc.clear(), true) },
  ],
  animated: () => true,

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
    const qc = app.qc;
    if (!qc) return;
    // This panel's thresholds are the ones QC uses.
    for (const k of Object.keys(QC_DEFAULTS)) if (s[k] != null) qc.settings[k] = Number(s[k]);
    // The backend counts the pixels outside the luma limits.
    const limits = `${qc.settings.lumaLo}|${qc.settings.lumaHi}`;
    if (limits !== qc.sentLimits) {
      qc.sentLimits = limits;
      app.invoke("set_qc_limits", { low: qc.settings.lumaLo, high: qc.settings.lumaHi }).catch(() => {});
    }

    const pad = 12 * dpr;
    const now = Date.now();
    let y = pad;

    // Overall state and how long QC has been running.
    const overall = qc.overall;
    const problems = Object.values(qc.current).filter((c) => c.level === "warn" || c.level === "fail").length;
    let head = overall === "off" ? "Not measuring" : problems ? `${problems} ${problems === 1 ? "problem" : "problems"} now` : "All checks pass";
    if (qc.paused) head = "Logging paused";
    ctx.fillStyle = LIGHT[overall];
    ctx.beginPath();
    ctx.arc(pad + 9 * dpr, y + 10 * dpr, 9 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = font(dpr, 15);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(240,240,234,0.95)";
    ctx.fillText(head, pad + 26 * dpr, y + 10 * dpr);
    if (qc.started) {
      const secs = Math.round((now - qc.started) / 1000);
      const t = `${Math.floor(secs / 3600)}:${String(Math.floor(secs / 60) % 60).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")} running, ${qc.events.length} logged`;
      ctx.font = font(dpr, 11);
      ctx.textAlign = "right";
      ctx.fillStyle = "rgba(220,220,214,0.6)";
      ctx.fillText(t, w - pad, y + 10 * dpr);
    }
    y += 32 * dpr;

    // One row per check.
    const rowH = 21 * dpr;
    const nameW = Math.min(130 * dpr, w * 0.32);
    for (const c of QC_CHECKS) {
      if (y + rowH > h - 60 * dpr) break;
      const cur = qc.current[c.id];
      ctx.fillStyle = LIGHT[cur.level];
      ctx.beginPath();
      ctx.arc(pad + 5 * dpr, y + rowH / 2, 5 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = font(dpr, 12);
      ctx.textAlign = "left";
      ctx.fillStyle = cur.level === "off" ? "rgba(220,220,214,0.45)" : "rgba(235,235,230,0.92)";
      ctx.fillText(c.name, pad + 18 * dpr, y + rowH / 2);
      ctx.fillStyle = "rgba(220,220,214,0.62)";
      ctx.font = font(dpr, 11);
      const n = qc.counts[c.id];
      const detail = `${cur.text || ""}${n ? `   (${n}×)` : ""}`;
      ctx.fillText(fit(ctx, detail, w - pad * 2 - nameW - 18 * dpr), pad + 18 * dpr + nameW, y + rowH / 2);
      y += rowH;
    }
    y += 8 * dpr;

    // Timeline of the session (or its last part).
    const barH = 14 * dpr;
    if (y + barH < h - pad) {
      const span = Number(s.span) || 0;
      const secs = qc.seconds;
      const end = Math.floor(now / 1000) + 1;
      const start = span ? end - span : secs.length ? secs[0].t : end - 60;
      const bw = w - pad * 2;
      ctx.fillStyle = "#1b1b1b";
      ctx.fillRect(pad, y, bw, barH);
      const per = (end - start) / bw;
      for (const e of secs) {
        if (e.t < start) continue;
        const x = pad + (e.t - start) / per;
        ctx.fillStyle = LIGHT[e.level];
        ctx.fillRect(Math.floor(x), y, Math.max(1, Math.ceil(1 / per)), barH);
      }
      // Camera cut markers: a tick with the camera number.
      ctx.font = font(dpr, 9);
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      for (const e of qc.events) {
        if (e.level !== "cut" || e.start / 1000 < start) continue;
        const x = Math.round(pad + (e.start / 1000 - start) / per) + 0.5;
        ctx.strokeStyle = LIGHT.cut;
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, y - 3 * dpr);
        ctx.lineTo(x, y + barH);
        ctx.stroke();
        ctx.fillStyle = LIGHT.cut;
        ctx.fillText(String(e.camera), x, y - 3 * dpr);
      }
      ctx.font = font(dpr, 10);
      ctx.fillStyle = "rgba(220,220,214,0.5)";
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText(clock(start * 1000), pad, y + barH + 3 * dpr);
      ctx.textAlign = "right";
      ctx.fillText("now", pad + bw, y + barH + 3 * dpr);
      y += barH + 22 * dpr;
    }

    // The latest problems, newest first.
    ctx.textBaseline = "middle";
    const lineH = 17 * dpr;
    const recent = qc.events.slice().reverse();
    for (const e of recent) {
      if (y + lineH > h - 4 * dpr) break;
      ctx.fillStyle = LIGHT[e.level];
      ctx.fillRect(pad, y + lineH / 2 - 3 * dpr, 6 * dpr, 6 * dpr);
      ctx.font = font(dpr, 11);
      ctx.textAlign = "left";
      ctx.fillStyle = "rgba(225,225,220,0.85)";
      const d = ((e.end || now) - e.start) / 1000;
      const text = e.level === "cut" ? `${clock(e.start)}   ${e.name}   cut marker` : `${clock(e.start)}   ${e.name}   ${e.end ? `${d.toFixed(d < 10 ? 1 : 0)} s` : "now"}   ${e.text}`;
      ctx.fillText(fit(ctx, text, w - pad * 2 - 14 * dpr), pad + 14 * dpr, y + lineH / 2);
      y += lineH;
    }
  },
};

function clock(ms) {
  return new Date(ms).toLocaleTimeString(undefined, { hour12: false });
}

/** Shorten text with an ellipsis to fit `max` pixels. */
export function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}
