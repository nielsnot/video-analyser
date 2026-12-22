// Regions of interest and the qualifier: limit what the scopes measure.
//
// Regions are rectangles and ellipses drawn on a picture panel, stored in
// normalised picture coordinates (0..1). The qualifier keeps pixels within a
// hue, saturation and luma range. Both are sent to the backend, which then
// analyses only the selected pixels.

import { pctToCode } from "./scopes/common.js";

export const DEFAULT_QUALIFIER = {
  enabled: false,
  hueLo: 0,
  hueHi: 360,
  satLo: 0,
  satHi: 150,
  yLo: -7,
  yHi: 109,
};

export class Selection {
  constructor(invoke, onChange) {
    this.invoke = invoke;
    this.onChange = onChange;
    this.shapes = [];
    this.qualifier = { ...DEFAULT_QUALIFIER };
    this.tool = "none"; // "none" | "rect" | "ellipse"
    this.draft = null; // shape being drawn
  }

  get active() {
    return this.shapes.length > 0 || this.qualifier.enabled;
  }

  setTool(tool) {
    if (tool !== this.tool && this.draft && this.draft.polygon) this.draft = null;
    this.tool = tool;
    this.onChange();
  }

  addShape(shape) {
    this.shapes.push(shape);
    this.send();
  }

  removeShapeAt(x, y) {
    // Remove the most recent shape containing the point.
    for (let i = this.shapes.length - 1; i >= 0; i--) {
      if (contains(this.shapes[i], x, y)) {
        this.shapes.splice(i, 1);
        this.send();
        return true;
      }
    }
    return false;
  }

  /** Close the polygon being drawn (three corners or more) and use it. */
  finishPolygon() {
    const d = this.draft;
    this.draft = null;
    if (!d || !d.polygon) return false;
    const pts = d.polygon.map(([x, y]) => [x, y]);
    if (pts.length < 3) {
      this.onChange();
      return false;
    }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    this.addShape({ polygon: pts, ellipse: false, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    return true;
  }

  /** Keys while drawing a polygon: Enter closes, Backspace undoes a corner, Esc cancels. */
  polygonKey(key) {
    const d = this.draft;
    if (!d || !d.polygon) return false;
    if (key === "Enter") this.finishPolygon();
    else if (key === "Backspace") {
      d.polygon.pop();
      if (!d.polygon.length) this.draft = null;
      this.onChange();
    } else if (key === "Escape") {
      this.draft = null;
      this.onChange();
    } else return false;
    return true;
  }

  clearShapes() {
    this.shapes = [];
    this.send();
  }

  setQualifier(patch) {
    Object.assign(this.qualifier, patch);
    this.send();
  }

  resetQualifier() {
    this.qualifier = { ...DEFAULT_QUALIFIER };
    this.send();
  }

  send() {
    const q = this.qualifier;
    const selection = {
      shapes: this.shapes.filter((s) => !s.polygon).map((s) => ({ ellipse: s.ellipse, x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 })),
      polygons: this.shapes.filter((s) => s.polygon).map((s) => s.polygon),
      qualifier: q.enabled
        ? {
            hueLo: Number(q.hueLo),
            hueHi: Number(q.hueHi),
            satLo: Number(q.satLo),
            satHi: Number(q.satHi),
            yLo: Math.max(0, Math.round(pctToCode(Number(q.yLo)))),
            yHi: Math.min(1023, Math.round(pctToCode(Number(q.yHi)))),
          }
        : null,
    };
    this.invoke("set_selection", { selection }).catch((e) => console.error(e));
    this.onChange();
  }
}

function contains(s, x, y) {
  if (s.polygon) {
    // Even-odd, like the analysis.
    let inside = false;
    const p = s.polygon;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
    }
    return inside;
  }
  const [x0, x1] = [Math.min(s.x0, s.x1), Math.max(s.x0, s.x1)];
  const [y0, y1] = [Math.min(s.y0, s.y1), Math.max(s.y0, s.y1)];
  if (!s.ellipse) return x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  if (!rx || !ry) return false;
  return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
}

/** What Faces only can measure, as named in the interface. */
export const PARTS = { skin: "Skin (the faces)", hair: "Hair", clothing: "Clothing", background: "Background (all but the people)" };

/**
 * The regions Faces only measures for a part of the people, from the face
 * boxes. Same proportions as the analysis (selection.rs, person_regions).
 */
export function personRegions(faces, part) {
  const c = (v) => Math.max(0, Math.min(1, v));
  if (part === "hair") return faces.map(({ x, y, w, h }) => ({ ellipse: true, x0: x + 0.04 * w, y0: c(y - 0.42 * h), x1: x + 0.96 * w, y1: y + 0.06 * h }));
  if (part === "clothing") {
    return faces
      .map(({ x, y, w, h }) => ({ ellipse: false, x0: c(x - 0.55 * w), y0: c(y + 1.3 * h), x1: c(x + 1.55 * w), y1: c(y + 2.8 * h) }))
      .filter((s) => s.y1 > s.y0 && s.x1 > s.x0);
  }
  if (part === "background") {
    const pts = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
    const people = [];
    for (const { x, y, w, h } of faces) {
      const x0 = c(x - 0.7 * w), x1 = c(x + 1.7 * w), y0 = c(y - 0.5 * h);
      pts.push([x0, y0], [x0, 1], [x1, 1], [x1, y0], [x0, y0], [0, 0]);
      people.push({ ellipse: false, x0, y0, x1, y1: 1 });
    }
    // Outline only the people that are left out, not the joins of the outline.
    return faces.length ? [{ polygon: pts, ellipse: false, x0: 0, y0: 0, x1: 1, y1: 1, outline: people }] : [];
  }
  return faces.map(({ x, y, w, h }) => ({ ellipse: true, x0: x, y0: y, x1: x + w, y1: y + h }));
}

/** Draw region outlines (and dim everything outside them) over a picture rect. */
export function drawRegions(ctx, rect, selection, dpr) {
  const shapes = selection.draft ? [...selection.shapes, selection.draft] : selection.shapes;
  if (!shapes.length) return;
  const path = (s) => {
    if (s.polygon) {
      const p = new Path2D();
      const pts = s === selection.draft && s.cursor ? [...s.polygon, s.cursor] : s.polygon;
      pts.forEach(([x, y], i) => (i ? p.lineTo : p.moveTo).call(p, rect.x + x * rect.w, rect.y + y * rect.h));
      if (s !== selection.draft) p.closePath();
      return p;
    }
    const x0 = rect.x + Math.min(s.x0, s.x1) * rect.w;
    const x1 = rect.x + Math.max(s.x0, s.x1) * rect.w;
    const y0 = rect.y + Math.min(s.y0, s.y1) * rect.h;
    const y1 = rect.y + Math.max(s.y0, s.y1) * rect.h;
    const p = new Path2D();
    if (s.ellipse) p.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.max(0.5, (x1 - x0) / 2), Math.max(0.5, (y1 - y0) / 2), 0, 0, Math.PI * 2);
    else p.rect(x0, y0, x1 - x0, y1 - y0);
    return p;
  };
  ctx.save();
  // Dim the area that is not measured.
  const outside = new Path2D();
  outside.rect(rect.x, rect.y, rect.w, rect.h);
  for (const s of selection.shapes) outside.addPath(path(s));
  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  if (selection.shapes.length) ctx.fill(outside, "evenodd");
  for (const s of shapes.flatMap((x) => x.outline || [x])) {
    const p = path(s);
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.stroke(p);
    ctx.lineWidth = 1.25 * dpr;
    ctx.strokeStyle = "#ffffff";
    ctx.setLineDash(s === selection.draft ? [] : [6 * dpr, 4 * dpr]);
    ctx.stroke(p);
    ctx.setLineDash([]);
  }
  // Corners of the polygon being drawn; the first one closes it.
  const d = selection.draft;
  if (d && d.polygon) {
    d.polygon.forEach(([x, y], i) => {
      ctx.beginPath();
      ctx.arc(rect.x + x * rect.w, rect.y + y * rect.h, (i === 0 ? 4.5 : 3) * dpr, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? "#ffffff" : "rgba(255,255,255,0.8)";
      ctx.fill();
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.stroke();
    });
  }
  ctx.restore();
}

/** Wire up the toolbar controls and the qualifier sheet. */
export function bindSelectionControls(sel, el) {
  const rectBtn = el("tool-rect");
  const ellipseBtn = el("tool-ellipse");
  const polyBtn = el("tool-polygon");
  const clearBtn = el("clear-regions");
  const qualBtn = el("qualifier-toggle");
  const sheet = el("qualifier-sheet");
  const toolBtns = [rectBtn, ellipseBtn, polyBtn];
  for (const b of toolBtns) b.dataset.title = b.title;

  const sync = () => {
    const editing = document.body.classList.contains("editing");
    const facesOnly = document.body.classList.contains("faces-only");
    rectBtn.setAttribute("aria-pressed", String(sel.tool === "rect"));
    ellipseBtn.setAttribute("aria-pressed", String(sel.tool === "ellipse"));
    polyBtn.setAttribute("aria-pressed", String(sel.tool === "polygon"));
    for (const b of toolBtns) b.disabled = editing || facesOnly;
    for (const b of toolBtns) {
      b.title = editing
        ? "Not available while editing the layout"
        : facesOnly
          ? "Not used while measuring faces only"
          : b.dataset.title || b.title;
    }
    clearBtn.disabled = editing || facesOnly || sel.shapes.length === 0;
    qualBtn.setAttribute("aria-pressed", String(sel.qualifier.enabled));
    for (const input of sheet.querySelectorAll("[data-q]")) {
      const key = input.dataset.q;
      if (input.type === "checkbox") input.checked = !!sel.qualifier[key];
      else if (document.activeElement !== input) input.value = sel.qualifier[key];
    }
  };
  sel.sync = sync;

  rectBtn.addEventListener("click", () => sel.setTool(sel.tool === "rect" ? "none" : "rect"));
  ellipseBtn.addEventListener("click", () => sel.setTool(sel.tool === "ellipse" ? "none" : "ellipse"));
  polyBtn.addEventListener("click", () => sel.setTool(sel.tool === "polygon" ? "none" : "polygon"));
  clearBtn.addEventListener("click", () => sel.clearShapes());
  // Opening and closing the sheet is handled with the other sheets (tools.js).
  el("qualifier-reset").addEventListener("click", () => sel.resetQualifier());
  for (const input of sheet.querySelectorAll("[data-q]")) {
    input.addEventListener("change", () => {
      const key = input.dataset.q;
      sel.setQualifier({ [key]: input.type === "checkbox" ? input.checked : Number(input.value) });
    });
  }
  sync();
}
