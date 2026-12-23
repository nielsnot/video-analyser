// Free layout: scope panels placed on a 24 x 24 grid. In edit mode panels can
// be moved, resized, added, removed and switched to another scope type.

import { openWindow } from "./windows.js";
import { SCOPES, SCOPE_BY_ID } from "./scopes/index.js";
import { MASK } from "./frame.js";
import { GRAT } from "./scopes/common.js";

export const GRID = { cols: 24, rows: 24 };

export const DEFAULT_LAYOUT = [
  { type: "preview", x: 0, y: 0, w: 12, h: 12 },
  { type: "waveform", x: 12, y: 0, w: 12, h: 12 },
  { type: "vectorscope", x: 0, y: 12, w: 9, h: 12 },
  { type: "histogram", x: 9, y: 12, w: 15, h: 12 },
];

let nextId = 1;

const SETTINGS_TABS = ["Display", "Look", "Panel"];
/** Options about how a trace looks rather than what it measures (the Look tab). */
const LOOK_KEYS = new Set([
  "gain", "style", "colorize", "hueRing", "background", "backgroundLevel", "percentRings", "degreeRing",
  "skinLine", "alertRing", "alertLevel", "persistence", "lineWidth", "trail", "fill", "smooth", "peaks", "ruler",
  "edgeHistogram", "showReference", "targets", "info", "fit",
]);

// Small line icons for the quick bar (stroke follows the text colour).
const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  tag: svg('<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.4"/>'),
  expand: svg('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>'),
  collapse: svg('<path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7"/>'),
  maximize: svg('<rect x="4" y="5" width="16" height="14" rx="1.5"/><path d="M4 9h16"/>'),
  restore: svg('<rect x="4" y="9" width="11" height="10" rx="1.5"/><path d="M9 9V5h11v10h-5"/>'),
  window: svg('<rect x="3" y="7" width="12" height="12" rx="1.5"/><path d="M13 3h8v8M21 3l-8 8"/>'),
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class Layout {
  /**
   * One view's panels in `root`. `items` is the saved layout; `onSave` gets
   * the layout to store whenever it changes.
   */
  constructor(root, { onChange, redraw, app, items, onSave }) {
    this.root = root;
    this.app = app;
    this.onChange = onChange; // layout or settings changed (mask may differ)
    this.redraw = redraw; // ask the app to redraw everything
    this.onSave = onSave || (() => {});
    this.panels = [];
    this.editing = false;
    // Panel sizes change with the layout, the window and the splitters.
    this.quickFit = new ResizeObserver((entries) => {
      for (const e of entries) {
        const p = this.panels.find((q) => q.el && q.el.querySelector(".panel-body") === e.target);
        if (p) this.fitQuick(p);
      }
    });
    this.load(Array.isArray(items) && items.length ? items : DEFAULT_LAYOUT);
    this.full = null; // panel shown large ("window") or full screen ("screen")
    this.fullMode = null;
    // Also fires when a hidden view is shown again.
    new ResizeObserver(() => this.redraw()).observe(root);
  }

  load(items) {
    if (this.full) this.setFullscreen(null);
    for (const p of this.panels) p.el.remove();
    if (this.app && this.app.overlays) this.app.overlays.clear();
    this.panels = [];
    for (const item of items) {
      if (!SCOPE_BY_ID[item.type]) continue;
      this.panels.push(this.makePanel(item));
    }
    this.changed();
  }

  reset() {
    this.load(DEFAULT_LAYOUT);
  }

  serialize() {
    return this.panels.map(({ type, x, y, w, h, settings }) => ({ type, x, y, w, h, settings }));
  }

  changed() {
    this.onSave(this.serialize());
    this.onChange();
  }

  setEditing(on) {
    if (on && this.full) this.setFullscreen(null);
    this.editing = on;
    document.body.classList.toggle("editing", on);
    if (!on) for (const p of this.panels) p.settingsEl.hidden = true;
  }

  add(type) {
    // Cascade new panels so they don't land exactly on top of each other.
    const n = this.panels.length % 6;
    const item = { type, x: n * 2, y: n * 2, w: 10, h: 10 };
    const p = this.makePanel(item);
    this.panels.push(p);
    this.changed();
    this.redraw();
  }

  remove(panel) {
    if (this.full === panel) this.setFullscreen(null);
    panel.el.remove();
    // Anything the panel drew on other panels goes with it.
    if (this.app && this.app.overlays) this.app.overlays.delete(panel.state);
    this.panels = this.panels.filter((p) => p !== panel);
    this.changed();
  }

  /** Union of the data the visible panels need. */
  neededMask() {
    let m = MASK.STATS;
    for (const p of this.panels) m |= p.scope.needs(p.settings, p.state);
    return m;
  }

  drawAll(frame, isNew, app) {
    this.frameCount = (this.frameCount || 0) + (isNew ? 1 : 0);
    // Per-frame work (following a face or chart) runs for every new frame,
    // whatever the panel's update rate.
    if (isNew && frame) {
      for (const p of this.panels) {
        if (!p.scope.onFrame) continue;
        try {
          p.scope.onFrame(frame, p.settings, p.state, app);
        } catch (e) {
          console.error(`Analysing ${p.type} failed`, e);
        }
      }
    }
    for (const p of this.panels) {
      const rate = p.settings.rate || 1;
      if (isNew && rate > 1 && this.frameCount % rate !== 0) continue;
      this.drawPanel(p, frame, isNew, app);
    }
  }

  /** Redraw panels that change on their own (clocks, auto-rotation). */
  drawAnimated(frame, app) {
    for (const p of this.panels) {
      if (p.scope.animated && p.scope.animated(p.settings)) this.drawPanel(p, frame, false, app);
    }
  }

  drawPanel(p, frame, isNew, app) {
    // Full screen, only that panel is visible: skip drawing the others.
    if (this.full && this.full !== p) return;
    GRAT.level = p.settings.grat ?? 1;
    try {
      p.scope.draw(p.canvas, frame, p.settings, p.state, isNew, app);
    } catch (e) {
      console.error(`Drawing ${p.type} failed`, e);
    }
  }

  // ---------- panel DOM ----------

  makePanel(item) {
    const scope = SCOPE_BY_ID[item.type];
    const p = {
      id: nextId++,
      type: item.type,
      scope,
      x: clamp(item.x | 0, 0, GRID.cols - 2),
      y: clamp(item.y | 0, 0, GRID.rows - 2),
      w: clamp(item.w | 0, 2, GRID.cols),
      h: clamp(item.h | 0, 2, GRID.rows),
      settings: { ...scope.defaults, ...(item.settings || {}) },
      state: scope.create(),
    };

    const el = document.createElement("div");
    el.className = "panel";
    el.innerHTML = `
      <div class="panel-head">
        <span class="panel-title"></span>
        <select class="panel-type edit-only" title="Scope type"></select>
        <span class="panel-hint" aria-hidden="true"></span>
        <button class="icon panel-help" title="About this scope" aria-label="About this scope">i</button>
        <button class="icon panel-gear" title="Scope settings" aria-label="Scope settings">⚙</button>
        <button class="icon panel-close edit-only" title="Remove scope" aria-label="Remove scope">✕</button>
      </div>
      <div class="panel-body">
        <canvas></canvas>
        <div class="panel-settings" hidden></div>
        <div class="panel-help-text" hidden></div>
        <div class="quick" role="toolbar" aria-label="Quick controls"></div>
      </div>
      <div class="panel-resize edit-only" title="Resize"></div>`;
    p.el = el;
    p.canvas = el.querySelector("canvas");
    p.settingsEl = el.querySelector(".panel-settings");
    p.quickEl = el.querySelector(".quick");
    this.quickFit.observe(el.querySelector(".panel-body"));
    p.titleEl = el.querySelector(".panel-title");
    this.enablePointer(p);

    const typeSel = el.querySelector(".panel-type");
    for (const s of SCOPES) typeSel.append(new Option(s.name, s.id));
    typeSel.value = p.type;
    typeSel.addEventListener("change", () => this.setType(p, typeSel.value));

    p.helpEl = el.querySelector(".panel-help-text");
    p.hintEl = el.querySelector(".panel-hint");
    // A short reminder of what the mouse can do here, shown while hovering.
    el.addEventListener("pointerenter", () => {
      const h = p.scope.hint;
      const text = typeof h === "function" ? h(p.settings, this.app) : h || "";
      p.hintEl.textContent = text;
      p.hintEl.classList.toggle("has-text", !!text && !this.editing);
    });
    el.querySelector(".panel-gear").addEventListener("click", () => {
      p.helpEl.hidden = true;
      p.settingsEl.hidden = !p.settingsEl.hidden;
    });
    el.querySelector(".panel-help").addEventListener("click", () => {
      p.settingsEl.hidden = true;
      p.helpEl.hidden = !p.helpEl.hidden;
    });
    p.helpEl.addEventListener("click", () => (p.helpEl.hidden = true));
    el.querySelector(".panel-close").addEventListener("click", () => this.remove(p));
    // Double-click anywhere on the scope (not on its controls): full screen.
    el.addEventListener("dblclick", (ev) => {
      // While drawing a region a double-click belongs to the drawing (it closes a polygon).
      if (this.editing || document.body.classList.contains("drawing")) return;
      if (ev.target.closest("button, select, input, textarea, .quick, .panel-settings, .panel-help-text")) return;
      ev.preventDefault();
      // Double-click: large in the window; again (or Esc): back.
      this.setFullscreen(this.full === p ? null : p, "window");
    });
    this.enableDrag(p, el.querySelector(".panel-head"), "move");
    this.enableDrag(p, el.querySelector(".panel-resize"), "resize");

    this.root.append(el);
    this.refreshPanel(p);
    return p;
  }

  setType(p, type) {
    p.type = type;
    p.scope = SCOPE_BY_ID[type];
    p.settings = { ...p.scope.defaults };
    p.state = p.scope.create();
    this.refreshPanel(p);
    this.changed();
    this.redraw();
  }

  refreshPanel(p) {
    p.titleEl.textContent = p.settings.title || p.scope.name;
    p.helpEl.textContent = (p.scope.help || "No help for this scope yet.") + " (Click to close.)";
    this.place(p);
    this.buildSettings(p);
    this.buildQuick(p);
  }

  place(p) {
    const s = p.el.style;
    s.left = `${(p.x / GRID.cols) * 100}%`;
    s.top = `${(p.y / GRID.rows) * 100}%`;
    s.width = `${(p.w / GRID.cols) * 100}%`;
    s.height = `${(p.h / GRID.rows) * 100}%`;
  }

  buildSettings(p) {
    const box = p.settingsEl;
    box.innerHTML = "";
    p.optionRows = [];
    // Tabs: what is measured and shown (Display), how it looks (Look), and
    // the panel itself (Panel: title, update rate, export).
    const pages = {};
    const tabBar = document.createElement("div");
    tabBar.className = "settings-tabs";
    tabBar.setAttribute("role", "tablist");
    box.append(tabBar);
    const page = (name) => {
      if (!pages[name]) {
        const el = document.createElement("div");
        el.className = "settings-page";
        el.dataset.tab = name;
        pages[name] = el;
      }
      return pages[name];
    };
    for (const name of SETTINGS_TABS) page(name);
    for (const opt of p.scope.options) {
      const row = document.createElement(opt.type === "action" ? "div" : "label");
      row.className = `setting setting-${opt.type}`;
      const name = document.createElement("span");
      name.textContent = opt.label;
      let input;
      if (opt.type === "heading") {
        row.className = "setting-heading";
        row.textContent = opt.label;
      } else if (opt.type === "action") {
        input = document.createElement("button");
        input.textContent = opt.label;
        input.addEventListener("click", () => opt.run(p, this.app));
        row.append(input);
      } else if (opt.type === "textarea") {
        input = document.createElement("textarea");
        input.rows = opt.rows || 6;
        input.spellcheck = false;
        input.value = p.settings[opt.key] || "";
        input.addEventListener("change", () => this.updateSetting(p, opt.key, input.value));
        row.append(name, input);
        if (opt.help) {
          const help = document.createElement("small");
          help.textContent = opt.help;
          row.append(help);
        }
      } else if (opt.type === "select") {
        input = document.createElement("select");
        for (const [v, label] of opt.choices) input.append(new Option(label, String(v)));
        input.value = String(p.settings[opt.key]);
        input.addEventListener("change", () => {
          const choice = opt.choices.find(([v]) => String(v) === input.value);
          this.updateSetting(p, opt.key, choice ? choice[0] : input.value);
        });
        row.append(name, input);
      } else if (opt.type === "range") {
        input = document.createElement("input");
        input.type = "range";
        input.min = opt.min;
        input.max = opt.max;
        input.step = opt.step;
        input.value = p.settings[opt.key];
        const val = document.createElement("output");
        val.textContent = p.settings[opt.key];
        input.addEventListener("input", () => {
          val.textContent = input.value;
          this.updateSetting(p, opt.key, Number(input.value));
        });
        row.append(name, input, val);
      } else {
        input = document.createElement("input");
        input.type = "checkbox";
        input.checked = !!p.settings[opt.key];
        input.addEventListener("change", () => this.updateSetting(p, opt.key, input.checked));
        row.append(input, name);
      }
      page(opt.tab || (LOOK_KEYS.has(opt.key) ? "Look" : "Display")).append(row);
      p.optionRows.push({ opt, row });
    }
    // The panel's own title.
    const title = document.createElement("label");
    title.className = "setting setting-text";
    const titleName = document.createElement("span");
    titleName.textContent = "Title";
    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.maxLength = 40;
    titleInput.placeholder = p.scope.name;
    titleInput.value = p.settings.title || "";
    titleInput.addEventListener("keydown", (ev) => ev.stopPropagation());
    titleInput.addEventListener("input", () => {
      p.titleEl.textContent = titleInput.value.trim() || p.scope.name;
    });
    titleInput.addEventListener("change", () => this.updateSetting(p, "title", titleInput.value.trim()));
    title.append(titleName, titleInput);
    page("Panel").append(title);
    // Options every panel has: update rate and image export.
    const rate = document.createElement("label");
    rate.className = "setting setting-select";
    const rateName = document.createElement("span");
    rateName.textContent = "Update";
    const rateSel = document.createElement("select");
    for (const [v, l] of [[1, "Every frame"], [2, "Every 2nd frame"], [4, "Every 4th frame"], [10, "Every 10th frame"]]) rateSel.append(new Option(l, String(v)));
    rateSel.value = String(p.settings.rate || 1);
    rateSel.addEventListener("change", () => this.updateSetting(p, "rate", Number(rateSel.value)));
    rate.append(rateName, rateSel);
    page("Panel").append(rate);
    const exportRow = document.createElement("div");
    exportRow.className = "setting-buttons";
    for (const [label, fn] of [["Save as PNG", () => this.app.exporter.savePanel(p)], ["Copy image", () => this.app.exporter.copyPanel(p)]]) {
      const b = document.createElement("button");
      b.textContent = label;
      b.addEventListener("click", fn);
      exportRow.append(b);
    }
    page("Panel").append(exportRow);
    for (const name of SETTINGS_TABS) {
      if (!pages[name].childElementCount) continue;
      const t = document.createElement("button");
      t.className = "settings-tab";
      t.textContent = name;
      t.setAttribute("role", "tab");
      t.addEventListener("click", () => this.showSettingsTab(p, name));
      tabBar.append(t);
      box.append(pages[name]);
    }
    p.settingsPages = pages;
    this.showSettingsTab(p, p.settingsTab && pages[p.settingsTab].childElementCount ? p.settingsTab : tabBar.firstChild.textContent);
    this.updateVisibility(p);
    const close = document.createElement("button");
    close.textContent = "Close";
    close.className = "settings-close";
    close.addEventListener("click", () => (box.hidden = true));
    box.append(close);
  }

  showSettingsTab(p, name) {
    p.settingsTab = name;
    for (const [n, el] of Object.entries(p.settingsPages)) el.hidden = n !== name;
    for (const t of p.settingsEl.querySelectorAll(".settings-tab")) {
      const on = t.textContent === name;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", String(on));
    }
  }

  /** Hide options that don't apply to the current settings (`when`). */
  updateVisibility(p) {
    for (const { opt, row } of p.optionRows || []) {
      row.hidden = opt.when ? !opt.when(p.settings) : false;
    }
  }

  updateSetting(p, key, value) {
    p.settings[key] = value;
    this.updateVisibility(p);
    this.syncQuick(p);
    this.changed();
    this.redraw();
  }

  /** Forward pointer input on the scope canvas to the scope (regions, markers, ranges). */
  enablePointer(p) {
    const c = p.canvas;
    const info = (ev) => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      return { x: (ev.clientX - r.left) * dpr, y: (ev.clientY - r.top) * dpr, shift: ev.shiftKey, button: ev.button, ev };
    };
    const send = (kind, ev) => {
      if (this.editing || !p.scope.pointer) return false;
      const handled = p.scope.pointer(kind, info(ev), p, this.app);
      if (handled) this.redraw();
      return handled;
    };
    c.addEventListener("pointerdown", (ev) => {
      // Mark mode (Mark in the quick bar): a click places a marker.
      if (p.marking && ev.button === 0 && !this.editing) {
        ev.preventDefault();
        send("mark", ev);
        if (!ev.shiftKey) this.setMarking(p, false);
        return;
      }
      if (send("down", ev)) c.setPointerCapture(ev.pointerId);
    });
    // The mouse position, for scopes that show the value under it.
    const track = (ev) => {
      if (!p.scope.cursor || this.editing || p.settings.cursor === false) return;
      const i = info(ev);
      p.state.cursor = { x: i.x, y: i.y };
      if (p.scope.onCursor) p.scope.onCursor(p.state.cursor, p, this.app);
      this.redrawPanelSoon(p);
    };
    c.addEventListener("pointermove", (ev) => {
      track(ev);
      send("move", ev);
    });
    c.addEventListener("pointerleave", () => {
      if (!p.state.cursor) return;
      p.state.cursor = null;
      if (p.scope.onCursor) p.scope.onCursor(null, p, this.app);
      this.redrawPanelSoon(p);
    });
    c.addEventListener("pointerup", (ev) => send("up", ev));
    c.addEventListener("wheel", (ev) => {
      if (send("wheel", ev)) ev.preventDefault();
    }, { passive: false });
    c.addEventListener("contextmenu", (ev) => {
      if (send("contextmenu", ev)) ev.preventDefault();
    });
  }

  /** Redraw one panel at the next animation frame (the readout under the mouse). */
  redrawPanelSoon(p) {
    if (p.cursorQueued) return;
    p.cursorQueued = true;
    requestAnimationFrame(() => {
      p.cursorQueued = false;
      if (!this.panels.includes(p)) return;
      this.drawPanel(p, this.app.running ? this.app.frame : null, false, this.app);
    });
  }

  /** Save a panel's settings after a scope changed them itself (e.g. markers). */
  settingsChanged(p) {
    this.syncQuick(p);
    this.updateVisibility(p);
    this.changed();
    this.redraw();
  }

  // ---------- full screen ----------

  /**
   * Show one panel large (null: back to the layout).
   *  - "window": the panel fills the scope area of the window; toolbar, view
   *    tabs and side panel stay, so the source and tools remain at hand.
   *  - "screen": the panel covers the whole screen (window full screen too).
   */
  setFullscreen(p, mode = "window") {
    const prev = this.full;
    const prevMode = this.fullMode;
    if (prev === p && (!p || prevMode === mode)) return;
    if (prev) prev.el.classList.remove("fullscreen", "maximized");
    this.full = p;
    this.fullMode = p ? mode : null;
    if (p) p.el.classList.add(mode === "screen" ? "fullscreen" : "maximized");
    document.body.classList.toggle("scope-fullscreen", !!p && mode === "screen");
    for (const q of [prev, p]) if (q) this.syncQuick(q);
    // The desktop app also takes the whole screen for "screen"; the browser
    // preview just fills the window.
    const screenBefore = prevMode === "screen", screenNow = !!p && mode === "screen";
    if (screenBefore !== screenNow) {
      try {
        const win = window.__TAURI__ && window.__TAURI__.window && window.__TAURI__.window.getCurrentWindow();
        if (win) win.setFullscreen(screenNow).catch(() => {});
      } catch {
        // Not available: the panel still fills the window.
      }
    }
    this.redraw();
  }

  /** Escape: leave mark mode, then full screen. True if it did something. */
  escape() {
    const marking = this.panels.find((p) => p.marking);
    if (marking) {
      this.setMarking(marking, false);
      return true;
    }
    if (this.full) {
      this.setFullscreen(null);
      return true;
    }
    return false;
  }

  setMarking(p, on) {
    for (const q of this.panels) {
      const want = q === p && on;
      if (!!q.marking === want) continue;
      q.marking = want;
      q.el.classList.toggle("marking", want);
      this.syncQuick(q);
    }
  }

  // ---------- quick controls (shown while hovering a scope) ----------

  /** The quick controls of a panel's scope, resolved against its options. */
  quickSpecs(p) {
    const sc = p.scope;
    const opts = Object.fromEntries((sc.options || []).filter((o) => o.key).map((o) => [o.key, o]));
    const list = sc.quick || [
      sc.marks && "mark",
      opts.gain && { key: "gain", label: "Intensity" },
      sc.graticule && "grat",
      opts.zoom && { key: "zoom" },
      sc.resetView && "reset",
    ];
    const types = { range: "range", select: "cycle", check: "toggle" };
    return list.filter(Boolean).map((it) => {
      if (it === "grat") return { type: "range", key: "grat", label: "Grat", min: 0, max: 2, step: 0.05, title: "Graticule brightness" };
      if (typeof it === "string") return { type: it };
      if (it.type === "mark" || it.type === "action") return it;
      const opt = opts[it.key] || {};
      return { ...opt, ...it, type: it.type || types[opt.type], label: it.label || opt.label };
    }).filter((q) => q.type);
  }

  buildQuick(p) {
    const bar = p.quickEl;
    bar.innerHTML = "";
    p.quickSync = [];
    for (const q of this.quickSpecs(p)) {
      const item = document.createElement("div");
      item.className = `q q-${q.type}`;
      const label = document.createElement("span");
      label.className = "q-label";
      const control = this.quickControl(p, q, label);
      if (!control) continue;
      item.append(label, control);
      bar.append(item);
    }
    // Two sizes: large in the window, and the whole screen.
    const item = document.createElement("div");
    item.className = "q q-fullscreen";
    const big = document.createElement("button");
    big.className = "q-button";
    big.addEventListener("click", () => this.setFullscreen(this.full === p && this.fullMode === "window" ? null : p, "window"));
    const full = document.createElement("button");
    full.className = "q-button q-full";
    full.addEventListener("click", () => this.setFullscreen(this.full === p && this.fullMode === "screen" ? null : p, "screen"));
    // Its own window, e.g. on a second screen.
    const win = document.createElement("button");
    win.className = "q-button q-window";
    win.innerHTML = ICONS.window;
    win.title = "Open in a separate window (for example on a second screen)";
    win.setAttribute("aria-label", "Open in a separate window");
    win.addEventListener("click", () => this.openSeparate(p));
    item.append(big, full, win);
    bar.append(item);
    p.quickSync.push(() => {
      const inWindow = this.full === p && this.fullMode === "window";
      const onScreen = this.full === p && this.fullMode === "screen";
      big.innerHTML = inWindow ? ICONS.restore : ICONS.maximize;
      big.title = inWindow ? "Back to the layout (Esc or double-click)" : "Fill the window (or double-click the scope)";
      big.setAttribute("aria-label", inWindow ? "Back to the layout" : "Fill the window");
      full.innerHTML = onScreen ? ICONS.collapse : ICONS.expand;
      full.title = onScreen ? "Back to the layout (Esc)" : "Full screen";
      full.setAttribute("aria-label", onScreen ? "Exit full screen" : "Full screen");
    });
    this.syncQuick(p);
  }

  /** Open one panel, with its settings, in a window of its own. */
  openSeparate(p) {
    const sc = p.scope;
    const title = (p.settings && p.settings.title) || (sc && sc.name) || p.type;
    openWindow(this.app, title, [{ type: p.type, x: 0, y: 0, w: 24, h: 24, settings: JSON.parse(JSON.stringify(p.settings || {})) }], {
      width: Math.max(480, Math.round(p.el.offsetWidth * 1.4)),
      height: Math.max(360, Math.round(p.el.offsetHeight * 1.4)),
    });
  }

  syncQuick(p) {
    for (const f of p.quickSync || []) f();
    this.fitQuick(p);
  }

  /**
   * Keep the quick bar inside its panel: first fold the segmented choices
   * into single buttons, then drop the labels.
   */
  fitQuick(p) {
    const bar = p.quickEl;
    const body = bar && bar.parentElement;
    if (!body || !body.clientWidth) return;
    const room = body.clientWidth - 16;
    bar.classList.remove("q-compact", "q-tight");
    if (bar.offsetWidth <= room) return;
    bar.classList.add("q-compact");
    if (bar.offsetWidth > room) bar.classList.add("q-tight");
  }

  /**
   * A quick control that doesn't apply right now (its `when`) stays in place,
   * greyed out, so the bar keeps its size and nothing jumps.
   */
  quickAvailable(el, q, p) {
    const item = el.closest(".q");
    if (!item) return;
    const off = q.when ? !q.when(p.settings) : false;
    item.classList.toggle("q-off", off);
    item.setAttribute("aria-disabled", String(off));
    for (const b of item.querySelectorAll("button, .q-slider")) {
      if (b.tagName === "BUTTON") b.disabled = off;
      else b.tabIndex = off ? -1 : 0;
    }
  }

  /** The marker list under Mark: a name, the values and a remove button per marker. */
  renderMarkers(p, pop) {
    const api = p.scope.markers;
    const items = api.list(p.settings, p);
    pop.replaceChildren();
    const changed = () => {
      this.settingsChanged(p);
      this.redraw();
      this.renderMarkers(p, pop);
    };
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "q-pop-empty";
      empty.textContent = `None yet. Click ${api.noun === "pin" ? "Pin" : "Mark"}, then click in the ${api.noun === "pin" ? "picture" : "scope"}.`;
      pop.append(empty);
      return;
    }
    const noun = api.noun || "marker";
    for (const it of items) {
      const row = document.createElement("div");
      row.className = "q-pop-row";
      if (it.tag) {
        const tag = document.createElement("span");
        tag.className = "q-pop-tag";
        tag.textContent = it.tag;
        row.append(tag);
      }
      const name = document.createElement("input");
      name.type = "text";
      name.maxLength = 40;
      name.value = it.label || "";
      name.placeholder = "Name";
      name.setAttribute("aria-label", `Name of ${noun} ${it.tag || ""}`.trim());
      name.addEventListener("change", () => {
        api.edit(p.settings, it.id, { label: name.value.trim() }, p);
        changed();
      });
      row.append(name);
      const values = it.fields.map((f) => f.value);
      it.fields.forEach((f, n) => {
        const wrap = document.createElement("label");
        wrap.className = "q-pop-num";
        const input = document.createElement("input");
        input.type = "number";
        input.value = String(f.value);
        input.step = String(f.step || 0.1);
        if (f.min != null) input.min = String(f.min);
        if (f.max != null) input.max = String(f.max);
        input.title = f.title || "";
        input.addEventListener("change", () => {
          const v = Number(input.value);
          if (!Number.isFinite(v)) return;
          const next = [...values];
          next[n] = f.min != null || f.max != null ? Math.min(f.max ?? v, Math.max(f.min ?? v, v)) : v;
          api.edit(p.settings, it.id, { values: next }, p);
          changed();
        });
        wrap.append(input, document.createTextNode(f.unit || ""));
        row.append(wrap);
      });
      const rm = document.createElement("button");
      rm.className = "q-pop-remove";
      rm.textContent = "✕";
      rm.title = `Remove this ${noun}`;
      rm.setAttribute("aria-label", `Remove ${noun} ${it.tag || ""}`.trim());
      rm.addEventListener("click", () => {
        api.edit(p.settings, it.id, null, p);
        changed();
      });
      row.append(rm);
      pop.append(row);
    }
  }

  quickControl(p, q, label) {
    const set = (v) => this.updateSetting(p, q.key, v);
    if (q.type === "mark") {
      label.textContent = q.label || "Mark";
      const b = document.createElement("button");
      b.className = "q-button";
      b.innerHTML = ICONS.tag;
      b.title = q.title || "Click in the scope to place a marker (hold Shift to place several), or click a marker to name it; right-click a marker to remove it. Hover here for the list of markers";
      b.setAttribute("aria-label", q.label === "Pin" ? "Place a pin" : "Place a marker");
      b.addEventListener("click", () => this.setMarking(p, !p.marking));
      p.quickSync.push(() => {
        b.classList.toggle("on", !!p.marking);
        b.setAttribute("aria-pressed", String(!!p.marking));
        this.quickAvailable(b, q, p);
      });
      if (!p.scope.markers) return b;
      // Hovering Mark lists the markers, to rename, move or remove them.
      const pop = document.createElement("div");
      pop.className = "q-pop";
      const frag = document.createDocumentFragment();
      frag.append(b, pop);
      b.addEventListener("pointerenter", () => this.renderMarkers(p, pop));
      b.addEventListener("focus", () => this.renderMarkers(p, pop));
      return frag;
    }
    if (q.type === "action") {
      // A one-off command of the scope (e.g. export a report).
      label.textContent = q.label || "";
      const b = document.createElement("button");
      b.className = "q-button q-text";
      b.textContent = q.text || q.label;
      if (q.title) b.title = q.title;
      b.addEventListener("click", () => {
        if (q.run(p, this.app)) this.redraw();
      });
      return b;
    }
    if (q.type === "reset") {
      label.textContent = "View";
      const b = document.createElement("button");
      b.className = "q-button q-text";
      b.textContent = "Reset";
      b.title = "Back to the starting angle and zoom";
      b.addEventListener("click", () => {
        if (p.scope.pointer && p.scope.pointer("reset", {}, p, this.app)) this.redraw();
      });
      return b;
    }
    if (q.type === "toggle") {
      label.textContent = q.label;
      const b = document.createElement("button");
      b.className = `q-button ${q.icon === "wheel" ? "q-wheel" : "q-text"}`;
      if (q.icon !== "wheel") b.style.minWidth = "calc(3ch + 14px)"; // "On" and "Off" equally wide
      b.title = q.title || q.label;
      b.addEventListener("click", () => set(!p.settings[q.key]));
      p.quickSync.push(() => {
        const on = !!p.settings[q.key];
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
        if (q.icon !== "wheel") b.textContent = on ? "On" : "Off";
        this.quickAvailable(b, q, p);
      });
      return b;
    }
    if (q.type === "cycle") {
      label.textContent = q.label;
      const choices = q.choices || [];
      if (!choices.length) return null;
      const short = q.short || {};
      const b = document.createElement("button");
      b.className = "q-button q-text";
      // As wide as the longest choice, so the bar doesn't change size.
      const longest = Math.max(...choices.map(([v, name]) => String(short[v] ?? name).length));
      b.style.minWidth = `calc(${longest}ch + 14px)`;
      b.title = `${q.title || q.label}: click for the next, Shift-click for the previous`;
      b.addEventListener("click", (ev) => {
        const i = choices.findIndex(([v]) => String(v) === String(p.settings[q.key]));
        const n = (i + (ev.shiftKey ? -1 : 1) + choices.length) % choices.length;
        set(choices[n][0]);
      });
      p.quickSync.push(() => {
        const c = choices.find(([v]) => String(v) === String(p.settings[q.key])) || choices[0];
        b.textContent = short[c[0]] ?? c[1];
        this.quickAvailable(b, q, p);
      });
      if (!q.seg) return b;
      // Wide panels show every choice side by side; narrow ones fall back to
      // the single button that steps through them (see style.css).
      const wrap = document.createElement("div");
      wrap.className = "q-segwrap";
      const seg = document.createElement("div");
      seg.className = "q-seg";
      seg.setAttribute("role", "radiogroup");
      seg.setAttribute("aria-label", q.title || q.label);
      const items = choices.map(([v, name]) => {
        const it = document.createElement("button");
        it.className = "q-seg-item";
        it.textContent = short[v] ?? name;
        it.title = name;
        it.setAttribute("role", "radio");
        it.addEventListener("click", () => set(v));
        seg.append(it);
        return [v, it];
      });
      p.quickSync.push(() => {
        for (const [v, it] of items) {
          const on = String(v) === String(p.settings[q.key]);
          it.classList.toggle("on", on);
          it.setAttribute("aria-checked", String(on));
        }
      });
      b.classList.add("q-seg-fallback");
      wrap.append(seg, b);
      return wrap;
    }
    if (q.type === "range") {
      label.textContent = q.label;
      const def = q.key === "grat" ? 1 : p.scope.defaults[q.key] ?? q.min;
      const el = document.createElement("div");
      el.className = "q-slider";
      el.tabIndex = 0;
      el.setAttribute("role", "slider");
      el.setAttribute("aria-label", q.title || q.label);
      el.setAttribute("aria-valuemin", q.min);
      el.setAttribute("aria-valuemax", q.max);
      el.title = `${q.title || q.label}: drag up or down, scroll, or double-click to reset`;
      el.innerHTML = `<div class="q-track"><div class="q-fill"></div><output></output></div>`;
      const fill = el.querySelector(".q-fill"), out = el.querySelector("output");
      const value = () => Number(p.settings[q.key] ?? def);
      const snap = (v) => {
        const stepped = Math.round((v - q.min) / q.step) * q.step + q.min;
        return Number(Math.max(q.min, Math.min(q.max, stepped)).toFixed(4));
      };
      p.quickSync.push(() => {
        const v = value();
        fill.style.height = `${((v - q.min) / (q.max - q.min)) * 100}%`;
        out.textContent = v.toFixed(q.step < 0.1 ? 2 : q.step < 1 ? 1 : 0);
        el.setAttribute("aria-valuenow", v);
        this.quickAvailable(el, q, p);
      });
      el.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        el.focus();
        el.setPointerCapture(ev.pointerId);
        el.classList.add("dragging");
        const start = { y: ev.clientY, v: value() };
        // 150 px of travel covers the whole range.
        const move = (e) => set(snap(start.v + ((start.y - e.clientY) / 150) * (q.max - q.min)));
        const up = () => {
          el.classList.remove("dragging");
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      });
      el.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        set(snap(value() + (ev.deltaY < 0 ? 1 : -1) * q.step * (ev.shiftKey ? 5 : 1)));
      }, { passive: false });
      el.addEventListener("keydown", (ev) => {
        const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[ev.key];
        if (!d) return;
        ev.preventDefault();
        ev.stopPropagation();
        set(snap(value() + d * q.step));
      });
      el.addEventListener("dblclick", () => set(def));
      return el;
    }
    return null;
  }

  enableDrag(p, handle, mode) {
    handle.addEventListener("pointerdown", (ev) => {
      if (!this.editing || ev.button !== 0) return;
      if (ev.target.closest("button, select, input")) return;
      ev.preventDefault();
      handle.setPointerCapture(ev.pointerId);
      const rect = this.root.getBoundingClientRect();
      const cw = rect.width / GRID.cols;
      const ch = rect.height / GRID.rows;
      const start = { mx: ev.clientX, my: ev.clientY, x: p.x, y: p.y, w: p.w, h: p.h };
      p.el.classList.add("dragging");

      const move = (e) => {
        const dx = Math.round((e.clientX - start.mx) / cw);
        const dy = Math.round((e.clientY - start.my) / ch);
        if (mode === "move") {
          p.x = clamp(start.x + dx, 0, GRID.cols - p.w);
          p.y = clamp(start.y + dy, 0, GRID.rows - p.h);
        } else {
          p.w = clamp(start.w + dx, 2, GRID.cols - p.x);
          p.h = clamp(start.h + dy, 2, GRID.rows - p.y);
        }
        this.place(p);
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        p.el.classList.remove("dragging");
        this.changed();
        this.redraw();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }
}
