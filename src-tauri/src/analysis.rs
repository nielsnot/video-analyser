//! Luma analysis on raw v210 frames (10-bit 4:2:2 YCbCr, as delivered by
//! DeckLink / UltraStudio hardware).
//!
//! Everything here works on the *untouched* code values coming off the wire.
//! Nothing is converted to RGB, so super-blacks (codes below 64) and
//! super-whites (codes above 940) are kept and measured exactly.

/// Number of horizontal columns in the waveform image.
pub const WF_COLS: usize = 720;
/// Number of vertical bins: 10-bit has 1024 codes, two codes per row.
pub const WF_ROWS: usize = 512;

/// 10-bit "legal" black (0 %) and white (100 %) in limited range.
pub const BLACK_10: u16 = 64;
pub const WHITE_10: u16 = 940;

/// Size of the binary header in front of the waveform pixels.
pub const HEADER_LEN: usize = 16;

/// Convert a 10-bit luma code value to IRE-style percent (limited range).
pub fn code_to_percent(code: f32) -> f32 {
    (code - BLACK_10 as f32) / (WHITE_10 - BLACK_10) as f32 * 100.0
}

/// Convert percent to a 10-bit code value (may fall outside 64..940).
pub fn percent_to_code(pct: f32) -> u16 {
    let c = BLACK_10 as f32 + pct / 100.0 * (WHITE_10 - BLACK_10) as f32;
    c.round().clamp(0.0, 1023.0) as u16
}

/// Row bytes of a v210 line as DeckLink lays it out (48 pixels per 128 bytes).
pub fn v210_row_bytes(width: usize) -> usize {
    width.div_ceil(48) * 128
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LumaStats {
    pub min_code: u16,
    pub max_code: u16,
    /// Pixels with Y below 64 (below 0 %).
    pub below_black: u64,
    /// Pixels with Y above 940 (above 100 %).
    pub above_white: u64,
    pub total: u64,
}

impl LumaStats {
    pub fn below_black_pct(&self) -> f32 {
        if self.total == 0 { 0.0 } else { self.below_black as f32 / self.total as f32 * 100.0 }
    }
    pub fn above_white_pct(&self) -> f32 {
        if self.total == 0 { 0.0 } else { self.above_white as f32 / self.total as f32 * 100.0 }
    }
}

/// Reusable waveform accumulator.
pub struct Waveform {
    counts: Vec<u32>,
    col_of_x: Vec<u16>,
    width: usize,
}

impl Default for Waveform {
    fn default() -> Self {
        Self::new()
    }
}

impl Waveform {
    pub fn new() -> Self {
        Self { counts: vec![0; WF_COLS * WF_ROWS], col_of_x: Vec::new(), width: 0 }
    }

    fn prepare(&mut self, width: usize) {
        if self.width != width {
            self.col_of_x = (0..width).map(|x| (x * WF_COLS / width) as u16).collect();
            self.width = width;
        }
        self.counts.iter_mut().for_each(|c| *c = 0);
    }

    /// Accumulate one v210 frame. Returns the luma statistics.
    pub fn accumulate_v210(&mut self, data: &[u8], width: usize, height: usize, row_bytes: usize) -> LumaStats {
        let mut stats = LumaStats { min_code: u16::MAX, max_code: 0, ..Default::default() };
        if width == 0 || height == 0 || row_bytes < width.div_ceil(6) * 16 {
            return LumaStats::default();
        }
        self.prepare(width);
        let counts = &mut self.counts;
        let col_of_x = &self.col_of_x;

        let mut push = |x: usize, y: u16, stats: &mut LumaStats| {
            let row = ((1023 - y as usize) >> 1).min(WF_ROWS - 1);
            counts[row * WF_COLS + col_of_x[x] as usize] += 1;
            if y < stats.min_code { stats.min_code = y; }
            if y > stats.max_code { stats.max_code = y; }
            if y < BLACK_10 { stats.below_black += 1; }
            if y > WHITE_10 { stats.above_white += 1; }
        };

        for line in 0..height {
            let start = line * row_bytes;
            let Some(row) = data.get(start..start + row_bytes) else { break };
            let mut x = 0usize;
            for group in row.chunks_exact(16) {
                if x >= width { break; }
                let w = |i: usize| u32::from_le_bytes([group[i * 4], group[i * 4 + 1], group[i * 4 + 2], group[i * 4 + 3]]);
                let (w0, w1, w2, w3) = (w(0), w(1), w(2), w(3));
                // Luma positions inside a 6-pixel v210 group.
                let ys = [
                    (w0 >> 10) & 0x3ff,
                    w1 & 0x3ff,
                    (w1 >> 20) & 0x3ff,
                    (w2 >> 10) & 0x3ff,
                    w3 & 0x3ff,
                    (w3 >> 20) & 0x3ff,
                ];
                for y in ys {
                    if x >= width { break; }
                    push(x, y as u16, &mut stats);
                    x += 1;
                }
            }
        }
        stats.total = (width * height) as u64;
        if stats.min_code == u16::MAX { stats.min_code = 0; }
        stats
    }

    /// Render the accumulated counts to an 8-bit intensity image, prefixed by
    /// a 16-byte header: cols, rows, seq, reserved (all u32 little-endian).
    /// Row 0 is the top of the scope (code 1023).
    pub fn render(&self, height: usize, seq: u32) -> Vec<u8> {
        let mut out = Vec::with_capacity(HEADER_LEN + WF_COLS * WF_ROWS);
        out.extend_from_slice(&(WF_COLS as u32).to_le_bytes());
        out.extend_from_slice(&(WF_ROWS as u32).to_le_bytes());
        out.extend_from_slice(&seq.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());

        // Pixels that land in one column; a cell holding ~1/16 of a column is full brightness.
        let per_col = (height * self.width.max(1) / WF_COLS).max(1) as f32;
        let reference = (per_col / 16.0).max(2.0);
        let scale = 255.0 / (1.0 + reference).ln();
        out.extend(self.counts.iter().map(|&c| {
            if c == 0 { 0u8 } else { ((1.0 + c as f32).ln() * scale).clamp(24.0, 255.0) as u8 }
        }));
        out
    }

    /// Raw count at (row, col); used by tests.
    #[cfg(test)]
    pub fn count(&self, row: usize, col: usize) -> u32 {
        self.counts[row * WF_COLS + col]
    }
}

/// Pack six luma values (with neutral chroma) into one v210 group.
pub fn pack_v210_group(y: [u16; 6]) -> [u8; 16] {
    let c = 512u32;
    let y: [u32; 6] = y.map(|v| v.min(1023) as u32);
    let words = [
        c | (y[0] << 10) | (c << 20),
        y[1] | (c << 10) | (y[2] << 20),
        c | (y[3] << 10) | (c << 20),
        y[4] | (c << 10) | (y[5] << 20),
    ];
    let mut out = [0u8; 16];
    for (i, w) in words.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_from_luma(width: usize, height: usize, f: impl Fn(usize, usize) -> u16) -> (Vec<u8>, usize) {
        let rb = v210_row_bytes(width);
        let mut data = vec![0u8; rb * height];
        for line in 0..height {
            for g in 0..width.div_ceil(6) {
                let mut ys = [64u16; 6];
                for (i, y) in ys.iter_mut().enumerate() {
                    let x = g * 6 + i;
                    if x < width { *y = f(x, line); }
                }
                let off = line * rb + g * 16;
                data[off..off + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        (data, rb)
    }

    #[test]
    fn percent_mapping() {
        assert_eq!(percent_to_code(0.0), 64);
        assert_eq!(percent_to_code(100.0), 940);
        assert!((code_to_percent(1019.0) - 109.02).abs() < 0.05);
        assert!((code_to_percent(4.0) + 6.85).abs() < 0.05);
    }

    #[test]
    fn row_bytes() {
        assert_eq!(v210_row_bytes(1920), 5120);
        assert_eq!(v210_row_bytes(1280), 3456);
        assert_eq!(v210_row_bytes(720), 1920);
    }

    #[test]
    fn keeps_superwhite_and_superblack() {
        // Left half super-black (code 20 = -5 %), right half super-white (code 1000 = 107 %).
        let (w, h) = (1920, 4);
        let (data, rb) = frame_from_luma(w, h, |x, _| if x < w / 2 { 20 } else { 1000 });
        let mut wf = Waveform::new();
        let s = wf.accumulate_v210(&data, w, h, rb);
        assert_eq!(s.min_code, 20);
        assert_eq!(s.max_code, 1000);
        assert_eq!(s.below_black, (w / 2 * h) as u64);
        assert_eq!(s.above_white, (w / 2 * h) as u64);
        assert_eq!(s.total, (w * h) as u64);
        // Super-white lands in the right half of the scope, at row (1023-1000)/2.
        let row_white = (1023 - 1000) / 2;
        let row_black = (1023 - 20) / 2;
        assert!(wf.count(row_white, WF_COLS - 1) > 0);
        assert!(wf.count(row_black, 0) > 0);
        assert_eq!(wf.count(row_white, 0), 0);
    }

    #[test]
    fn odd_width_partial_group() {
        // 1280 is not a multiple of 6: the last group is partial.
        let (w, h) = (1280, 2);
        let (data, rb) = frame_from_luma(w, h, |x, _| if x == w - 1 { 1019 } else { 502 });
        let mut wf = Waveform::new();
        let s = wf.accumulate_v210(&data, w, h, rb);
        assert_eq!(s.total, (w * h) as u64);
        assert_eq!(s.max_code, 1019);
        assert_eq!(s.above_white, 2);
        assert_eq!(s.below_black, 0);
    }

    #[test]
    fn render_header_and_size() {
        let (w, h) = (720, 2);
        let (data, rb) = frame_from_luma(w, h, |_, _| 502);
        let mut wf = Waveform::new();
        wf.accumulate_v210(&data, w, h, rb);
        let img = wf.render(h, 7);
        assert_eq!(img.len(), HEADER_LEN + WF_COLS * WF_ROWS);
        assert_eq!(u32::from_le_bytes(img[0..4].try_into().unwrap()), WF_COLS as u32);
        assert_eq!(u32::from_le_bytes(img[8..12].try_into().unwrap()), 7);
        let row = (1023 - 502) / 2;
        assert!(img[HEADER_LEN + row * WF_COLS] > 0);
        assert_eq!(img[HEADER_LEN], 0);
    }
}
