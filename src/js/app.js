// Video Analyser front-end entry point.

import { parseFrame } from "./frame.js";
import { Views, BUILT_IN_LAYOUTS } from "./views.js";
import { FaceTracker } from "./facetrack.js";
import { recycleSamples } from "./samples.js";
import { SCOPES } from "./scopes/index.js";
import { Selection, bindSelectionControls, PARTS } from "./selection.js";
import { Tools } from "./tools.js";
import { Exporter } from "./exporter.js";
import { SettingsUI, renderSignalPath } from "./settings.js";
import { AudioState, fmtLu } from "./audio.js";
import { pins } from "./pins.js";
import { QC } from "./qc.js";
import { detachedLabel, readWindow, writeWindow, openWindow, restoreWindows, markAppClosing, trackWindow } from "./windows.js";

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
// Quality control runs on every status poll, with or without a QC panel.
app.qc = new QC();
// Outlines that one scope draws on the Picture panels (the followed face),
// keyed by the panel state of the scope that owns them.
app.overlays = new Map();
// Faces found by the backend, shared by the Picture panel and the Faces scope.
app.faces = new FaceTracker();
app.facesOnly = false;

// A separate window (?window=…) shows only its panels; the main window
// controls the source. See windows.js.
const detached = detachedLabel;
const REGIONS_KEY = "videoAnalyser.regionsShown";
const PAUSED_KEY = "videoAnalyser.pausedShown";
const share = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
};

app.selection = new Selection(invoke, () => {
  app.dirty = true;
  if (app.selection.sync) app.selection.sync();
  document.body.classList.toggle("drawing", app.selection.tool !== "none");
  // Separate windows draw the same regions.
  if (!detached) share(REGIONS_KEY, app.selection.shapes);
});

let detachedPayload = null;
if (detached) {
  detachedPayload = readWindow(detached) || { title: "Scope", items: [] };
  document.body.classList.add("detached");
  document.title = `${detachedPayload.title} \u2013 Video Analyser`;
  // Regions are drawn and removed in the main window only.
  app.selection.removeShapeAt = () => false;
  trackWindow(detached);
} else {
  window.addEventListener("beforeunload", markAppClosing);
}

// Views (tabs), each with its own layout; app.layout is the one shown.
const views = new Views(el("workspace"), el("views"), {
  app,
  onChange: () => (app.dirty = true),
  redraw: () => (app.dirty = true),
  onSwitch: () => {
    if (typeof syncEditButton === "function") syncEditButton();
  },
  // A separate window keeps its panels under its own label.
  storage: detached
    ? {
        load: () => ({ active: 0, views: [{ name: detachedPayload.title, items: detachedPayload.items }] }),
        save: (v) => writeWindow(detached, { ...(readWindow(detached) || {}), title: detachedPayload.title, items: v.views[0].items }),
      }
    : undefined,
});
app.views = views;
bindSelectionControls(app.selection, el);
app.exporter = new Exporter(app);
const tools = new Tools(app, el);

// Keyboard shortcuts: each action is the same as clicking its control.
// A separate window has no controls, so its shortcuts do nothing.
const click = (id) => () => el(id).click();
const onlyMain = (actions) => (detached ? Object.fromEntries(Object.keys(actions).map((k) => [k, () => {}])) : actions);
new SettingsUI(app, el, onlyMain({
  toggleCapture: click("toggle"),
  pause: () => app.running && setPaused(!app.paused),
  snapshot: click("snapshot"),
  record: click("record"),
  editLayout: click("edit"),
  rectTool: click("tool-rect"),
  ellipseTool: click("tool-ellipse"),
  polygonTool: click("tool-polygon"),
  clearRegions: click("clear-regions"),
  toggleQualifier: () => app.selection.setQualifier({ enabled: !app.selection.qualifier.enabled }),
  library: click("library-toggle"),
  stopReference: click("reference-chip"),
  saveLayout: () => app.exporter.saveLayout(app.layout),
  liveMode: () => setLive(!document.body.classList.contains("live")),
  facesOnly: () => setFacesOnly(!app.facesOnly),
  lutBypass: click("lut-bypass"),
  lutSwap: click("lut-ab"),
  toggleReadout: click("readout-toggle"),
  help: click("help-toggle"),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`cut${n}`, () => {
    app.qc.cut(n);
    app.notify(`Camera ${n} cut marker added to the QC log.`);
    app.dirty = true;
  }])),
}));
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
    if (!device) explainNoDevice();
  } catch (e) {
    showError(e);
  }
  updateSourceControls();
}

/** No Blackmagic device in the list: say why, from the driver's own answer. */
async function explainNoDevice() {
  try {
    const st = await invoke("decklink_status");
    if (!st.built) return;
    showMessage(`No Blackmagic device: ${st.report}`, { error: true });
    el("build").title = st.report;
  } catch {
    // ignore
  }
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
  if (!app.running) {
    app.frame = null;
    setPaused(false);
  }
  el("pause").disabled = !app.running;
  toggleBtn.disabled = false;
  el("toggle-label").textContent = app.running ? "Stop" : "Start";
  toggleBtn.title = app.running ? "Live: click to stop and release the device" : "Start measuring the selected source";
  toggleBtn.classList.toggle("running", app.running);
  sourceSel.disabled = app.running;
  app.dirty = true;
}

// ---------- pause: freeze what is shown, the source keeps running ----------

app.paused = false;
function setPaused(on) {
  app.paused = on && app.running;
  const b = el("pause");
  b.setAttribute("aria-pressed", String(app.paused));
  el("pause-label").textContent = app.paused ? "Resume" : "Pause";
  document.body.classList.toggle("paused", app.paused);
  app.dirty = true;
  if (!detached) share(PAUSED_KEY, app.paused);
}

el("detach-view").addEventListener("click", () => {
  const view = app.views.views[app.views.active];
  openWindow(app, view.name, app.layout.serialize(), {
    width: Math.round(el("workspace").offsetWidth * 0.8),
    height: Math.round(el("workspace").offsetHeight * 0.8),
  });
});

// What the other windows change: pins, and in a separate window the pause and the regions.
window.addEventListener("storage", (ev) => {
  if (pins.onStorage(ev.key)) app.dirty = true;
  if (!detached || ev.newValue == null) return;
  try {
    if (ev.key === PAUSED_KEY) {
      app.paused = JSON.parse(ev.newValue) === true;
      document.body.classList.toggle("paused", app.paused);
      app.dirty = true;
    } else if (ev.key === REGIONS_KEY) {
      const shapes = JSON.parse(ev.newValue);
      if (Array.isArray(shapes)) app.selection.shapes = shapes;
      app.dirty = true;
    }
  } catch {
    // ignore
  }
});
el("pause").addEventListener("click", () => setPaused(!app.paused));

sourceSel.addEventListener("change", updateSourceControls);
patternSel.addEventListener("change", () => {
  invoke("set_test_pattern", { pattern: patternSel.value }).catch((e) => showError(e));
  // The HDR bars use BT.2020 colours; HD would otherwise be read as Rec. 709.
  const hdrBars = patternSel.value === "hlg" || patternSel.value === "pq";
  if (hdrBars && app.setHdr && app.hdr() !== patternSel.value) {
    app.setHdr(patternSel.value);
    showMessage(`HDR source set to ${patternSel.value.toUpperCase()} for the HDR bars (Settings). Set it back to SDR for other sources.`);
  }
  if (hdrBars && matrixSel.value === "auto") {
    matrixSel.value = "2020";
    invoke("set_matrix", { matrix: "2020" }).catch((e) => showError(e));
    showMessage(`Matrix set to Rec. 2020${app.hdr && app.hdr() !== "sdr" ? ` and HDR source to ${app.hdr().toUpperCase()}` : ""} for the HDR bars. Set them back for other sources.`);
  }
});
matrixSel.addEventListener("change", () => invoke("set_matrix", { matrix: matrixSel.value }).catch((e) => showError(e)));
toggleBtn.addEventListener("click", toggle);
el("refresh").addEventListener("click", loadSources);
function syncEditButton() {
  editBtn.textContent = app.layout.editing ? "Done" : "Edit layout";
}
editBtn.addEventListener("click", () => {
  app.layout.setEditing(!app.layout.editing);
  syncEditButton();
  // Regions can't be drawn while panels are being moved: grey out those tools.
  if (app.layout.editing) app.selection.setTool("none");
  if (app.selection.sync) app.selection.sync();
});
for (const s of SCOPES) addSel.append(new Option(s.name, s.id));
addSel.addEventListener("change", () => {
  if (addSel.value) app.layout.add(addSel.value);
  addSel.value = "";
});
el("reset").addEventListener("click", () => app.layout.reset());

// Sheets open just below the toolbar and the view tabs, whatever their height.
const placeSheets = () => {
  const bottom = Math.max(el("views").getBoundingClientRect().bottom, document.querySelector(".toolbar").getBoundingClientRect().bottom);
  document.documentElement.style.setProperty("--sheet-top", `${Math.round(bottom + 6)}px`);
};
new ResizeObserver(placeSheets).observe(document.querySelector(".toolbar"));
window.addEventListener("resize", placeSheets);
placeSheets();

// ---------- faces ----------

/** Faces are looked for while measuring faces only, or while a scope shows them. */
function facesWanted() {
  if (app.facesOnly) return true;
  return app.layout.panels.some((p) => typeof p.scope.usesFaces === "function" ? p.scope.usesFaces(p.settings) : !!p.scope.usesFaces);
}

let faceSetting = "";
async function pollFaces() {
  try {
    const detect = facesWanted();
    const small = !!(app.smallFaces && app.smallFaces());
    const part = app.autoPart ? app.autoPart() : "skin";
    const key = `${detect}|${app.facesOnly}|${small}|${part}`;
    if (key !== faceSetting) {
      await invoke("set_auto_part", { part }).catch(() => {});
      await invoke("set_face_detection", { detect, only: app.facesOnly, small });
      faceSetting = key;
      if (!detect) {
        app.faces.clear();
        app.dirty = true;
      }
    }
    if (detect && !app.paused) {
      const st = await invoke("get_faces");
      app.faces.available = true;
      const hadError = app.faces.error;
      if (app.faces.update(st) || app.faces.error !== hadError) app.dirty = true;
    }
  } catch {
    // No face detection in this build (the browser preview): Faces falls back to skin areas.
    app.faces.available = false;
  }
  setTimeout(pollFaces, 120);
}
pollFaces();

const partText = () => (PARTS[app.autoPart ? app.autoPart() : "skin"] || "the faces").toLowerCase();
app.onAutoPart = () => {
  if (app.facesOnly) app.notify(`Faces only: measuring ${partText()}.`);
};

function setFacesOnly(on) {
  app.facesOnly = on;
  document.body.classList.toggle("faces-only", on);
  el("faces-only").setAttribute("aria-pressed", String(on));
  if (on) app.selection.setTool("none");
  if (app.selection.sync) app.selection.sync();
  if (on) {
    app.notify(
      app.faces.available
        ? `Faces only: measuring ${partText()}; every scope ignores the rest. Choose skin, hair, clothing or background in Settings. Drawn regions are kept for later.`
        : "Faces only needs face detection, which this build doesn't have.",
    );
  }
  app.dirty = true;
}
el("faces-only").addEventListener("click", () => setFacesOnly(!app.facesOnly));

// ---------- live mode: only the scopes ----------

function setLive(on) {
  if (on && app.layout.editing) editBtn.click();
  document.body.classList.toggle("live", on);
  el("live").setAttribute("aria-pressed", String(on));
  if (on) app.notify("Live mode: only the scopes. Esc or the button in the top right corner brings the controls back.");
  app.dirty = true;
}
app.exitLive = () => {
  if (!document.body.classList.contains("live")) return false;
  setLive(false);
  return true;
};
el("live").addEventListener("click", () => setLive(true));
// In live mode, the exit button appears when the mouse comes near the top.
window.addEventListener("pointermove", (ev) => document.body.classList.toggle("pointer-top", ev.clientY < 60));
el("live-exit").addEventListener("click", () => setLive(false));

// Ctrl/Cmd + 1–9: go to that view.
window.addEventListener("keydown", (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;
  const n = Number(ev.key);
  if (!Number.isInteger(n) || n < 1 || n > 9) return;
  ev.preventDefault();
  views.select(n - 1);
});

// ---------- layout library ----------

const layoutsSheet = el("layouts-sheet");
function renderLayouts() {
  const list = el("layouts-list");
  list.innerHTML = "";
  const row = (entry, builtIn) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "layout-name";
    name.textContent = entry.name;
    const scopes = document.createElement("span");
    scopes.className = "layout-scopes";
    scopes.textContent = `${entry.items.length} ${entry.items.length === 1 ? "scope" : "scopes"}${builtIn ? " · built in" : ""}`;
    const load = document.createElement("button");
    load.textContent = "Use here";
    load.title = `Replace the panels of this view with "${entry.name}"`;
    load.addEventListener("click", () => {
      views.loadIntoCurrent(entry.items);
      app.notify(`Loaded "${entry.name}" into this view.`);
    });
    const open = document.createElement("button");
    open.textContent = "New view";
    open.title = `Open "${entry.name}" in a new view`;
    open.addEventListener("click", () => views.add(entry.name, entry.items));
    li.append(name, scopes, load, open);
    if (!builtIn) {
      const del = document.createElement("button");
      del.className = "icon-button";
      del.textContent = "✕";
      del.title = `Delete "${entry.name}" from the library`;
      del.setAttribute("aria-label", `Delete ${entry.name}`);
      del.addEventListener("click", () => {
        views.deleteFromLibrary(entry.name);
        renderLayouts();
      });
      li.append(del);
    }
    list.append(li);
  };
  for (const l of views.library()) row(l, false);
  for (const l of BUILT_IN_LAYOUTS) row(l, true);
  el("layout-name").placeholder = views.views[views.active].name;
}
el("layouts-toggle").addEventListener("click", () => {
  layoutsSheet.hidden = !layoutsSheet.hidden;
  if (!layoutsSheet.hidden) renderLayouts();
});
el("layouts-close").addEventListener("click", () => (layoutsSheet.hidden = true));
el("layout-save").addEventListener("click", () => {
  const name = views.saveToLibrary(el("layout-name").value);
  el("layout-name").value = "";
  renderLayouts();
  app.notify(`Saved this view as "${name}".`);
});
el("layout-name").addEventListener("keydown", (ev) => {
  ev.stopPropagation();
  if (ev.key === "Enter") el("layout-save").click();
});

// ---------- frame loop ----------

let fetching = false;

async function fetchFrame() {
  if (!app.running || app.paused || fetching) return;
  fetching = true;
  try {
    const result = await invoke("get_frame", { want: app.layout.neededMask() | tools.extraMask(), after: app.lastSeq });
    const frame = parseFrame(result);
    if (frame && !frame.empty) {
      const previous = app.frame;
      app.frame = frame;
      // The previous frame's sample arrays can be reused, unless a snapshot keeps it.
      if (previous && previous !== frame && !tools.keepsFrame(previous)) recycleSamples(previous);
      app.lastSeq = frame.seq;
      tools.onFrame(frame);
      app.layout.drawAll(frame, true, app);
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
    app.layout.drawAll(app.running ? app.frame : null, false, app);
  } else if (t - lastAnimated > 33) {
    // Clocks and rotating 3D views keep moving between frames.
    lastAnimated = t;
    app.layout.drawAnimated(app.running ? app.frame : null, app);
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
    if (detached && app.running !== !!s.running) {
      // The main window started or stopped the source.
      app.running = !!s.running;
      app.lastSeq = 0;
      if (!app.running) {
        app.frame = null;
        app.paused = false;
        document.body.classList.remove("paused");
      }
      app.dirty = true;
    }
    tools.onStatus(s);
    app.qc.update(s, app.audio.data, app.audio.settings);
    el("st-source").textContent = s.source || "–";
    el("st-mode").textContent = s.noSignal ? "No signal" : s.mode || "–";
    el("st-fps").textContent = s.fps && !s.noSignal ? `${s.fps.toFixed(2)} fps` : "–";
    setWarn("st-mode", s.noSignal);
    el("st-res").textContent = s.width ? `${s.width}×${s.height}` : "–";
    el("st-depth").textContent = s.sourceBitDepth ? `${s.sourceBitDepth}-bit ${s.sourceIsRgb ? "RGB" : "YUV"}` : "–";
    el("st-matrix").textContent = s.matrix || "–";
    el("st-frames").textContent = s.framesReceived ? `${s.framesAnalyzed} of ${s.framesReceived}` : "–";
    // Analysis time against the frame interval: amber above 80 % of it.
    const budget = s.fps ? 1000 / s.fps : null;
    el("st-analysis").textContent = s.analysisMs != null && s.framesAnalyzed
      ? `${s.analysisMs.toFixed(1)} ms (max ${s.analysisPeakMs.toFixed(1)})`
      : "–";
    setWarn("st-analysis", budget != null && s.analysisPeakMs > budget * 0.8);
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
    if (app.facesOnly) {
      const n = app.faces.list.length;
      const part = app.autoPart ? app.autoPart() : "skin";
      const what = part === "skin" ? (n === 1 ? "1 face" : `${n} faces`) : `${part[0].toUpperCase()}${part.slice(1)} of ${n === 1 ? "1 person" : `${n} people`}`;
      area.textContent = n ? `${what}${s.selectedPct == null ? "" : `, ${fmtShare(s.selectedPct)}`}` : "Faces only: none found";
    } else {
      area.textContent = s.selectedPct == null ? "Whole picture" : `${fmtShare(s.selectedPct)} of the picture`;
    }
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
    if (info.decklink) {
      const st = await invoke("decklink_status");
      el("build").textContent += `. ${st.report}`;
    }
  } catch (e) {
    // ignore
  }
  if (detached) {
    // Show the regions and the pause the main window has now.
    try {
      const shapes = JSON.parse(localStorage.getItem(REGIONS_KEY) || "[]");
      if (Array.isArray(shapes)) app.selection.shapes = shapes;
      app.paused = JSON.parse(localStorage.getItem(PAUSED_KEY) || "false") === true;
      document.body.classList.toggle("paused", app.paused);
    } catch {
      // ignore
    }
  } else {
    await Promise.all([loadSources(), loadPatterns()]);
    // The separate windows of the last session come back where they were.
    restoreWindows(app);
  }
  pollStatus();
  requestAnimationFrame(loop);
})();
