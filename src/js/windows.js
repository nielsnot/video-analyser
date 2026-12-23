// Separate windows: a view or a single scope in a window of its own, for
// example on a second screen.
//
// A separate window runs the same page with ?window=<label>. Its panels come
// from localStorage under its label; the main window starts and stops the
// source, the separate windows only show what the analysis produces.

const PREFIX = "videoAnalyser.window.";

/** The label of this window when it is a separate one, else null. */
export const detachedLabel = (() => {
  try {
    const label = new URLSearchParams(location.search).get("window");
    return label && /^scope-[a-z0-9-]+$/.test(label) ? label : null;
  } catch {
    return null;
  }
})();

export function readWindow(label) {
  try {
    const v = JSON.parse(localStorage.getItem(PREFIX + label) || "null");
    return v && Array.isArray(v.items) ? v : null;
  } catch {
    return null;
  }
}

export function writeWindow(label, value) {
  try {
    localStorage.setItem(PREFIX + label, JSON.stringify(value));
  } catch {
    // Without storage the window still opens with what it was given.
  }
}

const CLOSING_KEY = "videoAnalyser.closingApp";

/** The windows that were open when the app was closed last time. */
export function savedWindows() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(PREFIX)) continue;
      const label = key.slice(PREFIX.length);
      const v = readWindow(label);
      if (v && /^scope-[a-z0-9-]+$/.test(label)) out.push({ label, ...v });
    }
  } catch {
    // ignore
  }
  return out;
}

/**
 * Main window: open the separate windows of the last session again, where
 * they were. Called once at start.
 */
export function restoreWindows(app) {
  try {
    localStorage.removeItem(CLOSING_KEY);
  } catch {
    // ignore
  }
  const WW = window.__TAURI__ && window.__TAURI__.webviewWindow && window.__TAURI__.webviewWindow.WebviewWindow;
  for (const w of savedWindows()) {
    // Still open (e.g. the main window was reloaded): leave it.
    Promise.resolve(WW && WW.getByLabel ? WW.getByLabel(w.label) : null)
      .catch(() => null)
      .then((existing) => {
        if (!existing) openWindow(app, w.title, w.items, { label: w.label, bounds: w.bounds });
      });
  }
}

/** Main window: the app is closing, so the separate windows stay remembered. */
export function markAppClosing() {
  try {
    localStorage.setItem(CLOSING_KEY, String(Date.now()));
  } catch {
    // ignore
  }
}

/**
 * Separate window: remember where it is, and forget it when the person
 * closes it (but not when it closes because the app quits).
 */
export function trackWindow(label) {
  const tauri = window.__TAURI__;
  const win = tauri && tauri.window && tauri.window.getCurrentWindow && tauri.window.getCurrentWindow();
  const save = async () => {
    if (!win) return;
    try {
      const pos = await win.outerPosition();
      const size = await win.innerSize();
      const scale = await win.scaleFactor();
      const v = readWindow(label);
      if (!v) return;
      v.bounds = { x: pos.x / scale, y: pos.y / scale, width: size.width / scale, height: size.height / scale };
      writeWindow(label, v);
    } catch {
      // Position not available: it opens at the default place.
    }
  };
  let timer = null;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  if (win) {
    win.onMoved?.(later).catch?.(() => {});
    win.onResized?.(later).catch?.(() => {});
  }
  setTimeout(save, 1000);
  window.addEventListener("beforeunload", () => {
    let closing = 0;
    try {
      closing = Number(localStorage.getItem(CLOSING_KEY)) || 0;
    } catch {
      // ignore
    }
    if (Date.now() - closing > 3000) {
      try {
        localStorage.removeItem(PREFIX + label);
      } catch {
        // ignore
      }
    }
  });
}

let counter = 0;

/**
 * Open a separate window with these panels.
 * @param title  shown in the window's title bar
 * @param items  layout items, as Layout.serialize() gives them
 */
export function openWindow(app, title, items, { width = 960, height = 620, label = null, bounds = null } = {}) {
  label = label || `scope-${Date.now().toString(36)}-${(counter++).toString(36)}`;
  writeWindow(label, { title, items: JSON.parse(JSON.stringify(items)), bounds });
  if (bounds) ({ width, height } = bounds);
  const url = `index.html?window=${label}`;
  const fullTitle = `${title} \u2013 Video Analyser`;
  const tauri = window.__TAURI__;
  if (tauri && tauri.webviewWindow && tauri.webviewWindow.WebviewWindow) {
    const where = bounds ? { x: bounds.x, y: bounds.y } : {};
    const w = new tauri.webviewWindow.WebviewWindow(label, { url, title: fullTitle, width, height, minWidth: 320, minHeight: 240, ...where });
    w.once("tauri://error", (e) => {
      app.notify(`Could not open a separate window: ${(e && e.payload) || e}`, { error: true });
    });
  } else {
    window.open(url, label, `width=${width},height=${height}`);
  }
}
