// A tiny 3D camera for the 3D scopes: orbit with the mouse, zoom with the
// wheel, pan with Shift + drag. Points are splatted into an image buffer.

import { COLORS, font } from "./common.js";

export function camera(state, defaults = {}) {
  if (!state.cam) state.cam = { yaw: defaults.yaw ?? -35, pitch: defaults.pitch ?? 22, zoom: 1, panX: 0, panY: 0 };
  return state.cam;
}

/** Project a point in the unit cube (-0.5 .. 0.5 per axis, y up) to the screen. */
export function projector(cam, w, h) {
  const ry = (cam.yaw * Math.PI) / 180, rx = (cam.pitch * Math.PI) / 180;
  const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
  const scale = Math.min(w, h) * 0.62 * cam.zoom;
  const ox = w / 2 + cam.panX, oy = h / 2 + cam.panY;
  return (x, y, z) => {
    const x1 = x * cy - z * sy;
    const z1 = x * sy + z * cy;
    const y2 = y * cx - z1 * sx;
    const z2 = y * sx + z1 * cx;
    const p = 2.6 / (2.6 + z2); // mild perspective
    return [ox + x1 * scale * p, oy - y2 * scale * p, z2];
  };
}

/** Pointer handling shared by the 3D scopes. Returns true when handled. */
export function orbit(kind, e, state) {
  const cam = state.cam;
  if (!cam) return false;
  if (kind === "wheel") {
    cam.zoom = Math.max(0.3, Math.min(6, cam.zoom * Math.exp(-e.ev.deltaY * 0.0015)));
    return true;
  }
  if (kind === "reset") {
    Object.assign(cam, { yaw: -35, pitch: 22, zoom: 1, panX: 0, panY: 0 });
    return true;
  }
  if (kind === "down" && e.button === 0) {
    state.drag = { x: e.x, y: e.y, pan: e.shift };
    return true;
  }
  if (!state.drag) return false;
  const dx = e.x - state.drag.x, dy = e.y - state.drag.y;
  state.drag.x = e.x;
  state.drag.y = e.y;
  if (state.drag.pan) {
    cam.panX += dx;
    cam.panY += dy;
  } else {
    cam.yaw += dx * 0.4;
    cam.pitch = Math.max(-89, Math.min(89, cam.pitch + dy * 0.4));
  }
  if (kind === "up") state.drag = null;
  return true;
}

/** Additive point buffer, drawn as an image. */
export class Splat {
  begin(w, h) {
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx = this.canvas.getContext("2d");
      this.image = this.ctx.createImageData(w, h);
      this.acc = new Float32Array(w * h * 3);
    }
    this.acc.fill(0);
    this.w = w;
    this.h = h;
  }
  add(x, y, r, g, b, size = 1) {
    const xi = Math.round(x), yi = Math.round(y);
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const px = xi + dx, py = yi + dy;
        if (px < 0 || py < 0 || px >= this.w || py >= this.h) continue;
        const k = (py * this.w + px) * 3;
        this.acc[k] += r;
        this.acc[k + 1] += g;
        this.acc[k + 2] += b;
      }
    }
  }
  end(gain = 1) {
    const d = this.image.data, a = this.acc;
    for (let i = 0, o = 0; i < a.length; i += 3, o += 4) {
      const r = a[i] * gain, g = a[i + 1] * gain, b = a[i + 2] * gain;
      const m = Math.max(r, g, b);
      if (m <= 0) {
        d[o + 3] = 0;
        continue;
      }
      d[o] = Math.min(255, r);
      d[o + 1] = Math.min(255, g);
      d[o + 2] = Math.min(255, b);
      d[o + 3] = 255;
    }
    this.ctx.putImageData(this.image, 0, 0);
    return this.canvas;
  }
}

/** Draw a line between two 3D points. */
export function line3(ctx, P, a, b, style, width = 1) {
  const p = P(...a), q = P(...b);
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  ctx.lineTo(q[0], q[1]);
  ctx.stroke();
}

export function label3(ctx, P, pos, text, dpr, color = COLORS.label) {
  const [x, y] = P(...pos);
  ctx.fillStyle = color;
  ctx.font = font(dpr, 10);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
}

export const HINT = "Drag to rotate, Shift + drag to move, scroll to zoom; Reset (in the bar at the bottom while hovering) goes back to the starting view";
