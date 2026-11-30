//! Recording the incoming signal to H.264 or H.265 with FFmpeg.
//!
//! Every captured frame is offered to the recorder (unlike the analyser, which
//! skips frames when busy). Frames go through a bounded queue to a writer
//! thread, which converts v210 to planar 10-bit 4:2:2 and pipes it into an
//! `ffmpeg` process. If the encoder can't keep up, frames are dropped and
//! counted instead of stalling the capture.

use crate::analysis::Matrix;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

/// Frames that may wait for the encoder (about half a second at 25 fps).
const QUEUE_FRAMES: usize = 12;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Codec {
    /// H.264, 8-bit 4:2:0: plays everywhere.
    H264,
    /// H.265 / HEVC, 10-bit 4:2:0: keeps the full 10-bit levels.
    H265,
}

#[derive(Clone, Debug)]
pub struct RecordOptions {
    /// FFmpeg executable; empty = find it automatically.
    pub ffmpeg: String,
    pub output: PathBuf,
    pub codec: Codec,
    /// Constant rate factor: lower = better quality, bigger files.
    pub crf: u32,
    pub matrix: Matrix,
    pub interlaced: bool,
}

#[derive(Default)]
pub struct RecordStats {
    pub frames: AtomicU64,
    pub dropped: AtomicU64,
}

#[derive(Clone, Debug)]
pub struct RecordSummary {
    pub output: PathBuf,
    pub frames: u64,
    pub dropped: u64,
    pub seconds: f64,
}

pub struct Recorder {
    tx: Option<SyncSender<Vec<u8>>>,
    handle: Option<JoinHandle<Result<(), String>>>,
    width: usize,
    height: usize,
    row_bytes: usize,
    pub stats: Arc<RecordStats>,
    pub output: PathBuf,
    started: Instant,
}

/// Find FFmpeg: the configured path, the PATH, then the usual install
/// locations (apps started from the macOS Finder don't see Homebrew's PATH).
pub fn locate_ffmpeg(configured: &str) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if !configured.trim().is_empty() {
        let p = PathBuf::from(configured.trim());
        return p.is_file().then_some(p);
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if cfg!(target_os = "macos") {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"].map(PathBuf::from));
    } else if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(Path::new(&local).join("Microsoft").join("WinGet").join("Links"));
        }
        dirs.extend([r"C:\ffmpeg\bin", r"C:\Program Files\ffmpeg\bin"].map(PathBuf::from));
    } else {
        dirs.extend(["/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    }
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
}

/// First line of `ffmpeg -version`, to show which FFmpeg will be used.
pub fn ffmpeg_version(path: &Path) -> Result<String, String> {
    let out = command(path).arg("-version").output().map_err(|e| format!("Could not run {}: {e}", path.display()))?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(text.lines().next().unwrap_or("ffmpeg").to_string())
}

fn command(path: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Frame rate as FFmpeg expects it, using exact NTSC fractions where they apply.
pub fn fps_rational(fps: f64) -> String {
    for (nominal, exact) in [(23.976, "24000/1001"), (29.97, "30000/1001"), (59.94, "60000/1001"), (119.88, "120000/1001")] {
        if (fps - nominal).abs() < 0.01 {
            return exact.to_string();
        }
    }
    let rounded = fps.round();
    if (fps - rounded).abs() < 0.001 {
        format!("{}", rounded as u64)
    } else {
        format!("{}/1000", (fps * 1000.0).round() as u64)
    }
}

pub fn ffmpeg_args(opts: &RecordOptions, width: usize, height: usize, fps: f64) -> Vec<String> {
    let (matrix, primaries, trc) = match opts.matrix {
        Matrix::Rec601 => ("smpte170m", "smpte170m", "bt709"),
        Matrix::Rec709 => ("bt709", "bt709", "bt709"),
        Matrix::Rec2020 => ("bt2020nc", "bt2020", "bt2020-10"),
    };
    let mut a: Vec<String> = [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-f", "rawvideo", "-pix_fmt", "yuv422p10le",
        "-s",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    a.push(format!("{width}x{height}"));
    a.extend(["-r".into(), fps_rational(fps), "-color_range".into(), "tv".into(), "-i".into(), "-".into()]);
    match opts.codec {
        Codec::H264 => a.extend(
            ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-profile:v", "high"].map(String::from),
        ),
        Codec::H265 => a.extend(
            ["-c:v", "libx265", "-preset", "fast", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1", "-x265-params", "log-level=error"]
                .map(String::from),
        ),
    }
    a.extend(["-crf".into(), opts.crf.to_string()]);
    if opts.interlaced {
        a.extend(["-field_order".into(), "tt".into()]);
        if opts.codec == Codec::H264 {
            a.extend(["-flags".into(), "+ildct+ilme".into()]);
        }
    }
    a.extend(
        [
            "-color_range", "tv", "-colorspace", matrix, "-color_primaries", primaries, "-color_trc", trc,
            // Fragmented MP4: the file stays playable even if recording stops abruptly.
            "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
        ]
        .map(String::from),
    );
    a.push(opts.output.display().to_string());
    a
}

/// v210 to planar yuv422p10le (Y plane, then Cb, then Cr; 16-bit little endian).
pub fn v210_to_planar(data: &[u8], width: usize, height: usize, row_bytes: usize, out: &mut Vec<u8>) {
    let cw = width.div_ceil(2);
    out.clear();
    out.resize((width + 2 * cw) * height * 2, 0);
    let (yp, rest) = out.split_at_mut(width * height * 2);
    let (cbp, crp) = rest.split_at_mut(cw * height * 2);
    let put = |plane: &mut [u8], i: usize, v: u32| plane[i * 2..i * 2 + 2].copy_from_slice(&(v as u16).to_le_bytes());
    for line in 0..height {
        let row = &data[line * row_bytes..line * row_bytes + row_bytes];
        for (gi, g) in row.chunks_exact(16).take(width.div_ceil(6)).enumerate() {
            let w = |i: usize| u32::from_le_bytes([g[i * 4], g[i * 4 + 1], g[i * 4 + 2], g[i * 4 + 3]]);
            let (w0, w1, w2, w3) = (w(0), w(1), w(2), w(3));
            let ys = [w0 >> 10, w1, w1 >> 20, w2 >> 10, w3, w3 >> 20];
            let cbs = [w0, w1 >> 10, w2 >> 20];
            let crs = [w0 >> 20, w2, w3 >> 10];
            for i in 0..6 {
                let x = gi * 6 + i;
                if x >= width {
                    break;
                }
                put(yp, line * width + x, ys[i] & 0x3ff);
                if i % 2 == 0 {
                    put(cbp, line * cw + x / 2, cbs[i / 2] & 0x3ff);
                    put(crp, line * cw + x / 2, crs[i / 2] & 0x3ff);
                }
            }
        }
    }
}

impl Recorder {
    pub fn start(opts: RecordOptions, width: usize, height: usize, row_bytes: usize, fps: f64) -> Result<Self, String> {
        let ffmpeg = locate_ffmpeg(&opts.ffmpeg).ok_or_else(|| {
            if opts.ffmpeg.trim().is_empty() {
                "FFmpeg was not found. Install it (Windows: winget install ffmpeg, macOS: brew install ffmpeg) or set its location in the recording settings.".to_string()
            } else {
                format!("FFmpeg was not found at {}.", opts.ffmpeg)
            }
        })?;
        if let Some(dir) = opts.output.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
        }
        let mut child = command(&ffmpeg)
            .args(ffmpeg_args(&opts, width, height, fps))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start FFmpeg ({}): {e}", ffmpeg.display()))?;

        // Collect FFmpeg's error output on its own thread so the pipe never fills up.
        let errors = Arc::new(Mutex::new(String::new()));
        let mut stderr = child.stderr.take().expect("stderr is piped");
        let errors2 = errors.clone();
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = stderr.read_to_string(&mut buf);
            *errors2.lock().unwrap() = buf;
        });

        let mut stdin = child.stdin.take().expect("stdin is piped");
        let (tx, rx) = sync_channel::<Vec<u8>>(QUEUE_FRAMES);
        let stats = Arc::new(RecordStats::default());
        let stats2 = stats.clone();
        let handle = std::thread::Builder::new()
            .name("recorder".into())
            .spawn(move || {
                let mut planar = Vec::new();
                let mut write_error = None;
                for frame in rx {
                    v210_to_planar(&frame, width, height, row_bytes, &mut planar);
                    if let Err(e) = stdin.write_all(&planar) {
                        write_error = Some(e.to_string());
                        break;
                    }
                    stats2.frames.fetch_add(1, Ordering::Relaxed);
                }
                drop(stdin); // end of input: FFmpeg finishes the file
                let status = child.wait().map_err(|e| e.to_string())?;
                // Give the stderr thread a moment to store the text.
                std::thread::sleep(std::time::Duration::from_millis(50));
                let text = errors.lock().unwrap().trim().to_string();
                if !status.success() || write_error.is_some() {
                    let detail = if text.is_empty() { write_error.unwrap_or_else(|| status.to_string()) } else { text };
                    return Err(format!("FFmpeg stopped with an error: {detail}"));
                }
                Ok(())
            })
            .map_err(|e| e.to_string())?;

        Ok(Self {
            tx: Some(tx),
            handle: Some(handle),
            width,
            height,
            row_bytes,
            stats,
            output: opts.output,
            started: Instant::now(),
        })
    }

    /// Offer a captured frame. Never blocks; a full queue or a format change drops the frame.
    pub fn push(&self, data: &[u8], width: usize, height: usize, row_bytes: usize) {
        let needed = row_bytes * height;
        let ok = width == self.width && height == self.height && row_bytes == self.row_bytes && data.len() >= needed;
        let sent = ok
            && match self.tx.as_ref().map(|tx| tx.try_send(data[..needed].to_vec())) {
                Some(Ok(())) => true,
                Some(Err(TrySendError::Full(_))) | Some(Err(TrySendError::Disconnected(_))) | None => false,
            };
        if !sent {
            self.stats.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn seconds(&self) -> f64 {
        self.started.elapsed().as_secs_f64()
    }

    /// Stop recording, wait for FFmpeg to finish the file.
    pub fn finish(mut self) -> Result<RecordSummary, String> {
        drop(self.tx.take());
        let result = self.handle.take().map(|h| h.join().unwrap_or_else(|_| Err("Recorder thread failed".into())));
        let summary = RecordSummary {
            output: self.output.clone(),
            frames: self.stats.frames.load(Ordering::Relaxed),
            dropped: self.stats.dropped.load(Ordering::Relaxed),
            seconds: self.seconds(),
        };
        match result {
            Some(Err(e)) => Err(e),
            _ => Ok(summary),
        }
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        drop(self.tx.take());
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::{pack_v210_group, v210_row_bytes};

    fn frame(width: usize, height: usize, t: usize) -> (Vec<u8>, usize) {
        let rb = v210_row_bytes(width);
        let mut data = vec![0u8; rb * height];
        for line in 0..height {
            for g in 0..width.div_ceil(6) {
                let mut ys = [64u16; 6];
                for (i, y) in ys.iter_mut().enumerate() {
                    let x = g * 6 + i;
                    // Left quarter super-white (code 1000), the rest a moving ramp.
                    *y = if x < width / 4 { 1000 } else { (64 + ((x + t * 8) % width) * 876 / width) as u16 };
                }
                let off = line * rb + g * 16;
                data[off..off + 16].copy_from_slice(&pack_v210_group(ys));
            }
        }
        (data, rb)
    }

    #[test]
    fn fps_fractions() {
        assert_eq!(fps_rational(25.0), "25");
        assert_eq!(fps_rational(29.97002997), "30000/1001");
        assert_eq!(fps_rational(59.94005994), "60000/1001");
        assert_eq!(fps_rational(50.0), "50");
    }

    #[test]
    fn planar_conversion() {
        let (data, rb) = frame(12, 2, 0);
        let mut out = Vec::new();
        v210_to_planar(&data, 12, 2, rb, &mut out);
        assert_eq!(out.len(), (12 + 12) * 2 * 2);
        let y0 = u16::from_le_bytes([out[0], out[1]]);
        assert_eq!(y0, 1000);
        let cb0 = u16::from_le_bytes([out[12 * 2 * 2], out[12 * 2 * 2 + 1]]);
        assert_eq!(cb0, 512);
    }

    /// Records a short clip with the real FFmpeg (skipped when FFmpeg isn't installed)
    /// and checks that super-whites survive in the 10-bit H.265 file.
    #[test]
    fn records_with_ffmpeg_and_keeps_superwhite() {
        let Some(ffmpeg) = locate_ffmpeg("") else {
            eprintln!("FFmpeg not found, skipping");
            return;
        };
        let encoders = String::from_utf8_lossy(&command(&ffmpeg).args(["-hide_banner", "-encoders"]).output().unwrap().stdout).to_string();
        let dir = std::env::temp_dir().join(format!("va-rec-{}", std::process::id()));
        for codec in [Codec::H264, Codec::H265] {
            let lib = if codec == Codec::H264 { "libx264" } else { "libx265" };
            if !encoders.contains(lib) {
                eprintln!("{lib} not available, skipping");
                continue;
            }
            let output = dir.join(format!("{codec:?}.mp4"));
            let opts = RecordOptions { ffmpeg: String::new(), output: output.clone(), codec, crf: 18, matrix: Matrix::Rec709, interlaced: false };
            let (w, h) = (320, 180);
            let rb = v210_row_bytes(w);
            let rec = Recorder::start(opts, w, h, rb, 25.0).expect("start");
            for t in 0..25 {
                let (data, rb) = frame(w, h, t);
                rec.push(&data, w, h, rb);
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            let summary = rec.finish().expect("finish");
            assert_eq!(summary.frames + summary.dropped, 25);
            assert!(summary.frames >= 20, "{summary:?}");
            assert!(output.metadata().unwrap().len() > 1000);

            // Decode back to 10-bit and look at the super-white quarter.
            let raw = command(&ffmpeg)
                .args(["-v", "error", "-i"])
                .arg(&output)
                .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-"])
                .output()
                .unwrap()
                .stdout;
            assert!(raw.len() >= w * h * 2);
            let y = |x: usize, line: usize| u16::from_le_bytes([raw[(line * w + x) * 2], raw[(line * w + x) * 2 + 1]]);
            let v = y(20, 90);
            match codec {
                // 8-bit keeps super-white too: 1000 / 4 = 250, back to 10-bit about 1000.
                Codec::H264 => assert!(v > 960, "H.264 super-white {v}"),
                Codec::H265 => assert!((990..=1010).contains(&v), "H.265 super-white {v}"),
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
