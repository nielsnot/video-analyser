// Audio state shared by the audio scopes and the side panel: polls the
// backend's audio measurements, applies meter ballistics and peak hold, and
// keeps the loudness timeline.

const HEADER = 24;
/** Version of the backend's audio format that this parser understands. */
const FORMAT_VERSION = 1;
/** Fall rate of the bar meters, in dB per second (20 dB in 1.7 s, IEC 60268-18). */
const FALL_DB_PER_S = 20 / 1.7;
/** How long peak-hold markers stay before they start to fall, in ms. */
const HOLD_MS = 2000;
/** Loudness timeline length: one hour of 100 ms blocks. */
const HISTORY_MAX = 36000;
export const FLOOR = -200;

/** Speaker names for the usual channel orders. */
export const CHANNEL_NAMES = {
  stereo: ["L", "R"],
  "5.1": ["L", "R", "C", "LFE", "Ls", "Rs"],
  "7.1": ["L", "R", "C", "LFE", "Ls", "Rs", "Lrs", "Rrs"],
};

/** Third-octave band centres matching the backend. */
export const BANDS = [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];

/** Parse the backend's f32 snapshot (see `AudioMeter::snapshot`). */
export function parseAudio(buffer) {
  if (!buffer || buffer.byteLength < HEADER * 4) return null;
  const f = new Float32Array(buffer);
  if (f[0] !== FORMAT_VERSION) throw new Error(`Unexpected audio data (format ${f[0]}, expected ${FORMAT_VERSION})`);
  const ch = f[1];
  const nHist = f[16], nGonio = f[17], nSpec = f[18], nBands = f[19];
  let o = HEADER;
  const channels = [];
  for (let c = 0; c < ch; c++, o += 4) channels.push({ peak: f[o], truePeak: f[o + 1], rms: f[o + 2] });
  const nCorr = Math.ceil(ch / 2);
  const correlation = Array.from(f.subarray(o, o + nCorr));
  o += nCorr;
  const history = f.subarray(o, o + nHist * 2);
  o += nHist * 2;
  const gonio = f.subarray(o, o + nGonio * 2);
  o += nGonio * 2;
  const spectrum = f.subarray(o, o + nSpec);
  o += nSpec;
  const bands = f.subarray(o, o + nBands);
  const num = (v) => (Number.isFinite(v) && v > FLOOR + 1 ? v : null);
  return {
    channelCount: ch,
    blocks: f[3],
    momentary: num(f[4]),
    shortTerm: num(f[5]),
    integrated: num(f[6]),
    range: Number.isFinite(f[7]) ? f[7] : null,
    maxTruePeak: num(f[8]),
    maxMomentary: num(f[9]),
    av: f[12] > 0 ? { last: f[10], average: f[11], count: f[12], age: f[13] } : null,
    layout: ["stereo", "5.1", "7.1"][f[14]] || "stereo",
    layoutPair: f[15],
    pair: f[20],
    seconds: f[21],
    channels,
    correlation,
    history,
    gonio,
    spectrum,
    bands,
  };
}

export class AudioState {
  constructor(app) {
    this.app = app;
    this.data = null;
    this.meters = []; // per channel: { level, hold, holdAt, tp, tpHold, tpHoldAt, overs }
    this.historyM = [];
    this.historyS = [];
    this.lastBlock = 0;
    this.lastPoll = 0;
    this.lastUpdate = 0;
    this.busy = false;
    // What the visible scopes ask for; collected every draw.
    this.request = { pair: 0, source: "pair:0", gonio: 0 };
    this.wanted = false;
    this.settings = { target: -23, tpLimit: -1, layout: "stereo:0" };
  }

  /** Called by audio scopes while drawing, to say what they need next time. */
  want({ pair, source, gonio } = {}) {
    this.wanted = true;
    if (pair != null) this.request.pair = pair;
    if (source) this.request.source = source;
    if (gonio) this.request.gonio = Math.max(this.request.gonio, gonio);
  }

  /** Poll: about 30 times a second while an audio scope is visible, otherwise 4 times. */
  tick(t) {
    if (!this.app.running) {
      if (this.data) this.clear();
      return;
    }
    if (this.app.paused) return; // the meters stay as they were
    const interval = this.wanted ? 33 : 250;
    this.interval = interval;
    if (this.busy || t - this.lastPoll < interval) return;
    this.lastPoll = t;
    this.busy = true;
    const req = { ...this.request };
    this.request = { pair: req.pair, source: req.source, gonio: 0 };
    this.wanted = false;
    // "pair:3" / "ch:5" from the scopes becomes { pair: 3 } / { channel: 5 }.
    const [kind, num] = String(req.source).split(":");
    const source = kind === "ch" ? { channel: Number(num) || 0 } : { pair: Number(num) || 0 };
    // Peaks of a little more than the time since the previous reading, so none are missed.
    const windowMs = Math.round(interval * 1.5);
    this.app
      .invoke("get_audio", { after: this.lastBlock, pair: req.pair, source, gonio: req.gonio, windowMs })
      .then((buf) => this.update(parseAudio(buf)))
      .catch((e) => {
        if (!this.reportedError) {
          this.reportedError = true;
          this.app.notify(`Audio measurements unavailable: ${e.message || e}`);
        }
      })
      .finally(() => (this.busy = false));
  }

  clear() {
    this.data = null;
    this.meters = [];
    this.historyM = [];
    this.historyS = [];
    this.lastBlock = 0;
  }

  resetLoudness() {
    this.historyM = [];
    this.historyS = [];
    for (const m of this.meters) m.overs = 0;
    return this.app.invoke("reset_loudness").catch(() => {});
  }

  update(d) {
    if (!d) {
      if (this.data) this.clear();
      return;
    }
    const now = performance.now();
    const dt = this.lastUpdate ? Math.min(0.5, (now - this.lastUpdate) / 1000) : 0;
    this.lastUpdate = now;
    if (d.blocks < this.lastBlock) this.clear(); // source restarted
    if (this.meters.length !== d.channelCount) {
      this.meters = d.channels.map(() => ({ level: FLOOR, hold: FLOOR, holdAt: 0, tp: FLOOR, tpHold: FLOOR, tpHoldAt: 0, overs: 0, rms: FLOOR }));
    }
    d.channels.forEach((c, i) => {
      const m = this.meters[i];
      m.level = Math.max(c.peak, m.level - FALL_DB_PER_S * dt);
      m.tp = Math.max(c.truePeak, m.tp - FALL_DB_PER_S * dt);
      m.rms = c.rms;
      if (c.peak >= m.hold) {
        m.hold = c.peak;
        m.holdAt = now;
      } else if (now - m.holdAt > HOLD_MS) {
        m.hold = Math.max(m.level, m.hold - FALL_DB_PER_S * dt);
      }
      if (c.truePeak >= m.tpHold) {
        m.tpHold = c.truePeak;
        m.tpHoldAt = now;
      } else if (now - m.tpHoldAt > HOLD_MS) {
        m.tpHold = Math.max(m.tp, m.tpHold - FALL_DB_PER_S * dt);
      }
      if (c.truePeak > this.settings.tpLimit) m.overs++;
    });
    for (let i = 0; i < d.history.length; i += 2) {
      this.historyM.push(d.history[i]);
      this.historyS.push(d.history[i + 1]);
    }
    if (this.historyM.length > HISTORY_MAX) {
      const cut = this.historyM.length - HISTORY_MAX;
      this.historyM.splice(0, cut);
      this.historyS.splice(0, cut);
    }
    this.lastBlock = d.blocks;
    this.data = d;
    this.app.dirty = true;
  }

  /** Channel names for the current loudness layout, falling back to numbers. */
  channelName(i) {
    const d = this.data;
    if (d && d.layout !== "stereo") {
      const names = CHANNEL_NAMES[d.layout];
      if (i < names.length) return names[i];
    }
    return String(i + 1);
  }
}

/** Format a loudness value. */
export const fmtLu = (v, unit = " LUFS") => (v == null ? "–" : `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}${unit}`);
export const fmtDb = (v, unit = " dB") => (v == null || v <= FLOOR + 1 ? "\u2212\u221e" + unit : `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(1)}${unit}`);
