// A row of buttons drawn inside a scope: "Store" keeps the current values,
// and every stored set gets a chip (A, B, C, ...). It is called "Store", not
// "Snapshot", because the toolbar's Snapshot is a different thing (a whole
// frame used as the pink reference in every scope). Clicking a chip compares
// the live values with it, clicking it again stops comparing, right-clicking
// removes it. Used by the faces and colour chart scopes.

import { COLORS, font, TEXT } from "./common.js";

const MAX_SNAPS = 8;

export class SnapStrip {
  constructor() {
    this.snaps = [];
    this.selected = -1;
    this.hits = [];
    this.next = 0;
  }

  /** The snap being compared with, or null. */
  get current() {
    return this.selected >= 0 ? this.snaps[this.selected] || null : null;
  }

  /** Store a snap (an object with the values to compare) and compare with it. */
  add(data) {
    const letter = String.fromCharCode(65 + (this.next++ % 26));
    const t = new Date();
    const time = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}`;
    this.snaps.push({ ...data, letter, time });
    if (this.snaps.length > MAX_SNAPS) this.snaps.shift();
    this.selected = this.snaps.length - 1;
    return letter;
  }

  clear() {
    this.snaps = [];
    this.selected = -1;
    this.next = 0;
  }

  /**
   * Draw the strip with its left edge at x and its top at y; returns its height.
   * `extras` are buttons drawn before the Store button: [{ id, label, active }].
   */
  draw(ctx, x, y, width, dpr, canSnap, extras = [], storeLabel = "Store") {
    const h = 22 * dpr * TEXT.scale;
    this.hits = [];
    ctx.save();
    ctx.font = font(dpr, 11);
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    let cx = x;
    const button = (label, w, kind, index, active, disabled) => {
      ctx.fillStyle = active ? "#e6e6df" : "rgba(255,255,255,0.08)";
      ctx.strokeStyle = active ? "#e6e6df" : "rgba(255,255,255,0.22)";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.roundRect(cx + 0.5, y + 0.5, w, h, 4 * dpr);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = active ? "#111" : disabled ? "rgba(255,255,255,0.35)" : "#e6e6df";
      ctx.fillText(label, cx + w / 2, y + h / 2 + 0.5);
      if (!disabled) this.hits.push({ x: cx, y, w, h, kind, index });
      cx += w + 5 * dpr;
    };
    for (const ex of extras) {
      const w = ctx.measureText(ex.label).width + 16 * dpr;
      button(ex.label, w, `extra:${ex.id}`, -1, !!ex.active, false);
    }
    button(storeLabel, ctx.measureText(storeLabel).width + 18 * dpr, "snap", -1, false, !canSnap);
    for (let i = 0; i < this.snaps.length; i++) {
      const s = this.snaps[i];
      const label = width - (cx - x) > 90 * dpr ? `${s.letter}  ${s.time}` : s.letter;
      const w = Math.max(24 * dpr, ctx.measureText(label).width + 14 * dpr);
      if (cx + w > x + width) break;
      button(label, w, "chip", i, i === this.selected, false);
    }
    if (!this.snaps.length && width > 200 * dpr) {
      ctx.textAlign = "left";
      ctx.fillStyle = COLORS.label;
      ctx.fillText("Store the values to compare later", cx + 2 * dpr, y + h / 2);
    }
    ctx.restore();
    return h;
  }

  /**
   * Handle a pointer event from the scope. `onSnap` is called for the Store
   * button. Returns true when the event was used.
   */
  pointer(kind, e, onSnap, onExtra = () => {}) {
    if (kind !== "down" && kind !== "contextmenu") return false;
    const hit = this.hits.find((b) => e.x >= b.x && e.x <= b.x + b.w && e.y >= b.y && e.y <= b.y + b.h);
    if (!hit) return false;
    if (kind === "contextmenu") {
      if (hit.kind !== "chip") return false;
      this.snaps.splice(hit.index, 1);
      if (this.selected === hit.index) this.selected = -1;
      else if (this.selected > hit.index) this.selected--;
      return true;
    }
    if (e.button !== 0) return false;
    if (hit.kind === "snap") onSnap();
    else if (hit.kind.startsWith("extra:")) onExtra(hit.kind.slice(6));
    else this.selected = this.selected === hit.index ? -1 : hit.index;
    return true;
  }
}

/** "+1.2" / "−0.4" with a real minus sign. */
export const signed = (v, digits = 1) => `${v >= 0 ? "+" : "\u2212"}${Math.abs(v).toFixed(digits)}`;
