// Views: tabs with a layout each, a library of layouts to start a view from,
// and live mode (only the scopes, no controls).
//
// Every view keeps its own panels alive while it is hidden, so markers,
// stored faces and chart snaps are still there when you come back.

import { Layout, DEFAULT_LAYOUT } from "./layout.js";

const VIEWS_KEY = "videoAnalyser.views.v1";
const LIBRARY_KEY = "videoAnalyser.layoutLibrary.v1";
const OLD_LAYOUT_KEY = "videoAnalyser.layout.v1"; // before views (0.8.0)
const MAX_VIEWS = 9; // Ctrl/Cmd + 1–9 selects them

/** Layouts that come with the app; they can be loaded but not deleted. */
export const BUILT_IN_LAYOUTS = [
  { name: "Picture and scopes", items: DEFAULT_LAYOUT },
  {
    name: "Exposure",
    items: [
      { type: "preview", x: 0, y: 0, w: 12, h: 12, settings: { view: "false" } },
      { type: "waveform", x: 12, y: 0, w: 12, h: 12 },
      { type: "histogram", x: 0, y: 12, w: 12, h: 12 },
      { type: "preview", x: 12, y: 12, w: 12, h: 12, settings: { zebraHigh: true, zebraLow: true } },
    ],
  },
  {
    name: "Colour",
    items: [
      { type: "preview", x: 0, y: 0, w: 12, h: 12 },
      { type: "waveform", x: 12, y: 0, w: 12, h: 12, settings: { channels: "rgb" } },
      { type: "vectorscope", x: 0, y: 12, w: 8, h: 12 },
      { type: "colorbalance", x: 8, y: 12, w: 8, h: 12 },
      { type: "cie", x: 16, y: 12, w: 8, h: 12 },
    ],
  },
  {
    name: "Camera matching",
    items: [
      { type: "preview", x: 0, y: 0, w: 12, h: 12 },
      { type: "colorchart", x: 12, y: 0, w: 12, h: 12 },
      { type: "vectorscope", x: 0, y: 12, w: 9, h: 12 },
      { type: "waveform", x: 9, y: 12, w: 15, h: 12, settings: { channels: "rgb" } },
    ],
  },
  {
    name: "Faces and skin",
    items: [
      { type: "preview", x: 0, y: 0, w: 12, h: 12 },
      { type: "faces", x: 12, y: 0, w: 12, h: 12 },
      { type: "vectorscope", x: 0, y: 12, w: 12, h: 12 },
      { type: "skintone", x: 12, y: 12, w: 12, h: 12 },
    ],
  },
  {
    name: "Audio",
    items: [
      { type: "audiometer", x: 0, y: 0, w: 8, h: 24 },
      { type: "loudness", x: 8, y: 0, w: 16, h: 12 },
      { type: "spectrum", x: 8, y: 12, w: 10, h: 12 },
      { type: "goniometer", x: 18, y: 12, w: 6, h: 12 },
    ],
  },
];

const MIGRATIONS_KEY = "videoAnalyser.migrations.v1";

/**
 * One-time changes to saved views. "vectorBackdrop": vectorscopes saved with
 * the old black background get the soft colour tint that is now the default.
 */
function migrate(saved) {
  const done = read(MIGRATIONS_KEY) || {};
  let changed = false;
  if (!done.vectorBackdrop) {
    for (const v of saved.views || []) {
      for (const it of v.items || []) {
        if (it.type !== "vectorscope") continue;
        it.settings = it.settings || {};
        if (!it.settings.background || it.settings.background === "black") {
          it.settings.background = "tint";
          it.settings.backgroundLevel = 35;
          it.settings.hueRing = true;
          changed = true;
        }
      }
    }
    done.vectorBackdrop = true;
    write(MIGRATIONS_KEY, done);
  }
  return changed;
}

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be unavailable; then nothing is remembered.
  }
}

const copy = (items) => JSON.parse(JSON.stringify(items));

export class Views {
  /**
   * @param workspace  element that holds one root per view
   * @param tabs       element for the tab strip
   * @param opts       { app, onChange, redraw, onSwitch }
   */
  constructor(workspace, tabs, { app, onChange, redraw, onSwitch, storage }) {
    this.workspace = workspace;
    this.tabsEl = tabs;
    this.app = app;
    this.onChange = onChange;
    this.redraw = redraw;
    this.onSwitch = onSwitch || (() => {});
    this.views = [];
    this.active = 0;

    // Where the views are kept: localStorage, or the caller's (a separate window).
    this.storage = storage || { load: () => read(VIEWS_KEY), save: (v) => write(VIEWS_KEY, v) };
    let saved = this.storage.load();
    if (!saved || !Array.isArray(saved.views) || !saved.views.length) {
      // First start with views: keep the single layout from before.
      const old = read(OLD_LAYOUT_KEY);
      saved = { active: 0, views: [{ name: "Main", items: Array.isArray(old) && old.length ? old : DEFAULT_LAYOUT }] };
    }
    if (!storage && migrate(saved)) this.storage.save(saved);
    for (const v of saved.views.slice(0, MAX_VIEWS)) this.create(v.name, v.items);
    this.active = Math.min(Math.max(0, saved.active | 0), this.views.length - 1);
    this.show();
    window.addEventListener("resize", () => this.redraw());
  }

  get layout() {
    return this.views[this.active].layout;
  }

  /** Make a view (hidden) and return it. */
  create(name, items) {
    const root = document.createElement("div");
    root.className = "view-root";
    root.hidden = true;
    this.workspace.append(root);
    const view = { name, root, items: copy(items) };
    view.layout = new Layout(root, {
      app: this.app,
      onChange: this.onChange,
      redraw: this.redraw,
      items: view.items,
      onSave: (items) => {
        view.items = items;
        this.save();
      },
    });
    this.views.push(view);
    return view;
  }

  save() {
    if (!this.views.length) return;
    this.storage.save({
      active: this.active,
      views: this.views.map(({ name, items }) => ({ name, items })),
    });
  }

  show() {
    this.views.forEach((v, i) => (v.root.hidden = i !== this.active));
    this.app.layout = this.layout;
    this.renderTabs();
    this.save();
    this.onSwitch(this.layout);
    this.redraw();
  }

  select(i) {
    if (i < 0 || i >= this.views.length || i === this.active) return;
    const from = this.layout;
    const editing = from.editing;
    if (from.full) from.setFullscreen(null);
    from.escape(); // leave mark mode
    if (editing) from.setEditing(false);
    this.active = i;
    if (editing) this.layout.setEditing(true);
    this.show();
  }

  add(name, items) {
    if (this.views.length >= MAX_VIEWS) {
      this.app.notify(`At most ${MAX_VIEWS} views.`);
      return;
    }
    this.create(name || this.freeName(), items || DEFAULT_LAYOUT);
    this.select(this.views.length - 1);
  }

  freeName() {
    for (let n = this.views.length + 1; ; n++) {
      const name = `View ${n}`;
      if (!this.views.some((v) => v.name === name)) return name;
    }
  }

  rename(i, name) {
    const clean = String(name || "").trim().slice(0, 40);
    if (clean) this.views[i].name = clean;
    this.renderTabs();
    this.save();
  }

  remove(i) {
    if (this.views.length <= 1) return;
    const [view] = this.views.splice(i, 1);
    const editing = view.layout.editing;
    for (const p of [...view.layout.panels]) view.layout.remove(p);
    view.root.remove();
    this.active = Math.min(i <= this.active ? Math.max(0, this.active - 1) : this.active, this.views.length - 1);
    if (editing) this.layout.setEditing(true);
    this.show();
    this.app.notify(`View "${view.name}" removed.`);
  }

  /** Replace the current view's panels with a layout from the library. */
  loadIntoCurrent(items) {
    this.layout.load(copy(items));
    this.redraw();
  }

  // ---------- library ----------

  library() {
    const saved = read(LIBRARY_KEY);
    return Array.isArray(saved) ? saved.filter((l) => l && l.name && Array.isArray(l.items)) : [];
  }

  saveToLibrary(name) {
    const clean = String(name || "").trim().slice(0, 40) || this.views[this.active].name;
    const list = this.library().filter((l) => l.name !== clean);
    list.push({ name: clean, items: this.layout.serialize() });
    write(LIBRARY_KEY, list);
    return clean;
  }

  deleteFromLibrary(name) {
    write(LIBRARY_KEY, this.library().filter((l) => l.name !== name));
  }

  // ---------- tab strip ----------

  renderTabs() {
    const strip = this.tabsEl.querySelector(".view-tabs");
    strip.innerHTML = "";
    this.views.forEach((v, i) => {
      const tab = document.createElement("div");
      tab.className = "view-tab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(i === this.active));
      const b = document.createElement("button");
      b.className = "view-name";
      b.textContent = v.name;
      b.title = `${v.name}${i < 9 ? ` (Ctrl+${i + 1})` : ""}. Double-click to rename.`;
      b.addEventListener("click", () => this.select(i));
      b.addEventListener("dblclick", () => this.startRename(i, tab));
      tab.append(b);
      if (this.views.length > 1) {
        const x = document.createElement("button");
        x.className = "view-close";
        x.textContent = "✕";
        x.title = `Remove view "${v.name}"`;
        x.setAttribute("aria-label", `Remove view ${v.name}`);
        x.addEventListener("click", () => this.remove(i));
        tab.append(x);
      }
      strip.append(tab);
    });
    const add = document.createElement("button");
    add.className = "view-add";
    add.textContent = "+";
    add.title = "New view";
    add.setAttribute("aria-label", "New view");
    add.disabled = this.views.length >= MAX_VIEWS;
    add.addEventListener("click", () => this.add());
    strip.append(add);
  }

  startRename(i, tab) {
    const input = document.createElement("input");
    input.className = "view-rename";
    input.value = this.views[i].name;
    input.maxLength = 40;
    input.setAttribute("aria-label", "View name");
    tab.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      if (keep) this.rename(i, input.value);
      else this.renderTabs();
    };
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation(); // typing must not trigger shortcuts
      if (ev.key === "Enter") finish(true);
      if (ev.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  }
}
