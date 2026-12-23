//! 3D LUTs (.cube) applied to the picture and/or the measurements.
//!
//! A .cube LUT maps normalised R'G'B' (0.0 = 0 %, 1.0 = 100 %) to R'G'B'.
//! To apply it cheaply to the YCbCr signal, it is resampled once into a
//! 65 x 65 x 65 table indexed by 10-bit Y, Cb and Cr codes, which is then
//! interpolated per pixel. Values outside the LUT's input domain are clamped
//! to it, so a LUT always removes super-whites and super-blacks.

use std::sync::Arc;

use crate::analysis::{rgb_to_ycbcr_codes, ycbcr_to_rgb_codes, Matrix};

#[derive(Clone, Debug)]
pub struct Cube {
    pub title: String,
    pub size: usize,
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
    /// size^3 entries, red changing fastest.
    pub data: Vec<[f32; 3]>,
}

/// Parse an Adobe / Resolve .cube 3D LUT.
pub fn parse_cube(text: &str) -> Result<Cube, String> {
    let mut size = 0usize;
    let mut title = String::new();
    let mut dmin = [0.0f32; 3];
    let mut dmax = [1.0f32; 3];
    let mut data = Vec::new();
    for (n, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let first = parts.next().unwrap_or("");
        let nums = |parts: std::str::SplitWhitespace| -> Result<[f32; 3], String> {
            let v: Vec<f32> = parts.map(|p| p.parse::<f32>()).collect::<Result<_, _>>().map_err(|_| format!("Line {}: not a number", n + 1))?;
            if v.len() != 3 {
                return Err(format!("Line {}: expected three values", n + 1));
            }
            Ok([v[0], v[1], v[2]])
        };
        match first {
            "TITLE" => title = line[5..].trim().trim_matches('"').to_string(),
            "LUT_3D_SIZE" => {
                size = parts.next().and_then(|s| s.parse().ok()).ok_or(format!("Line {}: bad LUT_3D_SIZE", n + 1))?;
                if !(2..=256).contains(&size) {
                    return Err(format!("LUT_3D_SIZE {size} is not supported"));
                }
            }
            "LUT_1D_SIZE" => return Err("1D LUTs are not supported; use a 3D LUT".into()),
            "DOMAIN_MIN" => dmin = nums(parts)?,
            "DOMAIN_MAX" => dmax = nums(parts)?,
            _ if first.starts_with(|c: char| c.is_ascii_digit() || c == '-' || c == '.') => {
                let v = nums(line.split_whitespace())?;
                data.push(v);
            }
            _ => {} // other keywords (e.g. LUT_3D_INPUT_RANGE) are ignored
        }
    }
    if size == 0 {
        return Err("No LUT_3D_SIZE found: is this a 3D .cube LUT?".into());
    }
    if data.len() != size * size * size {
        return Err(format!("Expected {} entries for size {size}, found {}", size * size * size, data.len()));
    }
    Ok(Cube { title, size, domain_min: dmin, domain_max: dmax, data })
}

impl Cube {
    /// Trilinear lookup of normalised R'G'B'.
    pub fn sample(&self, rgb: [f32; 3]) -> [f32; 3] {
        let n = self.size;
        let mut idx = [0usize; 3];
        let mut frac = [0f32; 3];
        for c in 0..3 {
            let range = (self.domain_max[c] - self.domain_min[c]).max(1e-6);
            let t = ((rgb[c] - self.domain_min[c]) / range).clamp(0.0, 1.0) * (n - 1) as f32;
            let i = (t.floor() as usize).min(n - 2);
            idx[c] = i;
            frac[c] = t - i as f32;
        }
        let at = |r: usize, g: usize, b: usize| self.data[(b * n + g) * n + r];
        let mut out = [0f32; 3];
        for (dr, wr) in [(0, 1.0 - frac[0]), (1, frac[0])] {
            for (dg, wg) in [(0, 1.0 - frac[1]), (1, frac[1])] {
                for (db, wb) in [(0, 1.0 - frac[2]), (1, frac[2])] {
                    let w = wr * wg * wb;
                    if w == 0.0 {
                        continue;
                    }
                    let v = at(idx[0] + dr, idx[1] + dg, idx[2] + db);
                    for c in 0..3 {
                        out[c] += v[c] * w;
                    }
                }
            }
        }
        out
    }
}

const GRID: usize = 65; // grid points over codes 0..1024, every 16 codes
const STEP: i32 = 16;

/// The LUT resampled onto a YCbCr code grid for one colour matrix.
pub struct YccLut {
    table: Vec<[u16; 3]>,
}

impl YccLut {
    pub fn new(cube: &Cube, matrix: Matrix) -> Self {
        let mut table = Vec::with_capacity(GRID * GRID * GRID);
        for cr in 0..GRID {
            for cb in 0..GRID {
                for y in 0..GRID {
                    let code = |i: usize| (i as i32 * STEP).min(1023);
                    let (r, g, b) = ycbcr_to_rgb_codes(code(y), code(cb), code(cr), matrix);
                    let norm = |v: i32| (v - 64) as f32 / 876.0;
                    let o = cube.sample([norm(r), norm(g), norm(b)]);
                    let (oy, ocb, ocr) = rgb_to_ycbcr_codes(o[0] as f64, o[1] as f64, o[2] as f64, matrix);
                    table.push([oy, ocb, ocr]);
                }
            }
        }
        Self { table }
    }

    /// Apply to one pixel (10-bit codes).
    #[inline]
    pub fn apply(&self, y: i32, cb: i32, cr: i32) -> (i32, i32, i32) {
        let split = |v: i32| {
            let v = v.clamp(0, 1023);
            ((v / STEP) as usize, v % STEP)
        };
        let (yi, yf) = split(y);
        let (bi, bf) = split(cb);
        let (ri, rf) = split(cr);
        let at = |a: usize, b: usize, c: usize| &self.table[(c * GRID + b) * GRID + a];
        let mut acc = [0i32; 3];
        for (dy, wy) in [(0, STEP - yf), (1, yf)] {
            if wy == 0 {
                continue;
            }
            for (db, wb) in [(0, STEP - bf), (1, bf)] {
                if wb == 0 {
                    continue;
                }
                for (dr, wr) in [(0, STEP - rf), (1, rf)] {
                    if wr == 0 {
                        continue;
                    }
                    let w = wy * wb * wr;
                    let v = at(yi + dy, bi + db, ri + dr);
                    acc[0] += v[0] as i32 * w;
                    acc[1] += v[1] as i32 * w;
                    acc[2] += v[2] as i32 * w;
                }
            }
        }
        let d = STEP * STEP * STEP;
        ((acc[0] + d / 2) / d, (acc[1] + d / 2) / d, (acc[2] + d / 2) / d)
    }

    /// Apply in place to a line of per-pixel Y, Cb, Cr.
    pub fn apply_line(&self, y: &mut [i32], cb: &mut [i32], cr: &mut [i32]) {
        for i in 0..y.len() {
            let (a, b, c) = self.apply(y[i], cb[i], cr[i]);
            y[i] = a;
            cb[i] = b;
            cr[i] = c;
        }
    }
}

/// How many LUTs can be loaded at once. A 33-point LUT takes about 0.4 MB and
/// a 65-point one about 3.3 MB, so even a full bank stays around 100 MB.
pub const MAX_LUTS: usize = 32;

/// The loaded LUTs, each with a fixed id, in the order they were loaded.
#[derive(Default)]
pub struct LutBank {
    entries: Vec<(u64, String, Arc<Cube>)>,
    next_id: u64,
}

impl LutBank {
    /// Add a LUT and return its id.
    pub fn add(&mut self, title: String, cube: Cube) -> Result<u64, String> {
        if self.entries.len() >= MAX_LUTS {
            return Err(format!("At most {MAX_LUTS} LUTs can be loaded. Remove one first."));
        }
        self.next_id += 1;
        self.entries.push((self.next_id, title, Arc::new(cube)));
        Ok(self.next_id)
    }

    pub fn get(&self, id: u64) -> Option<(&str, &Arc<Cube>)> {
        self.entries.iter().find(|e| e.0 == id).map(|e| (e.1.as_str(), &e.2))
    }

    /// Remove a LUT; false if there was none with this id.
    pub fn remove(&mut self, id: u64) -> bool {
        let before = self.entries.len();
        self.entries.retain(|e| e.0 != id);
        self.entries.len() != before
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

/// How many resampled tables the analyser keeps (about 1.6 MB each), so
/// switching between recently used LUTs needs no rebuild.
pub const TABLES_KEPT: usize = 8;

/// Resampled tables by LUT id and matrix, least recently used first.
#[derive(Default)]
pub struct TableCache {
    tables: Vec<(u64, Matrix, YccLut)>,
}

impl TableCache {
    /// The table for this LUT and matrix, built if it isn't kept yet.
    pub fn get(&mut self, id: u64, matrix: Matrix, cube: &Cube) -> &YccLut {
        match self.tables.iter().position(|t| t.0 == id && t.1 == matrix) {
            Some(i) => {
                let t = self.tables.remove(i);
                self.tables.push(t);
            }
            None => {
                if self.tables.len() >= TABLES_KEPT {
                    self.tables.remove(0);
                }
                self.tables.push((id, matrix, YccLut::new(cube, matrix)));
            }
        }
        &self.tables.last().unwrap().2
    }

    #[cfg(test)]
    fn kept(&self) -> Vec<u64> {
        self.tables.iter().map(|t| t.0).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(n: usize) -> String {
        let mut s = format!("TITLE \"Identity\"\nLUT_3D_SIZE {n}\n");
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    let f = |v: usize| v as f32 / (n - 1) as f32;
                    s.push_str(&format!("{:.6} {:.6} {:.6}\n", f(r), f(g), f(b)));
                }
            }
        }
        s
    }

    #[test]
    fn parses_and_rejects() {
        let c = parse_cube(&identity(5)).unwrap();
        assert_eq!((c.size, c.data.len(), c.title.as_str()), (5, 125, "Identity"));
        assert!(parse_cube("LUT_1D_SIZE 4\n0 0 0").is_err());
        assert!(parse_cube("LUT_3D_SIZE 2\n0 0 0\n").unwrap_err().contains("Expected 8"));
    }

    #[test]
    fn identity_keeps_legal_colours() {
        let cube = parse_cube(&identity(17)).unwrap();
        let lut = YccLut::new(&cube, Matrix::Rec709);
        for (r, g, b) in [(0.5, 0.5, 0.5), (0.75, 0.0, 0.0), (0.2, 0.6, 0.9), (1.0, 1.0, 1.0)] {
            let (y, cb, cr) = rgb_to_ycbcr_codes(r, g, b, Matrix::Rec709);
            let (oy, ocb, ocr) = lut.apply(y as i32, cb as i32, cr as i32);
            // Resampling on a YCbCr grid costs at most a few codes near the gamut edges.
            assert!((oy - y as i32).abs() <= 3 && (ocb - cb as i32).abs() <= 3 && (ocr - cr as i32).abs() <= 3, "{r},{g},{b}");
        }
        // Super-white is clamped to the LUT's domain (100 %).
        let (oy, _, _) = lut.apply(1000, 512, 512);
        assert!((oy - 940).abs() <= 4, "super-white became {oy}");
    }

    #[test]
    fn inverting_lut() {
        let mut s = String::from("LUT_3D_SIZE 2\n");
        for b in 0..2 {
            for g in 0..2 {
                for r in 0..2 {
                    s.push_str(&format!("{} {} {}\n", 1 - r, 1 - g, 1 - b));
                }
            }
        }
        let lut = YccLut::new(&parse_cube(&s).unwrap(), Matrix::Rec709);
        let (y, _, _) = lut.apply(64, 512, 512); // black -> white
        assert!((y - 940).abs() <= 2, "{y}");
        let (y, _, _) = lut.apply(502, 512, 512); // 50 % grey stays 50 %
        assert!((y - 502).abs() <= 2, "{y}");
    }

    #[test]
    fn bank_has_a_limit_and_stable_ids() {
        let mut bank = LutBank::default();
        let a = bank.add("A".into(), parse_cube(&identity(2)).unwrap()).unwrap();
        let b = bank.add("B".into(), parse_cube(&identity(2)).unwrap()).unwrap();
        assert!(bank.remove(a) && !bank.remove(a));
        assert_eq!(bank.get(b).map(|(t, _)| t), Some("B"));
        // A removed id is never handed out again.
        let c = bank.add("C".into(), parse_cube(&identity(2)).unwrap()).unwrap();
        assert!(c != a && c != b);
        while bank.len() < MAX_LUTS {
            bank.add("x".into(), parse_cube(&identity(2)).unwrap()).unwrap();
        }
        assert!(bank.add("too many".into(), parse_cube(&identity(2)).unwrap()).is_err());
    }

    #[test]
    fn table_cache_keeps_the_recent_ones() {
        let cube = parse_cube(&identity(2)).unwrap();
        let mut cache = TableCache::default();
        for id in 1..=TABLES_KEPT as u64 {
            cache.get(id, Matrix::Rec709, &cube);
        }
        cache.get(1, Matrix::Rec709, &cube); // used again: now the most recent
        cache.get(99, Matrix::Rec709, &cube); // pushes out the oldest, which is 2
        let kept = cache.kept();
        assert_eq!(kept.len(), TABLES_KEPT);
        assert!(kept.contains(&1) && !kept.contains(&2) && kept.contains(&99));
        // Another matrix needs its own table.
        cache.get(99, Matrix::Rec2020, &cube);
        assert_eq!(cache.kept().iter().filter(|&&i| i == 99).count(), 2);
    }
}
