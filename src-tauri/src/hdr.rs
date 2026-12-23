//! HDR transfer curves (ITU-R BT.2100), in both directions.
//!
//! Signal values are fractions of the narrow range (0 = code 64, 1 = code
//! 940). HLG light assumes a 1000 cd/m² display with system gamma 1.2 and
//! applies to neutral greys (or per component, as for light-level statistics).

const PQ_M1: f64 = 0.1593017578125;
const PQ_M2: f64 = 78.84375;
const PQ_C1: f64 = 0.8359375;
const PQ_C2: f64 = 18.8515625;
const PQ_C3: f64 = 18.6875;

const HLG_A: f64 = 0.17883277;
const HLG_B: f64 = 0.28466892;
const HLG_C: f64 = 0.55991073;
/// Peak luminance and system gamma of the HLG reference display.
pub const HLG_PEAK: f64 = 1000.0;
pub const HLG_GAMMA: f64 = 1.2;

/// Display light (cd/m²) of a PQ signal (the EOTF).
pub fn pq_nits(e: f64) -> f64 {
    let v = e.clamp(0.0, 1.0).powf(1.0 / PQ_M2);
    10_000.0 * ((v - PQ_C1).max(0.0) / (PQ_C2 - PQ_C3 * v)).powf(1.0 / PQ_M1)
}

/// PQ signal for a display light in cd/m² (the inverse EOTF).
pub fn pq_signal(nits: f64) -> f64 {
    let y = (nits / 10_000.0).clamp(0.0, 1.0).powf(PQ_M1);
    ((PQ_C1 + PQ_C2 * y) / (1.0 + PQ_C3 * y)).powf(PQ_M2)
}

/// Display light of an HLG signal on the reference display.
pub fn hlg_nits(e: f64) -> f64 {
    let e = e.clamp(0.0, 1.0);
    let scene = if e <= 0.5 { e * e / 3.0 } else { (((e - HLG_C) / HLG_A).exp() + HLG_B) / 12.0 };
    HLG_PEAK * scene.powf(HLG_GAMMA)
}

/// HLG signal for a display light on the reference display.
pub fn hlg_signal(nits: f64) -> f64 {
    let e = (nits / HLG_PEAK).clamp(0.0, 1.0).powf(1.0 / HLG_GAMMA);
    if e <= 1.0 / 12.0 {
        (3.0 * e).sqrt()
    } else {
        HLG_A * (12.0 * e - HLG_B).ln() + HLG_C
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bt2408_reference_levels() {
        // HDR reference white (203 cd/m²) is 75 % HLG and 58 % PQ; the 18 %
        // grey card (26 cd/m²) is 38 % in both.
        assert!((hlg_signal(203.0) - 0.75).abs() < 0.005, "{}", hlg_signal(203.0));
        assert!((pq_signal(203.0) - 0.58).abs() < 0.005, "{}", pq_signal(203.0));
        assert!((hlg_signal(26.0) - 0.38).abs() < 0.01, "{}", hlg_signal(26.0));
        assert!((pq_signal(26.0) - 0.38).abs() < 0.01, "{}", pq_signal(26.0));
        assert!((pq_signal(10_000.0) - 1.0).abs() < 1e-9 && pq_signal(0.0) < 1e-6);
        assert!((hlg_signal(1000.0) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn both_directions_agree() {
        for nits in [0.5, 1.0, 26.0, 100.0, 203.0, 600.0, 1000.0, 4000.0] {
            assert!((pq_nits(pq_signal(nits)) - nits).abs() / nits < 1e-6, "PQ {nits}");
            if nits <= HLG_PEAK {
                assert!((hlg_nits(hlg_signal(nits)) - nits).abs() / nits < 1e-6, "HLG {nits}");
            }
        }
        assert!((pq_nits(1.0) - 10_000.0).abs() < 1e-3 && pq_nits(0.0) < 1e-9);
        assert!((hlg_nits(1.0) - HLG_PEAK).abs() < 1e-3); // the published constants round slightly
    }
}
