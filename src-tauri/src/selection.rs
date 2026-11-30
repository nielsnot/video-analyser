//! Limiting the analysis to part of the picture.
//!
//! - **Regions**: rectangles and ellipses in normalised picture coordinates
//!   (0..1). Several regions are combined (a pixel counts if it is inside any).
//! - **Qualifier**: a hue, saturation and luma range. Hue is the vectorscope
//!   angle in degrees (counter-clockwise from +Cb), saturation is a percentage
//!   of the 100 % colour bars, luma is in 10-bit codes.
//!
//! The scopes and measurements then only see the selected pixels. The picture
//! preview always shows the whole frame.

use crate::analysis::{Matrix, VEC_SIZE};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shape {
    pub ellipse: bool,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Qualifier {
    /// Hue range in degrees. `hue_lo > hue_hi` wraps through 0°.
    /// A range of 360° or more accepts every hue, including greys.
    pub hue_lo: f32,
    pub hue_hi: f32,
    /// Saturation range in percent of the 100 % bars.
    pub sat_lo: f32,
    pub sat_hi: f32,
    /// Luma range in 10-bit codes (inclusive).
    pub y_lo: i32,
    pub y_hi: i32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Selection {
    pub shapes: Vec<Shape>,
    pub qualifier: Option<Qualifier>,
}

impl Selection {
    pub fn is_active(&self) -> bool {
        !self.shapes.is_empty() || self.qualifier.is_some()
    }
}

/// Unclamped YCbCr codes for normalised RGB.
fn rgb_to_ycbcr_f(r: f64, g: f64, b: f64, m: Matrix) -> (f64, f64, f64) {
    let (kr, kb) = m.kr_kb();
    let kg = 1.0 - kr - kb;
    let y = kr * r + kg * g + kb * b;
    (64.0 + 876.0 * y, 512.0 + 896.0 * (b - y) / (2.0 * (1.0 - kb)), 512.0 + 896.0 * (r - y) / (2.0 * (1.0 - kr)))
}

/// Chroma magnitude (in codes from the centre) of the most saturated 100 % bar.
pub fn full_saturation(m: Matrix) -> f64 {
    [(1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0), (0.0, 1.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 0.0)]
        .iter()
        .map(|&(r, g, b)| {
            let (_, cb, cr) = rgb_to_ycbcr_f(r, g, b, m);
            (cb - 512.0).hypot(cr - 512.0)
        })
        .fold(0.0, f64::max)
}

/// Vectorscope angle in degrees (0..360) and saturation in percent of the 100 % bars.
pub fn hue_sat(cb: f64, cr: f64, full: f64) -> (f64, f64) {
    let (dcb, dcr) = (cb - 512.0, cr - 512.0);
    let hue = dcr.atan2(dcb).to_degrees().rem_euclid(360.0);
    (hue, dcb.hypot(dcr) / full * 100.0)
}

fn hue_in_range(hue: f64, lo: f64, hi: f64) -> bool {
    if lo <= hi {
        hue >= lo && hue <= hi
    } else {
        hue >= lo || hue <= hi
    }
}

/// Table over (Cr >> 2, Cb >> 2) bins: does this chroma pass the qualifier?
pub fn chroma_table(q: &Qualifier, m: Matrix) -> Vec<bool> {
    let full = full_saturation(m);
    let all_hues = (q.hue_hi - q.hue_lo).abs() >= 360.0;
    let mut out = vec![false; VEC_SIZE * VEC_SIZE];
    for j in 0..VEC_SIZE {
        for i in 0..VEC_SIZE {
            let (hue, sat) = hue_sat((i * 4 + 2) as f64, (j * 4 + 2) as f64, full);
            let sat_ok = sat >= q.sat_lo as f64 && sat <= q.sat_hi as f64;
            // Near-neutral pixels have no meaningful hue.
            let hue_ok = all_hues || (sat >= 3.0 && hue_in_range(hue, q.hue_lo as f64, q.hue_hi as f64));
            out[j * VEC_SIZE + i] = sat_ok && hue_ok;
        }
    }
    out
}

enum PxShape {
    Rect { x0: f32, x1: f32, y0: f32, y1: f32 },
    Ellipse { cx: f32, cy: f32, rx: f32, ry: f32 },
}

/// A selection resolved to pixel coordinates for one frame size.
pub struct Selector {
    shapes: Vec<PxShape>,
    chroma: Option<Arc<Vec<bool>>>,
    y_lo: i32,
    y_hi: i32,
    pub active: bool,
}

impl Selector {
    pub fn none() -> Self {
        Self { shapes: Vec::new(), chroma: None, y_lo: 0, y_hi: 1023, active: false }
    }

    pub fn new(sel: &Selection, width: usize, height: usize, chroma: Option<Arc<Vec<bool>>>) -> Self {
        let (w, h) = (width as f32, height as f32);
        let shapes = sel
            .shapes
            .iter()
            .map(|s| {
                let (x0, x1) = (s.x0.min(s.x1) * w, s.x0.max(s.x1) * w);
                let (y0, y1) = (s.y0.min(s.y1) * h, s.y0.max(s.y1) * h);
                if s.ellipse {
                    PxShape::Ellipse { cx: (x0 + x1) / 2.0, cy: (y0 + y1) / 2.0, rx: (x1 - x0) / 2.0, ry: (y1 - y0) / 2.0 }
                } else {
                    PxShape::Rect { x0, x1, y0, y1 }
                }
            })
            .collect();
        let (y_lo, y_hi) = sel.qualifier.map(|q| (q.y_lo, q.y_hi)).unwrap_or((0, 1023));
        Self { shapes, chroma, y_lo, y_hi, active: sel.is_active() }
    }

    /// Mark which pixels of `line` are selected. Returns how many are.
    pub fn line_keep(&self, line: usize, y: &[i32], cb: &[i32], cr: &[i32], keep: &mut [bool]) -> usize {
        let width = keep.len();
        if self.shapes.is_empty() {
            keep.fill(true);
        } else {
            keep.fill(false);
            let py = line as f32 + 0.5;
            for s in &self.shapes {
                let span = match *s {
                    PxShape::Rect { x0, x1, y0, y1 } => (py >= y0 && py < y1).then_some((x0, x1)),
                    PxShape::Ellipse { cx, cy, rx, ry } => {
                        let dy = if ry > 0.0 { (py - cy) / ry } else { 2.0 };
                        (dy.abs() < 1.0).then(|| {
                            let half = rx * (1.0 - dy * dy).sqrt();
                            (cx - half, cx + half)
                        })
                    }
                };
                if let Some((a, b)) = span {
                    let a = (a.round().max(0.0) as usize).min(width);
                    let b = (b.round().max(0.0) as usize).min(width);
                    keep[a..b].fill(true);
                }
            }
        }
        if self.y_lo > 0 || self.y_hi < 1023 || self.chroma.is_some() {
            for x in 0..width {
                if keep[x] {
                    let yv = y[x];
                    let mut ok = yv >= self.y_lo && yv <= self.y_hi;
                    if ok {
                        if let Some(t) = &self.chroma {
                            ok = t[(cr[x] as usize >> 2) * VEC_SIZE + (cb[x] as usize >> 2)];
                        }
                    }
                    keep[x] = ok;
                }
            }
        }
        keep.iter().filter(|&&k| k).count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_and_ellipse_spans() {
        let sel = Selection {
            shapes: vec![
                Shape { ellipse: false, x0: 0.0, y0: 0.0, x1: 0.25, y1: 0.5 },
                Shape { ellipse: true, x0: 0.5, y0: 0.0, x1: 1.0, y1: 1.0 },
            ],
            qualifier: None,
        };
        let s = Selector::new(&sel, 100, 100, None);
        let z = vec![512; 100];
        let mut keep = vec![false; 100];
        // Line 50: middle of the ellipse (x 50..100), outside the rectangle.
        let n = s.line_keep(50, &z, &z, &z, &mut keep);
        assert_eq!(n, 50);
        assert!(keep[50] && keep[99] && !keep[49] && !keep[0]);
        // Line 10: rectangle (0..25) plus a narrower part of the ellipse (about 60..90).
        let n = s.line_keep(10, &z, &z, &z, &mut keep);
        assert!(keep[0] && keep[24] && !keep[25]);
        assert!(!keep[55] && keep[75] && !keep[95]);
        assert!(n > 45 && n < 65, "n {n}");
    }

    #[test]
    fn qualifier_hue_and_luma() {
        let m = Matrix::Rec709;
        // Red at 75 %: about 103 degrees on the scope.
        let (_, cb, cr) = rgb_to_ycbcr_f(0.75, 0.0, 0.0, m);
        let full = full_saturation(m);
        let (hue, sat) = hue_sat(cb, cr, full);
        assert!((hue - 103.0).abs() < 2.0, "hue {hue}");
        // Saturation is relative to the most saturated 100 % bar (magenta), not to red.
        let (_, rcb, rcr) = rgb_to_ycbcr_f(1.0, 0.0, 0.0, m);
        let expected = 75.0 * (rcb - 512.0).hypot(rcr - 512.0) / full;
        assert!((sat - expected).abs() < 0.5, "sat {sat} vs {expected}");

        let q = Qualifier { hue_lo: 90.0, hue_hi: 115.0, sat_lo: 20.0, sat_hi: 150.0, y_lo: 64, y_hi: 940 };
        let table = Arc::new(chroma_table(&q, m));
        let s = Selector::new(&Selection { shapes: vec![], qualifier: Some(q) }, 3, 1, Some(table));
        let y = [300, 300, 1000];
        let cbs = [cb as i32, 512, cb as i32];
        let crs = [cr as i32, 512, cr as i32];
        let mut keep = [false; 3];
        s.line_keep(0, &y, &cbs, &crs, &mut keep);
        // Red passes; grey fails the hue test; red at 1000 fails the luma range.
        assert_eq!(keep, [true, false, false]);
    }

    #[test]
    fn wrapping_hue_range() {
        assert!(hue_in_range(350.0, 340.0, 20.0));
        assert!(hue_in_range(10.0, 340.0, 20.0));
        assert!(!hue_in_range(100.0, 340.0, 20.0));
    }
}
