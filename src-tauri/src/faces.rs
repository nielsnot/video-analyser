//! Face detection with YuNet (third_party/yunet), run with tract on the
//! picture preview. YuNet finds faces from about 10 x 10 pixels up, with five
//! landmarks each (eyes, nose tip, mouth corners), much more reliably than
//! looking for skin-coloured areas.
//!
//! Two sizes of the same model: 320 x 320 (about 30 ms, faces from about 10
//! pixels in that input, so about 60 pixels tall in HD) and 640 x 640 (about
//! 140 ms, also small faces in wide shots). The input is a BGR picture
//! (0..255); the preview goes into its top-left corner, scaled down to fit,
//! and the rest stays black.
//! The outputs are decoded as OpenCV's `FaceDetectorYN` does (checked against
//! it, see the tests), and overlapping boxes are merged by non-maximum
//! suppression.

use serde::Serialize;
use tract_onnx::prelude::*;

/// Width and height of the larger model's input.
pub const INPUT: usize = 640;

/// Model size: fast, or also small faces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModelSize {
    Fast,
    SmallFaces,
}

impl ModelSize {
    fn input(self) -> usize {
        match self {
            ModelSize::Fast => 320,
            ModelSize::SmallFaces => 640,
        }
    }

    fn bytes(self) -> &'static [u8] {
        match self {
            ModelSize::Fast => MODEL_320,
            ModelSize::SmallFaces => MODEL_640,
        }
    }
}
const STRIDES: [usize; 3] = [8, 16, 32];
/// Faces below this score are dropped (OpenCV's demos use 0.9 for photos; a
/// little lower finds faces in profile or half in shadow too).
pub const MIN_SCORE: f32 = 0.6;
const NMS_IOU: f32 = 0.3;
const MAX_FACES: usize = 32;

static MODEL_640: &[u8] = include_bytes!("../../third_party/yunet/yunet_s_640_640.onnx");
static MODEL_320: &[u8] = include_bytes!("../../third_party/yunet/yunet_s_320_320.onnx");

/// One face, in fractions of the preview (0..1).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Face {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// Right eye, left eye, nose tip, right and left mouth corner (as seen in
    /// the picture: the first eye is on the left of the image).
    pub landmarks: [[f32; 2]; 5],
    pub score: f32,
}

pub struct FaceDetector {
    plan: TypedRunnableModel<TypedModel>,
    input: Vec<f32>,
    size: usize,
    pub model: ModelSize,
}

impl FaceDetector {
    pub fn new(model: ModelSize) -> Result<Self, String> {
        let size = model.input();
        let plan = tract_onnx::onnx()
            .model_for_read(&mut &model.bytes()[..])
            .and_then(|m| m.with_input_fact(0, f32::fact(&[1, 3, size, size]).into()))
            .and_then(|m| m.into_optimized())
            .and_then(|m| m.into_runnable())
            .map_err(|e| format!("Loading the face detector failed: {e}"))?;
        Ok(Self { plan, input: vec![0.0; 3 * size * size], size, model })
    }

    /// Faces in an 8-bit RGB picture (row-major, no padding), largest first.
    pub fn detect(&mut self, rgb: &[u8], width: usize, height: usize) -> Result<Vec<Face>, String> {
        if width == 0 || height == 0 || rgb.len() < width * height * 3 {
            return Ok(Vec::new());
        }
        let size = self.size;
        let (w, h) = fill_input(&mut self.input, size, rgb, width, height);
        let tensor = Tensor::from_shape(&[1, 3, size, size], &self.input).map_err(|e| e.to_string())?;
        let out = self.plan.run(tvec!(tensor.into())).map_err(|e| format!("Face detection failed: {e}"))?;
        if out.len() != 12 {
            return Err(format!("The face detector gave {} outputs instead of 12.", out.len()));
        }
        let mut views: Vec<&[f32]> = Vec::with_capacity(12);
        for o in out.iter() {
            views.push(o.as_slice::<f32>().map_err(|e| e.to_string())?);
        }
        let mut faces = decode(&views, size, MIN_SCORE)?;
        // Model pixels to fractions of the picture that went in.
        for f in &mut faces {
            f.x /= w as f32;
            f.w /= w as f32;
            f.y /= h as f32;
            f.h /= h as f32;
            for p in &mut f.landmarks {
                p[0] /= w as f32;
                p[1] /= h as f32;
            }
        }
        faces.sort_by(|a, b| (b.w * b.h).total_cmp(&(a.w * a.h)));
        Ok(faces)
    }
}

/// Put an RGB picture into the planar BGR model input, top-left, scaled down
/// (nearest pixel) if it is larger than the input. Returns the size it takes
/// up in the input.
fn fill_input(input: &mut [f32], size: usize, rgb: &[u8], width: usize, height: usize) -> (usize, usize) {
    let scale = (size as f32 / width as f32).min(size as f32 / height as f32).min(1.0);
    let w = ((width as f32 * scale).round() as usize).clamp(1, size);
    let h = ((height as f32 * scale).round() as usize).clamp(1, size);
    input.fill(0.0);
    let plane = size * size;
    for y in 0..h {
        let sy = ((y as f32 + 0.5) / scale) as usize;
        let sy = sy.min(height - 1);
        for x in 0..w {
            let sx = (((x as f32 + 0.5) / scale) as usize).min(width - 1);
            let s = (sy * width + sx) * 3;
            let d = y * size + x;
            input[d] = rgb[s + 2] as f32; // B
            input[plane + d] = rgb[s + 1] as f32; // G
            input[2 * plane + d] = rgb[s] as f32; // R
        }
    }
    (w, h)
}

/// Decode YuNet's outputs, in the model's order: cls, obj, bbox and kps, each
/// for strides 8, 16 and 32. Boxes and landmarks come out in model pixels.
pub fn decode(outputs: &[&[f32]], size: usize, threshold: f32) -> Result<Vec<Face>, String> {
    let mut found = Vec::new();
    for (si, &stride) in STRIDES.iter().enumerate() {
        let cols = size / stride;
        let n = cols * cols;
        let (cls, obj, bbox, kps) = (outputs[si], outputs[3 + si], outputs[6 + si], outputs[9 + si]);
        if cls.len() != n || obj.len() != n || bbox.len() != n * 4 || kps.len() != n * 10 {
            return Err("The face detector's outputs don't have the expected sizes.".into());
        }
        let s = stride as f32;
        for i in 0..n {
            let score = (cls[i].clamp(0.0, 1.0) * obj[i].clamp(0.0, 1.0)).sqrt();
            if score < threshold {
                continue;
            }
            let (c, r) = ((i % cols) as f32, (i / cols) as f32);
            let b = &bbox[i * 4..i * 4 + 4];
            let (cx, cy) = ((c + b[0]) * s, (r + b[1]) * s);
            let (w, h) = (b[2].exp() * s, b[3].exp() * s);
            let k = &kps[i * 10..i * 10 + 10];
            let mut landmarks = [[0.0f32; 2]; 5];
            for (j, p) in landmarks.iter_mut().enumerate() {
                *p = [(k[2 * j] + c) * s, (k[2 * j + 1] + r) * s];
            }
            found.push(Face { x: cx - w / 2.0, y: cy - h / 2.0, w, h, landmarks, score });
        }
    }
    Ok(suppress(found))
}

fn iou(a: &Face, b: &Face) -> f32 {
    let w = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
    let h = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
    if w <= 0.0 || h <= 0.0 {
        return 0.0;
    }
    let inter = w * h;
    inter / (a.w * a.h + b.w * b.h - inter)
}

/// Keep the best of every group of overlapping boxes.
fn suppress(mut faces: Vec<Face>) -> Vec<Face> {
    faces.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<Face> = Vec::new();
    for f in faces {
        if kept.len() >= MAX_FACES {
            break;
        }
        if kept.iter().all(|k| iou(k, &f) <= NMS_IOU) {
            kept.push(f);
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Outputs with one confident cell: stride 16, column 5, row 7.
    fn one_cell() -> Vec<Vec<f32>> {
        // The model's order: cls, obj, bbox, kps, each for strides 8, 16, 32.
        let mut ordered = Vec::new();
        for kind in 0..4 {
            for si in 0..3 {
                let cols = INPUT / STRIDES[si];
                let per = [1, 1, 4, 10][kind];
                ordered.push(vec![0.0f32; cols * cols * per]);
            }
        }
        let i = 7 * 40 + 5;
        ordered[1][i] = 0.81; // cls_16
        ordered[4][i] = 1.0; // obj_16
        ordered[7][i * 4..i * 4 + 4].copy_from_slice(&[0.5, 0.25, (2.0f32).ln(), (3.0f32).ln()]);
        for j in 0..10 {
            ordered[10][i * 10 + j] = j as f32 * 0.1;
        }
        ordered
    }

    #[test]
    fn decodes_like_opencv() {
        let out = one_cell();
        let views: Vec<&[f32]> = out.iter().map(|v| v.as_slice()).collect();
        let faces = decode(&views, INPUT, 0.5).unwrap();
        assert_eq!(faces.len(), 1);
        let f = &faces[0];
        assert!((f.score - 0.9).abs() < 1e-6); // sqrt(0.81 * 1)
        // Centre (5 + 0.5, 7 + 0.25) * 16, size (2, 3) * 16.
        assert!((f.x - (88.0 - 16.0)).abs() < 1e-3);
        assert!((f.y - (116.0 - 24.0)).abs() < 1e-3);
        assert!((f.w - 32.0).abs() < 1e-3 && (f.h - 48.0).abs() < 1e-3);
        // Landmark 1: ((0.2 + 5) * 16, (0.3 + 7) * 16).
        assert!((f.landmarks[1][0] - 83.2).abs() < 1e-3 && (f.landmarks[1][1] - 116.8).abs() < 1e-3);
        assert!(decode(&views, INPUT, 0.95).unwrap().is_empty());
    }

    #[test]
    fn suppression_keeps_the_best_of_overlapping_boxes() {
        let f = |x: f32, score: f32| Face { x, y: 0.0, w: 10.0, h: 10.0, landmarks: [[0.0; 2]; 5], score };
        let kept = suppress(vec![f(0.0, 0.7), f(1.0, 0.9), f(50.0, 0.8)]);
        assert_eq!(kept.iter().map(|k| k.score).collect::<Vec<_>>(), vec![0.9, 0.8]);
    }

    #[test]
    fn input_is_bgr_top_left_and_scaled_down_when_too_large() {
        let mut input = vec![1.0; 3 * INPUT * INPUT];
        let rgb = [10u8, 20, 30, 40, 50, 60];
        assert_eq!(fill_input(&mut input, INPUT, &rgb, 2, 1), (2, 1));
        let plane = INPUT * INPUT;
        assert_eq!((input[0], input[plane], input[2 * plane]), (30.0, 20.0, 10.0));
        assert_eq!(input[1], 60.0);
        assert_eq!(input[INPUT], 0.0); // padding is black
        let big = vec![128u8; 1280 * 720 * 3];
        assert_eq!(fill_input(&mut input, INPUT, &big, 1280, 720), (640, 360));
        let mut small = vec![0.0; 3 * 320 * 320];
        assert_eq!(fill_input(&mut small, 320, &big, 1280, 720), (320, 180));
    }

    #[test]
    fn both_models_load_and_find_nothing_in_a_flat_picture() {
        let grey = vec![110u8; 640 * 360 * 3];
        for model in [ModelSize::Fast, ModelSize::SmallFaces] {
            let mut det = FaceDetector::new(model).expect("model loads");
            let mut times = Vec::new();
            for _ in 0..3 {
                let t = std::time::Instant::now();
                let faces = det.detect(&grey, 640, 360).expect("runs");
                times.push(t.elapsed().as_secs_f64() * 1000.0);
                assert!(faces.is_empty(), "{faces:?}");
            }
            eprintln!("face detection ({model:?}) on 640 x 360: {times:.1?} ms");
        }
    }
}
