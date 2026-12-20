// Video Analyser front-end entry point.

import { parseFrame } from "./frame.js";
import { Layout } from "./layout.js";
import { SCOPES } from "./scopes/index.js";
import { Selection, bindSelectionControls } from "./selection.js";
import { Tools } from "./tools.js";
import { Exporter } from "./exporter.js";
import { SettingsUI, renderSignalPath } from "./settings.js";
import { AudioState, fmtLu } from "./audio.js";

const { invoke } = window.__TAURI__.core;

const el = (id) => document.getElementById(id);
const sourceSel = el("source");
const connSel = el("connection");
const patternSel = el("pattern");
const matrixSel = el("matrix");
const toggleBtn = el("toggle");
const editBtn = el("edit");
const addSel = el("add");
const message = el("message");

const app = {
  running: false,
  status: null,
  frame: null,
  lastSeq: 0,
  dirty: true,
  invoke,
  notify: (text, opts) => showMessage(text, opts),
};

app.audio = new AudioState(app);
// Outlines that one scope draws on the Picture panels (the followed face),
// keyed by the panel state of the scope that owns them.
app.overlays = new Map();

app.selection = new Selection(invoke, () => {
  app.dirty = true;
  if (app.selection.sync) app.selection.sync();
  document.body.classList.toggle("drawing", app.selection.tool !== "none");
});

const layout = new Layout(el("workspace"), {
  onChange: () => (app.dirty = true),
  redraw: () => (app.dirty = true),
  app,
});
app.layout = layout;
bindSelectionControls(app.selection, el);
app.exporter = new Exporter(app);
const tools = new Tools(app, el);

// Keyboard shortcuts: each action is the same as clicking its control.
const click = (id) => () => el(id).click();
new SettingsUI(app, el, {
  toggleCapture: click("toggle"),
  snapshot: click("snapshot"),
  record: click("record"),
  editLayout: click("edit"),
  rectTool: click("tool-rect"),
  ellipseTool: click("tool-ellipse"),
  clearRegions: click("clear-regions"),
  toggleQualifier: () => app.selection.setQualifier({ enabled: !app.selection.qualifier.enabled }),
  library: click("library-toggle"),
  stopReference: click("reference-chip"),
  saveLayout: () => app.exporter.saveLayout(layout),
  lutBypass: click("lut-bypass"),
  toggleReadout: click("readout-toggle"),
  help: click("help-toggle"),
});
el("help-toggle").addEventListener("click", () => renderSignalPath(el("signal-path"), app));

// ---------- toolbar ----------

let messageTimer = null;

/** Show a notification. Errors stay until the next message; others fade after 8 s. */
function showMessage(text, { error = false } = {}) {
  clearTimeout(messageTimer);
  message.textContent = text || "";
  message.classList.toggle("error", error);
  if (text && !error) messageTimer = setTimeout(() => (message.textContent = ""), 8000);
}

const showError = (e) => showMessage(String(e), { error: true });

async function loadSources() {
  const keep = sourceSel.value;
  try {
    const sources = await invoke("list_sources");
    sourceSel.innerHTML = "";
    for (const s of sources) sourceSel.append(new Option(s.name, s.id));
    const device = sources.find((s) => s.kind === "decklink");
    sourceSel.value = sources.some((s) => s.id === keep) ? keep : device ? device.id : "test";
  } catch (e) {
    showError(e);
  }
  updateSourceControls();
}

async function loadPatterns() {
  try {
    const patterns = await invoke("list_test_patterns");
    patternSel.innerHTML = "";
    for (const p of patterns) patternSel.append(new Option(p.name, p.id));
  } catch (e) {
    showError(e);
  }
}

function updateSourceControls() {
  const test = sourceSel.value === "test";
  connSel.closest("label").hidden = test;
  patternSel.closest("label").hidden = !test;
}

async function toggle() {
  showMessage("");
  toggleBtn.disabled = true;
  try {
    if (app.running) {
      await invoke("stop");
      app.running = false;
    } else {
      await invoke("start", { source: sourceSel.value, connection: connSel.value });
      app.running = true;
      app.lastSeq = 0;
    }
  } catch (e) {
    showError(e);
    app.running = false;
  }
  if (!app.running) app.frame = null;
  toggleBtn.disabled = false;
  el("toggle-label").textContent = app.running ? "Stop" : "Start";
  toggleBtn.title = app.running ? "Live: click to stop and release the device" : "Start measuring the selected source";
  toggleBtn.classList.toggle("running", app.running);
  sourceSel.disabled = app.running;
  app.dirty = true;
}

sourceSel.addEventListener("change", updateSourceControls);
patternSel.addEventListener("change", () => invoke("set_test_pattern", { pattern: patternSel.value }).catch((e) => showError(e)));
matrixSel.addEventListener("change", () => invoke("set_matrix", { matrix: matrixSel.value }).catch((e) => showError(e)));
toggleBtn.addEventListener("click", toggle);
el("refresh").addEventListener("click", loadSources);
editBtn.addEventListener("click", () => {
  layout.setEditing(!layout.editing);
  editBtn.textContent = layout.editing ? "Done" : "Edit layout";
  // Regions can't be drawn while panels are being moved: grey out those tools.
  if (layout.editing) app.selection.setTool("none");
  if (app.selection.sync) app.selection.sync();
});
for (const s of SCOPES) addSel.append(new Option(s.name, s.id));
addSel.addEventListener("change", () => {
  if (addSel.value) layout.add(addSel.value);
  addSel.value = "";
});
el("reset").addEventListener("click", () => layout.reset());

// ---------- frame loop ----------

let fetching = false;

async function fetchFrame() {
  if (!app.running || fetching) return;
  fetching = true;
  try {
    const result = await invoke("get_frame", { want: layout.neededMask() | tools.extraMask(), after: app.lastSeq });
    const frame = parseFrame(result);
    if (frame && !frame.empty) {
      app.frame = frame;
      app.lastSeq = frame.seq;
      tools.onFrame(frame);
      layout.drawAll(frame, true, app);
      app.dirty = false;
    }
  } catch (e) {
    // Transient; the status poll reports real errors.
  } finally {
    fetching = false;
  }
}

let lastAnimated = 0;

function loop(t) {
  fetchFrame();
  app.audio.tick(t);
  if (app.dirty) {
    app.dirty = false;
    layout.drawAll(app.running ? app.frame : null, false, app);
  } else if (t - lastAnimated > 33) {
    // Clocks and rotating 3D views keep moving between frames.
    lastAnimated = t;
    layout.drawAnimated(app.running ? app.frame : null, app);
  }
  requestAnimationFrame(loop);
}

// ---------- status panel ----------

const fmtPct = (p) => (p == null ? "–" : `${p < 0 ? "\u2212" : ""}${Math.abs(p).toFixed(1)}%`);
const fmtShare = (p) => (p == null ? "–" : p === 0 ? "0" : p < 0.01 ? "< 0.01%" : `${p.toFixed(2)}%`);

function setWarn(id, on) {
  el(id).classList.toggle("warn", !!on);
}

// Range bars run from -7 % to 109 % (116 % in total).
const barPos = (p) => `${((Math.max(-7, Math.min(109, p)) + 7) / 116) * 100}%`;

/** Update a range row: text plus the measured span on the -7..109 % bar. */
function setRange(id, minPct, maxPct, lo = 0, hi = 100) {
  const row = el(id);
  const value = row.querySelector(".range-value");
  const span = row.querySelector(".span");
  const overLo = row.querySelector(".over.lo");
  const overHi = row.querySelector(".over.hi");
  if (minPct == null || maxPct == null) {
    value.textContent = "–";
    value.classList.remove("warn");
    for (const e of [span, overLo, overHi]) e.style.width = "0";
    return;
  }
  value.textContent = `${fmtPct(minPct)} to ${fmtPct(maxPct)}`;
  value.classList.toggle("warn", minPct < lo || maxPct > hi);
  span.style.left = barPos(minPct);
  span.style.width = `calc(${barPos(maxPct)} - ${barPos(minPct)} + 2px)`;
  overLo.style.left = barPos(minPct);
  overLo.style.width = minPct < lo ? `calc(${barPos(Math.min(maxPct, lo))} - ${barPos(minPct)})` : "0";
  overHi.style.left = barPos(Math.max(minPct, hi));
  overHi.style.width = maxPct > hi ? `calc(${barPos(maxPct)} - ${barPos(Math.max(minPct, hi))} + 2px)` : "0";
}

async function pollStatus() {
  try {
    const s = await invoke("get_status");
    app.status = s;
    tools.onStatus(s);
    el("st-source").textContent = s.source || "–";
    el("st-mode").textContent = s.noSignal ? "No signal" : s.mode || "–";
    el("st-fps").textContent = s.fps && !s.noSignal ? `${s.fps.toFixed(2)} fps` : "–";
    setWarn("st-mode", s.noSignal);
    el("st-res").textContent = s.width ? `${s.width}×${s.height}` : "–";
    el("st-depth").textContent = s.sourceBitDepth ? `${s.sourceBitDepth}-bit ${s.sourceIsRgb ? "RGB" : "YUV"}` : "–";
    el("st-matrix").textContent = s.matrix || "–";
    el("st-frames").textContent = s.framesReceived ? `${s.framesAnalyzed} of ${s.framesReceived}` : "–";
    setRange("range-y", s.minPct, s.maxPct);
    el("st-above").textContent = fmtShare(s.aboveWhitePct);
    el("st-below").textContent = fmtShare(s.belowBlackPct);
    setWarn("st-above", s.aboveWhitePct > 0);
    setWarn("st-below", s.belowBlackPct > 0);

    const ranges = s.ranges || {};
    // RGB components are judged against the EBU R103 tolerance (-5 % .. 105 %).
    for (const c of ["r", "g", "b"]) {
      const r = ranges[c];
      setRange(`range-${c}`, r ? r.minPct : null, r ? r.maxPct : null, -5, 105);
    }
    // Chroma is centred on code 512, so show code values rather than percent.
    for (const c of ["cb", "cr"]) {
      const r = ranges[c];
      el(`st-${c}`).textContent = r ? `${r.min} to ${r.max}` : "–";
    }
    el("st-r103").textContent = fmtShare(s.rgbOutsideR103Pct);
    const area = el("st-area");
    area.textContent = s.selectedPct == null ? "Whole picture" : `${fmtShare(s.selectedPct)} of the picture`;
    setWarn("st-area", s.selectedPct != null && s.selectedPct === 0);
    setWarn("st-r103", s.rgbOutsideR103Pct > 0);
    updateAudioReadout(s);
    if (s.error && s.error !== app.lastError) showError(s.error);
    app.lastError = s.error;
  } catch (e) {
    // ignore
  }
  setTimeout(pollStatus, 250);
}

function updateAudioReadout(s) {
  const d = app.audio.data;
  el("audio-section").hidden = !s.running || !s.audioChannels;
  if (!d) return;
  const { target, tpLimit } = app.audio.settings;
  const layout = d.layout === "stereo" ? `ch ${d.layoutPair * 2 + 1}–${d.layoutPair * 2 + 2}` : d.layout;
  el("st-audio-ch").textContent = `${d.channelCount}, loudness of ${layout}`;
  el("st-audio-s").textContent = fmtLu(d.shortTerm);
  el("st-audio-i").textContent = fmtLu(d.integrated);
  setWarn("st-audio-i", d.integrated != null && Math.abs(d.integrated - target) > 1);
  el("st-audio-tp").textContent = fmtLu(d.maxTruePeak, " dBTP");
  setWarn("st-audio-tp", d.maxTruePeak != null && d.maxTruePeak > tpLimit);
  const av = d.av;
  el("st-audio-av").textContent = av ? `${av.average > 0 ? "+" : av.average < 0 ? "\u2212" : ""}${Math.abs(av.average).toFixed(0)} ms` : "–";
  setWarn("st-audio-av", av && (av.average < -40 || av.average > 60));
}

// ---------- init ----------

(async () => {
  try {
    const info = await invoke("build_info");
    el("build").textContent = info.decklink
      ? `Version ${info.version}, with DeckLink support`
      : `Version ${info.version}, test patterns only (built without the DeckLink SDK)`;
  } catch (e) {
    // ignore
  }
  await Promise.all([loadSources(), loadPatterns()]);
  pollStatus();
  requestAnimationFrame(loop);
})();
