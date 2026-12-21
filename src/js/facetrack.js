// Faces found by the backend (YuNet), followed from detection to detection.
//
// Detection runs a few times a second on the preview. Every face gets an id
// that it keeps while it stays roughly in place, so "the face you clicked"
// stays the same face. The Picture panel and the Faces scope share this: a
// click on a head in either follows that head.

const LOSE_AFTER_MS = 1500; // a followed face may be missed this long (a turn, a hand in front)

function iou(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

export class FaceTracker {
  constructor() {
    this.list = []; // faces with ids, in fractions of the picture
    this.seq = 0;
    this.nextId = 1;
    this.followId = null;
    this.lastSeen = 0; // when the followed face was last found
    this.lastBox = null; // where it was then
    this.ms = 0;
    this.error = null;
    this.available = true; // false when the backend has no face detection (browser preview)
    this.updated = 0;
  }

  /** New detections from the backend (`get_faces`). */
  update(state, now = performance.now()) {
    this.ms = state.ms || 0;
    this.error = state.error || null;
    if (state.seq === this.seq) return false;
    this.seq = state.seq;
    this.updated = now;
    const fresh = (state.faces || []).map((f) => ({ ...f }));
    // Give each new face the id of the old face it overlaps most.
    const pairs = [];
    fresh.forEach((f, i) => this.list.forEach((o, j) => {
      const v = iou(f, o);
      if (v > 0.15) pairs.push([v, i, j]);
    }));
    pairs.sort((a, b) => b[0] - a[0]);
    const usedNew = new Set(), usedOld = new Set();
    for (const [, i, j] of pairs) {
      if (usedNew.has(i) || usedOld.has(j)) continue;
      usedNew.add(i);
      usedOld.add(j);
      const f = fresh[i], o = this.list[j];
      f.id = o.id;
      // Smooth the box a little so outlines and close-ups don't jitter.
      for (const k of ["x", "y", "w", "h"]) f[k] = o[k] + (f[k] - o[k]) * 0.6;
    }
    for (const f of fresh) if (f.id == null) f.id = this.nextId++;
    this.list = fresh;
    const followed = fresh.find((f) => f.id === this.followId);
    if (followed) {
      this.lastSeen = now;
      this.lastBox = followed;
    } else if (this.followId != null && now - this.lastSeen > LOSE_AFTER_MS) {
      this.followId = null; // gone: fall back to the largest face
    }
    return true;
  }

  /**
   * The face to measure: the one being followed (also while it is briefly
   * missed), or else the largest. Null when there is none.
   */
  current(now = performance.now()) {
    if (this.followId != null) {
      const f = this.list.find((x) => x.id === this.followId);
      if (f) return f;
      if (this.lastBox && now - this.lastSeen <= LOSE_AFTER_MS) return this.lastBox;
    }
    return this.list[0] || null; // the backend sorts largest first
  }

  isFollowed(face) {
    return this.followId != null && face.id === this.followId;
  }

  /** Follow the face at a point (fractions of the picture). True if there was one. */
  followAt(x, y) {
    // A little margin, so a click on the hair or chin counts too.
    const hits = this.list.filter((f) => {
      const mx = f.w * 0.2, my = f.h * 0.2;
      return x >= f.x - mx && x <= f.x + f.w + mx && y >= f.y - my && y <= f.y + f.h + my;
    });
    if (!hits.length) return false;
    hits.sort((a, b) => a.w * a.h - b.w * b.h); // the smallest: the nearest head when they overlap
    this.followId = hits[0].id;
    this.lastSeen = performance.now();
    this.lastBox = hits[0];
    return true;
  }

  stopFollowing() {
    this.followId = null;
  }

  clear() {
    this.list = [];
    this.followId = null;
    this.lastBox = null;
  }
}
