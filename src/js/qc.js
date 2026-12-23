// Quality control: checks that run all the time the source runs, whether or
// not a QC panel is shown, with a log of every problem (start, end, worst
// value), a timeline and an HTML report.
//
// The checks use what the status poll already brings (4 times a second) and
// the audio measurements, so QC costs next to nothing.

const LEVEL = { off: 0, ok: 1, warn: 2, fail: 3 };
export const LEVEL_NAMES = ["Off", "OK", "Warning", "Error"];
const MAX_EVENTS = 1000;
const MAX_SECONDS = 6 * 3600; // timeline: six hours, one entry per second

export const QC_DEFAULTS = {
  lumaLo: -1, // EBU R 103: luma -1 % .. 103 %
  lumaHi: 103,
  errorShare: 0.1, // % of the picture outside the luma limits that is an error
  warnShare: 0.01, // ... and a warning
  blankingMin: 4, // black border of this many pixels or more
  freezeSeconds: 2, // the same frame for this long
  cllLimit: 1000, // HDR: brightest pixel (MaxCLL), cd/m²
  fallLimit: 0, // HDR: frame average (MaxFALL), cd/m²; 0 = no limit
  gamutShare: 1, // EBU R 103 tolerates 1 % of the picture outside -5 .. 105 % RGB
  blackBelow: 5, // the whole picture darker than this: black
  silenceDb: -60,
  silenceSeconds: 5,
  loudnessTolerance: 1, // LU around the target
};

export const QC_CHECKS = [
  { id: "signal", name: "Signal" },
  { id: "luma", name: "Luma range" },
  { id: "gamut", name: "RGB gamut" },
  { id: "black", name: "Black picture" },
  { id: "blanking", name: "Black borders" },
  { id: "frozen", name: "Frozen picture" },
  { id: "cll", name: "HDR MaxCLL" },
  { id: "fall", name: "HDR MaxFALL" },
  { id: "loudness", name: "Loudness" },
  { id: "truepeak", name: "True peak" },
  { id: "silence", name: "Audio silence" },
];

const pct = (v) => (v == null ? "–" : `${v.toFixed(Math.abs(v) < 10 ? 1 : 0)} %`);
const share = (v) => (v == null ? "–" : v < 0.01 && v > 0 ? "< 0.01 %" : `${v.toFixed(2)} %`);
const lu = (v) => (v == null ? "–" : `${v.toFixed(1)}`);

export class QC {
  constructor() {
    this.settings = { ...QC_DEFAULTS };
    this.clear();
  }

  clear() {
    this.started = null; // when the first check ran
    this.current = Object.fromEntries(QC_CHECKS.map((c) => [c.id, { level: "off", text: "" }]));
    this.open = {}; // check id -> event still going on
    this.events = [];
    this.seconds = []; // { t (s since epoch), level }
    this.counts = Object.fromEntries(QC_CHECKS.map((c) => [c.id, 0]));
    this.silentSince = null;
    this.source = "";
    this.fps = 25;
    this.maxCll = 0; // highest since the log started (CTA-861.3)
    this.maxFall = 0;
  }

  /** Camera cut marker 1–8 in the log (keys 1–8), like a bookmark. */
  cut(n, now = Date.now()) {
    const ev = { check: "cut", name: `Camera ${n}`, level: "cut", camera: n, text: "Cut", start: now, end: now };
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  /** The worst current level. */
  get overall() {
    let worst = "off";
    for (const c of Object.values(this.current)) if (LEVEL[c.level] > LEVEL[worst]) worst = c.level;
    return worst;
  }

  /** Run every check on one status poll. `audio` is AudioState.data (or null). */
  update(status, audio, audioSettings, now = Date.now()) {
    const s = status || {};
    if (this.paused) return;
    if (!s.running) {
      // Not measuring: close what was open, nothing to check.
      for (const id of Object.keys(this.open)) this.close(id, now);
      for (const c of QC_CHECKS) this.current[c.id] = { level: "off", text: "Not measuring" };
      this.silentSince = null;
      return;
    }
    if (!this.started) this.started = now;
    this.source = [s.source, s.mode].filter(Boolean).join(", ");
    if (s.fps) this.fps = s.fps;
    const set = this.settings;
    const r = {};

    if (s.error) r.signal = ["fail", String(s.error)];
    else if (s.noSignal) r.signal = ["fail", "No signal"];
    else r.signal = ["ok", s.mode || (s.width ? `${s.width}×${s.height}` : "Running")];

    const video = !s.noSignal && s.maxPct != null;
    if (!video) {
      r.luma = r.gamut = r.black = r.blanking = r.frozen = r.cll = r.fall = ["off", ""];
    } else {
      const range = `${pct(s.minPct)} to ${pct(s.maxPct)}`;
      // The share of the picture outside the limits decides, not one stray pixel.
      const out = s.overLimitPct == null ? null : (s.overLimitPct || 0) + (s.underLimitPct || 0);
      if (out == null) {
        if (s.maxPct > set.lumaHi || s.minPct < set.lumaLo) r.luma = ["fail", range];
        else r.luma = ["ok", range];
      } else if (out > set.errorShare) r.luma = ["fail", `${range}, ${share(out)} outside ${set.lumaLo}–${set.lumaHi} %`];
      else if (out > set.warnShare) r.luma = ["warn", `${range}, ${share(out)} outside ${set.lumaLo}–${set.lumaHi} %`];
      else r.luma = ["ok", range];

      const g = s.rgbOutsideR103Pct;
      if (g == null) r.gamut = ["off", "Needs RGB (an RGB waveform or the gamut warning)"];
      else if (g > set.gamutShare) r.gamut = ["fail", `${share(g)} outside -5–105 %`];
      else if (g > 0) r.gamut = ["warn", `${share(g)} outside -5–105 %`];
      else r.gamut = ["ok", "Within -5–105 %"];

      r.black = s.maxPct < set.blackBelow ? ["warn", `Brightest point ${pct(s.maxPct)}`] : ["ok", ""];

      const b = s.blanking || [0, 0, 0, 0];
      const big = b.some((v) => v >= set.blankingMin);
      if (big) {
        const parts = ["top", "bottom", "left", "right"].map((n, i) => (b[i] >= set.blankingMin ? `${n} ${b[i]}` : null)).filter(Boolean);
        const kind = b[0] >= set.blankingMin && b[1] >= set.blankingMin ? " (letterbox)" : b[2] >= set.blankingMin && b[3] >= set.blankingMin ? " (pillarbox)" : "";
        r.blanking = ["warn", `${parts.join(", ")} px${kind}`];
      } else r.blanking = ["ok", ""];

      // HDR light levels (only with an HDR source; Settings > HDR source).
      if (s.frameCll == null) {
        r.cll = r.fall = ["off", "HDR source is SDR"];
      } else {
        this.maxCll = Math.max(this.maxCll, s.frameCll);
        this.maxFall = Math.max(this.maxFall, s.frameFall);
        const n = (v) => `${Math.round(v)} nits`;
        r.cll = [s.frameCll > set.cllLimit ? "fail" : "ok", `${n(s.frameCll)} now, ${n(this.maxCll)} highest (limit ${set.cllLimit})`];
        r.fall = [set.fallLimit && s.frameFall > set.fallLimit ? "fail" : "ok", `${n(s.frameFall)} now, ${n(this.maxFall)} highest${set.fallLimit ? ` (limit ${set.fallLimit})` : ""}`];
      }

      // The built-in test signal is a still, so it never counts as frozen.
      const test = /^test signal/i.test(s.source || "");
      // Measured by the backend in seconds since the picture last changed.
      const frozenS = s.frozenSeconds || 0;
      if (test) r.frozen = ["off", "Not for the test signal"];
      else r.frozen = frozenS >= set.freezeSeconds ? ["warn", `Same frame for ${frozenS.toFixed(1)} s`] : ["ok", ""];
    }

    const a = audio;
    if (!s.audioChannels || !a) {
      r.loudness = r.truepeak = r.silence = ["off", s.audioChannels ? "" : "No audio"];
      this.silentSince = null;
    } else {
      const target = audioSettings ? audioSettings.target : -23;
      const tpLimit = audioSettings ? audioSettings.tpLimit : -1;
      if (a.integrated == null) r.loudness = ["off", "Measuring…"];
      else {
        const d = a.integrated - target;
        r.loudness = [Math.abs(d) > set.loudnessTolerance ? "warn" : "ok", `${lu(a.integrated)} LUFS (target ${target})`];
      }
      if (a.maxTruePeak == null) r.truepeak = ["off", ""];
      else r.truepeak = [a.maxTruePeak > tpLimit ? "fail" : "ok", `${lu(a.maxTruePeak)} dBTP (limit ${tpLimit})`];
      const loudest = Math.max(...a.channels.map((c) => (Number.isFinite(c.peak) ? c.peak : -200)));
      if (loudest < set.silenceDb) {
        if (this.silentSince == null) this.silentSince = now;
        const secs = (now - this.silentSince) / 1000;
        r.silence = secs >= set.silenceSeconds ? ["warn", `Silent for ${Math.round(secs)} s`] : ["ok", ""];
      } else {
        this.silentSince = null;
        r.silence = ["ok", ""];
      }
    }

    let worst = "ok";
    for (const c of QC_CHECKS) {
      const [level, text] = r[c.id] || ["off", ""];
      this.current[c.id] = { level, text };
      if (LEVEL[level] > LEVEL[worst]) worst = level;
      const ev = this.open[c.id];
      if (level === "warn" || level === "fail") {
        if (!ev) this.openEvent(c, level, text, now);
        else if (LEVEL[level] > LEVEL[ev.level]) {
          ev.level = level;
          ev.text = text;
        }
      } else if (ev) this.close(c.id, now);
    }
    this.mark(now, worst);
  }

  openEvent(check, level, text, now) {
    const ev = { check: check.id, name: check.name, level, text, start: now, end: null };
    this.open[check.id] = ev;
    this.events.push(ev);
    this.counts[check.id]++;
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  close(id, now) {
    const ev = this.open[id];
    if (ev) ev.end = Math.max(now, ev.start);
    delete this.open[id];
  }

  /** One timeline entry per second: the worst level seen in it. */
  mark(now, level) {
    const t = Math.floor(now / 1000);
    const last = this.seconds[this.seconds.length - 1];
    if (last && last.t === t) {
      if (LEVEL[level] > LEVEL[last.level]) last.level = level;
      return;
    }
    this.seconds.push({ t, level });
    if (this.seconds.length > MAX_SECONDS) this.seconds.splice(0, this.seconds.length - MAX_SECONDS);
  }

  /** Total seconds each check was in trouble. */
  durations(now = Date.now()) {
    const out = Object.fromEntries(QC_CHECKS.map((c) => [c.id, 0]));
    for (const e of this.events) if (e.check in out) out[e.check] += ((e.end || now) - e.start) / 1000;
    return out;
  }

  /** The log as CSV (one line per event), for a spreadsheet. */
  csv(now = Date.now()) {
    const q = (t) => `"${String(t).replace(/"/g, '""')}"`;
    const iso = (ms) => new Date(ms).toISOString();
    const rows = [["Start", "End", "Duration (s)", "Check", "Level", "Detail"].join(",")];
    for (const e of this.events) {
      const level = e.level === "cut" ? "Marker" : LEVEL_NAMES[LEVEL[e.level]];
      rows.push([iso(e.start), e.end ? iso(e.end) : "", (((e.end || now) - e.start) / 1000).toFixed(2), q(e.name), level, q(e.text)].join(","));
    }
    return `${rows.join("\r\n")}\r\n`;
  }

  /**
   * The log as an EDL of markers for DaVinci Resolve (Timeline > Import >
   * Timeline Markers from EDL), at time-of-day timecode: set the timeline's
   * start timecode to match the recording.
   */
  edl() {
    const fps = Math.round(this.fps || 25);
    const tc = (ms) => {
      const d = new Date(ms);
      const f = Math.floor((d.getMilliseconds() / 1000) * fps);
      return [d.getHours(), d.getMinutes(), d.getSeconds(), f].map((v) => String(v).padStart(2, "0")).join(":");
    };
    const colour = { fail: "ResolveColorRed", warn: "ResolveColorYellow", cut: "ResolveColorBlue" };
    const lines = ["TITLE: Video Analyser QC", "FCM: NON-DROP FRAME", ""];
    this.events.forEach((e, i) => {
      const n = String(i + 1).padStart(3, "0");
      const t = tc(e.start);
      const frames = Math.max(1, Math.round((((e.end || e.start) - e.start) / 1000) * fps));
      lines.push(`${n}  001      V     C        ${t} ${t} ${t} ${t}  `);
      const text = `${e.name}: ${e.text}`.replace(/[|\r\n]/g, " ");
      lines.push(` |C:${colour[e.level] || "ResolveColorYellow"} |M:${text} |D:${frames}`);
      lines.push("");
    });
    return lines.join("\r\n");
  }

  /** A self-contained HTML page with the summary, timeline and log. */
  report(now = Date.now()) {
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const time = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour12: false });
    const dur = (s) => (s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
    const colour = { off: "#3a3a3a", ok: "#2e9d57", warn: "#d99a1e", fail: "#d23c3c", cut: "#3c7dd2" };
    const durations = this.durations(now);
    const total = this.started ? (now - this.started) / 1000 : 0;
    const rows = QC_CHECKS.map((c) => {
      const cur = this.current[c.id];
      return `<tr><td><span class="dot" style="background:${colour[cur.level]}"></span>${esc(c.name)}</td><td>${this.counts[c.id]}</td><td>${durations[c.id] ? dur(durations[c.id]) : "–"}</td><td>${esc(cur.text || LEVEL_NAMES[LEVEL[cur.level]])}</td></tr>`;
    }).join("");
    // Timeline as SVG, at most 1200 columns.
    let svg = "";
    if (this.seconds.length) {
      const t0 = this.seconds[0].t, t1 = this.seconds[this.seconds.length - 1].t + 1;
      const cols = Math.min(1200, t1 - t0);
      const per = (t1 - t0) / cols;
      const col = new Array(cols).fill("off");
      for (const e of this.seconds) {
        const i = Math.min(cols - 1, Math.floor((e.t - t0) / per));
        if (LEVEL[e.level] > LEVEL[col[i]]) col[i] = e.level;
      }
      svg = `<svg viewBox="0 0 ${cols} 10" preserveAspectRatio="none" class="timeline">${col.map((l, i) => `<rect x="${i}" width="1.02" height="10" fill="${colour[l]}"/>`).join("")}</svg><div class="axis"><span>${time(t0 * 1000)}</span><span>${time(t1 * 1000)}</span></div>`;
    }
    const log = this.events.length
      ? this.events.map((e) => `<tr><td>${time(e.start)}</td><td>${e.end ? dur((e.end - e.start) / 1000) : "still going on"}</td><td><span class="dot" style="background:${colour[e.level]}"></span>${esc(e.name)}</td><td>${esc(e.text)}</td></tr>`).join("")
      : `<tr><td colspan="4">No problems found.</td></tr>`;
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>QC report ${esc(new Date(now).toLocaleString())}</title>
<style>
body{font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;margin:32px auto;max-width:960px;padding:0 20px;color:#1d1d1d}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}
.meta{color:#666}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid #e4e4e4;vertical-align:top}
th{font-weight:600;color:#555}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:8px}
.timeline{width:100%;height:28px;display:block;border-radius:3px}.axis{display:flex;justify-content:space-between;color:#666;font-size:12px;margin-top:4px}
@media print{body{margin:0}}
</style></head><body>
<h1>QC report</h1>
<p class="meta">${esc(this.source || "Video Analyser")} · ${this.started ? `${esc(new Date(this.started).toLocaleString())} to ${esc(time(now))} (${dur(total)})` : "Not measured"} · Video Analyser</p>
${this.maxCll ? `<p class="meta">HDR light levels (CTA-861.3): MaxCLL ${Math.round(this.maxCll)} cd/m², MaxFALL ${Math.round(this.maxFall)} cd/m².</p>` : ""}
<h2>Checks</h2>
<table><tr><th>Check</th><th>Problems</th><th>Total time</th><th>Last state</th></tr>${rows}</table>
<h2>Timeline</h2>${svg || "<p>No data.</p>"}
<h2>Log</h2>
<table><tr><th>Start</th><th>Duration</th><th>Check</th><th>Detail (worst)</th></tr>${log}</table>
<p class="meta">Rules: luma ${this.settings.lumaLo} to ${this.settings.lumaHi} % (error above ${this.settings.errorShare} % of the picture, warning above ${this.settings.warnShare} %) and RGB -5 to 105 % with ${this.settings.gamutShare} % tolerance (EBU R 103); loudness within ±${this.settings.loudnessTolerance} LU of the target (EBU R 128); silence below ${this.settings.silenceDb} dBFS for ${this.settings.silenceSeconds} s.${this.filtered ? " Measured through the EBU R 103 low-pass filter." : ""}</p>
</body></html>`;
  }
}
