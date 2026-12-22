//! Limiting the analysis to part of the picture.
//!
//! - **Regions**: rectangles, ellipses and polygons in normalised picture
//!   coordinates (0..1). Several regions are combined (a pixel counts if it
//!   is inside any). A polygon uses the even-odd rule, so a crossed outline
//!   leaves holes the way the outline drawn on the picture shows them.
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
    /// Closed outlines, each at least three points.
    pub polygons: Vec<Vec<(f32, f32)>>,
    pub qualifier: Option<Qualifier>,
}

impl Selection {
    pub fn has_regions(&self) -> bool {
        !self.shapes.is_empty() || self.polygons.iter().any(|p| p.len() >= 3)
    }

    pub fn is_active(&self) -> bool {
        self.has_regions() || self.qualifier.is_some()
    }
}

/// Which part of the people to measure automatically (from detected faces).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// The faces themselves (ellipses inside the face boxes).
    Skin = 0,
    /// The hair: a cap above each face.
    Hair = 1,
    /// The clothing: an area below each chin, about two face widths wide.
    Clothing = 2,
    /// Everything except the people (face, hair and upper body).
    Background = 3,
}

impl Part {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Part::Hair,
            2 => Part::Clothing,
            3 => Part::Background,
            _ => Part::Skin,
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "skin" => Part::Skin,
            "hair" => Part::Hair,
            "clothing" => Part::Clothing,
            "background" => Part::Background,
            _ => return None,
        })
    }
}

/// Regions for a part of the people, from face boxes `(x, y, w, h)` in
/// fractions of the picture. The proportions are rough on purpose: they
/// follow a head and shoulders shot, which is what you match cameras on.
/// With no face nothing is measured (one region outside the picture).
pub fn person_regions(faces: &[(f32, f32, f32, f32)], part: Part) -> (Vec<Shape>, Vec<Vec<(f32, f32)>>) {
    let nothing = || (vec![Shape { ellipse: false, x0: -1.0, y0: -1.0, x1: -1.0, y1: -1.0 }], vec![]);
    if faces.is_empty() {
        return nothing();
    }
    let clamp = |v: f32| v.clamp(0.0, 1.0);
    match part {
        Part::Skin => (faces.iter().map(|&(x, y, w, h)| Shape { ellipse: true, x0: x, y0: y, x1: x + w, y1: y + h }).collect(), vec![]),
        Part::Hair => (
            faces
                .iter()
                .map(|&(x, y, w, h)| Shape { ellipse: true, x0: x + 0.04 * w, y0: clamp(y - 0.42 * h), x1: x + 0.96 * w, y1: y + 0.06 * h })
                .collect(),
            vec![],
        ),
        Part::Clothing => (
            faces
                .iter()
                .map(|&(x, y, w, h)| Shape { ellipse: false, x0: clamp(x - 0.55 * w), y0: clamp(y + 1.3 * h), x1: clamp(x + 1.55 * w), y1: clamp(y + 2.8 * h) })
                .filter(|s| s.y1 > s.y0 && s.x1 > s.x0)
                .collect(),
            vec![],
        ),
        Part::Background => {
            // The whole picture with a hole per person (head and upper body
            // down to the bottom of the picture). One outline with the holes
            // joined at the corner; the even-odd fill leaves them out.
            let mut pts = vec![(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0), (0.0, 0.0)];
            for &(x, y, w, h) in faces {
                let (x0, x1) = (clamp(x - 0.7 * w), clamp(x + 1.7 * w));
                let y0 = clamp(y - 0.5 * h);
                pts.extend([(x0, y0), (x0, 1.0), (x1, 1.0), (x1, y0), (x0, y0), (0.0, 0.0)]);
            }
            (vec![], vec![pts])
        }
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
    /// Points in pixels, with the outline's vertical extent to skip lines quickly.
    Polygon { pts: Vec<(f32, f32)>, y0: f32, y1: f32 },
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
            .chain(sel.polygons.iter().filter(|p| p.len() >= 3).map(|p| {
                let pts: Vec<(f32, f32)> = p.iter().map(|&(x, y)| (x * w, y * h)).collect();
                let y0 = pts.iter().map(|p| p.1).fold(f32::INFINITY, f32::min);
                let y1 = pts.iter().map(|p| p.1).fold(f32::NEG_INFINITY, f32::max);
                PxShape::Polygon { pts, y0, y1 }
            }))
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
            let mut fill = |a: f32, b: f32| {
                let a = (a.round().max(0.0) as usize).min(width);
                let b = (b.round().max(0.0) as usize).min(width);
                if a < b {
                    keep[a..b].fill(true);
                }
            };
            for s in &self.shapes {
                match s {
                    &PxShape::Rect { x0, x1, y0, y1 } => {
                        if py >= y0 && py < y1 {
                            fill(x0, x1);
                        }
                    }
                    &PxShape::Ellipse { cx, cy, rx, ry } => {
                        let dy = if ry > 0.0 { (py - cy) / ry } else { 2.0 };
                        if dy.abs() < 1.0 {
                            let half = rx * (1.0 - dy * dy).sqrt();
                            fill(cx - half, cx + half);
                        }
                    }
                    PxShape::Polygon { pts, y0, y1 } => {
                        if py < *y0 || py >= *y1 {
                            continue;
                        }
                        // Where the outline crosses this line; inside between pairs.
                        let mut xs: Vec<f32> = Vec::with_capacity(8);
                        for i in 0..pts.len() {
                            let (ax, ay) = pts[i];
                            let (bx, by) = pts[(i + 1) % pts.len()];
                            if (ay <= py) != (by <= py) {
                                xs.push(ax + (py - ay) / (by - ay) * (bx - ax));
                            }
                        }
                        xs.sort_by(|a, b| a.total_cmp(b));
                        for pair in xs.chunks_exact(2) {
                            fill(pair[0], pair[1]);
                        }
                    }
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
            polygons: vec![],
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
        let s = Selector::new(&Selection { shapes: vec![], polygons: vec![], qualifier: Some(q) }, 3, 1, Some(table));
        let y = [300, 300, 1000];
        let cbs = [cb as i32, 512, cb as i32];
        let crs = [cr as i32, 512, cr as i32];
        let mut keep = [false; 3];
        s.line_keep(0, &y, &cbs, &crs, &mut keep);
        // Red passes; grey fails the hue test; red at 1000 fails the luma range.
        assert_eq!(keep, [true, false, false]);
    }

    #[test]
    fn polygon_spans_even_odd() {
        // A triangle with its point at the top centre, and an L shape.
        let sel = Selection {
            shapes: vec![],
            polygons: vec![
                vec![(0.5, 0.0), (1.0, 1.0), (0.0, 1.0)],
            ],
            qualifier: None,
        };
        assert!(sel.is_active());
        let s = Selector::new(&sel, 100, 100, None);
        let z = vec![512; 100];
        let mut keep = vec![false; 100];
        // Line 50: x from about 25 to 75.
        let n = s.line_keep(50, &z, &z, &z, &mut keep);
        assert!((49..=51).contains(&n), "n {n}");
        assert!(!keep[23] && keep[27] && keep[72] && !keep[77]);
        // Line 99: almost the whole width.
        assert!(s.line_keep(99, &z, &z, &z, &mut keep) >= 98);

        let l = Selection {
            shapes: vec![],
            polygons: vec![vec![(0.0, 0.0), (0.2, 0.0), (0.2, 0.8), (1.0, 0.8), (1.0, 1.0), (0.0, 1.0)]],
            qualifier: None,
        };
        let s = Selector::new(&l, 100, 100, None);
        assert_eq!(s.line_keep(10, &z, &z, &z, &mut keep), 20);
        assert_eq!(s.line_keep(90, &z, &z, &z, &mut keep), 100);
        // Fewer than three points is no region at all.
        let none = Selection { shapes: vec![], polygons: vec![vec![(0.1, 0.1), (0.9, 0.9)]], qualifier: None };
        assert!(!none.is_active());
    }

    #[test]
    fn person_parts() {
        let face = [(0.4, 0.2, 0.2, 0.2)];
        let z = vec![512; 100];
        let mut keep = vec![false; 100];
        let count = |shapes: Vec<Shape>, polygons: Vec<Vec<(f32, f32)>>, line: usize, keep: &mut Vec<bool>| {
            let s = Selector::new(&Selection { shapes, polygons, qualifier: None }, 100, 100, None);
            s.line_keep(line, &z, &z, &z, keep)
        };
        // Hair sits above the face, clothing below the chin.
        let (s, p) = person_regions(&face, Part::Hair);
        assert!(count(s.clone(), p.clone(), 15, &mut keep) > 0 && count(s, p, 35, &mut keep) == 0);
        let (s, p) = person_regions(&face, Part::Clothing);
        assert!(count(s.clone(), p.clone(), 30, &mut keep) == 0 && count(s, p, 60, &mut keep) > 30);
        // Background: everything left and right of the person, all of the top.
        let (s, p) = person_regions(&face, Part::Background);
        assert_eq!(count(s.clone(), p.clone(), 5, &mut keep), 100);
        let n = count(s, p, 60, &mut keep);
        // The person is 0.26 .. 0.74 wide: 48 pixels left out.
        assert!((50..=54).contains(&n), "n {n}");
        assert!(keep[10] && !keep[50] && keep[90]);
        // No face: nothing measured.
        let (s, p) = person_regions(&[], Part::Background);
        assert_eq!(count(s, p, 50, &mut keep), 0);
    }

    #[test]
    fn wrapping_hue_range() {
        assert!(hue_in_range(350.0, 340.0, 20.0));
        assert!(hue_in_range(10.0, 340.0, 20.0));
        assert!(!hue_in_range(100.0, 340.0, 20.0));
    }
}
