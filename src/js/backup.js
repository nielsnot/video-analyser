// Backup and restore of everything the app remembers: settings, views and
// their scopes, the layout library, pins, false colour legends and the recording options. The
// backup is a JSON file; restoring it replaces those and reloads the window.

const KEYS = [
  "videoAnalyser.settings.v1",
  "videoAnalyser.views.v1",
  "videoAnalyser.layoutLibrary.v1",
  "videoAnalyser.pins.v1",
  "videoAnalyser.falseLegends.v1",
  "videoAnalyser.recording.v1",
];
const FORMAT = 1;

export function makeBackup(version = "") {
  const data = {};
  for (const key of KEYS) {
    try {
      const v = localStorage.getItem(key);
      if (v != null) data[key] = JSON.parse(v);
    } catch {
      // A damaged entry is left out.
    }
  }
  return JSON.stringify({ app: "Video Analyser", format: FORMAT, version, created: new Date().toISOString(), data }, null, 2);
}

/** Restore a backup. Returns how many parts were restored; throws with a readable reason. */
export function restoreBackup(text) {
  let b;
  try {
    b = JSON.parse(text);
  } catch {
    throw new Error("This is not a Video Analyser backup (not JSON).");
  }
  if (!b || b.app !== "Video Analyser" || typeof b.data !== "object" || !b.data) throw new Error("This is not a Video Analyser backup.");
  if (b.format > FORMAT) throw new Error("This backup is from a newer version of Video Analyser.");
  const entries = Object.entries(b.data).filter(([k]) => KEYS.includes(k));
  if (!entries.length) throw new Error("The backup holds no settings.");
  for (const [k, v] of entries) localStorage.setItem(k, JSON.stringify(v));
  return entries.length;
}
