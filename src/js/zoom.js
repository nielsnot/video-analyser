// Zoom and pan for the picture panel. The panel keeps its zoom in its state
// (not saved): k is the magnification, (cx, cy) the centre of the view in
// fractions of the picture. While zoomed in, the backend sends a sharp
// cut-out of the visible part at full resolution (MASK.ZOOM).

export const MAX_ZOOM = 16;
const STEPS = [1, 2, 4, 8];

export const isZoomed = (z) => !!z && z.k > 1.001;

function clampCentre(z) {
  const half = 0.5 / z.k;
  z.cx = Math.max(half, Math.min(1 - half, z.cx));
  z.cy = Math.max(half, Math.min(1 - half, z.cy));
  return z;
}

/** The picture rect on screen after zooming `outer` (the unzoomed rect). */
export function zoomedRect(outer, z) {
  if (!isZoomed(z)) return outer;
  const w = outer.w * z.k, h = outer.h * z.k;
  return { x: outer.x + outer.w / 2 - z.cx * w, y: outer.y + outer.h / 2 - z.cy * h, w, h };
}

/** The visible part of the picture, [x0, y0, x1, y1] in fractions. */
export function visibleRect(z) {
  if (!isZoomed(z)) return [0, 0, 1, 1];
  const half = 0.5 / z.k;
  return [z.cx - half, z.cy - half, z.cx + half, z.cy + half];
}

/** Zoom by `factor`, keeping the picture point (nx, ny) where it is on screen. */
export function zoomAround(z, factor, nx, ny) {
  const k = Math.max(1, Math.min(MAX_ZOOM, z.k * factor));
  const out = { k, cx: nx - ((nx - z.cx) * z.k) / k, cy: ny - ((ny - z.cy) * z.k) / k };
  return clampCentre(out);
}

/**
 * Where a zoom step without a mouse position goes: the followed or largest
 * face, otherwise the upper third of the picture, where a head usually is.
 */
export function zoomAnchor(app) {
  const f = app.faces && app.faces.current && app.faces.current();
  if (f) return [f.x + f.w / 2, f.y + f.h / 2];
  return [0.5, 1 / 3];
}

/** The next step of 1×, 2×, 4×, 8×, around the anchor. */
export function nextStep(z, app) {
  const k = z ? z.k : 1;
  const next = STEPS.find((s) => s > k + 0.01) || 1;
  if (next === 1) return { k: 1, cx: 0.5, cy: 0.5 };
  const [ax, ay] = zoomAnchor(app);
  return clampCentre({ k: next, cx: ax, cy: ay });
}

export function pan(z, start, dx, dy, outer) {
  return clampCentre({ k: z.k, cx: start.cx - dx / (outer.w * z.k), cy: start.cy - dy / (outer.h * z.k) });
}

let pending = null;
let last = "";

/** Tell the backend which part to cut out (coalesced to one call per frame). */
export function sendZoom(app, z) {
  const r = visibleRect(z);
  // A little margin, so panning shows sharp pixels right away.
  const m = (r[2] - r[0]) * 0.1;
  const rect = [Math.max(0, r[0] - m), Math.max(0, r[1] - m), Math.min(1, r[2] + m), Math.min(1, r[3] + m)];
  const key = rect.map((v) => v.toFixed(4)).join(",");
  if (key === last) return;
  last = key;
  if (pending) return;
  pending = requestAnimationFrame(() => {
    pending = null;
    const [x0, y0, x1, y1] = last.split(",").map(Number);
    app.invoke("set_zoom", { x0, y0, x1, y1 }).catch(() => {});
  });
}
