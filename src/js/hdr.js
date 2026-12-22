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
