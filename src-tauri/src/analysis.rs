//! Analysis of raw v210 frames (10-bit 4:2:2 YCbCr, as delivered by DeckLink /
//! UltraStudio hardware).
//!
//! Everything here works on the *untouched* code values coming off the wire.
//! Super-blacks (codes below 64) and super-whites (codes above 940) are kept
//! and measured exactly. RGB values are derived from YCbCr in the 10-bit code
//! domain without clamping, so out-of-gamut RGB is measured too.

use crate::lut::YccLut;
use crate::selection::{chroma_table, Qualifier, Selection, Selector};
use std::ops::Range;
use std::sync::Arc;

/// Waveform image size: 512 columns, 512 rows (two 10-bit codes per row).
pub const WF_COLS: usize = 512;
pub const WF_ROWS: usize = 512;
/// Colour of the luma waveform: one RGB value per 2 x 2 waveform cells.
pub const WFC_SIZE: usize = 256;
/// Vectorscope histogram: 256 x 256 bins (4 codes of Cb / Cr per bin).
pub const VEC_SIZE: usize = 256;
/// Histogram bins per channel: one per 10-bit code.
pub const HIST_BINS: usize = 1024;
/// Maximum preview width in pixels.
pub const PREVIEW_MAX_W: usize = 640;

/// 10-bit "legal" black (0 %) and white (100 %) in limited range.
pub const BLACK_10: i32 = 64;
pub const WHITE_10: i32 = 940;
/// EBU R103 tolerance for RGB components: -5 % and 105 %.
pub const R103_LO: i32 = 20;
pub const R103_HI: i32 = 984;

/// Channel indices used for waveforms, histograms and ranges.
pub const CH_Y: usize = 0;
pub const CH_CB: usize = 1;
pub const CH_CR: usize = 2;
pub const CH_R: usize = 3;
pub const CH_G: usize = 4;
pub const CH_B: usize = 5;
pub const CHANNELS: usize = 6;

/// Bits selecting which products the UI wants. Also used as section tags.
pub mod mask {
    pub const PREVIEW: u32 = 1 << 0;
    pub const WF_Y: u32 = 1 << 1;
    pub const WF_CB: u32 = 1 << 2;
    pub const WF_CR: u32 = 1 << 3;
    pub const WF_R: u32 = 1 << 4;
    pub const WF_G: u32 = 1 << 5;
    pub const WF_B: u32 = 1 << 6;
    pub const VECTOR: u32 = 1 << 7;
    pub const HISTOGRAM: u32 = 1 << 8;
    pub const STATS: u32 = 1 << 9;
    /// Preview-sized 10-bit luma (u16 per pixel), for zebra and false colour.
    pub const PREVIEW_Y: u32 = 1 << 10;
    /// Preview-sized 10-bit Cb and Cr (two u16 per pixel), for gamut checks.
    pub const PREVIEW_C: u32 = 1 << 11;
    /// Preview-sized detail map (u8 per pixel), for focus peaking.
    pub const DETAIL: u32 = 1 << 12;
    /// Preview-sized selection mask (u8 per pixel: 1 = measured), only sent
    /// while regions or a qualifier are active.
    pub const PREVIEW_SEL: u32 = 1 << 13;
    /// One full-resolution line (Y, Cb, Cr per pixel) at the probe position.
    pub const LINE: u32 = 1 << 14;
    /// A sharp cut-out of the picture where the picture panel is zoomed in.
    pub const ZOOM: u32 = 1 << 15;
    /// The colour of the luma waveform (WFC_SIZE x WFC_SIZE RGB, 8 bits each).
    pub const WF_COLOR: u32 = 1 << 16;
    pub const PREVIEW_ANY: u32 = PREVIEW | PREVIEW_Y | PREVIEW_C | DETAIL | PREVIEW_SEL;
    /// Waveform bit per channel, indexed by `CH_*`.
    pub const WF: [u32; super::CHANNELS] = [WF_Y, WF_CB, WF_CR, WF_R, WF_G, WF_B];
}

/// Magic number at the start of an encoded frame: "VAF1".
pub const FRAME_MAGIC: u32 = u32::from_le_bytes(*b"VAF1");

/// Convert a 10-bit code value to percent of the legal range.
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

/// YCbCr colour matrix.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Matrix {
    Rec601,
    Rec709,
    Rec2020,
}

impl Matrix {
    /// (Kr, Kb) luma coefficients.
    pub fn kr_kb(self) -> (f64, f64) {
        match self {
            Matrix::Rec601 => (0.299, 0.114),
            Matrix::Rec709 => (0.2126, 0.0722),
            Matrix::Rec2020 => (0.2627, 0.0593),
        }
    }
    /// The usual matrix for a picture height: SD uses 601, everything else 709.
    pub fn auto_for(height: usize) -> Self {
        if height > 0 && height <= 576 { Matrix::Rec601 } else { Matrix::Rec709 }
    }
    pub fn name(self) -> &'static str {
        match self {
            Matrix::Rec601 => "Rec. 601",
            Matrix::Rec709 => "Rec. 709",
            Matrix::Rec2020 => "Rec. 2020",
        }
    }
}

/// The matrix chosen in the UI: automatic, or a fixed one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MatrixSetting {
    #[default]
    Auto,
    Fixed(Matrix),
}

impl MatrixSetting {
    /// "auto", "601", "709" or "2020".
    pub fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "auto" => MatrixSetting::Auto,
            "601" => MatrixSetting::Fixed(Matrix::Rec601),
            "709" => MatrixSetting::Fixed(Matrix::Rec709),
            "2020" => MatrixSetting::Fixed(Matrix::Rec2020),
            _ => return None,
        })
    }

    /// The matrix to use. Automatic follows the picture height, except that a
    /// PQ or HLG signal always uses BT.2020 (BT.2100).
    pub fn resolve(self, height: usize, transfer: Transfer) -> Matrix {
        match self {
            MatrixSetting::Fixed(m) => m,
            MatrixSetting::Auto if transfer != Transfer::Sdr => Matrix::Rec2020,
            MatrixSetting::Auto => Matrix::auto_for(height),
        }
    }
}

/// QC luma limits as 10-bit codes: -1 % and 103 % (EBU R 103).
pub const DEFAULT_QC_LIMITS: (u16, u16) = (55, 966);

/// Fixed-point (16.16) coefficients to go from YCbCr codes to RGB codes.
#[derive(Clone, Copy, Debug)]
struct RgbCoeffs {
    r_cr: i32,
    g_cb: i32,
    g_cr: i32,
    b_cb: i32,
}

impl RgbCoeffs {
    fn new(m: Matrix) -> Self {
        let (kr, kb) = m.kr_kb();
        let kg = 1.0 - kr - kb;
        // Chroma codes span 896 for +-0.5, luma 876 for 0..1.
        let s = 876.0 / 896.0;
        let fx = |v: f64| (v * s * 65536.0).round() as i32;
        Self {
            r_cr: fx(2.0 * (1.0 - kr)),
            b_cb: fx(2.0 * (1.0 - kb)),
            g_cb: fx(2.0 * kb * (1.0 - kb) / kg),
            g_cr: fx(2.0 * kr * (1.0 - kr) / kg),
        }
    }
    /// Convert a line of per-pixel Y, Cb, Cr into R, G, B (vectorisable).
    fn rgb_line(&self, y: &[i32], cb: &[i32], cr: &[i32], r: &mut [i32], g: &mut [i32], b: &mut [i32]) {
        let n = y.len();
        let (cb, cr, r, g, b) = (&cb[..n], &cr[..n], &mut r[..n], &mut g[..n], &mut b[..n]);
        for i in 0..n {
            r[i] = y[i] + ((self.r_cr * (cr[i] - 512)) >> 16);
        }
        for i in 0..n {
            g[i] = y[i] - ((self.g_cb * (cb[i] - 512) + self.g_cr * (cr[i] - 512)) >> 16);
        }
        for i in 0..n {
            b[i] = y[i] + ((self.b_cb * (cb[i] - 512)) >> 16);
        }
    }

    #[inline(always)]
    fn rgb(&self, y: i32, cb: i32, cr: i32) -> (i32, i32, i32) {
        let dcb = cb - 512;
        let dcr = cr - 512;
        (
            y + ((self.r_cr * dcr) >> 16),
            y - ((self.g_cb * dcb + self.g_cr * dcr) >> 16),
            y + ((self.b_cb * dcb) >> 16),
        )
    }
}

/// RGB code values (10-bit scale, 64 = 0 %, 940 = 100 %, unclamped) for a YCbCr triplet.
pub fn ycbcr_to_rgb_codes(y: i32, cb: i32, cr: i32, m: Matrix) -> (i32, i32, i32) {
    RgbCoeffs::new(m).rgb(y, cb, cr)
}

/// YCbCr codes for normalised RGB (0.0 = 0 %, 1.0 = 100 %, values outside are allowed).
/// Result is clamped to the valid v210 range 4..1019.
pub fn rgb_to_ycbcr_codes(r: f64, g: f64, b: f64, m: Matrix) -> (u16, u16, u16) {
    let (kr, kb) = m.kr_kb();
    let kg = 1.0 - kr - kb;
    let y = kr * r + kg * g + kb * b;
    let cb = (b - y) / (2.0 * (1.0 - kb));
    let cr = (r - y) / (2.0 * (1.0 - kr));
    let q = |v: f64| v.round().clamp(4.0, 1019.0) as u16;
    (q(64.0 + 876.0 * y), q(512.0 + 896.0 * cb), q(512.0 + 896.0 * cr))
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LumaStats {
    pub min_code: u16,
    pub max_code: u16,
    /// Pixels with Y below 64 (below 0 %).
    pub below_black: u64,
    /// Pixels with Y above 940 (above 100 %).
    pub above_white: u64,
    /// Pixels outside the QC luma limits (by default -1 % and 103 %, EBU R 103).
    pub under_limit: u64,
    pub over_limit: u64,
    pub total: u64,
}

impl LumaStats {
    pub fn below_black_pct(&self) -> f32 {
        if self.total == 0 { 0.0 } else { self.below_black as f32 / self.total as f32 * 100.0 }
    }
    pub fn above_white_pct(&self) -> f32 {
        if self.total == 0 { 0.0 } else { self.above_white as f32 / self.total as f32 * 100.0 }
    }
    pub fn under_limit_pct(&self) -> f32 {
        if self.total == 0 { 0.0 } else { self.under_limit as f32 / self.total as f32 * 100.0 }
    }
    pub fn over_limit_pct(&self) -> f32 {
        if self.total == 0 { 0.0 } else { self.over_limit as f32 / self.total as f32 * 100.0 }
    }
}

/// Min / max code value of one channel in a frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChannelRange {
    pub min: i32,
    pub max: i32,
}

/// Numbers measured on one frame.
#[derive(Clone, Copy, Debug, Default)]
pub struct FrameStats {
    pub luma: LumaStats,
    pub ranges: [Option<ChannelRange>; CHANNELS],
    /// Pixels where R, G or B is outside the EBU R103 range (-5 % .. 105 %),
    /// when RGB was computed for this frame.
    pub rgb_outside_r103: Option<u64>,
    pub matrix: Option<Matrix>,
    /// Share of the picture that was analysed, when a region or qualifier is active.
    pub selected_pct: Option<f32>,
    /// Black borders: top, bottom, left, right (source pixels).
    pub blanking: [u32; 4],
    /// How long the picture has been exactly the same (seconds; 0 when it moves).
    pub frozen_seconds: f32,
    /// HDR light levels (cd/m²): the brightest max(R,G,B) and the frame
    /// average, with a PQ or HLG source.
    pub light: Option<(f32, f32)>,
}

impl FrameStats {
    pub fn rgb_outside_r103_pct(&self) -> Option<f32> {
        let total = self.luma.total.max(1) as f32;
        self.rgb_outside_r103.map(|n| n as f32 / total * 100.0)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Preview {
    pub width: usize,
    pub height: usize,
    /// 8-bit RGB, row-major, no padding.
    pub rgb: Option<Vec<u8>>,
    /// 10-bit luma per preview pixel.
    pub y: Option<Vec<u16>>,
    /// 10-bit Cb, Cr per preview pixel (interleaved).
    pub c: Option<Vec<u16>>,
    /// Local detail (luma gradient, 0..255) per preview pixel, measured at full resolution.
    pub detail: Option<Vec<u8>>,
    /// 1 where the preview pixel is measured (regions / qualifier), else 0.
    pub selected: Option<Vec<u8>>,
}

/// One picture line at full resolution (Cb / Cr repeated per pixel).
#[derive(Clone, Debug, Default)]
pub struct ProbeLine {
    pub row: usize,
    pub y: Vec<u16>,
    pub cb: Vec<u16>,
    pub cr: Vec<u16>,
}

/// Everything the UI can ask for, for one analysed frame.
#[derive(Clone, Debug, Default)]
pub struct Products {
    pub seq: u32,
    pub width: usize,
    pub height: usize,
    pub preview: Option<Preview>,
    /// Full-resolution line at the probe position.
    pub line: Option<ProbeLine>,
    /// Waveform intensity images (WF_COLS x WF_ROWS, row 0 = code 1023), per channel.
    pub waveforms: [Option<Vec<u8>>; CHANNELS],
    /// Vectorscope counts, VEC_SIZE x VEC_SIZE, index = (cr >> 2) * VEC_SIZE + (cb >> 2).
    pub vectorscope: Option<Vec<u32>>,
    /// Histogram counts, CHANNELS x HIST_BINS (RGB clamped to 0..1023).
    pub histogram: Option<Vec<u32>>,
    pub ranges: [Option<ChannelRange>; CHANNELS],
    /// Cut-outs for zoomed picture panels, per window (set by the pipeline).
    pub zooms: Vec<(String, ZoomCrop)>,
    /// Colour of the luma waveform, WFC_SIZE x WFC_SIZE RGB.
    pub wf_color: Option<Vec<u8>>,
}

#[inline(always)]
fn wf_row(code: i32) -> usize {
    ((1023 - code.clamp(0, 1023)) >> 1) as usize
}

/// A 3D LUT and where it applies.
#[derive(Clone, Copy)]
pub struct LutUse<'a> {
    pub lut: &'a YccLut,
    /// Apply to the picture preview.
    pub view: bool,
    /// Apply before all measurements (scopes see the graded signal).
    pub measure: bool,
}

/// What one frame's analysis computes, derived from a `Request`.
#[derive(Clone, Copy)]
struct Plan<'a> {
    /// QC luma limits as 10-bit codes: pixels below / above are counted.
    qc_lo: i32,
    qc_hi: i32,
    wf_color: bool,
    wf: [bool; CHANNELS],
    vec: bool,
    hist: bool,
    rgb: bool,
    chroma: bool,
    /// Code -> cd/m² table: measure the light levels (HDR source only).
    nits: Option<&'a [f32]>,
}

/// Accumulators for one horizontal band of a frame. Bands are analysed in
/// parallel and merged afterwards.
struct Band {
    wf: Vec<Vec<u32>>,
    /// Sums of R, G, B (8-bit) per colour cell of the luma waveform.
    wfc: Vec<u32>,
    vec: Vec<u32>,
    hist: Vec<u32>,
    lo: [i32; CHANNELS],
    hi: [i32; CHANNELS],
    below_black: u64,
    above_white: u64,
    under_limit: u64,
    over_limit: u64,
    rgb_out: u64,
    /// Pixels that were analysed (all of them, or the selected ones).
    included: u64,
    /// Brightest pixel (cd/m²) and the sum over all pixels, whole frame.
    light_peak: f32,
    light_sum: f64,
}

impl Band {
    fn new() -> Self {
        Self {
            // The large planes are allocated the first time they are wanted:
            // most of the time only a few of them are.
            wfc: Vec::new(),
            wf: (0..CHANNELS).map(|_| Vec::new()).collect(),
            vec: Vec::new(),
            hist: vec![0; CHANNELS * HIST_BINS],
            lo: [i32::MAX; CHANNELS],
            hi: [i32::MIN; CHANNELS],
            below_black: 0,
            above_white: 0,
            under_limit: 0,
            over_limit: 0,
            rgb_out: 0,
            included: 0,
            light_peak: 0.0,
            light_sum: 0.0,
        }
    }

    fn reset(&mut self, w: &Plan) {
        for (c, buf) in self.wf.iter_mut().enumerate() {
            if w.wf[c] {
                clear_plane(buf, WF_COLS * WF_ROWS);
            }
        }
        if w.vec {
            clear_plane(&mut self.vec, VEC_SIZE * VEC_SIZE);
        }
        if w.hist {
            self.hist.fill(0);
        }
        if w.wf_color {
            clear_plane(&mut self.wfc, WFC_SIZE * WFC_SIZE * 3);
        }
        self.lo = [i32::MAX; CHANNELS];
        self.hi = [i32::MIN; CHANNELS];
        self.below_black = 0;
        self.above_white = 0;
        self.under_limit = 0;
        self.over_limit = 0;
        self.rgb_out = 0;
        self.included = 0;
        self.light_peak = 0.0;
        self.light_sum = 0.0;
    }

    #[allow(clippy::too_many_arguments)]
    fn process(
        &mut self,
        data: &[u8],
        row_bytes: usize,
        width: usize,
        rows: Range<usize>,
        cols: &[usize],
        w: &Plan,
        coeffs: &RgbCoeffs,
        sel: &Selector,
        lut: Option<&YccLut>,
        lowpass: bool,
    ) {
        let pairs = width.div_ceil(2);
        let mut tmp = if lowpass { vec![0i32; width] } else { vec![] };
        let mut ly = vec![0i32; width];
        let mut lcb = vec![0i32; pairs];
        let mut lcr = vec![0i32; pairs];
        // Chroma expanded to one value per pixel (simple, vectorisable loops).
        let px_chroma = w.chroma || sel.active || lut.is_some() || w.nits.is_some();
        // Light levels are measured on the untouched signal of every pixel.
        // On a plain pass the RGB computed below already is that; otherwise
        // (selection, measuring LUT, low-pass, or no RGB wanted) they get
        // their own RGB conversion here.
        let light_apart = w.nits.is_some() && (sel.active || lut.is_some() || lowpass || !w.rgb);
        let (mut xr, mut xg, mut xb) =
            if light_apart { (vec![0i32; width], vec![0i32; width], vec![0i32; width]) } else { (vec![], vec![], vec![]) };
        let (mut pcb, mut pcr) = if px_chroma { (vec![0i32; width], vec![0i32; width]) } else { (vec![], vec![]) };
        // With a selection, the selected pixels of each line are copied into
        // these compact buffers and everything below runs on them.
        let mut keep = if sel.active { vec![false; width] } else { vec![] };
        let cap = if sel.active { width } else { 0 };
        let (mut sy, mut scb, mut scr) = (Vec::with_capacity(cap), Vec::with_capacity(cap), Vec::with_capacity(cap));
        let mut scols: Vec<usize> = Vec::with_capacity(cap);
        let (mut lr, mut lg, mut lb) =
            if w.rgb { (vec![0i32; width], vec![0i32; width], vec![0i32; width]) } else { (vec![], vec![], vec![]) };
        let (lo, hi) = (&mut self.lo, &mut self.hi);

        for line in rows {
            let row = &data[line * row_bytes..line * row_bytes + row_bytes];
            decode_line(row, width, &mut ly, &mut lcb, &mut lcr);
            if px_chroma {
                for x in 0..width {
                    pcb[x] = lcb[x >> 1];
                    pcr[x] = lcr[x >> 1];
                }
            }
            if light_apart {
                coeffs.rgb_line(&ly, &pcb, &pcr, &mut xr, &mut xg, &mut xb);
                add_light(&mut self.light_peak, &mut self.light_sum, &xr, &xg, &xb, w.nits.unwrap_or(&[]));
            }
            if let Some(l) = lut {
                l.apply_line(&mut ly, &mut pcb, &mut pcr);
            }
            if lowpass {
                lowpass_line(&mut ly, &mut tmp);
                if px_chroma {
                    lowpass_line(&mut pcb, &mut tmp);
                    lowpass_line(&mut pcr, &mut tmp);
                }
            }

            let (ys, cbs, crs, cs): (&[i32], &[i32], &[i32], &[usize]) = if sel.active {
                let n = sel.line_keep(line, &ly, &pcb, &pcr, &mut keep);
                sy.clear();
                scb.clear();
                scr.clear();
                scols.clear();
                if n > 0 {
                    for x in 0..width {
                        if keep[x] {
                            sy.push(ly[x]);
                            scb.push(pcb[x]);
                            scr.push(pcr[x]);
                            scols.push(cols[x]);
                        }
                    }
                }
                (&sy, &scb, &scr, &scols)
            } else {
                (&ly, &pcb, &pcr, cols)
            };
            let n = ys.len();
            if n == 0 {
                continue;
            }
            self.included += n as u64;

            // Luma statistics and waveform.
            let (mut l_lo, mut l_hi, mut l_bb, mut l_aw) = (lo[CH_Y], hi[CH_Y], 0u32, 0u32);
            let (mut l_ul, mut l_ol) = (0u32, 0u32);
            for &y in ys {
                l_lo = l_lo.min(y);
                l_hi = l_hi.max(y);
                l_bb += (y < BLACK_10) as u32;
                l_aw += (y > WHITE_10) as u32;
                l_ul += (y < w.qc_lo) as u32;
                l_ol += (y > w.qc_hi) as u32;
            }
            lo[CH_Y] = l_lo;
            hi[CH_Y] = l_hi;
            self.below_black += l_bb as u64;
            self.above_white += l_aw as u64;
            self.under_limit += l_ul as u64;
            self.over_limit += l_ol as u64;
            if w.wf[CH_Y] {
                accumulate_wf(&mut self.wf[CH_Y], ys, cs);
            }
            if w.hist {
                accumulate_hist(&mut self.hist[CH_Y * HIST_BINS..(CH_Y + 1) * HIST_BINS], ys);
            }

            // Chroma.
            if w.chroma {
                for (c, line) in [(CH_CB, cbs), (CH_CR, crs)] {
                    let (mut c_lo, mut c_hi) = (lo[c], hi[c]);
                    for &v in line {
                        c_lo = c_lo.min(v);
                        c_hi = c_hi.max(v);
                    }
                    lo[c] = c_lo;
                    hi[c] = c_hi;
                    if w.wf[c] {
                        accumulate_wf(&mut self.wf[c], line, cs);
                    }
                    if w.hist {
                        accumulate_hist(&mut self.hist[c * HIST_BINS..(c + 1) * HIST_BINS], line);
                    }
                }
                if w.vec {
                    for (&cb, &cr) in cbs.iter().zip(crs) {
                        self.vec[(cr as usize >> 2) * VEC_SIZE + (cb as usize >> 2)] += 1;
                    }
                }
            }

            // RGB.
            if w.rgb {
                let (lr, lg, lb) = (&mut lr[..n], &mut lg[..n], &mut lb[..n]);
                coeffs.rgb_line(ys, cbs, crs, lr, lg, lb);
                let mut out = 0u32;
                for x in 0..n {
                    let (r, g, b) = (lr[x], lg[x], lb[x]);
                    out += ((r < R103_LO) | (r > R103_HI) | (g < R103_LO) | (g > R103_HI) | (b < R103_LO) | (b > R103_HI))
                        as u32;
                }
                self.rgb_out += out as u64;
                if let (Some(nits), false) = (w.nits, light_apart) {
                    add_light(&mut self.light_peak, &mut self.light_sum, lr, lg, lb, nits);
                }
                if w.wf_color {
                    // Colour of the luma trace: the pixels' RGB per (coarser) cell.
                    let wfc = &mut self.wfc;
                    for x in 0..n {
                        let cell = ((wf_row(ys[x]) >> 1) * WFC_SIZE + (cs[x] >> 1)) * 3;
                        wfc[cell] += (lr[x].clamp(0, 1023) >> 2) as u32;
                        wfc[cell + 1] += (lg[x].clamp(0, 1023) >> 2) as u32;
                        wfc[cell + 2] += (lb[x].clamp(0, 1023) >> 2) as u32;
                    }
                }
                for (c, line) in [(CH_R, &*lr), (CH_G, &*lg), (CH_B, &*lb)] {
                    let (mut c_lo, mut c_hi) = (lo[c], hi[c]);
                    for &v in line.iter() {
                        c_lo = c_lo.min(v);
                        c_hi = c_hi.max(v);
                    }
                    lo[c] = c_lo;
                    hi[c] = c_hi;
                    if w.wf[c] {
                        accumulate_wf(&mut self.wf[c], line, cs);
                    }
                    if w.hist {
                        accumulate_hist(&mut self.hist[c * HIST_BINS..(c + 1) * HIST_BINS], line);
                    }
                }
            }
        }
    }

    /// Add another band's results into this one.
    fn merge(&mut self, other: &Band, w: &Plan) {
        for c in 0..CHANNELS {
            if w.wf[c] {
                for (a, b) in self.wf[c].iter_mut().zip(&other.wf[c]) {
                    *a += b;
                }
            }
            self.lo[c] = self.lo[c].min(other.lo[c]);
            self.hi[c] = self.hi[c].max(other.hi[c]);
        }
        if w.vec {
            for (a, b) in self.vec.iter_mut().zip(&other.vec) {
                *a += b;
            }
        }
        if w.hist {
            for (a, b) in self.hist.iter_mut().zip(&other.hist) {
                *a += b;
            }
        }
        if w.wf_color {
            for (a, b) in self.wfc.iter_mut().zip(&other.wfc) {
                *a += b;
            }
        }
        self.below_black += other.below_black;
        self.above_white += other.above_white;
        self.under_limit += other.under_limit;
        self.over_limit += other.over_limit;
        self.rgb_out += other.rgb_out;
        self.included += other.included;
        self.light_peak = self.light_peak.max(other.light_peak);
        self.light_sum += other.light_sum;
    }
}

/// What to measure in one frame, and how. Fields have names so that, for
/// example, the product mask and the sequence number can't be swapped.
#[derive(Clone, Copy)]
pub struct Request<'a> {
    /// Products to compute, a combination of `mask` bits.
    pub want: u32,
    pub matrix: Matrix,
    /// Regions and qualifier limiting the measurements.
    pub selection: &'a Selection,
    /// Line plot position, 0 (top) .. 1 (bottom).
    pub probe: f32,
    pub lut: Option<LutUse<'a>>,
    /// Sequence number the products carry.
    pub seq: u32,
    /// Measure through a horizontal low-pass filter, as EBU R 103 recommends,
    /// so one-pixel overshoots on sharp edges don't count as errors.
    pub lowpass: bool,
    /// QC luma limits as 10-bit codes (pixels below / above are counted).
    pub qc_limits: (u16, u16),
    /// The source's transfer: with PQ or HLG the light levels are measured.
    pub transfer: Transfer,
}

static NO_SELECTION: Selection = Selection { shapes: Vec::new(), polygons: Vec::new(), qualifier: None };

impl Default for Request<'_> {
    fn default() -> Self {
        Self {
            want: mask::STATS,
            matrix: Matrix::Rec709,
            selection: &NO_SELECTION,
            probe: 0.5,
            lut: None,
            seq: 0,
            lowpass: false,
            qc_limits: DEFAULT_QC_LIMITS,
            transfer: Transfer::Sdr,
        }
    }
}

/// Zero a plane, allocating it the first time.
fn clear_plane(buf: &mut Vec<u32>, len: usize) {
    if buf.len() == len {
        buf.fill(0);
    } else {
        *buf = vec![0; len];
    }
}

/// Add one line to the light levels: each pixel's largest RGB component in
/// cd/m² (as MaxCLL and MaxFALL define it).
fn add_light(peak: &mut f32, sum: &mut f64, r: &[i32], g: &[i32], b: &[i32], nits: &[f32]) {
    let mut line = 0f32;
    for x in 0..r.len() {
        let m = r[x].max(g[x]).max(b[x]).clamp(0, 1023) as usize;
        let n = nits[m];
        *peak = peak.max(n);
        line += n;
    }
    *sum += line as f64;
}

/// Reusable per-frame analyser. Keeps its buffers between frames and spreads
/// the work over the available CPU cores.
pub struct FrameAnalyzer {
    bands: Vec<Band>,
    chroma_cache: Option<(Qualifier, Matrix, Arc<Vec<bool>>)>,
    threads: usize,
    cols: Vec<usize>,
    width: usize,
    lut: Vec<u8>,
    lut_ref: usize,
    /// Code -> cd/m² table for the last HDR transfer measured.
    nits: Option<(Transfer, Arc<[f32]>)>,
    /// The previous frame's fingerprint and when the picture last changed.
    last_fingerprint: u64,
    changed_at: Option<std::time::Instant>,
}

impl Default for FrameAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

impl FrameAnalyzer {
    pub fn new() -> Self {
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).clamp(1, 8);
        Self::with_threads(threads)
    }

    pub fn with_threads(threads: usize) -> Self {
        let threads = threads.max(1);
        Self {
            bands: (0..threads).map(|_| Band::new()).collect(),
            chroma_cache: None,
            nits: None,
            last_fingerprint: 0,
            changed_at: None,
            threads,
            cols: Vec::new(),
            width: 0,
            lut: Vec::new(),
            lut_ref: 0,
        }
    }

    /// Analyse one v210 frame.
    pub fn analyze(&mut self, data: &[u8], width: usize, height: usize, row_bytes: usize, req: &Request) -> (FrameStats, Products) {
        let Request { want, matrix, selection: sel, probe, lut, seq, lowpass, qc_limits, transfer } = *req;
        let mut stats = FrameStats { matrix: Some(matrix), ..Default::default() };
        let mut products = Products { seq, width, height, ..Default::default() };
        if width == 0 || height == 0 || row_bytes < width.div_ceil(6) * 16 || data.len() < row_bytes * height {
            return (stats, products);
        }

        if self.width != width {
            self.cols = (0..width).map(|x| x * WF_COLS / width).collect();
            self.width = width;
        }

        let wf: [bool; CHANNELS] = std::array::from_fn(|c| want & mask::WF[c] != 0);
        let hist = want & mask::HISTOGRAM != 0;
        let vec = want & mask::VECTOR != 0;
        let rgb = wf[CH_R] || wf[CH_G] || wf[CH_B] || hist;
        let (qc_lo, qc_hi) = (qc_limits.0 as i32, qc_limits.1 as i32);
        let wf_color = want & mask::WF_COLOR != 0 && wf[CH_Y];
        let rgb = rgb || wf_color;
        // HDR light levels: code -> cd/m² table, built when the transfer changes.
        if transfer != Transfer::Sdr && self.nits.as_ref().map(|(t, _)| *t) != Some(transfer) {
            self.nits = Some((transfer, transfer.nits_table().into()));
        }
        let nits_table = if transfer == Transfer::Sdr { None } else { self.nits.as_ref().map(|(_, t)| t.clone()) };
        let nits = nits_table.as_deref();
        let wants = Plan { qc_lo, qc_hi, wf_color, wf, vec, hist, rgb, chroma: rgb || wf[CH_CB] || wf[CH_CR] || vec, nits };
        let coeffs = RgbCoeffs::new(matrix);

        // Regions and qualifier. The qualifier's chroma table is cached.
        let chroma = sel.qualifier.map(|q| {
            match &self.chroma_cache {
                Some((cq, cm, table)) if *cq == q && *cm == matrix => table.clone(),
                _ => {
                    let table = Arc::new(chroma_table(&q, matrix));
                    self.chroma_cache = Some((q, matrix, table.clone()));
                    table
                }
            }
        });
        let selector = Selector::new(sel, width, height, chroma);
        let measure_lut = lut.filter(|l| l.measure).map(|l| l.lut);
        let view_lut = lut.filter(|l| l.view).map(|l| l.lut);

        // Split the frame into bands of whole lines, one per thread.
        let n = self.threads.min(height.div_ceil(64)).max(1);
        let per = height.div_ceil(n);
        let cols = &self.cols;
        let bands = &mut self.bands[..n];
        for b in bands.iter_mut() {
            b.reset(&wants);
        }
        if n == 1 {
            bands[0].process(data, row_bytes, width, 0..height, cols, &wants, &coeffs, &selector, measure_lut, lowpass);
        } else {
            std::thread::scope(|s| {
                for (i, band) in bands.iter_mut().enumerate() {
                    let rows = (i * per).min(height)..((i + 1) * per).min(height);
                    let (wants, coeffs, selector) = (&wants, &coeffs, &selector);
                    s.spawn(move || band.process(data, row_bytes, width, rows, cols, wants, coeffs, selector, measure_lut, lowpass));
                }
            });
            let (first, rest) = bands.split_at_mut(1);
            for b in rest.iter() {
                first[0].merge(b, &wants);
            }
        }
        let acc = &self.bands[0];

        stats.luma = LumaStats {
            min_code: acc.lo[CH_Y].clamp(0, 1023) as u16,
            max_code: acc.hi[CH_Y].clamp(0, 1023) as u16,
            below_black: acc.below_black,
            above_white: acc.above_white,
            under_limit: acc.under_limit,
            over_limit: acc.over_limit,
            total: acc.included,
        };
        if selector.active {
            stats.selected_pct = Some(acc.included as f32 / (width * height) as f32 * 100.0);
        }
        for c in 0..CHANNELS {
            if acc.lo[c] <= acc.hi[c] {
                stats.ranges[c] = Some(ChannelRange { min: acc.lo[c], max: acc.hi[c] });
            }
        }
        if wants.rgb {
            stats.rgb_outside_r103 = Some(acc.rgb_out);
        }
        if wants.nits.is_some() {
            stats.light = Some((acc.light_peak, (acc.light_sum / (width * height) as f64) as f32));
        }
        products.ranges = stats.ranges;

        // Waveform images.
        let per_col = (height * width / WF_COLS).max(1);
        self.ensure_lut(per_col);
        let acc = &self.bands[0];
        for c in 0..CHANNELS {
            if wants.wf[c] {
                let lut = &self.lut;
                products.waveforms[c] = Some(acc.wf[c].iter().map(|&v| lut[(v as usize).min(lut.len() - 1)]).collect());
            }
        }
        if wants.vec {
            products.vectorscope = Some(acc.vec.clone());
        }
        if wants.wf_color {
            // Average colour per cell, brightened so its largest component is
            // full: the trace's own intensity says how many pixels are there.
            let mut out = vec![0u8; WFC_SIZE * WFC_SIZE * 3];
            for (o, sum) in out.chunks_exact_mut(3).zip(acc.wfc.chunks_exact(3)) {
                let m = sum[0].max(sum[1]).max(sum[2]);
                if m > 0 {
                    for k in 0..3 {
                        o[k] = ((sum[k] as u64 * 255 + m as u64 / 2) / m as u64) as u8;
                    }
                }
            }
            products.wf_color = Some(out);
        }
        if wants.hist {
            products.histogram = Some(acc.hist.clone());
        }
        if want & mask::PREVIEW_ANY != 0 {
            products.preview =
                Some(make_preview(data, width, height, row_bytes, &coeffs, want, &selector, view_lut, measure_lut));
        }
        if want & mask::LINE != 0 {
            products.line = Some(probe_line(data, width, height, row_bytes, probe, measure_lut));
        }

        // Whole-frame QC measurements (regions don't apply): black borders
        // (at or below 2 %), a frozen picture, and HDR light levels.
        stats.blanking = blanking(data, width, height, row_bytes, 82);
        let fp = fingerprint(data, width, height, row_bytes);
        let now = std::time::Instant::now();
        if fp != self.last_fingerprint || self.changed_at.is_none() {
            self.last_fingerprint = fp;
            self.changed_at = Some(now);
        }
        stats.frozen_seconds = self.changed_at.map_or(0.0, |t| now.duration_since(t).as_secs_f32());
        (stats, products)
    }

    /// Logarithmic count -> intensity table. A cell holding ~1/16 of a column is full brightness.
    fn ensure_lut(&mut self, per_col: usize) {
        if self.lut_ref == per_col && !self.lut.is_empty() {
            return;
        }
        let reference = (per_col as f32 / 16.0).max(2.0);
        let scale = 255.0 / (1.0 + reference).ln();
        self.lut = (0..4096u32)
            .map(|c| if c == 0 { 0 } else { ((1.0 + c as f32).ln() * scale).clamp(24.0, 255.0) as u8 })
            .collect();
        self.lut_ref = per_col;
    }
}

/// Black borders around the picture (letterbox, pillarbox): how many whole
/// lines or columns at each edge are black, [top, bottom, left, right] in
/// source pixels. A line counts as black when every sampled pixel is at or
/// below `black` (a 10-bit luma code). Searches at most a third of the
/// picture from each edge; an all-black picture has no borders.
pub fn blanking(data: &[u8], width: usize, height: usize, row_bytes: usize, black: i32) -> [u32; 4] {
    if width < 8 || height < 8 || data.len() < row_bytes * height {
        return [0; 4];
    }
    let row = |y: usize| &data[y * row_bytes..y * row_bytes + row_bytes];
    let line_black = |y: usize| (0..width).step_by(4).all(|x| sample_v210(row(y), x).0 <= black);
    let col_black = |x: usize| (0..height).step_by(4).all(|y| sample_v210(row(y), x).0 <= black);
    let limit_h = height / 3;
    let limit_w = width / 3;
    let top = (0..limit_h).take_while(|&y| line_black(y)).count();
    if top == limit_h && line_black(height / 2) {
        return [0; 4]; // (nearly) all black: that's a black picture, not borders
    }
    let bottom = (0..limit_h).take_while(|&i| line_black(height - 1 - i)).count();
    let left = (0..limit_w).take_while(|&x| col_black(x)).count();
    let right = (0..limit_w).take_while(|&i| col_black(width - 1 - i)).count();
    [top as u32, bottom as u32, left as u32, right as u32]
}

/// A fingerprint of the picture (a sparse grid of luma samples), to notice a
/// frozen picture: a live camera always has a little noise, a frozen source
/// repeats exactly the same frame.
pub fn fingerprint(data: &[u8], width: usize, height: usize, row_bytes: usize) -> u64 {
    if width == 0 || height == 0 || data.len() < row_bytes * height {
        return 0;
    }
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for y in (0..height).step_by(5) {
        let line = &data[y * row_bytes..y * row_bytes + row_bytes];
        for x in (0..width).step_by(7) {
            let (yy, cb, cr) = sample_v210(line, x);
            for v in [yy, cb, cr] {
                h ^= v as u64;
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
        }
    }
    h
}

/// Transfer curve of the source (Settings > HDR source).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Transfer {
    #[default]
    Sdr,
    Pq,
    Hlg,
}

impl Transfer {
    /// "sdr", "pq" or "hlg".
    pub fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "sdr" => Transfer::Sdr,
            "pq" => Transfer::Pq,
            "hlg" => Transfer::Hlg,
            _ => return None,
        })
    }

    /// Display light (cd/m²) per 10-bit narrow-range code. PQ: BT.2100 EOTF.
    /// HLG: per component on a 1000 cd/m² display (system gamma 1.2), the
    /// usual approximation for light-level statistics.
    pub fn nits_table(self) -> Vec<f32> {
        (0..1024)
            .map(|code| {
                let e = ((code as f64 - 64.0) / 876.0).clamp(0.0, 1.0);
                let nits = match self {
                    Transfer::Pq => crate::hdr::pq_nits(e),
                    Transfer::Hlg => crate::hdr::hlg_nits(e),
                    Transfer::Sdr => 100.0 * e.powf(2.4),
                };
                nits as f32
            })
            .collect()
    }
}

/// Light levels of one frame (CTA-861.3): the brightest pixel's max(R, G, B)
/// in cd/m² (towards MaxCLL) and the frame average of max(R, G, B) (towards
/// MaxFALL). Every pixel counts.
#[cfg(test)]
pub fn light_levels(data: &[u8], width: usize, height: usize, row_bytes: usize, matrix: Matrix, nits: &[f32]) -> (f32, f32) {
    if width == 0 || height == 0 || data.len() < row_bytes * height || nits.len() < 1024 {
        return (0.0, 0.0);
    }
    let (peak, sum) = light_rows(data, width, 0..height, row_bytes, matrix, nits);
    (peak, (sum / (width * height) as f64) as f32)
}

/// Brightest max(R,G,B) and the sum of max(R,G,B) over some lines, in cd/m².
#[cfg(test)]
fn light_rows(data: &[u8], width: usize, rows: Range<usize>, row_bytes: usize, matrix: Matrix, nits: &[f32]) -> (f32, f64) {
    let coeffs = RgbCoeffs::new(matrix);
    let pairs = width.div_ceil(2);
    let (mut ly, mut lcb, mut lcr) = (vec![0i32; width], vec![0i32; pairs], vec![0i32; pairs]);
    let (mut pcb, mut pcr) = (vec![0i32; width], vec![0i32; width]);
    let (mut r, mut g, mut b) = (vec![0i32; width], vec![0i32; width], vec![0i32; width]);
    let (mut peak, mut sum) = (0f32, 0f64);
    for y in rows {
        decode_line(&data[y * row_bytes..y * row_bytes + row_bytes], width, &mut ly, &mut lcb, &mut lcr);
        for x in 0..width {
            pcb[x] = lcb[x >> 1];
            pcr[x] = lcr[x >> 1];
        }
        coeffs.rgb_line(&ly, &pcb, &pcr, &mut r, &mut g, &mut b);
        let mut line = 0f32;
        for x in 0..width {
            let m = r[x].max(g[x]).max(b[x]).clamp(0, 1023) as usize;
            let n = nits[m];
            peak = peak.max(n);
            line += n;
        }
        sum += line as f64;
    }
    (peak, sum)
}

/// Horizontal 5-tap binomial low-pass (1 4 6 4 1) / 16, edges held.
fn lowpass_line(v: &mut [i32], tmp: &mut Vec<i32>) {
    let n = v.len();
    if n < 3 {
        return;
    }
    tmp.clear();
    tmp.extend_from_slice(v);
    let at = |i: isize| tmp[i.clamp(0, n as isize - 1) as usize];
    for (i, out) in v.iter_mut().enumerate() {
        let i = i as isize;
        *out = (at(i - 2) + 4 * at(i - 1) + 6 * at(i) + 4 * at(i + 1) + at(i + 2) + 8) >> 4;
    }
}

/// A sharp cut-out of the picture for the zoomed picture panel: the source
/// pixels in `rect` (fractions of the picture), at most `max_w` wide, picked
/// without blending so single pixels stay single pixels.
#[derive(Clone, Debug)]
pub struct ZoomCrop {
    /// The cut-out in source pixels.
    pub x0: u16,
    pub y0: u16,
    pub w: u16,
    pub h: u16,
    /// Size of the image below.
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<u8>,
    /// 10-bit luma per pixel, for false colour.
    pub y: Vec<u16>,
}

#[allow(clippy::too_many_arguments)]
pub fn zoom_crop(
    data: &[u8],
    width: usize,
    height: usize,
    row_bytes: usize,
    matrix: Matrix,
    rect: [f32; 4],
    max_w: usize,
    view_lut: Option<&YccLut>,
) -> Option<ZoomCrop> {
    if width == 0 || height == 0 || data.len() < row_bytes * height {
        return None;
    }
    let [fx0, fy0, fx1, fy1] = rect.map(|v| v.clamp(0.0, 1.0));
    let x0 = (fx0 * width as f32).floor() as usize;
    let y0 = (fy0 * height as f32).floor() as usize;
    let x1 = ((fx1 * width as f32).ceil() as usize).clamp(x0 + 1, width);
    let y1 = ((fy1 * height as f32).ceil() as usize).clamp(y0 + 1, height);
    let (sw, sh) = (x1 - x0, y1 - y0);
    let ow = sw.min(max_w.max(1));
    let oh = ((sh * ow + sw / 2) / sw).max(1);
    let coeffs = RgbCoeffs::new(matrix);
    let to8 = |v: i32| (((v - BLACK_10) * 255 + 438) / (WHITE_10 - BLACK_10)).clamp(0, 255) as u8;
    let mut rgb = Vec::with_capacity(ow * oh * 3);
    let mut ys = Vec::with_capacity(ow * oh);
    let sx_of: Vec<usize> = (0..ow).map(|ox| x0 + ((ox * 2 + 1) * sw / (ow * 2)).min(sw - 1)).collect();
    for oy in 0..oh {
        let sy = y0 + ((oy * 2 + 1) * sh / (oh * 2)).min(sh - 1);
        let line = &data[sy * row_bytes..sy * row_bytes + row_bytes];
        for &sx in &sx_of {
            let (y, cb, cr) = sample_v210(line, sx);
            let (y, cb, cr) = match view_lut {
                Some(l) => l.apply(y, cb, cr),
                None => (y, cb, cr),
            };
            let (r, g, b) = coeffs.rgb(y, cb, cr);
            rgb.extend_from_slice(&[to8(r), to8(g), to8(b)]);
            ys.push(y.clamp(0, 1023) as u16);
        }
    }
    Some(ZoomCrop { x0: x0 as u16, y0: y0 as u16, w: sw as u16, h: sh as u16, width: ow, height: oh, rgb, y: ys })
}

/// Decode one v210 line into per-pixel Y and per-pair Cb / Cr.
fn decode_line(row: &[u8], width: usize, ly: &mut [i32], lcb: &mut [i32], lcr: &mut [i32]) {
    let groups = width.div_ceil(6);
    for (gi, g) in row.chunks_exact(16).take(groups).enumerate() {
        let w0 = u32::from_le_bytes([g[0], g[1], g[2], g[3]]);
        let w1 = u32::from_le_bytes([g[4], g[5], g[6], g[7]]);
        let w2 = u32::from_le_bytes([g[8], g[9], g[10], g[11]]);
        let w3 = u32::from_le_bytes([g[12], g[13], g[14], g[15]]);
        let ys = [w0 >> 10, w1, w1 >> 20, w2 >> 10, w3, w3 >> 20];
        let cbs = [w0, w1 >> 10, w2 >> 20];
        let crs = [w0 >> 20, w2, w3 >> 10];
        let x0 = gi * 6;
        if x0 + 6 <= width {
            for i in 0..6 {
                ly[x0 + i] = (ys[i] & 0x3ff) as i32;
            }
            for i in 0..3 {
                lcb[x0 / 2 + i] = (cbs[i] & 0x3ff) as i32;
                lcr[x0 / 2 + i] = (crs[i] & 0x3ff) as i32;
            }
        } else {
            for i in 0..(width - x0) {
                ly[x0 + i] = (ys[i] & 0x3ff) as i32;
                if i % 2 == 0 {
                    lcb[(x0 + i) / 2] = (cbs[i / 2] & 0x3ff) as i32;
                    lcr[(x0 + i) / 2] = (crs[i / 2] & 0x3ff) as i32;
                }
            }
        }
    }
}

/// Add one line to a waveform. Runs of pixels landing in the same cell are
/// counted locally first: incrementing the same counter back to back is slow,
/// and flat areas of a picture do exactly that.
#[inline]
fn accumulate_wf(wf: &mut [u32], line: &[i32], cols: &[usize]) {
    let mut cell = usize::MAX;
    let mut run = 0u32;
    for (&v, &col) in line.iter().zip(cols) {
        let c = wf_row(v) * WF_COLS + col;
        if c == cell {
            run += 1;
        } else {
            if run > 0 {
                wf[cell] += run;
            }
            cell = c;
            run = 1;
        }
    }
    if run > 0 {
        wf[cell] += run;
    }
}

/// Add one line to a histogram (values clamped to 0..1023), run-length counted like `accumulate_wf`.
#[inline]
fn accumulate_hist(hist: &mut [u32], line: &[i32]) {
    let mut bin = usize::MAX;
    let mut run = 0u32;
    for &v in line {
        let b = v.clamp(0, 1023) as usize;
        if b == bin {
            run += 1;
        } else {
            if run > 0 {
                hist[bin] += run;
            }
            bin = b;
            run = 1;
        }
    }
    if run > 0 {
        hist[bin] += run;
    }
}

/// Read Y, Cb, Cr of pixel `x` from one v210 line.
#[inline]
pub fn sample_v210(row: &[u8], x: usize) -> (i32, i32, i32) {
    let g = &row[(x / 6) * 16..(x / 6) * 16 + 16];
    let w = |i: usize| u32::from_le_bytes([g[i * 4], g[i * 4 + 1], g[i * 4 + 2], g[i * 4 + 3]]);
    let (w0, w1, w2, w3) = (w(0), w(1), w(2), w(3));
    let i = x % 6;
    let y = match i {
        0 => (w0 >> 10) & 0x3ff,
        1 => w1 & 0x3ff,
        2 => (w1 >> 20) & 0x3ff,
        3 => (w2 >> 10) & 0x3ff,
        4 => w3 & 0x3ff,
        _ => (w3 >> 20) & 0x3ff,
    };
    let (cb, cr) = match i / 2 {
        0 => (w0 & 0x3ff, (w0 >> 20) & 0x3ff),
        1 => ((w1 >> 10) & 0x3ff, w2 & 0x3ff),
        _ => ((w2 >> 20) & 0x3ff, (w3 >> 10) & 0x3ff),
    };
    (y as i32, cb as i32, cr as i32)
}

/// Decode the line at `probe` (0 = top, 1 = bottom) at full resolution.
fn probe_line(data: &[u8], width: usize, height: usize, row_bytes: usize, probe: f32, lut: Option<&YccLut>) -> ProbeLine {
    let row = ((probe.clamp(0.0, 1.0) * (height - 1) as f32).round() as usize).min(height - 1);
    let pairs = width.div_ceil(2);
    let (mut ly, mut lcb, mut lcr) = (vec![0i32; width], vec![0i32; pairs], vec![0i32; pairs]);
    decode_line(&data[row * row_bytes..row * row_bytes + row_bytes], width, &mut ly, &mut lcb, &mut lcr);
    let mut pcb: Vec<i32> = (0..width).map(|x| lcb[x >> 1]).collect();
    let mut pcr: Vec<i32> = (0..width).map(|x| lcr[x >> 1]).collect();
    if let Some(l) = lut {
        l.apply_line(&mut ly, &mut pcb, &mut pcr);
    }
    let to16 = |v: &i32| (*v).clamp(0, 1023) as u16;
    ProbeLine { row, y: ly.iter().map(to16).collect(), cb: pcb.iter().map(to16).collect(), cr: pcr.iter().map(to16).collect() }
}

#[allow(clippy::too_many_arguments)]
fn make_preview(
    data: &[u8],
    width: usize,
    height: usize,
    row_bytes: usize,
    coeffs: &RgbCoeffs,
    want: u32,
    sel: &Selector,
    view_lut: Option<&YccLut>,
    measure_lut: Option<&YccLut>,
) -> Preview {
    let pw = width.min(PREVIEW_MAX_W);
    let ph = ((height * pw + width / 2) / width).max(1);
    let (want_rgb, want_y, want_c, want_d) =
        (want & mask::PREVIEW != 0, want & mask::PREVIEW_Y != 0, want & mask::PREVIEW_C != 0, want & mask::DETAIL != 0);
    let mut rgb = if want_rgb { Vec::with_capacity(pw * ph * 3) } else { Vec::new() };
    let mut ys = if want_y { Vec::with_capacity(pw * ph) } else { Vec::new() };
    let mut cs = if want_c { Vec::with_capacity(pw * ph * 2) } else { Vec::new() };
    let mut detail = if want_d { Vec::with_capacity(pw * ph) } else { Vec::new() };
    let want_s = want & mask::PREVIEW_SEL != 0 && sel.active;
    let mut selected = if want_s { Vec::with_capacity(pw * ph) } else { Vec::new() };
    let (mut pcb, mut pcr, mut keep) =
        if want_s { (vec![0i32; width], vec![0i32; width], vec![false; width]) } else { (vec![], vec![], vec![]) };
    let to8 = |v: i32| (((v - BLACK_10) * 255 + 438) / (WHITE_10 - BLACK_10)).clamp(0, 255) as u8;
    let sx_of: Vec<usize> = (0..pw).map(|ox| ((ox * 2 + 1) * width / (pw * 2)).min(width - 1)).collect();

    // Luma of the sampled line and its neighbours, for the detail map.
    let pairs = width.div_ceil(2);
    let (mut l_prev, mut l_cur, mut l_next) = (vec![0i32; width], vec![0i32; width], vec![0i32; width]);
    let (mut scratch_cb, mut scratch_cr) = (vec![0i32; pairs], vec![0i32; pairs]);
    let row = |y: usize| &data[y * row_bytes..y * row_bytes + row_bytes];

    for oy in 0..ph {
        let sy = ((oy * 2 + 1) * height / (ph * 2)).min(height - 1);
        let line = row(sy);
        for &sx in &sx_of {
            let (y, cb, cr) = sample_v210(line, sx);
            let (y, cb, cr) = match view_lut {
                Some(l) => l.apply(y, cb, cr),
                None => (y, cb, cr),
            };
            if want_rgb {
                let (r, g, b) = coeffs.rgb(y, cb, cr);
                rgb.extend_from_slice(&[to8(r), to8(g), to8(b)]);
            }
            if want_y {
                ys.push(y as u16);
            }
            if want_c {
                cs.push(cb as u16);
                cs.push(cr as u16);
            }
        }
        if want_d || want_s {
            decode_line(line, width, &mut l_cur, &mut scratch_cb, &mut scratch_cr);
        }
        if want_s {
            for x in 0..width {
                pcb[x] = scratch_cb[x >> 1];
                pcr[x] = scratch_cr[x >> 1];
            }
            // The qualifier judges the same signal as the measurements.
            let mut lc = l_cur.clone();
            if let Some(l) = measure_lut {
                l.apply_line(&mut lc, &mut pcb, &mut pcr);
            }
            sel.line_keep(sy, &lc, &pcb, &pcr, &mut keep);
            selected.extend(sx_of.iter().map(|&sx| keep[sx] as u8));
        }
        if want_d {
            decode_line(row(sy.saturating_sub(1)), width, &mut l_prev, &mut scratch_cb, &mut scratch_cr);
            decode_line(row((sy + 1).min(height - 1)), width, &mut l_next, &mut scratch_cb, &mut scratch_cr);
            for ox in 0..pw {
                // Largest gradient over the source pixels this preview pixel covers.
                let x0 = ox * width / pw;
                let x1 = ((ox + 1) * width / pw).max(x0 + 1).min(width);
                let mut g = 0i32;
                for x in x0..x1 {
                    let gx = (l_cur[(x + 1).min(width - 1)] - l_cur[x.saturating_sub(1)]).abs();
                    let gy = (l_next[x] - l_prev[x]).abs();
                    g = g.max(gx + gy);
                }
                detail.push((g / 4).min(255) as u8);
            }
        }
    }
    Preview {
        width: pw,
        height: ph,
        rgb: want_rgb.then_some(rgb),
        y: want_y.then_some(ys),
        c: want_c.then_some(cs),
        detail: want_d.then_some(detail),
        selected: want_s.then_some(selected),
    }
}

/// Section header (tag, a, b, byte length), the payload written by `write`, and
/// padding to 4 bytes. Payloads are written straight into `out`, without a
/// temporary copy (the preview planes are over a megabyte per frame).
fn push_section_with(out: &mut Vec<u8>, tag: u32, a: u32, b: u32, len: usize, write: impl FnOnce(&mut Vec<u8>)) {
    for v in [tag, a, b, len as u32] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    let start = out.len();
    write(out);
    debug_assert_eq!(out.len() - start, len);
    while out.len() % 4 != 0 {
        out.push(0);
    }
}

fn push_section(out: &mut Vec<u8>, tag: u32, a: u32, b: u32, payload: &[u8]) {
    push_section_with(out, tag, a, b, payload.len(), |o| o.extend_from_slice(payload));
}

fn push_u16_section(out: &mut Vec<u8>, tag: u32, a: u32, b: u32, parts: &[&[u16]]) {
    let len = parts.iter().map(|p| p.len() * 2).sum();
    push_section_with(out, tag, a, b, len, |o| {
        for part in parts {
            o.extend(part.iter().flat_map(|x| x.to_le_bytes()));
        }
    });
}

fn push_u32_section(out: &mut Vec<u8>, tag: u32, a: u32, b: u32, v: &[u32]) {
    push_section_with(out, tag, a, b, v.len() * 4, |o| o.extend(v.iter().flat_map(|x| x.to_le_bytes())));
}

impl Products {
    /// Upper bound of the encoded size for `want`, so `encode` allocates once.
    fn encoded_len(&self, want: u32, window: Option<&str>) -> usize {
        let section = |bytes: usize| 16 + bytes + 3;
        let mut n = 20;
        if let Some(p) = &self.preview {
            let parts: [(u32, Option<usize>); 5] = [
                (mask::PREVIEW, p.rgb.as_ref().map(|v| v.len())),
                (mask::PREVIEW_Y, p.y.as_ref().map(|v| v.len() * 2)),
                (mask::PREVIEW_C, p.c.as_ref().map(|v| v.len() * 2)),
                (mask::DETAIL, p.detail.as_ref().map(|v| v.len())),
                (mask::PREVIEW_SEL, p.selected.as_ref().map(|v| v.len())),
            ];
            for (bit, len) in parts {
                if let (true, Some(len)) = (want & bit != 0, len) {
                    n += section(len);
                }
            }
        }
        if let (true, Some(l)) = (want & mask::LINE != 0, &self.line) {
            n += section(l.y.len() * 6);
        }
        if let (true, Some(z)) = (want & mask::ZOOM != 0, self.zoom_for(window)) {
            n += section(8 + z.y.len() * 2 + z.rgb.len());
        }
        if let (true, Some(c)) = (want & mask::WF_COLOR != 0, &self.wf_color) {
            n += section(c.len());
        }
        for c in 0..CHANNELS {
            if want & mask::WF[c] != 0 && self.waveforms[c].is_some() {
                n += section(WF_COLS * WF_ROWS);
            }
        }
        if want & mask::VECTOR != 0 {
            n += section(VEC_SIZE * VEC_SIZE * 4);
        }
        if want & mask::HISTOGRAM != 0 {
            n += section(HIST_BINS * CHANNELS * 4);
        }
        n + section(CHANNELS * 12)
    }

    /// Binary encoding sent to the UI.
    ///
    /// Header (u32 LE): magic "VAF1", seq, width, height, section count.
    /// Each section: tag (a `mask` bit), a, b, byte length, payload (padded to 4 bytes).
    /// - PREVIEW: a = width, b = height, RGB bytes
    /// - PREVIEW_Y / PREVIEW_C: a = width, b = height, u16 values (Y, or Cb and Cr interleaved)
    /// - DETAIL: a = width, b = height, u8 detail values
    /// - PREVIEW_SEL: a = width, b = height, u8 (1 = measured)
    /// - LINE: a = width, b = row, u16 Y[width] then Cb[width] then Cr[width]
    /// - WF_*: a = WF_COLS, b = WF_ROWS, u8 intensities
    /// - VECTOR: a = b = VEC_SIZE, u32 counts
    /// - HISTOGRAM: a = HIST_BINS, b = CHANNELS, u32 counts
    /// - STATS: a = CHANNELS, per channel i32 present, min, max
    /// The cut-out for a window (any one when no window is named).
    pub fn zoom_for(&self, window: Option<&str>) -> Option<&ZoomCrop> {
        match window {
            Some(w) => self.zooms.iter().find(|(l, _)| l == w).map(|(_, z)| z),
            None => self.zooms.first().map(|(_, z)| z),
        }
    }

    #[cfg(test)]
    pub fn encode(&self, want: u32) -> Vec<u8> {
        self.encode_for(want, None)
    }

    /// Encode for one window: the zoom cut-out is that window's own.
    pub fn encode_for(&self, want: u32, window: Option<&str>) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.encoded_len(want, window));
        for v in [FRAME_MAGIC, self.seq, self.width as u32, self.height as u32, 0] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        let mut count = 0u32;
        if let Some(p) = &self.preview {
            let (pw, ph) = (p.width as u32, p.height as u32);
            if let (true, Some(rgb)) = (want & mask::PREVIEW != 0, &p.rgb) {
                push_section(&mut out, mask::PREVIEW, pw, ph, rgb);
                count += 1;
            }
            if let (true, Some(y)) = (want & mask::PREVIEW_Y != 0, &p.y) {
                push_u16_section(&mut out, mask::PREVIEW_Y, pw, ph, &[y.as_slice()]);
                count += 1;
            }
            if let (true, Some(c)) = (want & mask::PREVIEW_C != 0, &p.c) {
                push_u16_section(&mut out, mask::PREVIEW_C, pw, ph, &[c.as_slice()]);
                count += 1;
            }
            if let (true, Some(d)) = (want & mask::DETAIL != 0, &p.detail) {
                push_section(&mut out, mask::DETAIL, pw, ph, d);
                count += 1;
            }
            if let (true, Some(s)) = (want & mask::PREVIEW_SEL != 0, &p.selected) {
                push_section(&mut out, mask::PREVIEW_SEL, pw, ph, s);
                count += 1;
            }
        }
        if let (true, Some(l)) = (want & mask::LINE != 0, &self.line) {
            push_u16_section(&mut out, mask::LINE, l.y.len() as u32, l.row as u32, &[l.y.as_slice(), l.cb.as_slice(), l.cr.as_slice()]);
            count += 1;
        }
        if let (true, Some(c)) = (want & mask::WF_COLOR != 0, &self.wf_color) {
            push_section(&mut out, mask::WF_COLOR, WFC_SIZE as u32, WFC_SIZE as u32, c);
            count += 1;
        }
        if let (true, Some(z)) = (want & mask::ZOOM != 0, self.zoom_for(window)) {
            // Where the cut-out is (source pixels), its luma, then its RGB.
            let len = 8 + z.y.len() * 2 + z.rgb.len();
            push_section_with(&mut out, mask::ZOOM, z.width as u32, z.height as u32, len, |o| {
                for v in [z.x0, z.y0, z.w, z.h] {
                    o.extend_from_slice(&v.to_le_bytes());
                }
                o.extend(z.y.iter().flat_map(|v| v.to_le_bytes()));
                o.extend_from_slice(&z.rgb);
            });
            count += 1;
        }
        for c in 0..CHANNELS {
            if want & mask::WF[c] != 0 {
                if let Some(img) = &self.waveforms[c] {
                    push_section(&mut out, mask::WF[c], WF_COLS as u32, WF_ROWS as u32, img);
                    count += 1;
                }
            }
        }
        if want & mask::VECTOR != 0 {
            if let Some(v) = &self.vectorscope {
                push_u32_section(&mut out, mask::VECTOR, VEC_SIZE as u32, VEC_SIZE as u32, v);
                count += 1;
            }
        }
        if want & mask::HISTOGRAM != 0 {
            if let Some(h) = &self.histogram {
                push_u32_section(&mut out, mask::HISTOGRAM, HIST_BINS as u32, CHANNELS as u32, h);
                count += 1;
            }
        }
        if want & mask::STATS != 0 {
            let mut payload = Vec::with_capacity(CHANNELS * 12);
            for r in &self.ranges {
                let (present, min, max) = match r {
                    Some(r) => (1i32, r.min, r.max),
                    None => (0, 0, 0),
                };
                for v in [present, min, max] {
                    payload.extend_from_slice(&v.to_le_bytes());
                }
            }
            push_section(&mut out, mask::STATS, CHANNELS as u32, 0, &payload);
            count += 1;
        }
        out[16..20].copy_from_slice(&count.to_le_bytes());
        out
    }
}

/// An encoded frame with no sections, meaning "nothing new".
pub fn encode_empty(seq: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(20);
    for v in [FRAME_MAGIC, seq, 0, 0, 0] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Pack six pixels (Y per pixel, Cb/Cr per pixel pair) into one v210 group.
pub fn pack_v210_group_yuv(y: [u16; 6], cb: [u16; 3], cr: [u16; 3]) -> [u8; 16] {
    let y: [u32; 6] = y.map(|v| v.min(1023) as u32);
    let cb: [u32; 3] = cb.map(|v| v.min(1023) as u32);
    let cr: [u32; 3] = cr.map(|v| v.min(1023) as u32);
    let words = [
        cb[0] | (y[0] << 10) | (cr[0] << 20),
        y[1] | (cb[1] << 10) | (y[2] << 20),
        cr[1] | (y[3] << 10) | (cb[2] << 20),
        y[4] | (cr[2] << 10) | (y[5] << 20),
    ];
    let mut out = [0u8; 16];
    for (i, w) in words.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
    }
    out
}

/// Pack six luma values with neutral chroma.
pub fn pack_v210_group(y: [u16; 6]) -> [u8; 16] {
    pack_v210_group_yuv(y, [512; 3], [512; 3])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a v210 frame from a per-pixel (Y, Cb, Cr) function (chroma taken from the even pixel).
    pub fn frame_from_fn(width: usize, height: usize, f: impl Fn(usize, usize) -> (u16, u16, u16)) -> (Vec<u8>, usize) {
        let rb = v210_row_bytes(width);
        let mut data = vec![0u8; rb * height];
        for line in 0..height {
            for g in 0..width.div_ceil(6) {
                let mut ys = [64u16; 6];
                let mut cbs = [512u16; 3];
                let mut crs = [512u16; 3];
                for i in 0..6 {
                    let x = g * 6 + i;
                    if x < width {
                        let (y, cb, cr) = f(x, line);
                        ys[i] = y;
                        if i % 2 == 0 {
                            cbs[i / 2] = cb;
                            crs[i / 2] = cr;
                        }
                    }
                }
                let off = line * rb + g * 16;
                data[off..off + 16].copy_from_slice(&pack_v210_group_yuv(ys, cbs, crs));
            }
        }
        (data, rb)
    }

    const ALL: u32 = mask::PREVIEW
        | mask::WF_Y
        | mask::WF_CB
        | mask::WF_CR
        | mask::WF_R
        | mask::WF_G
        | mask::WF_B
        | mask::VECTOR
        | mask::HISTOGRAM
        | mask::STATS
        | mask::PREVIEW_Y
        | mask::PREVIEW_C
        | mask::DETAIL;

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
        let (w, h) = (1920, 4);
        let (data, rb) = frame_from_fn(w, h, |x, _| (if x < w / 2 { 20 } else { 1000 }, 512, 512));
        let mut a = FrameAnalyzer::new();
        let (s, p) = a.analyze(&data, w, h, rb, &Request { want: ALL, ..Default::default() });
        assert_eq!(s.luma.min_code, 20);
        assert_eq!(s.luma.max_code, 1000);
        assert_eq!(s.luma.below_black, (w / 2 * h) as u64);
        assert_eq!(s.luma.above_white, (w / 2 * h) as u64);
        let wf = p.waveforms[CH_Y].as_ref().unwrap();
        assert!(wf[wf_row(1000) * WF_COLS + WF_COLS - 1] > 0);
        assert!(wf[wf_row(20) * WF_COLS] > 0);
        assert_eq!(wf[wf_row(1000) * WF_COLS], 0);
        // Neutral grey: R = G = B = Y.
        assert_eq!(s.ranges[CH_R], Some(ChannelRange { min: 20, max: 1000 }));
        assert_eq!(s.ranges[CH_B], Some(ChannelRange { min: 20, max: 1000 }));
    }

    #[test]
    fn odd_width_partial_group() {
        let (w, h) = (1280, 2);
        let (data, rb) = frame_from_fn(w, h, |x, _| (if x == w - 1 { 1019 } else { 502 }, 512, 512));
        let mut a = FrameAnalyzer::new();
        let (s, _) = a.analyze(&data, w, h, rb, &Request { want: mask::STATS, ..Default::default() });
        assert_eq!(s.luma.total, (w * h) as u64);
        assert_eq!(s.luma.max_code, 1019);
        assert_eq!(s.luma.above_white, 2);
    }

    #[test]
    fn rgb_round_trip_for_bars() {
        for m in [Matrix::Rec601, Matrix::Rec709, Matrix::Rec2020] {
            for (r, g, b) in [(0.75, 0.0, 0.0), (0.0, 0.75, 0.75), (1.0, 1.0, 0.0), (0.5, 0.5, 0.5)] {
                let (y, cb, cr) = rgb_to_ycbcr_codes(r, g, b, m);
                let (rr, gg, bb) = ycbcr_to_rgb_codes(y as i32, cb as i32, cr as i32, m);
                for (got, want) in [(rr, r), (gg, g), (bb, b)] {
                    let want = 64.0 + 876.0 * want;
                    assert!((got as f64 - want).abs() <= 3.0, "{m:?} {r},{g},{b}: {got} vs {want}");
                }
            }
        }
    }

    #[test]
    fn rgb_out_of_gamut_is_measured() {
        // Fully saturated red pushed to 110 %: R exceeds 105 %.
        let (y, cb, cr) = rgb_to_ycbcr_codes(1.1, 0.0, 0.0, Matrix::Rec709);
        let (w, h) = (12, 2);
        let (data, rb) = frame_from_fn(w, h, |_, _| (y, cb, cr));
        let mut a = FrameAnalyzer::new();
        let (s, _) = a.analyze(&data, w, h, rb, &Request { want: ALL, ..Default::default() });
        assert_eq!(s.rgb_outside_r103, Some((w * h) as u64));
        assert!(s.ranges[CH_R].unwrap().max > R103_HI);
    }

    #[test]
    fn vectorscope_and_histogram_bins() {
        let (y, cb, cr) = rgb_to_ycbcr_codes(0.75, 0.0, 0.0, Matrix::Rec709);
        let (w, h) = (6, 1);
        let (data, rb) = frame_from_fn(w, h, |_, _| (y, cb, cr));
        let mut a = FrameAnalyzer::new();
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want: ALL, ..Default::default() });
        let v = p.vectorscope.unwrap();
        assert_eq!(v[(cr as usize >> 2) * VEC_SIZE + (cb as usize >> 2)], 6); // one per pixel
        assert_eq!(v.iter().sum::<u32>(), 6);
        let hist = p.histogram.unwrap();
        assert_eq!(hist[CH_Y * HIST_BINS + y as usize], 6);
        assert_eq!(hist[CH_Y * HIST_BINS..(CH_Y + 1) * HIST_BINS].iter().sum::<u32>(), 6);
        assert_eq!(hist[CH_R * HIST_BINS..(CH_R + 1) * HIST_BINS].iter().sum::<u32>(), 6);
    }

    #[test]
    fn preview_size_and_colour() {
        let (y, cb, cr) = rgb_to_ycbcr_codes(1.0, 0.0, 0.0, Matrix::Rec709);
        let (w, h) = (1920, 1080);
        let (data, rb) = frame_from_fn(w, h, |_, _| (y, cb, cr));
        let mut a = FrameAnalyzer::new();
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want: mask::PREVIEW, ..Default::default() });
        let pv = p.preview.unwrap();
        assert_eq!((pv.width, pv.height), (640, 360));
        let rgb = pv.rgb.as_ref().unwrap();
        assert_eq!(rgb.len(), 640 * 360 * 3);
        assert!(rgb[0] > 250 && rgb[1] < 5 && rgb[2] < 5);
        assert!(pv.y.is_none() && pv.detail.is_none());
    }

    #[test]
    fn sample_matches_packing() {
        let (w, h) = (12, 1);
        let (data, rb) = frame_from_fn(w, h, |x, _| (100 + x as u16 * 10, 300 + x as u16, 700 - x as u16));
        let row = &data[..rb];
        for x in 0..w {
            let (y, cb, cr) = sample_v210(row, x);
            let even = x - x % 2;
            assert_eq!(y, 100 + x as i32 * 10);
            assert_eq!(cb, 300 + even as i32);
            assert_eq!(cr, 700 - even as i32);
        }
    }

    #[test]
    fn preview_luma_chroma_and_detail() {
        // Left half black, right half white: a vertical edge in the middle.
        let (w, h) = (1280, 720);
        let (data, rb) = frame_from_fn(w, h, |x, _| (if x < w / 2 { 64 } else { 940 }, 512, 600));
        let mut a = FrameAnalyzer::new();
        let want = mask::PREVIEW_Y | mask::PREVIEW_C | mask::DETAIL;
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want, ..Default::default() });
        let pv = p.preview.unwrap();
        assert!(pv.rgb.is_none());
        let (pw, ph) = (pv.width, pv.height);
        assert_eq!((pw, ph), (640, 360));
        let y = pv.y.unwrap();
        assert_eq!((y[0], y[pw - 1]), (64, 940));
        let c = pv.c.unwrap();
        assert_eq!((c[0], c[1]), (512, 600));
        let d = pv.detail.unwrap();
        let row = &d[(ph / 2) * pw..(ph / 2 + 1) * pw];
        assert_eq!(row[10], 0);
        assert!(row[pw / 2 - 1].max(row[pw / 2]) > 200, "edge {} {}", row[pw / 2 - 1], row[pw / 2]);
    }

    #[test]
    fn selection_limits_the_analysis() {
        use crate::selection::{Qualifier, Shape};
        // Left half grey, right half super-white.
        let (w, h) = (1920, 64);
        let (data, rb) = frame_from_fn(w, h, |x, _| (if x < w / 2 { 502 } else { 1000 }, 512, 512));
        let mut a = FrameAnalyzer::new();
        let left = Selection { shapes: vec![Shape { ellipse: false, x0: 0.0, y0: 0.0, x1: 0.5, y1: 1.0 }], polygons: vec![], qualifier: None };
        let (s, p) = a.analyze(&data, w, h, rb, &Request { want: ALL, selection: &left, ..Default::default() });
        assert_eq!(s.luma.total, (w / 2 * h) as u64);
        assert_eq!(s.luma.max_code, 502);
        assert_eq!(s.luma.above_white, 0);
        assert!((s.selected_pct.unwrap() - 50.0).abs() < 0.01);
        assert_eq!(p.histogram.unwrap()[CH_Y * HIST_BINS + 1000], 0);
        // The preview still shows the whole picture.
        assert_eq!(p.preview.unwrap().y.unwrap()[639], 1000);

        // Qualifier on luma only: keep the super-white half.
        let q = Qualifier { hue_lo: 0.0, hue_hi: 360.0, sat_lo: 0.0, sat_hi: 150.0, y_lo: 941, y_hi: 1023 };
        let bright = Selection { shapes: vec![], polygons: vec![], qualifier: Some(q) };
        let (s, _) = a.analyze(&data, w, h, rb, &Request { want: ALL, selection: &bright, ..Default::default() });
        assert_eq!(s.luma.min_code, 1000);
        assert_eq!(s.luma.total, (w / 2 * h) as u64);
    }

    #[test]
    fn selection_mask_and_probe_line() {
        use crate::selection::Shape;
        let (w, h) = (1280, 720);
        // Each line has its own luma, so the probe row can be checked.
        let (data, rb) = frame_from_fn(w, h, |x, y| ((100 + y % 800) as u16, (300 + x % 400) as u16, 512));
        let mut a = FrameAnalyzer::new();
        let left = Selection { shapes: vec![Shape { ellipse: false, x0: 0.0, y0: 0.0, x1: 0.25, y1: 1.0 }], polygons: vec![], qualifier: None };
        let want = mask::PREVIEW_SEL | mask::LINE;
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want, selection: &left, probe: 0.25, ..Default::default() });
        let sel = p.preview.as_ref().unwrap().selected.as_ref().unwrap();
        assert_eq!(sel.len(), 640 * 360);
        assert_eq!((sel[0], sel[159], sel[161], sel[639]), (1, 1, 0, 0));
        let line = p.line.as_ref().unwrap();
        assert_eq!(line.row, 180);
        assert_eq!(line.y.len(), w);
        assert_eq!(line.y[0], 100 + 180);
        assert_eq!(line.cb[5], 300 + 4); // chroma of the pixel pair
        let bytes = p.encode(want);
        assert_eq!(u32::from_le_bytes(bytes[16..20].try_into().unwrap()), 2);
        // Without a selection no mask is sent.
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want, probe: 0.0, ..Default::default() });
        assert!(p.preview.unwrap().selected.is_none());
        assert_eq!(p.line.unwrap().row, 0);
    }

    #[test]
    fn lut_changes_measurements_and_picture_separately() {
        // Inverting LUT: black <-> white.
        let mut cube = String::from("LUT_3D_SIZE 2\n");
        for b in 0..2 {
            for g in 0..2 {
                for r in 0..2 {
                    cube.push_str(&format!("{} {} {}\n", 1 - r, 1 - g, 1 - b));
                }
            }
        }
        let lut = YccLut::new(&crate::lut::parse_cube(&cube).unwrap(), Matrix::Rec709);
        let (w, h) = (640, 64);
        let (data, rb) = frame_from_fn(w, h, |_, _| (64, 512, 512)); // all black
        let mut a = FrameAnalyzer::new();
        let want = mask::STATS | mask::PREVIEW_Y;
        let sel = Selection::default();
        let only_view = Some(LutUse { lut: &lut, view: true, measure: false });
        let (s, p) = a.analyze(&data, w, h, rb, &Request { want, selection: &sel, lut: only_view, ..Default::default() });
        assert_eq!(s.luma.max_code, 64); // measurements untouched
        assert!(p.preview.unwrap().y.unwrap()[0] > 930); // picture shows white
        let only_measure = Some(LutUse { lut: &lut, view: false, measure: true });
        let (s, p) = a.analyze(&data, w, h, rb, &Request { want, selection: &sel, lut: only_measure, ..Default::default() });
        assert!(s.luma.min_code > 930); // scopes see white
        assert_eq!(p.preview.unwrap().y.unwrap()[0], 64);
    }

    #[test]
    fn parallel_matches_single_thread() {
        let (w, h) = (1280, 720);
        let (data, rb) = frame_from_fn(w, h, |x, y| {
            ((4 + (x * 7 + y * 3) % 1016) as u16, (100 + (x + y) % 800) as u16, (900 - (x * 2 + y) % 800) as u16)
        });
        let mut one = FrameAnalyzer::with_threads(1);
        let mut four = FrameAnalyzer::with_threads(4);
        let (s1, p1) = one.analyze(&data, w, h, rb, &Request { want: ALL, ..Default::default() });
        let (s4, p4) = four.analyze(&data, w, h, rb, &Request { want: ALL, ..Default::default() });
        assert_eq!(s1.luma, s4.luma);
        assert_eq!(s1.ranges, s4.ranges);
        assert_eq!(s1.rgb_outside_r103, s4.rgb_outside_r103);
        assert_eq!(p1.encode(ALL), p4.encode(ALL));
    }

    #[test]
    fn blanking_finds_letterbox_and_pillarbox() {
        let (w, h) = (96, 60);
        let row_bytes = v210_row_bytes(w);
        let mut frame = vec![0u8; row_bytes * h];
        // Picture (luma 500) inside black borders: 6 lines top and bottom, 12 columns left and right.
        for y in 0..h {
            for g in 0..w / 6 {
                let ys: [u16; 6] = std::array::from_fn(|i| {
                    let x = g * 6 + i;
                    if (6..h - 6).contains(&y) && (12..w - 12).contains(&x) { 500 } else { 64 }
                });
                frame[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        assert_eq!(blanking(&frame, w, h, row_bytes, 80), [6, 6, 12, 12]);
        // The fingerprint changes with one pixel.
        let a = fingerprint(&frame, w, h, row_bytes);
        assert_eq!(a, fingerprint(&frame, w, h, row_bytes));
        frame[20 * row_bytes..20 * row_bytes + 16].copy_from_slice(&pack_v210_group([700; 6]));
        assert_ne!(a, fingerprint(&frame, w, h, row_bytes));
        // All black: no borders.
        let black = vec![0u8; row_bytes * h];
        let mut fb = black.clone();
        for y in 0..h {
            for g in 0..w / 6 {
                fb[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16].copy_from_slice(&pack_v210_group([64; 6]));
            }
        }
        assert_eq!(blanking(&fb, w, h, row_bytes, 80), [0; 4]);
    }

    #[test]
    fn matrix_setting_follows_hdr() {
        assert_eq!(MatrixSetting::Auto.resolve(1080, Transfer::Sdr), Matrix::Rec709);
        assert_eq!(MatrixSetting::Auto.resolve(576, Transfer::Sdr), Matrix::Rec601);
        // PQ and HLG are BT.2100: always the BT.2020 matrix when automatic.
        assert_eq!(MatrixSetting::Auto.resolve(1080, Transfer::Pq), Matrix::Rec2020);
        assert_eq!(MatrixSetting::Auto.resolve(1080, Transfer::Hlg), Matrix::Rec2020);
        // A fixed choice wins.
        assert_eq!(MatrixSetting::Fixed(Matrix::Rec709).resolve(2160, Transfer::Pq), Matrix::Rec709);
        assert_eq!(MatrixSetting::from_name("2020"), Some(MatrixSetting::Fixed(Matrix::Rec2020)));
        assert_eq!(MatrixSetting::from_name("x"), None);
        assert_eq!(Transfer::from_name("hlg"), Some(Transfer::Hlg));
        // The default QC limits are -1 % and 103 %.
        assert_eq!(DEFAULT_QC_LIMITS, (percent_to_code(-1.0), percent_to_code(103.0)));
    }

    #[test]
    fn analyzer_measures_borders_freeze_and_light() {
        let (w, h) = (96, 60);
        let row_bytes = v210_row_bytes(w);
        let mut frame = vec![0u8; row_bytes * h];
        for y in 0..h {
            for g in 0..w / 6 {
                let ys: [u16; 6] = std::array::from_fn(|i| if (6..h - 6).contains(&y) && (12..w - 12).contains(&(g * 6 + i)) { 572 } else { 64 });
                frame[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        let mut a = FrameAnalyzer::with_threads(4);
        let sel = Selection::default();
        let (s1, _) = a.analyze(&frame, w, h, row_bytes, &Request { want: mask::STATS, matrix: Matrix::Rec2020, selection: &sel, transfer: Transfer::Pq, ..Default::default() });
        assert_eq!(s1.blanking, [6, 6, 12, 12]);
        assert_eq!(s1.frozen_seconds, 0.0);
        // Light levels in parallel match the single-threaded result.
        let (cll, fall) = s1.light.expect("PQ measures light");
        let (cll1, fall1) = light_levels(&frame, w, h, row_bytes, Matrix::Rec2020, &Transfer::Pq.nits_table());
        assert!((cll - cll1).abs() < 1e-3 && (fall - fall1).abs() < 1e-3, "{cll} {fall} vs {cll1} {fall1}");
        assert!((cll - crate::hdr::pq_nits(0.58) as f32).abs() < 1.0, "{cll}");
        // The same frame again: frozen for a moment.
        std::thread::sleep(std::time::Duration::from_millis(30));
        let (s2, _) = a.analyze(&frame, w, h, row_bytes, &Request { want: mask::STATS, matrix: Matrix::Rec2020, selection: &sel, transfer: Transfer::Pq, ..Default::default() });
        assert!(s2.frozen_seconds >= 0.02, "{}", s2.frozen_seconds);
        // SDR: no light levels.
        let (s3, _) = a.analyze(&frame, w, h, row_bytes, &Request { want: mask::STATS, selection: &sel, ..Default::default() });
        assert!(s3.light.is_none());
    }

    #[test]
    fn light_levels_ignore_regions_lut_and_lowpass() {
        // The light levels are measured in the same pass as the scopes, but
        // always on every untouched pixel: regions, a measuring LUT and the
        // low-pass filter only change what the scopes see.
        let (w, h) = (192, 64);
        let row_bytes = w / 6 * 16;
        let mut frame = vec![0u8; row_bytes * h];
        for y in 0..h {
            for g in 0..w / 6 {
                let ys: [u16; 6] = std::array::from_fn(|i| (64 + ((g * 6 + i) * 4 + y * 3) % 876) as u16);
                frame[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        let reference = light_levels(&frame, w, h, row_bytes, Matrix::Rec2020, &Transfer::Pq.nits_table());
        let mut left = Selection::default();
        left.shapes.push(crate::selection::Shape { x0: 0.0, y0: 0.0, x1: 0.5, y1: 1.0, ellipse: false });
        let cube = crate::lut::parse_cube("LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n0.5 0.5 0.5\n").unwrap();
        let table = crate::lut::YccLut::new(&cube, Matrix::Rec2020);
        let measure = Some(LutUse { lut: &table, view: false, measure: true });
        let parade = mask::WF[CH_R] | mask::WF[CH_G] | mask::WF[CH_B] | mask::STATS;
        for threads in [1, 3] {
            let mut a = FrameAnalyzer::with_threads(threads);
            for (name, req) in [
                ("plain, no RGB", Request { want: mask::STATS, ..Default::default() }),
                ("plain, with RGB", Request { want: parade, ..Default::default() }),
                ("region", Request { want: parade, selection: &left, ..Default::default() }),
                ("measuring LUT", Request { want: parade, lut: measure, ..Default::default() }),
                ("low-pass", Request { want: parade, lowpass: true, ..Default::default() }),
            ] {
                let req = Request { matrix: Matrix::Rec2020, transfer: Transfer::Pq, ..req };
                let (s, _) = a.analyze(&frame, w, h, row_bytes, &req);
                let (cll, fall) = s.light.expect("PQ measures light");
                assert!((cll - reference.0).abs() < 1e-3, "{name}, {threads} threads: {cll} vs {}", reference.0);
                assert!((fall - reference.1).abs() < 1e-3, "{name}, {threads} threads: {fall} vs {}", reference.1);
            }
        }
    }

    #[test]
    fn planes_are_allocated_only_when_wanted() {
        let mut a = FrameAnalyzer::with_threads(2);
        let (w, h) = (384, 96);
        let (data, rb) = frame_from_fn(w, h, |x, y| (64 + ((x + y) % 800) as u16, 400 + (x % 200) as u16, 600 - (y % 150) as u16));
        a.analyze(&data, w, h, rb, &Request { want: mask::WF_Y | mask::STATS, ..Default::default() });
        let allocated: Vec<bool> = a.bands[0].wf.iter().map(|p| !p.is_empty()).collect();
        assert_eq!(allocated, [true, false, false, false, false, false]);
        assert!(a.bands[0].vec.is_empty() && a.bands[0].wfc.is_empty());
        // Wanted later: allocated then, and counted from zero.
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want: mask::VECTOR | mask::STATS, ..Default::default() });
        let total: u64 = p.vectorscope.unwrap().iter().map(|&c| c as u64).sum();
        assert_eq!(total, (w * h) as u64);
    }

    #[test]
    fn light_levels_of_a_pq_frame() {
        let pq = Transfer::Pq.nits_table();
        // Code 940 is 10 000 cd/m², 64 is black; about 58 % is 203 cd/m².
        assert!((pq[940] - 10_000.0).abs() < 1.0 && pq[64] < 0.001);
        let ref_white = 64 + (0.58 * 876.0f64).round() as usize;
        assert!((pq[ref_white] - 203.0).abs() < 10.0, "{}", pq[ref_white]);
        let hlg = Transfer::Hlg.nits_table();
        assert!((hlg[940] - 1000.0).abs() < 1.0);
        assert!((hlg[64 + (0.75 * 876.0f64).round() as usize] - 203.0).abs() < 3.0);
        // A grey frame at 58 % with one column at 100 %.
        let (w, h) = (12, 4);
        let row_bytes = v210_row_bytes(w);
        let mut frame = vec![0u8; row_bytes * h];
        for y in 0..h {
            for g in 0..2 {
                let ys: [u16; 6] = std::array::from_fn(|i| if g == 1 && i == 5 { 940 } else { ref_white as u16 });
                frame[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        let (cll, fall) = light_levels(&frame, w, h, row_bytes, Matrix::Rec2020, &pq);
        assert!((cll - 10_000.0).abs() < 1.0, "{cll}");
        let expect = (pq[ref_white] * 11.0 + 10_000.0) / 12.0;
        assert!((fall - expect).abs() < 1.0, "{fall} vs {expect}");
    }

    #[test]
    fn luma_waveform_colour() {
        // Left half red, right half green (same frame layout as the other tests).
        let (w, h) = (96, 8);
        let row_bytes = v210_row_bytes(w);
        let (ry, rcb, rcr) = rgb_to_ycbcr_codes(0.75, 0.0, 0.0, Matrix::Rec709);
        let (gy, gcb, gcr) = rgb_to_ycbcr_codes(0.0, 0.75, 0.0, Matrix::Rec709);
        let mut frame = vec![0u8; row_bytes * h];
        for y in 0..h {
            for g in 0..w / 6 {
                let red = g < w / 12;
                let (yy, cb, cr) = if red { (ry, rcb, rcr) } else { (gy, gcb, gcr) };
                frame[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16]
                    .copy_from_slice(&pack_v210_group_yuv([yy as u16; 6], [cb as u16; 3], [cr as u16; 3]));
            }
        }
        let mut a = FrameAnalyzer::with_threads(1);
        let sel = Selection::default();
        let (_, p) = a.analyze(&frame, w, h, row_bytes, &Request { want: mask::WF_Y | mask::WF_COLOR, selection: &sel, ..Default::default() });
        let c = p.wf_color.expect("colour");
        let at = |code: i32, col: usize| {
            let i = ((wf_row(code) >> 1) * WFC_SIZE + (col >> 1)) * 3;
            (c[i], c[i + 1], c[i + 2])
        };
        let (r, g, b) = at(ry as i32, 10);
        assert!(r > 200 && g < 40 && b < 40, "red cell {r} {g} {b}");
        let (r, g, b) = at(gy as i32, 90 * WF_COLS / w); // the column of pixel 90
        assert!(g > 200 && r < 40 && b < 40, "green cell {r} {g} {b}");
        // Not asked for: not made.
        let (_, p) = a.analyze(&frame, w, h, row_bytes, &Request { want: mask::WF_Y, selection: &sel, ..Default::default() });
        assert!(p.wf_color.is_none());
    }

    #[test]
    fn lowpass_keeps_flat_and_softens_spikes() {
        let mut tmp = vec![];
        let mut flat = vec![500; 16];
        lowpass_line(&mut flat, &mut tmp);
        assert!(flat.iter().all(|&v| v == 500));
        // A one-pixel spike to 1000 on 500 drops well below 103 % (code 966).
        let mut spike = vec![500; 16];
        spike[8] = 1000;
        lowpass_line(&mut spike, &mut tmp);
        assert_eq!(spike[8], 500 + (500 * 6 + 8) / 16);
        assert!(spike[8] < 966);
        // A wide area at 1000 keeps its level.
        let mut wide = vec![500; 32];
        wide[8..24].fill(1000);
        lowpass_line(&mut wide, &mut tmp);
        assert_eq!(wide[16], 1000);
    }

    #[test]
    fn zoom_crop_picks_source_pixels() {
        let (w, h) = (66, 32);
        let row_bytes = v210_row_bytes(w);
        // Luma rises with x and y, so every pixel is different.
        let mut frame = vec![0u8; row_bytes * h];
        for y in 0..h {
            for g in 0..w / 6 {
                let ys: [u16; 6] = std::array::from_fn(|i| (64 + (g * 6 + i) * 8 + y * 4) as u16);
                frame[y * row_bytes + g * 16..y * row_bytes + g * 16 + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        let z = zoom_crop(&frame, w, h, row_bytes, Matrix::Rec709, [0.25, 0.5, 0.5, 1.0], 640, None).unwrap();
        assert_eq!((z.x0, z.y0, z.w, z.h), (16, 16, 17, 16));
        // Smaller than max_w: one output pixel per source pixel.
        assert_eq!((z.width, z.height), (17, 16));
        assert_eq!(z.rgb.len(), 17 * 16 * 3);
        assert_eq!(z.y.len(), 17 * 16);
        assert_eq!(z.y[0], 64 + 16 * 8 + 16 * 4);
        assert_eq!(z.y[1], z.y[0] + 8);
        assert_eq!(z.y[17], z.y[0] + 4);
        // Wider than max_w: scaled down to max_w.
        let z = zoom_crop(&frame, w, h, row_bytes, Matrix::Rec709, [0.0, 0.0, 1.0, 1.0], 32, None).unwrap();
        assert_eq!((z.width, z.height), (32, 16));
        let mut p = Products { seq: 1, width: w, height: h, zooms: vec![("scope-a".into(), z)], ..Default::default() };
        let bytes = p.encode_for(mask::ZOOM, Some("scope-a"));
        assert!(bytes.len() <= p.encoded_len(mask::ZOOM, Some("scope-a")));
        assert_eq!(u32::from_le_bytes(bytes[16..20].try_into().unwrap()), 1);
        assert_eq!(u32::from_le_bytes(bytes[20..24].try_into().unwrap()), mask::ZOOM);
        // Another window gets no cut-out of this one.
        assert_eq!(u32::from_le_bytes(p.encode_for(mask::ZOOM, Some("main"))[16..20].try_into().unwrap()), 0);
        p.zooms.clear();
        assert_eq!(u32::from_le_bytes(p.encode(mask::ZOOM)[16..20].try_into().unwrap()), 0);
    }

    #[test]
    fn encode_layout() {
        let (w, h) = (64, 8);
        let (data, rb) = frame_from_fn(w, h, |_, _| (502, 512, 512));
        let mut a = FrameAnalyzer::new();
        let (_, p) = a.analyze(&data, w, h, rb, &Request { want: ALL, seq: 9, ..Default::default() });
        let bytes = p.encode(ALL);
        let rd = |o: usize| u32::from_le_bytes(bytes[o..o + 4].try_into().unwrap());
        assert_eq!(rd(0), FRAME_MAGIC);
        assert_eq!(rd(4), 9);
        assert_eq!((rd(8), rd(12)), (64, 8));
        let n = rd(16);
        assert_eq!(n, 13);
        let mut off = 20;
        let mut tags = 0;
        for _ in 0..n {
            let (tag, len) = (rd(off), rd(off + 12) as usize);
            tags |= tag;
            off += 16 + len.div_ceil(4) * 4;
            assert_eq!(off % 4, 0);
        }
        assert_eq!(tags, ALL);
        assert_eq!(off, bytes.len());
        // One allocation: the estimate covers the whole encoding.
        assert!(bytes.len() <= p.encoded_len(ALL, None));
        // u16 sections hold the values little endian, in order.
        let ys = p.preview.as_ref().unwrap().y.as_ref().unwrap();
        let mut off = 20;
        loop {
            if rd(off) == mask::PREVIEW_Y {
                let first = u16::from_le_bytes([bytes[off + 16], bytes[off + 17]]);
                assert_eq!(first, ys[0]);
                assert_eq!(rd(off + 12) as usize, ys.len() * 2);
                break;
            }
            off += 16 + (rd(off + 12) as usize).div_ceil(4) * 4;
        }
        assert_eq!(encode_empty(3).len(), 20);
    }
}
