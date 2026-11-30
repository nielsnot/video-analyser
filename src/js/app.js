// Video Analyser front-end entry point.

import { parseFrame } from "./frame.js";
import { Layout } from "./layout.js";
import { SCOPES } from "./scopes/index.js";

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
};

const layout = new Layout(el("workspace"), {
  onChange: () => (app.dirty = true),
  redraw: () => (app.dirty = true),
});

// ---------- toolbar ----------

function showMessage(text) {
  message.textContent = text || "";
}

async function loadSources() {
  const keep = sourceSel.value;
  try {
    const sources = await invoke("list_sources");
    sourceSel.innerHTML = "";
    for (const s of sources) sourceSel.append(new Option(s.name, s.id));
    const device = sources.find((s) => s.kind === "decklink");
    sourceSel.value = sources.some((s) => s.id === keep) ? keep : device ? device.id : "test";
  } catch (e) {
    showMessage(String(e));
  }
  updateSourceControls();
}

async function loadPatterns() {
  try {
    const patterns = await invoke("list_test_patterns");
    patternSel.innerHTML = "";
    for (const p of patterns) patternSel.append(new Option(p.name, p.id));
  } catch (e) {
    showMessage(String(e));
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
    showMessage(String(e));
    app.running = false;
  }
  if (!app.running) app.frame = null;
  toggleBtn.disabled = false;
  toggleBtn.textContent = app.running ? "Stop" : "Start";
  toggleBtn.classList.toggle("running", app.running);
  sourceSel.disabled = app.running;
  app.dirty = true;
}

sourceSel.addEventListener("change", updateSourceControls);
patternSel.addEventListener("change", () => invoke("set_test_pattern", { pattern: patternSel.value }).catch((e) => showMessage(String(e))));
matrixSel.addEventListener("change", () => invoke("set_matrix", { matrix: matrixSel.value }).catch((e) => showMessage(String(e))));
toggleBtn.addEventListener("click", toggle);
el("refresh").addEventListener("click", loadSources);
editBtn.addEventListener("click", () => {
  layout.setEditing(!layout.editing);
  editBtn.textContent = layout.editing ? "✓ Done" : "✎ Edit layout";
  editBtn.classList.toggle("active", layout.editing);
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
    const result = await invoke("get_frame", { want: layout.neededMask(), after: app.lastSeq });
    const frame = parseFrame(result);
    if (frame && !frame.empty) {
      app.frame = frame;
      app.lastSeq = frame.seq;
      layout.drawAll(frame, true, app);
      app.dirty = false;
    }
  } catch (e) {
    // Transient; the status poll reports real errors.
  } finally {
    fetching = false;
  }
}

function loop() {
  fetchFrame();
  if (app.dirty) {
    app.dirty = false;
    layout.drawAll(app.running ? app.frame : null, false, app);
  }
  requestAnimationFrame(loop);
}

// ---------- status panel ----------

const fmtPct = (p) => (p == null ? "–" : `${p.toFixed(1)}%`);
const fmtShare = (p) => (p == null ? "–" : p === 0 ? "0" : p < 0.01 ? "< 0.01%" : `${p.toFixed(2)}%`);
const fmtRange = (r) => (r ? `${fmtPct(r.minPct)} … ${fmtPct(r.maxPct)}` : "–");

function setWarn(id, on) {
  el(id).classList.toggle("warn", !!on);
}

async function pollStatus() {
  try {
    const s = await invoke("get_status");
    app.status = s;
    el("st-source").textContent = s.source || "–";
    el("st-mode").textContent = s.noSignal ? "no signal" : s.mode ? `${s.mode}${s.fps ? ` · ${s.fps.toFixed(2)} fps` : ""}` : "–";
    el("st-res").textContent = s.width ? `${s.width}×${s.height}` : "–";
    el("st-depth").textContent = s.sourceBitDepth ? `${s.sourceBitDepth}-bit ${s.sourceIsRgb ? "RGB" : "YUV"}` : "–";
    el("st-matrix").textContent = s.matrix || "–";
    el("st-frames").textContent = s.framesReceived ? `${s.framesAnalyzed} / ${s.framesReceived}` : "–";
    el("st-min").textContent = s.minPct == null ? "–" : `${fmtPct(s.minPct)} (${s.minCode})`;
    el("st-max").textContent = s.maxPct == null ? "–" : `${fmtPct(s.maxPct)} (${s.maxCode})`;
    el("st-above").textContent = fmtShare(s.aboveWhitePct);
    el("st-below").textContent = fmtShare(s.belowBlackPct);
    setWarn("st-min", s.minPct != null && s.minPct < 0);
    setWarn("st-max", s.maxPct != null && s.maxPct > 100);
    setWarn("st-above", s.aboveWhitePct > 0);
    setWarn("st-below", s.belowBlackPct > 0);

    const ranges = s.ranges || {};
    for (const c of ["r", "g", "b"]) {
      const r = ranges[c];
      el(`st-${c}`).textContent = fmtRange(r);
      setWarn(`st-${c}`, r && (r.minPct < -5 || r.maxPct > 105));
    }
    // Chroma is centred on code 512, so show code values rather than percent.
    for (const c of ["cb", "cr"]) {
      const r = ranges[c];
      el(`st-${c}`).textContent = r ? `${r.min} … ${r.max}` : "–";
    }
    el("st-r103").textContent = fmtShare(s.rgbOutsideR103Pct);
    setWarn("st-r103", s.rgbOutsideR103Pct > 0);
    if (s.error) showMessage(s.error);
  } catch (e) {
    // ignore
  }
  setTimeout(pollStatus, 250);
}

// ---------- init ----------

(async () => {
  try {
    const info = await invoke("build_info");
    el("build").textContent = `v${info.version} · DeckLink support: ${info.decklink ? "yes" : "no (test signal only)"}`;
  } catch (e) {
    // ignore
  }
  await Promise.all([loadSources(), loadPatterns()]);
  pollStatus();
  requestAnimationFrame(loop);
})();
