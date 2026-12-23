// Decoding of the binary frame format produced by `Products::encode` (Rust).

export const MASK = {
  PREVIEW: 1 << 0,
  WF_Y: 1 << 1,
  WF_CB: 1 << 2,
  WF_CR: 1 << 3,
  WF_R: 1 << 4,
  WF_G: 1 << 5,
  WF_B: 1 << 6,
  VECTOR: 1 << 7,
  HISTOGRAM: 1 << 8,
  STATS: 1 << 9,
  PREVIEW_Y: 1 << 10,
  PREVIEW_C: 1 << 11,
  DETAIL: 1 << 12,
  PREVIEW_SEL: 1 << 13,
  LINE: 1 << 14,
  ZOOM: 1 << 15,
  WF_COLOR: 1 << 16,
};

export const CH = { Y: 0, CB: 1, CR: 2, R: 3, G: 4, B: 5 };
export const CHANNEL_NAMES = ["Y", "Cb", "Cr", "R", "G", "B"];
export const WF_MASK = [MASK.WF_Y, MASK.WF_CB, MASK.WF_CR, MASK.WF_R, MASK.WF_G, MASK.WF_B];

const MAGIC = 0x31464156; // "VAF1"

function toBytes(result) {
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (ArrayBuffer.isView(result)) return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  if (Array.isArray(result)) return Uint8Array.from(result);
  return null;
}

/**
 * Parse an encoded frame. Returns null for invalid data, or an object with
 * `empty: true` when the backend had nothing new.
 */
export function parseFrame(result) {
  let bytes = toBytes(result);
  if (!bytes || bytes.byteLength < 20) return null;
  if (bytes.byteOffset % 4 !== 0) bytes = bytes.slice(); // typed views need 4-byte alignment
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) return null;

  const frame = {
    seq: dv.getUint32(4, true),
    width: dv.getUint32(8, true),
    height: dv.getUint32(12, true),
    empty: false,
    preview: null,
    previewY: null,
    previewC: null,
    detail: null,
    previewSel: null,
    line: null,
    zoom: null,
    wfColor: null,
    wf: [null, null, null, null, null, null],
    vector: null,
    histogram: null,
    ranges: [null, null, null, null, null, null],
  };
  const count = dv.getUint32(16, true);
  if (count === 0) {
    frame.empty = true;
    return frame;
  }

  let off = 20;
  for (let i = 0; i < count && off + 16 <= bytes.byteLength; i++) {
    const tag = dv.getUint32(off, true);
    const a = dv.getUint32(off + 4, true);
    const b = dv.getUint32(off + 8, true);
    const len = dv.getUint32(off + 12, true);
    const start = bytes.byteOffset + off + 16;
    const payload = new Uint8Array(bytes.buffer, start, len);
    switch (tag) {
      case MASK.PREVIEW:
        frame.preview = { width: a, height: b, rgb: payload };
        break;
      case MASK.PREVIEW_Y:
        frame.previewY = { width: a, height: b, values: new Uint16Array(bytes.buffer, start, len / 2) };
        break;
      case MASK.PREVIEW_C:
        frame.previewC = { width: a, height: b, values: new Uint16Array(bytes.buffer, start, len / 2) };
        break;
      case MASK.DETAIL:
        frame.detail = { width: a, height: b, values: payload };
        break;
      case MASK.PREVIEW_SEL:
        frame.previewSel = { width: a, height: b, values: payload };
        break;
      case MASK.LINE: {
        const v = new Uint16Array(bytes.buffer, start, len / 2);
        frame.line = { width: a, row: b, y: v.subarray(0, a), cb: v.subarray(a, 2 * a), cr: v.subarray(2 * a, 3 * a) };
        break;
      }
      case MASK.WF_COLOR:
        // The colour of the luma waveform: RGB per 2 x 2 waveform cells.
        frame.wfColor = { size: a, rgb: payload };
        break;
      case MASK.ZOOM: {
        // Header: x0, y0, w, h of the cut-out in source pixels; then luma, then RGB.
        const head = new Uint16Array(bytes.buffer, start, 4);
        const n = a * b;
        frame.zoom = {
          x0: head[0], y0: head[1], w: head[2], h: head[3], width: a, height: b,
          y: new Uint16Array(bytes.buffer, start + 8, n),
          rgb: new Uint8Array(bytes.buffer, start + 8 + n * 2, n * 3),
        };
        break;
      }
      case MASK.VECTOR:
        frame.vector = { size: a, counts: new Uint32Array(bytes.buffer, start, len / 4) };
        break;
      case MASK.HISTOGRAM:
        frame.histogram = { bins: a, channels: b, counts: new Uint32Array(bytes.buffer, start, len / 4) };
        break;
      case MASK.STATS: {
        const v = new Int32Array(bytes.buffer, start, len / 4);
        for (let c = 0; c < a; c++) {
          if (v[c * 3]) frame.ranges[c] = { min: v[c * 3 + 1], max: v[c * 3 + 2] };
        }
        break;
      }
      default: {
        const ch = WF_MASK.indexOf(tag);
        if (ch >= 0) frame.wf[ch] = { cols: a, rows: b, data: payload };
      }
    }
    off += 16 + Math.ceil(len / 4) * 4;
  }
  return frame;
}

/** Histogram counts of one channel (Uint32Array of `bins`). */
export function histChannel(frame, ch) {
  const h = frame && frame.histogram;
  if (!h) return null;
  return h.counts.subarray(ch * h.bins, (ch + 1) * h.bins);
}
