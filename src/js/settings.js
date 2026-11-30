// App settings (status colours, graticule, button size), keyboard shortcuts
// and the help sheet with the signal path.

import { COLORS } from "./scopes/common.js";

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
  ["snapshot", "Snapshot", "s"],
  ["record", "Record / stop recording", "r"],
  ["editLayout", "Edit layout / done", "e"],
  ["rectTool", "Rectangle region tool", "b"],
  ["ellipseTool", "Ellipse region tool", "o"],
  ["clearRegions", "Clear regions", "x"],
  ["toggleQualifier", "Qualifier on / off", "q"],
  ["library", "Open the library", "l"],
  ["saveLayout", "Save the whole layout as PNG", "p"],
  ["help", "Help", "?"],
];

const DEFAULTS = {
  palette: "standard",
  graticule: "white",
  graticuleLevel: 1,
  largeButtons: false,
  loudnessLayout: "stereo:0",
  loudnessTarget: -23,
  tpLimit: -1,
  keys: Object.fromEntries(ACTIONS.map(([id, , key]) => [id, key])),
};

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { ...DEFAULTS, ...saved, keys: { ...DEFAULTS.keys, ...(saved.keys || {}) } };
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
  COLORS.grid = rgb(g, 0.07 * k);
  COLORS.gridMajor = rgb(g, 0.17 * k);
  COLORS.gridLimit = rgb(g, Math.min(1, 0.42 * k));
  COLORS.r103 = rgb(g, Math.min(1, 0.32 * k));
  document.documentElement.style.setProperty("--amber", rgb(pal.warn));
  document.body.classList.toggle("large-buttons", !!s.largeButtons);
}

const keyName = (k) => (k === " " ? "Space" : k.length === 1 ? k.toUpperCase() : k);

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
    el("settings-reset").addEventListener("click", () => {
      this.s = structuredClone(DEFAULTS);
      saveSettings(this.s);
      applySettings(this.s);
      palette.value = this.s.palette;
      grat.value = this.s.graticule;
      level.value = this.s.graticuleLevel;
      large.checked = false;
      this.syncAudio();
      this.applyAudio();
      this.renderKeys();
      this.app.dirty = true;
    });
    this.renderKeys();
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
        const key = ev.key === "Backspace" ? "" : ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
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
    if (ev.key === "Escape") {
      for (const s of document.querySelectorAll(".sheet")) s.hidden = true;
      if (this.app.selection.tool !== "none") this.app.selection.setTool("none");
      return;
    }
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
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
    ["Measured area", sel && sel.active ? `${sel.shapes.length} region(s)${sel.qualifier.enabled ? " and the qualifier" : ""}` : "Whole picture"],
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
