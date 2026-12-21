// Face and skin analysis: close-up, face levels, hue against the skin tone
// line, scene levels and written advice. Faces come from the face detector
// in the backend (YuNet, see facetrack.js): the one you clicked is followed,
// here or in the Picture panel. Only the skin is measured: inside the face's
// oval, skin-coloured pixels, without the eyes and the mouth. Without face
// detection (the browser preview) it falls back to skin-coloured areas.
// Snaps store the values (and a picture of the face) to compare later.

import { MASK } from "../frame.js";
import { COLORS, fitCanvas, font, drawMessage, idleText, matrixIdFromName, previewCanvasOf, wrapText, TEXT } from "./common.js";
import { hueAngle, angleDiff } from "../samples.js";
import { fullSaturation } from "./vectorscope.js";
import { SnapStrip, signed } from "./snapstrip.js";

const SKIN_ANGLE = 123;
const BLOCK = 8; // preview pixels per detection block
const pct = (y) => ((y - 64) / 876) * 100;

function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))))];
}

/** Connected areas of skin-coloured blocks, as boxes in preview pixels, largest first. */
function skinAreas(isSkin, W, H) {
  const bw = Math.ceil(W / BLOCK), bh = Math.ceil(H / BLOCK);
  const blocks = new Uint8Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let n = 0, skin = 0;
      for (let y = by * BLOCK; y < Math.min(H, (by + 1) * BLOCK); y++) {
        for (let x = bx * BLOCK; x < Math.min(W, (bx + 1) * BLOCK); x++) {
          n++;
          skin += isSkin[y * W + x];
        }
      }
      blocks[by * bw + bx] = skin >= n * 0.5 ? 1 : 0;
    }
  }
  const seen = new Uint8Array(bw * bh);
  const found = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i] || seen[i]) continue;
    const stack = [i];
    seen[i] = 1;
    let count = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    while (stack.length) {
      const k = stack.pop();
      const bx = k % bw, by = (k - bx) / bw;
      count++;
      x0 = Math.min(x0, bx); x1 = Math.max(x1, bx); y0 = Math.min(y0, by); y1 = Math.max(y1, by);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = bx + dx, ny = by + dy;
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
        const j = ny * bw + nx;
        if (blocks[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (count >= Math.max(2, bw * bh * 0.003)) found.push({ count, x0, y0, x1, y1 });
  }
  found.sort((a, b) => b.count - a.count);
  // One block of margin around each area.
  return found.map((a) => ({
    count: a.count,
    x0: Math.max(0, (a.x0 - 1) * BLOCK),
    y0: Math.max(0, (a.y0 - 1) * BLOCK),
    x1: Math.min(W, (a.x1 + 2) * BLOCK),
    y1: Math.min(H, (a.y1 + 2) * BLOCK),
  }));
}

const overlap = (a, b) => {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter);
};
const centre = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

/**
 * Follow a face: pick the skin area that overlaps the followed box most (or
 * lies closest to it), and move the box there smoothly so it doesn't jitter.
 * After about a second without a match it lets go and takes the largest area.
 */
function follow(state, areas, W) {
  const t = state.track;
  if (t) {
    let best = null, score = 0;
    for (const a of areas) {
      let sc = overlap(a, t);
      if (sc <= 0) {
        const [ax, ay] = centre(a), [tx, ty] = centre(t);
        const d = Math.hypot(ax - tx, ay - ty) / W;
        sc = d < 0.15 ? 0.01 * (1 - d / 0.15) : 0;
      }
      if (sc > score) { score = sc; best = a; }
    }
    if (best) {
      const k = 0.35;
      for (const key of ["x0", "y0", "x1", "y1"]) t[key] += (best[key] - t[key]) * k;
      state.lost = 0;
      return t;
    }
    if (++state.lost < 25) return t;
    state.track = null;
  }
  if (!areas.length) return null;
  state.track = { x0: areas[0].x0, y0: areas[0].y0, x1: areas[0].x1, y1: areas[0].y1 };
  state.lost = 0;
  return state.track;
}

/** Whether the detector's faces are used (else skin-coloured areas). */
function usesDetector(s, app) {
  return (s.source === "follow" || s.source === "auto") && !!(app.faces && app.faces.available);
}

/**
 * Test for the skin of a detected face: inside the oval of its box, not on
 * the eyes (circles around them) and not on the mouth (an oval between its
 * corners). Coordinates in preview pixels.
 */
function skinAreaTest(box, lm) {
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const rx = (box.x1 - box.x0) / 2, ry = (box.y1 - box.y0) / 2;
  const fw = box.x1 - box.x0, fh = box.y1 - box.y0;
  const eyeR2 = (fw * 0.13) ** 2;
  const [eye1, eye2, , m1, m2] = lm;
  const mx = (m1[0] + m2[0]) / 2, my = (m1[1] + m2[1]) / 2;
  const mrx = Math.hypot(m2[0] - m1[0], m2[1] - m1[1]) / 2 + fw * 0.06, mry = fh * 0.08;
  return (x, y) => {
    if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1) return false;
    if ((x - eye1[0]) ** 2 + (y - eye1[1]) ** 2 < eyeR2) return false;
    if ((x - eye2[0]) ** 2 + (y - eye2[1]) ** 2 < eyeR2) return false;
    if (((x - mx) / mrx) ** 2 + ((y - my) / mry) ** 2 < 1) return false;
    return true;
  };
}

function advice(face, scene, detected) {
  const out = [];
  if (!face) {
    return [detected
      ? "No face found. Faces are found from about 10 pixels in the preview; for a face seen from the side or far away, draw a region around it and choose \"First drawn region\"."
      : "No skin-coloured area found. Draw a region around the face and choose \"First drawn region\"."];
  }
  if (face.median < 35) out.push(`The face is dark (median ${face.median.toFixed(0)}%). Most presenters sit around 45–65%; consider more light or about ${Math.log2(55 / Math.max(face.median, 5)).toFixed(1)} stop more exposure.`);
  else if (face.median > 75) out.push(`The face is bright (median ${face.median.toFixed(0)}%). Consider about ${Math.log2(Math.max(face.median, 1) / 60).toFixed(1)} stop less exposure.`);
  else out.push(`Face exposure looks good (median ${face.median.toFixed(0)}%).`);
  if (face.clip > 1) out.push(`${face.clip.toFixed(1)}% of the face is above 95%: highlights on the skin are clipping or close to it.`);
  if (face.hueError < -6) out.push(`Skin leans towards red/magenta (${face.hueError.toFixed(0)}° from the skin line). Check white balance, or reduce red / add green.`);
  else if (face.hueError > 6) out.push(`Skin leans towards yellow/green (+${face.hueError.toFixed(0)}° from the skin line). Check white balance, or reduce green / yellow.`);
  else out.push("Skin hue is close to the skin tone line.");
  if (face.sat > 55) out.push(`Skin is very saturated (${face.sat.toFixed(0)}%). Consider lowering saturation.`);
  else if (face.sat < 12) out.push(`Skin is quite desaturated (${face.sat.toFixed(0)}%).`);
  if (scene.clip > 2) out.push(`${scene.clip.toFixed(1)}% of the whole picture is above 95%.`);
  if (scene.black > 15) out.push(`${scene.black.toFixed(0)}% of the picture is below 5%: shadows may be crushed.`);
  return out;
}

export default {
  id: "faces",
  name: "Faces",
  help: "Follows a face found by the face detector: click a head in the small picture or in the Picture panel to follow that one. Only the skin is measured: skin-coloured pixels inside the face's oval, without the eyes and the mouth. It can also use the largest face, the first region you drew, or (without face detection) a skin-coloured area. Shows a close-up, the face's luma (median and P10–P90), clipping on the skin, hue against the skin tone line, saturation, levels of the whole scene and written advice. Store keeps the values and a picture of the face as A, B, ...: click one to compare the live face with it side by side, click it again to stop, right-click to remove it. The followed face is also outlined on the Picture panel.",
  hint: (s) => (s.source === "follow" || s.source === "skin" ? "Click a head (here or in the Picture panel) to follow it · Store face: keep the values to compare" : "Store face: keep the values to compare"),
  // Face detection runs while this scope looks for faces.
  usesFaces: (s) => s.source === "follow" || s.source === "auto" || s.source === undefined,
  defaults: { source: "follow", advice: true, outline: true },
  options: [
    { key: "source", label: "Face", type: "select", choices: [["follow", "Follow a face (click a head to switch)"], ["auto", "Largest face, every frame"], ["region", "First drawn region"], ["skin", "Skin-coloured area (no face detection)"]] },
    { key: "outline", label: "Outline the face on the Picture panel", type: "check" },
    { key: "advice", label: "Show advice", type: "check" },
    { label: "Store keeps the face values and its picture as A, B, ...; click one to compare with it.", type: "heading" },
    { label: "Remove all stored faces", type: "action", run: (p, app) => { p.state.strip.clear(); app.dirty = true; } },
  ],

  pointer(kind, e, panel, app) {
    const st = panel.state;
    if (st.strip.pointer(kind, e, () => takeSnap(st, app))) return true;
    // A click in the small picture follows the skin area under the pointer.
    const t = st.thumb;
    if (kind === "down" && e.button === 0 && t && e.x >= t.x && e.x <= t.x + t.w && e.y >= t.y && e.y <= t.y + t.h) {
      const px = ((e.x - t.x) / t.w) * t.W, py = ((e.y - t.y) / t.h) * t.H;
      if (st.detected) {
        if (!app.faces.followAt(px / t.W, py / t.H)) return false;
        if (panel.settings.source !== "follow") {
          panel.settings.source = "follow";
          app.layout.settingsChanged(panel);
        }
        app.dirty = true;
        return true;
      }
      const hit = (st.areas || []).find((a) => px >= a.x0 && px <= a.x1 && py >= a.y0 && py <= a.y1);
      if (hit) {
        st.track = { x0: hit.x0, y0: hit.y0, x1: hit.x1, y1: hit.y1 };
        st.lost = 0;
        if (panel.settings.source !== "follow") {
          panel.settings.source = "follow";
          app.layout.settingsChanged(panel);
        }
        return true;
      }
    }
    return false;
  },

  needs() {
    return MASK.PREVIEW | MASK.PREVIEW_Y | MASK.PREVIEW_C;
  },

  create() {
    return { last: null, track: null, lost: 0, strip: new SnapStrip() };
  },

  /**
   * Runs for every new frame, however often the scope is drawn, so the face
   * is followed (and outlined on the picture) at the full frame rate.
   */
  onFrame(frame, s, state, app) {
    analyse(frame, s, state, app);
  },

  draw(canvas, frame, s, state, _isNew, app) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    const p = frame && frame.preview;
    if (!p || !frame.previewY || !frame.previewC) {
      drawMessage(ctx, w, h, dpr, idleText(frame));
      return;
    }
    if (state.analysed !== frame) analyse(frame, s, state, app);
    if (state.detected && app.faces.error) {
      drawMessage(ctx, w, h, dpr, `Face detection doesn't work: ${app.faces.error} Choose "Skin-coloured area" in the settings to follow skin instead.`);
      return;
    }
    const { W, H, box } = state;
    const face = state.last, scene = state.scene;

    // Layout: close-up on the left, scene thumbnail and numbers on the right.
    const right = Math.min(300 * dpr, w * 0.45);
    const L = TEXT.scale; // line spacing follows the text size
    const stripH = 22 * dpr * L;
    const area = { x: 8 * dpr, y: 8 * dpr, w: w - right - 16 * dpr, h: h - 24 * dpr - stripH };
    const src = previewCanvasOf(frame);
    state.src = src;
    const snap = state.strip.current;
    const fit = (img, sx, sy, sw, sh, aspect, a) => {
      const scale = Math.min(a.w / (sw * aspect), a.h / sh);
      const dw = sw * aspect * scale, dh = sh * scale;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, sx, sy, sw, sh, a.x + (a.w - dw) / 2, a.y + (a.h - dh) / 2, dw, dh);
    };
    const halves = snap
      ? [{ ...area, w: area.w / 2 - 3 * dpr }, { ...area, x: area.x + area.w / 2 + 3 * dpr, w: area.w / 2 - 3 * dpr }]
      : [null, area];
    if (snap) {
      fit(snap.image, 0, 0, snap.image.width, snap.image.height, snap.aspect, halves[0]);
    }
    if (box) {
      fit(src, box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, state.aspectFix, halves[1]);
    } else {
      ctx.fillStyle = "#111";
      ctx.fillRect(halves[1].x, halves[1].y, halves[1].w, halves[1].h);
    }
    if (snap) {
      ctx.font = font(dpr, 11);
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      for (const [label, a] of [[`Stored ${snap.letter}, ${snap.time}`, halves[0]], ["Now", halves[1]]]) {
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.fillRect(a.x, a.y, tw + 10 * dpr, 17 * dpr);
        ctx.fillStyle = "#f0f0ea";
        ctx.fillText(label, a.x + 5 * dpr, a.y + 3 * dpr);
      }
    }
    state.strip.draw(ctx, area.x, h - 8 * dpr - stripH, area.w, dpr, !!face, [], "Store face");

    // Thumbnail with the face box.
    const tx = w - right, tw = right - 8 * dpr, th = tw / (frame.width / frame.height || W / H);
    ctx.drawImage(src, tx, 8 * dpr, tw, th);
    state.thumb = { x: tx, y: 8 * dpr, w: tw, h: th, W, H };
    if (state.detected) {
      // The other faces, dashed: click one to follow it.
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = dpr;
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      for (const f of app.faces.list) {
        if (f.id === state.faceId) continue;
        ctx.strokeRect(tx + f.x * tw, 8 * dpr + f.y * th, f.w * tw, f.h * th);
      }
      ctx.setLineDash([]);
    } else if (s.source === "follow" || s.source === "skin") {
      // The other skin areas, dashed: click one to follow it.
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = dpr;
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      for (const a of (state.areas || []).slice(0, 6)) {
        if (box && overlap(a, box) > 0.3) continue;
        ctx.strokeRect(tx + (a.x0 / W) * tw, 8 * dpr + (a.y0 / H) * th, ((a.x1 - a.x0) / W) * tw, ((a.y1 - a.y0) / H) * th);
      }
      ctx.setLineDash([]);
    }
    if (box) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeRect(tx + (box.x0 / W) * tw, 8 * dpr + (box.y0 / H) * th, ((box.x1 - box.x0) / W) * tw, ((box.y1 - box.y0) / H) * th);
    }

    // Numbers.
    let y = 8 * dpr + th + 16 * dpr * L;
    const kept = snap && snap.face;
    // Everything below stops above the bottom edge instead of running off the panel.
    const bottom = h - 8 * dpr;
    const row = (label, value, warn = false, delta = null) => {
      if (y > bottom) return;
      ctx.font = font(dpr, 11);
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillStyle = COLORS.label;
      ctx.fillText(label, tx, y);
      ctx.textAlign = "right";
      ctx.fillStyle = warn ? COLORS.warn : "#e0e0e0";
      ctx.fillText(value, tx + tw - (kept ? 56 * dpr : 0), y);
      if (kept && delta != null && Number.isFinite(delta)) {
        ctx.fillStyle = COLORS.label;
        ctx.fillText(signed(delta), tx + tw, y);
      }
      y += 16 * dpr * L;
    };
    const heading = (text) => {
      if (y + 17 * dpr * L > bottom) {
        y = bottom + 1;
        return;
      }
      ctx.font = font(dpr, 11);
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "left";
      ctx.fillText(text, tx, y);
      y += 17 * dpr * L;
    };
    heading(`${s.source === "region" ? "Face (drawn region)" : s.source === "follow" ? "Face (followed)" : "Face (largest skin area)"}${kept ? `   vs. ${snap.letter}` : ""}`);
    if (face) {
      row("Luma, median", `${face.median.toFixed(1)}%`, face.median < 35 || face.median > 75, kept && face.median - kept.median);
      row("Luma, P10–P90", `${face.p10.toFixed(0)}–${face.p90.toFixed(0)}%`);
      row("Above 95%", `${face.clip.toFixed(1)}%`, face.clip > 1, kept && face.clip - kept.clip);
      row("Hue vs. skin line", `${face.hueError >= 0 ? "+" : "−"}${Math.abs(face.hueError).toFixed(1)}°`, Math.abs(face.hueError) > 6, kept && face.hueError - kept.hueError);
      row("Saturation", `${face.sat.toFixed(0)}%`, face.sat > 55, kept && face.sat - kept.sat);
    } else {
      row("No skin area found", "");
    }
    y += 6 * dpr;
    heading("Scene");
    const ks = snap && snap.scene;
    row("Median", `${scene.median.toFixed(0)}%`, false, ks && scene.median - ks.median);
    row("P10–P90", `${scene.p10.toFixed(0)}–${scene.p90.toFixed(0)}%`);
    row("P99", `${scene.p99.toFixed(0)}%`, scene.p99 > 100);
    row("Below 5%", `${scene.black.toFixed(1)}%`, scene.black > 15);
    row("Above 95%", `${scene.clip.toFixed(1)}%`, scene.clip > 2, ks && scene.clip - ks.clip);

    if (s.advice) {
      const items = advice(face, scene, state.detected);
      if (y + 60 * dpr * L < bottom) {
        // Room in the right-hand column.
        y += 6 * dpr;
        heading("Advice");
        ctx.font = font(dpr, 11);
        ctx.fillStyle = "#cfcfcf";
        ctx.textAlign = "left";
        for (const text of items) {
          for (const line of wrapText(ctx, text, tw)) {
            if (y > bottom) break;
            ctx.fillText(line, tx, y);
            y += 15 * dpr * L;
          }
          y += 4 * dpr;
        }
      } else {
        // No room there: the most important advice in a band over the bottom of the close-up.
        ctx.font = font(dpr, 11);
        const lines = items.flatMap((t) => wrapText(ctx, t, area.w - 16 * dpr)).slice(0, 3);
        const bandH = lines.length * 15 * dpr * L + 10 * dpr;
        const by = area.y + area.h - bandH;
        ctx.fillStyle = "rgba(0,0,0,0.7)";
        ctx.fillRect(area.x, by, area.w, bandH);
        ctx.fillStyle = "#e6e6df";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        lines.forEach((l, k) => ctx.fillText(l, area.x + 8 * dpr, by + 12 * dpr * L + k * 15 * dpr * L));
      }
    }
  },
};

/** Find and follow the face, and measure it and the whole scene. */
function analyse(frame, s, state, app) {
  const Yv = frame && frame.previewY, Cv = frame && frame.previewC;
  if (!frame || !frame.preview || !Yv || !Cv) return;
  const W = Yv.width, H = Yv.height, Y = Yv.values, C = Cv.values;
  const matrix = matrixIdFromName(app.status && app.status.matrix);
  const full = fullSaturation(matrix);

  // Skin classification per preview pixel.
  const isSkin = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const l = pct(Y[i]);
    if (l < 15 || l > 95) continue;
    const cb = C[i * 2], cr = C[i * 2 + 1];
    const sat = (Math.hypot(cb - 512, cr - 512) / full) * 100;
    if (sat < 8 || sat > 65) continue;
    if (Math.abs(angleDiff(hueAngle(cb, cr), SKIN_ANGLE)) <= 25) isSkin[i] = 1;
  }

  let box = null, landmarks = null;
  state.detected = usesDetector(s, app);
  if (s.source === "region") {
    const sh = app.selection.shapes[0];
    if (sh) box = { x0: Math.min(sh.x0, sh.x1) * W, x1: Math.max(sh.x0, sh.x1) * W, y0: Math.min(sh.y0, sh.y1) * H, y1: Math.max(sh.y0, sh.y1) * H };
  } else if (state.detected) {
    // Faces from the detector: the followed one, or the largest.
    const f = s.source === "auto" ? app.faces.list[0] : app.faces.current();
    state.areas = [];
    if (f) {
      box = { x0: Math.max(0, f.x * W), y0: Math.max(0, f.y * H), x1: Math.min(W, (f.x + f.w) * W), y1: Math.min(H, (f.y + f.h) * H) };
      landmarks = f.landmarks.map(([x, y]) => [x * W, y * H]);
      state.faceId = f.id;
    }
  } else {
    const areas = skinAreas(isSkin, W, H);
    state.areas = areas;
    if (s.source === "follow" || s.source === "skin") {
      const t = follow(state, areas, W);
      box = t && { x0: Math.max(0, t.x0), y0: Math.max(0, t.y0), x1: Math.min(W, t.x1), y1: Math.min(H, t.y1) };
    } else {
      box = areas[0] || null;
    }
  }
  // The outline on the Picture panel (detected faces are drawn there already).
  if (box && s.outline !== false && !state.detected) {
    app.overlays.set(state, { label: "Face", x0: box.x0 / W, y0: box.y0 / H, x1: box.x1 / W, y1: box.y1 / H, at: performance.now() });
  } else {
    app.overlays.delete(state);
  }

  // Scene levels.
  const all = Float32Array.from(Y, pct).sort();
  const scene = {
    median: percentile(all, 50), p10: percentile(all, 10), p90: percentile(all, 90), p99: percentile(all, 99),
    black: (all.filter((v) => v < 5).length / all.length) * 100,
    clip: (all.filter((v) => v > 95).length / all.length) * 100,
  };

  // Face statistics (skin pixels inside the box; all pixels if none are skin).
  // With landmarks: only inside the face's oval, without the eyes and mouth.
  let face = null;
  if (box) {
    const xs = Math.floor(box.x0), xe = Math.ceil(box.x1), ys = Math.floor(box.y0), ye = Math.ceil(box.y1);
    const levels = [], all2 = [];
    let dh = 0, sat = 0, n = 0;
    const inSkinArea = landmarks ? skinAreaTest(box, landmarks) : null;
    for (let y = ys; y < ye; y++) {
      for (let x = xs; x < xe; x++) {
        const i = y * W + x;
        if (inSkinArea && !inSkinArea(x + 0.5, y + 0.5)) continue;
        all2.push(pct(Y[i]));
        if (!isSkin[i]) continue;
        const cb = C[i * 2], cr = C[i * 2 + 1];
        levels.push(pct(Y[i]));
        dh += angleDiff(hueAngle(cb, cr), SKIN_ANGLE);
        sat += (Math.hypot(cb - 512, cr - 512) / full) * 100;
        n++;
      }
    }
    const base = levels.length ? levels : all2;
    base.sort((a, b) => a - b);
    face = {
      median: percentile(base, 50), p10: percentile(base, 10), p90: percentile(base, 90),
      clip: (all2.filter((v) => v > 95).length / Math.max(1, all2.length)) * 100,
      hueError: n ? dh / n : 0, sat: n ? sat / n : 0,
      skinShare: (n / Math.max(1, all2.length)) * 100,
    };
  }
  state.last = face;
  state.scene = scene;
  state.box = box;
  state.W = W;
  state.H = H;
  state.aspectFix = frame.width / frame.height / (W / H);
  state.analysed = frame;
}

/** Store the current face values and a copy of its close-up. */
function takeSnap(state, app) {
  const box = state.box;
  if (!state.last || !box || !state.src) return;
  const sw = Math.max(1, Math.round(box.x1 - box.x0)), sh = Math.max(1, Math.round(box.y1 - box.y0));
  const image = document.createElement("canvas");
  image.width = sw;
  image.height = sh;
  image.getContext("2d").drawImage(state.src, box.x0, box.y0, sw, sh, 0, 0, sw, sh);
  const letter = state.strip.add({ face: { ...state.last }, scene: { ...state.scene }, image, aspect: state.aspectFix });
  app.notify(`Face stored as ${letter}. The live face is now compared with it; click ${letter} again to stop.`);
}


