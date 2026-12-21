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
      shapes: this.shapes.map((s) => ({ ellipse: s.ellipse, x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 })),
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
  const [x0, x1] = [Math.min(s.x0, s.x1), Math.max(s.x0, s.x1)];
  const [y0, y1] = [Math.min(s.y0, s.y1), Math.max(s.y0, s.y1)];
  if (!s.ellipse) return x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  if (!rx || !ry) return false;
  return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
}

/** Draw region outlines (and dim everything outside them) over a picture rect. */
export function drawRegions(ctx, rect, selection, dpr) {
  const shapes = selection.draft ? [...selection.shapes, selection.draft] : selection.shapes;
  if (!shapes.length) return;
  const path = (s) => {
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
  for (const s of shapes) {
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
  ctx.restore();
}

/** Wire up the toolbar controls and the qualifier sheet. */
export function bindSelectionControls(sel, el) {
  const rectBtn = el("tool-rect");
  const ellipseBtn = el("tool-ellipse");
  const clearBtn = el("clear-regions");
  const qualBtn = el("qualifier-toggle");
  const sheet = el("qualifier-sheet");
  for (const b of [rectBtn, ellipseBtn]) b.dataset.title = b.title;

  const sync = () => {
    const editing = document.body.classList.contains("editing");
    const facesOnly = document.body.classList.contains("faces-only");
    rectBtn.setAttribute("aria-pressed", String(sel.tool === "rect"));
    ellipseBtn.setAttribute("aria-pressed", String(sel.tool === "ellipse"));
    rectBtn.disabled = editing || facesOnly;
    ellipseBtn.disabled = editing || facesOnly;
    for (const b of [rectBtn, ellipseBtn]) {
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
