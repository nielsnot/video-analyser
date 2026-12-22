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

/** Forget the windows of an earlier session (they close with the app). */
export function forgetWindows() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

let counter = 0;

/**
 * Open a separate window with these panels.
 * @param title  shown in the window's title bar
 * @param items  layout items, as Layout.serialize() gives them
 */
export function openWindow(app, title, items, { width = 960, height = 620 } = {}) {
  const label = `scope-${Date.now().toString(36)}-${(counter++).toString(36)}`;
  writeWindow(label, { title, items: JSON.parse(JSON.stringify(items)) });
  const url = `index.html?window=${label}`;
  const fullTitle = `${title} \u2013 Video Analyser`;
  const tauri = window.__TAURI__;
  if (tauri && tauri.webviewWindow && tauri.webviewWindow.WebviewWindow) {
    const w = new tauri.webviewWindow.WebviewWindow(label, { url, title: fullTitle, width, height, minWidth: 320, minHeight: 240 });
    w.once("tauri://error", (e) => {
      app.notify(`Could not open a separate window: ${(e && e.payload) || e}`, { error: true });
    });
  } else {
    window.open(url, label, `width=${width},height=${height}`);
  }
}
