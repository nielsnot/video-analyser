// Free layout: scope panels placed on a 24 x 24 grid. In edit mode panels can
// be moved, resized, added, removed and switched to another scope type.

import { SCOPES, SCOPE_BY_ID } from "./scopes/index.js";
import { MASK } from "./frame.js";

const STORE_KEY = "videoAnalyser.layout.v1";
export const GRID = { cols: 24, rows: 24 };

const DEFAULT_LAYOUT = [
  { type: "preview", x: 0, y: 0, w: 12, h: 12 },
  { type: "waveform", x: 12, y: 0, w: 12, h: 12 },
  { type: "vectorscope", x: 0, y: 12, w: 9, h: 12 },
  { type: "histogram", x: 9, y: 12, w: 15, h: 12 },
];

let nextId = 1;

function storageGet() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || "null");
  } catch {
    return null;
  }
}

function storageSet(value) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    // Storage can be unavailable; the layout then simply isn't remembered.
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class Layout {
  constructor(root, { onChange, redraw, app }) {
    this.root = root;
    this.app = app;
    this.onChange = onChange; // layout or settings changed (mask may differ)
    this.redraw = redraw; // ask the app to redraw everything
    this.panels = [];
    this.editing = false;
    const saved = storageGet();
    this.load(Array.isArray(saved) && saved.length ? saved : DEFAULT_LAYOUT);
    new ResizeObserver(() => this.redraw()).observe(root);
  }

  load(items) {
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
    storageSet(this.serialize());
    this.onChange();
  }

  setEditing(on) {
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
    panel.el.remove();
    // Anything the panel drew on other panels goes with it.
    if (this.app && this.app.overlays) this.app.overlays.delete(panel.state);
    this.panels = this.panels.filter((p) => p !== panel);
    this.changed();
  }

  /** Union of the data the visible panels need. */
  neededMask() {
    let m = MASK.STATS;
    for (const p of this.panels) m |= p.scope.needs(p.settings);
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
      </div>
      <div class="panel-resize edit-only" title="Resize"></div>`;
    p.el = el;
    p.canvas = el.querySelector("canvas");
    p.settingsEl = el.querySelector(".panel-settings");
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
    p.titleEl.textContent = p.scope.name;
    p.helpEl.textContent = (p.scope.help || "No help for this scope yet.") + " (Click to close.)";
    this.place(p);
    this.buildSettings(p);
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
      box.append(row);
      p.optionRows.push({ opt, row });
    }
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
    box.append(rate);
    const exportRow = document.createElement("div");
    exportRow.className = "setting-buttons";
    for (const [label, fn] of [["Save as PNG", () => this.app.exporter.savePanel(p)], ["Copy image", () => this.app.exporter.copyPanel(p)]]) {
      const b = document.createElement("button");
      b.textContent = label;
      b.addEventListener("click", fn);
      exportRow.append(b);
    }
    box.append(exportRow);
    this.updateVisibility(p);
    const close = document.createElement("button");
    close.textContent = "Close";
    close.className = "settings-close";
    close.addEventListener("click", () => (box.hidden = true));
    box.append(close);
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
      if (send("down", ev)) c.setPointerCapture(ev.pointerId);
    });
    c.addEventListener("pointermove", (ev) => send("move", ev));
    c.addEventListener("pointerup", (ev) => send("up", ev));
    c.addEventListener("dblclick", (ev) => send("dblclick", ev));
    c.addEventListener("wheel", (ev) => {
      if (send("wheel", ev)) ev.preventDefault();
    }, { passive: false });
    c.addEventListener("contextmenu", (ev) => {
      if (send("contextmenu", ev)) ev.preventDefault();
    });
  }

  /** Save a panel's settings after a scope changed them itself (e.g. markers). */
  settingsChanged(p) {
    this.changed();
    this.redraw();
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
