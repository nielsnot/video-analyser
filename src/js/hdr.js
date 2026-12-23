// HDR transfer functions (ITU-R BT.2100) for the nits scales and targets.
// Signal levels are fractions of the narrow range: 0 = code 64, 1 = code 940.

const PQ = { m1: 0.1593017578125, m2: 78.84375, c1: 0.8359375, c2: 18.8515625, c3: 18.6875 };
const HLG = { a: 0.17883277, b: 0.28466892, c: 0.55991073, peak: 1000, gamma: 1.2 };

/** Display luminance (cd/m²) of a PQ signal. */
export function pqNits(e) {
  const v = Math.max(0, Math.min(1, e)) ** (1 / PQ.m2);
  return 10000 * (Math.max(v - PQ.c1, 0) / (PQ.c2 - PQ.c3 * v)) ** (1 / PQ.m1);
}

export function pqSignal(nits) {
  const y = Math.max(0, Math.min(1, nits / 10000)) ** PQ.m1;
  return ((PQ.c1 + PQ.c2 * y) / (1 + PQ.c3 * y)) ** PQ.m2;
}

/** Display luminance of an HLG signal (neutral) on a 1000 cd/m² display. */
export function hlgNits(e) {
  const x = Math.max(0, Math.min(1, e));
  const scene = x <= 0.5 ? (x * x) / 3 : (Math.exp((x - HLG.c) / HLG.a) + HLG.b) / 12;
  return HLG.peak * scene ** HLG.gamma;
}

export function hlgSignal(nits) {
  const e = Math.max(0, Math.min(1, nits / HLG.peak)) ** (1 / HLG.gamma);
  return e <= 1 / 12 ? Math.sqrt(3 * e) : HLG.a * Math.log(12 * e - HLG.b) + HLG.c;
}

export function fmtNits(n) {
  if (n < 0.005) return "0";
  if (n >= 1000) return `${Math.round(n / 100) / 10}k`.replace(".0k", "k");
  if (n >= 10) return `${Math.round(n)}`;
  if (n >= 1) return n.toFixed(1).replace(".0", "");
  return n.toFixed(2);
}

/** Grid lines (cd/m²) and the BT.2408 reference levels per curve. */
export const HDR = {
  pq: {
    nits: pqNits,
    signal: pqSignal,
    grid: [1, 10, 100, 203, 1000, 4000, 10000],
    major: [100, 1000, 10000],
  },
  hlg: {
    nits: hlgNits,
    signal: hlgSignal,
    grid: [1, 10, 100, 203, 500, 1000],
    major: [100, 1000],
  },
};

/** BT.2408 reference levels (cd/m²), drawn as targets. */
export const HDR_TARGETS = [
  { nits: 26, label: "18 % grey" },
  { nits: 203, label: "Reference white" },
];

/** Linear light of a signal (0..1) relative to HDR reference white (203 cd/m²). */
export function relativeLight(e, transfer) {
  return (transfer === "pq" ? pqNits(e) : hlgNits(e)) / 203;
}

// BT.2020 to BT.709 primaries in linear light (BT.2087).
const M2020_709 = [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187];

/**
 * A viewing conversion for HDR on an ordinary screen: decode PQ or HLG,
 * convert BT.2020 colours to BT.709, keep reference white (203 cd/m²) just
 * below SDR white with a soft shoulder for the highlights, and encode for a
 * BT.1886 display. For looking only; measurements use the signal.
 */
export function sdrView(transfer, wide = true) {
  const dec = new Float32Array(256);
  for (let i = 0; i < 256; i++) dec[i] = relativeLight(i / 255, transfer);
  // Tone curve + gamma 1/2.4 as a table over 0..8× reference white.
  const N = 4096, MAX = 8;
  const enc = new Uint8Array(N + 1);
  for (let i = 0; i <= N; i++) {
    const x = (i / N) * MAX;
    const knee = 0.8;
    const y = x < knee ? x : knee + (1 - knee) * (1 - Math.exp(-(x - knee) / (1 - knee)));
    enc[i] = Math.round(Math.min(1, y) ** (1 / 2.4) * 255);
  }
  const toByte = (v) => enc[Math.min(N, Math.max(0, Math.round((v / MAX) * N)))];
  const M = M2020_709;
  /** Convert RGBA pixels (8-bit signal) in place. */
  return (px, n) => {
    for (let i = 0, o = 0; i < n; i++, o += 4) {
      let r = dec[px[o]], g = dec[px[o + 1]], b = dec[px[o + 2]];
      if (wide) {
        const R = M[0] * r + M[1] * g + M[2] * b;
        const G = M[3] * r + M[4] * g + M[5] * b;
        const B = M[6] * r + M[7] * g + M[8] * b;
        r = R; g = G; b = B;
      }
      px[o] = toByte(r);
      px[o + 1] = toByte(g);
      px[o + 2] = toByte(b);
    }
  };
}

/** Linear light for the gamut check (any scale works: only ratios count). */
export function linearFor(transfer) {
  if (transfer === "pq") return (e) => pqNits(e) / 10000;
  if (transfer === "hlg") return (e) => hlgNits(e) / 1000;
  return (e) => Math.max(0, e) ** 2.4;
}
