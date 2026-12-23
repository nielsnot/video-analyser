// App settings (status colours, graticule, button size), keyboard shortcuts
// and the help sheet with the signal path.

import { COLORS, TEXT, GRAT } from "./scopes/common.js";
import { makeBackup, restoreBackup } from "./backup.js";

const KEY = "videoAnalyser.settings.v1";

const STANDARD = {
  channel: [[232, 232, 226], [100, 150, 255], [255, 95, 135], [255, 82, 72], [70, 232, 110], [82, 140, 255]],
  warn: [245, 165, 36],
};
// Okabe–Ito colours: distinguishable with the common forms of colour blindness.
const COLOUR_BLIND = {
  channel: [[232, 232, 226], [86, 180, 233], [204, 121, 167], [213, 94, 0], [0, 158, 115], [0, 114, 178]],
  warn: [230, 159, 0],
};
const GRATICULE = { white: [255, 255, 255], green: [120, 255, 150], amber: [255, 196, 90] };

export const ACTIONS = [
  ["toggleCapture", "Start / stop", " "],
  ["pause", "Pause / resume the picture and scopes", "k"],
  ["snapshot", "Snapshot", "s"],
  // Actions that write a file or throw work away need Shift as well, so a
  // stray key press can't start a recording or clear the regions.
  ["record", "Record / stop recording", "shift+r"],
  ["editLayout", "Edit layout / done", "e"],
  ["rectTool", "Rectangle region tool", "b"],
  ["ellipseTool", "Ellipse region tool", "o"],
  ["polygonTool", "Polygon region tool", "g"],
  ["clearRegions", "Clear regions", "shift+x"],
  ["toggleQualifier", "Qualifier on / off", "q"],
  ["library", "Open the library", "l"],
  ["stopReference", "Stop comparing with the reference", "c"],
  ["saveLayout", "Save the whole layout as PNG", "p"],
  ["lutBypass", "Bypass the LUT / LUT on", "u"],
  ["lutSwap", "Switch between LUT A and LUT B", "a"],
  ["toggleReadout", "Show / hide the side panel", "i"],
  ["liveMode", "Live mode: only the scopes", "shift+v"],
  ["facesOnly", "Faces only on / off (measures the part chosen in Settings)", "shift+f"],
  ["help", "Help", "?"],
  ["cut1", "Camera 1 cut marker in the QC log", "1"],
  ["cut2", "Camera 2 cut marker in the QC log", "2"],
  ["cut3", "Camera 3 cut marker in the QC log", "3"],
  ["cut4", "Camera 4 cut marker in the QC log", "4"],
  ["cut5", "Camera 5 cut marker in the QC log", "5"],
  ["cut6", "Camera 6 cut marker in the QC log", "6"],
  ["cut7", "Camera 7 cut marker in the QC log", "7"],
  ["cut8", "Camera 8 cut marker in the QC log", "8"],
];

/** Side panel sections: id, name, and when it appears on its own. */
export const READOUT_SECTIONS = [
  ["signal", "Signal", ""],
  ["luma", "Luma", ""],
  ["rgb", "RGB", ""],
  ["audio", "Audio", "when the source has audio"],
  ["recording", "Recording", "while recording"],
  ["lut", "LUT", "when a LUT is loaded"],
  ["chroma", "Chroma", ""],
];

const DEFAULTS = {
  palette: "standard",
  graticule: "white",
  graticuleLevel: 1,
  largeButtons: false,
  textScale: 1,
  loudnessLayout: "stereo:0",
  loudnessTarget: -23,
  tpLimit: -1,
  faceSize: "fast",
  readout: { visible: true, hidden: [], order: READOUT_SECTIONS.map(([id]) => id) },
  keys: Object.fromEntries(ACTIONS.map(([id, , key]) => [id, key])),
};

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    const readout = { ...DEFAULTS.readout, ...(saved.readout || {}) };
    // Older versions used plain R and X for these.
    if (saved.keys && saved.keys.record === "r") saved.keys.record = "shift+r";
    if (saved.keys && saved.keys.clearRegions === "x") saved.keys.clearRegions = "shift+x";
    // Sections added in a later version go at the end.
    for (const [id] of READOUT_SECTIONS) if (!readout.order.includes(id)) readout.order = [...readout.order, id];
    return { ...DEFAULTS, ...saved, readout, keys: { ...DEFAULTS.keys, ...(saved.keys || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function saveSettings(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // not remembered
  }
}

const rgb = (c, a = 1) => (a === 1 ? `rgb(${c.join(",")})` : `rgba(${c.join(",")},${a})`);

/** Apply the settings to the scope colours and the page. */
export function applySettings(s) {
  const pal = s.palette === "colourblind" ? COLOUR_BLIND : STANDARD;
  COLORS.channel = pal.channel.map((c) => [...c]);
  COLORS.warnTrace = [...pal.warn];
  COLORS.warn = rgb(pal.warn);
  COLORS.limit = rgb(pal.warn, 0.75);
  COLORS.zone = rgb(pal.warn, 0.07);
  const g = GRATICULE[s.graticule] || GRATICULE.white;
  const k = Number(s.graticuleLevel) || 1;
  GRAT.color = [...g];
  GRAT.base = k;
  document.documentElement.style.setProperty("--amber", rgb(pal.warn));
  document.body.classList.toggle("large-buttons", !!s.largeButtons);
  TEXT.scale = Number(s.textScale) || 1;
  applyReadout(s.readout);
}

/** Show or hide the side panel and its sections, in the chosen order. */
function applyReadout(r) {
  const aside = document.querySelector(".readout");
  if (!aside) return;
  document.body.classList.toggle("readout-hidden", !r.visible);
  const toggle = document.getElementById("readout-toggle");
  if (toggle) toggle.setAttribute("aria-pressed", String(!!r.visible));
  const build = document.getElementById("build");
  for (const id of r.order) {
    const sec = aside.querySelector(`section[data-section="${id}"]`);
    if (!sec) continue;
    sec.classList.toggle("user-hidden", r.hidden.includes(id));
    aside.insertBefore(sec, build);
  }
}

const keyName = (k) => {
  if (k.startsWith("shift+")) return `Shift+${keyName(k.slice(6))}`;
  return k === " " ? "Space" : k.length === 1 ? k.toUpperCase() : k;
};

/** A key press as stored in the settings: "r", "shift+r", " ", "?" or "F5". */
function keyOf(ev) {
  const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  // Shift only counts for letters; for "?" and the like it is part of the key.
  return ev.shiftKey && /^[a-z]$/.test(k) ? `shift+${k}` : k;
}

export class SettingsUI {
  constructor(app, el, actions) {
    this.app = app;
    this.el = el;
    this.actions = actions; // id -> function
    this.s = loadSettings();
    applySettings(this.s);
    this.bind();
    // The backend forgets the loudness layout when the app restarts; send it once.
    if (app.audio) app.audio.settings.layout = null;
    this.applyAudio();
    document.addEventListener("keydown", (ev) => this.onKey(ev));
  }

  update(patch) {
    Object.assign(this.s, patch);
    saveSettings(this.s);
    applySettings(this.s);
    this.applyAudio();
    this.app.dirty = true;
  }

  /** Pass the audio settings to the meters and to the backend. */
  applyAudio() {
    const audio = this.app.audio;
    if (!audio) return;
    audio.settings.target = Number(this.s.loudnessTarget);
    audio.settings.tpLimit = Number(this.s.tpLimit);
    const [layout, pair] = String(this.s.loudnessLayout).split(":");
    if (audio.settings.layout !== this.s.loudnessLayout) {
      audio.settings.layout = this.s.loudnessLayout;
      this.app.invoke("set_audio_options", { layout, pair: Number(pair) || 0 }).catch(() => {});
    }
  }

  bind() {
    const el = this.el;
    const palette = el("set-palette"), grat = el("set-graticule"), level = el("set-graticule-level"), large = el("set-large");
    palette.value = this.s.palette;
    grat.value = this.s.graticule;
    level.value = this.s.graticuleLevel;
    large.checked = this.s.largeButtons;
    palette.addEventListener("change", () => this.update({ palette: palette.value }));
    grat.addEventListener("change", () => this.update({ graticule: grat.value }));
    level.addEventListener("input", () => this.update({ graticuleLevel: Number(level.value) }));
    large.addEventListener("change", () => this.update({ largeButtons: large.checked }));
    const lowpass = el("set-lowpass");
    lowpass.checked = !!this.s.lowpass;
    const sendLowpass = () => this.app.invoke("set_lowpass", { on: !!this.s.lowpass }).catch(() => {});
    lowpass.addEventListener("change", () => {
      this.update({ lowpass: lowpass.checked });
      sendLowpass();
    });
    sendLowpass();
    this.app.lowpass = () => !!this.s.lowpass;
    const hdr = el("set-hdr");
    hdr.value = this.s.hdr || "sdr";
    const sendHdr = () => this.app.invoke("set_hdr_transfer", { transfer: this.s.hdr || "sdr" }).catch(() => {});
    this.app.setHdr = (v) => {
      hdr.value = v;
      this.update({ hdr: v });
      sendHdr();
    };
    hdr.addEventListener("change", () => this.app.setHdr(hdr.value));
    sendHdr();
    this.app.hdr = () => this.s.hdr || "sdr";
    const faceSize = el("set-face-size");
    faceSize.value = this.s.faceSize || "fast";
    faceSize.addEventListener("change", () => this.update({ faceSize: faceSize.value }));
    this.app.smallFaces = () => this.s.faceSize === "small";
    const autoPart = el("set-auto-part");
    autoPart.value = this.s.autoPart || "skin";
    autoPart.addEventListener("change", () => {
      this.update({ autoPart: autoPart.value });
      this.app.dirty = true;
      if (this.app.onAutoPart) this.app.onAutoPart();
    });
    this.app.autoPart = () => this.s.autoPart || "skin";
    const textScale = el("set-text-scale");
    textScale.value = String(this.s.textScale);
    textScale.addEventListener("change", () => this.update({ textScale: Number(textScale.value) }));
    this.syncText = () => (textScale.value = String(this.s.textScale));
    const lLayout = el("set-loudness-layout"), lTarget = el("set-loudness-target"), tp = el("set-tp-limit");
    for (let i = 0; i < 8; i++) lLayout.append(new Option(`Channels ${i * 2 + 1}–${i * 2 + 2} (stereo)`, `stereo:${i}`));
    lLayout.append(new Option("5.1 on channels 1–6 (L R C LFE Ls Rs)", "5.1"));
    lLayout.append(new Option("7.1 on channels 1–8", "7.1"));
    const syncAudio = () => {
      lLayout.value = this.s.loudnessLayout;
      lTarget.value = String(this.s.loudnessTarget);
      tp.value = String(this.s.tpLimit);
    };
    syncAudio();
    lLayout.addEventListener("change", () => this.update({ loudnessLayout: lLayout.value }));
    lTarget.addEventListener("change", () => this.update({ loudnessTarget: Number(lTarget.value) }));
    tp.addEventListener("change", () => this.update({ tpLimit: Number(tp.value) }));
    // Applied once the app has its audio state (see the constructor).
    this.syncAudio = syncAudio;
    el("save-layout-png").addEventListener("click", () => this.actions.saveLayout());
    el("readout-toggle").addEventListener("click", () => this.toggleReadout());
    // A small ✕ on each section of the side panel hides it.
    for (const [id, name] of READOUT_SECTIONS) {
      const h2 = document.querySelector(`.readout section[data-section="${id}"] h2`);
      if (!h2) continue;
      const btn = document.createElement("button");
      btn.className = "section-hide";
      btn.textContent = "✕";
      btn.title = `Hide ${name} (show it again in Settings)`;
      btn.setAttribute("aria-label", `Hide ${name}`);
      btn.addEventListener("click", () => this.setReadout({ hidden: [...this.s.readout.hidden, id] }));
      h2.append(btn);
    }
    this.renderReadoutList();
    // Backup and restore (backup.js).
    el("backup-save").addEventListener("click", async () => {
      const name = `Video Analyser settings ${new Date().toISOString().slice(0, 10)}.json`;
      try {
        const info = await this.app.invoke("build_info").catch(() => ({}));
        const path = await this.app.invoke("save_text_file", { name, contents: makeBackup(info.version || "") });
        this.app.notify(`Settings backed up: ${path}`);
      } catch (e) {
        this.app.notify(`Could not save the backup: ${e}`, { error: true });
      }
    });
    const file = el("backup-file");
    el("backup-restore").addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      file.value = "";
      if (!f) return;
      try {
        const n = restoreBackup(await f.text());
        this.app.notify(`Restored ${n} parts of the backup; reloading…`);
        setTimeout(() => location.reload(), 700);
      } catch (e) {
        this.app.notify(e.message || String(e), { error: true });
      }
    });

    el("settings-reset").addEventListener("click", () => {
      this.s = structuredClone(DEFAULTS);
      saveSettings(this.s);
      applySettings(this.s);
      palette.value = this.s.palette;
      grat.value = this.s.graticule;
      level.value = this.s.graticuleLevel;
      large.checked = false;
      this.syncText();
      this.renderReadoutList();
      this.syncAudio();
      this.applyAudio();
      this.renderKeys();
      this.app.dirty = true;
    });
    this.renderKeys();
  }

  setReadout(patch) {
    this.update({ readout: { ...this.s.readout, ...patch } });
    this.renderReadoutList();
  }

  toggleReadout() {
    this.setReadout({ visible: !this.s.readout.visible });
  }

  /** The side panel part of the settings sheet: a checkbox and arrows per section. */
  renderReadoutList() {
    const list = this.el("readout-list");
    list.innerHTML = "";
    const r = this.s.readout;
    const all = document.createElement("label");
    all.style.gridColumn = "1 / -1";
    const allBox = document.createElement("input");
    allBox.type = "checkbox";
    allBox.checked = r.visible;
    allBox.addEventListener("change", () => this.setReadout({ visible: allBox.checked }));
    all.append(allBox, "Show the side panel");
    list.append(all);
    const names = Object.fromEntries(READOUT_SECTIONS.map(([id, name, note]) => [id, [name, note]]));
    r.order.forEach((id, i) => {
      if (!names[id]) return;
      const [name, note] = names[id];
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !r.hidden.includes(id);
      box.disabled = !r.visible;
      box.addEventListener("change", () =>
        this.setReadout({ hidden: box.checked ? r.hidden.filter((h) => h !== id) : [...r.hidden, id] }),
      );
      label.append(box, name);
      if (note) {
        const n = document.createElement("span");
        n.className = "note";
        n.textContent = note;
        label.append(n);
      }
      const move = (d) => {
        const order = [...r.order];
        const j = i + d;
        if (j < 0 || j >= order.length) return;
        [order[i], order[j]] = [order[j], order[i]];
        this.setReadout({ order });
      };
      const up = document.createElement("button");
      up.textContent = "↑";
      up.title = `Move ${name} up`;
      up.disabled = i === 0 || !r.visible;
      up.addEventListener("click", () => move(-1));
      const down = document.createElement("button");
      down.textContent = "↓";
      down.title = `Move ${name} down`;
      down.disabled = i === r.order.length - 1 || !r.visible;
      down.addEventListener("click", () => move(1));
      list.append(label, up, down);
    });
  }

  renderKeys() {
    const list = this.el("shortcut-list");
    list.innerHTML = "";
    const helpList = this.el("help-shortcuts");
    helpList.innerHTML = "";
    for (const [id, label] of ACTIONS) {
      const name = document.createElement("span");
      name.textContent = label;
      const btn = document.createElement("button");
      btn.className = "key";
      btn.textContent = keyName(this.s.keys[id] || "");
      btn.title = "Click, then press a key (Backspace removes the shortcut)";
      btn.addEventListener("click", () => {
        btn.textContent = "Press a key…";
        this.capturing = { id, btn };
      });
      list.append(name, btn);
      const dt = document.createElement("dt");
      dt.textContent = keyName(this.s.keys[id] || "–");
      const dd = document.createElement("dd");
      dd.textContent = label;
      helpList.append(dt, dd);
    }
  }

  onKey(ev) {
    if (this.capturing) {
      ev.preventDefault();
      const { id } = this.capturing;
      this.capturing = null;
      if (ev.key !== "Escape") {
        if (["Shift", "Control", "Alt", "Meta"].includes(ev.key)) {
          // Only a modifier so far: keep waiting for the key itself.
          this.capturing = { id };
          return;
        }
        const key = ev.key === "Backspace" ? "" : keyOf(ev);
        // A key can only do one thing.
        for (const k of Object.keys(this.s.keys)) if (key && this.s.keys[k] === key) this.s.keys[k] = "";
        this.s.keys[id] = key;
        saveSettings(this.s);
      }
      this.renderKeys();
      return;
    }
    const t = ev.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    // Drawing a polygon: Enter, Backspace and Esc belong to it.
    if (this.app.selection.polygonKey && this.app.selection.polygonKey(ev.key)) {
      ev.preventDefault();
      return;
    }
    if (ev.key === "Escape") {
      if (this.app.layout && this.app.layout.escape()) return;
      if (this.app.exitLive && this.app.exitLive()) return;
      for (const s of document.querySelectorAll(".sheet")) s.hidden = true;
      if (this.app.selection.tool !== "none") this.app.selection.setTool("none");
      return;
    }
    const key = keyOf(ev);
    const action = Object.keys(this.s.keys).find((id) => this.s.keys[id] && this.s.keys[id] === key);
    if (action && this.actions[action]) {
      ev.preventDefault();
      this.actions[action]();
    }
  }
}

/** Fill the signal-path section of the help sheet from the current state. */
function audioLayoutName(app) {
  const l = app.audio && app.audio.settings.layout;
  if (!l || l.startsWith("stereo")) {
    const pair = Number(String(l || "stereo:0").split(":")[1]) || 0;
    return `channels ${pair * 2 + 1}–${pair * 2 + 2}`;
  }
  return l;
}

export function renderSignalPath(container, app) {
  const s = app.status || {};
  const lut = s.lut;
  const sel = app.selection;
  const steps = [
    ["Source", s.running ? s.source || "–" : "Not measuring"],
    ["Format", s.mode ? `${s.mode}${s.fps ? `, ${s.fps.toFixed(2)} fps` : ""}${s.sourceBitDepth ? `, ${s.sourceBitDepth}-bit ${s.sourceIsRgb ? "RGB" : "YUV"} at the input` : ""}` : "–"],
    ["Capture", "10-bit Y'CbCr 4:2:2 (v210), untouched code values"],
    ["Recording", s.recording ? `Recording the untouched signal to ${s.recording.path}` : "Not recording"],
    ["LUT for measurements", lut && lut.measure ? lut.name : "None"],
    ["Measured area", app.facesOnly ? `Faces only: ${(app.autoPart ? app.autoPart() : "skin")}` : sel && sel.active ? `${sel.shapes.length} region(s)${sel.qualifier.enabled ? " and the qualifier" : ""}` : "Whole picture"],
    ["Colour matrix", s.matrix || "–"],
    ["Scopes", "Waveform, vectorscope and histograms at full resolution; colour scopes on a 640 × 360 sample"],
    ["Picture", lut && lut.view ? `Preview with LUT ${lut.name}` : "Preview without LUT"],
    ["Audio", s.audioChannels ? `${s.audioChannels} channels at 48 kHz, every sample measured; loudness of ${audioLayoutName(app)}` : "No audio"],
  ];
  container.innerHTML = "";
  steps.forEach(([name, value]) => {
    const row = document.createElement("li");
    const n = document.createElement("strong");
    n.textContent = name;
    const v = document.createElement("span");
    v.textContent = value;
    row.append(n, v);
    container.append(row);
  });
}
