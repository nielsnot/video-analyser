//! Recording the incoming signal to H.264 or H.265 with FFmpeg.
//!
//! Every captured frame is offered to the recorder (unlike the analyser, which
//! skips frames when busy). Frames go through a bounded queue to a writer
//! thread, which converts v210 to planar 10-bit 4:2:2 and pipes it into an
//! `ffmpeg` process. If the encoder can't keep up, frames are dropped and
//! counted instead of stalling the capture; the next frame is then written
//! twice, so the picture keeps its length and stays in sync with the sound.
//!
//! Embedded audio goes to FFmpeg over a local TCP connection (a second input
//! next to the video on stdin), which works the same on every platform. Each
//! stereo pair becomes an AAC track.

use crate::analysis::Matrix;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Frames that may wait for the encoder (about half a second at 25 fps).
const QUEUE_FRAMES: usize = 12;
/// Audio packets that may wait (about ten seconds at 25 fps).
const QUEUE_AUDIO: usize = 250;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioMode {
    Off,
    /// Channels 1-2 as one stereo AAC track.
    FirstPair,
    /// Every stereo pair as its own AAC track.
    AllPairs,
}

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
    pub audio: AudioMode,
    /// Embedded audio channels of the source (0 = none).
    pub audio_channels: usize,
}

impl RecordOptions {
    /// Number of stereo AAC tracks that will be written.
    pub fn audio_tracks(&self) -> usize {
        match (self.audio, self.audio_channels) {
            (_, 0) | (AudioMode::Off, _) => 0,
            (AudioMode::FirstPair, _) => 1,
            (AudioMode::AllPairs, n) => n.div_ceil(2),
        }
    }
}

#[derive(Default)]
pub struct RecordStats {
    pub frames: AtomicU64,
    pub dropped: AtomicU64,
    /// Frames still to be repeated to make up for dropped ones.
    owed: AtomicU64,
    pub audio_dropped: AtomicU64,
}

#[derive(Clone, Debug)]
pub struct RecordSummary {
    pub output: PathBuf,
    pub frames: u64,
    pub dropped: u64,
    pub seconds: f64,
    pub audio_tracks: usize,
}

#[derive(Default)]
struct FramePool {
    queued: std::sync::atomic::AtomicUsize,
    free: std::sync::Mutex<Vec<Vec<u8>>>,
}

pub struct Recorder {
    tx: Option<SyncSender<Vec<u8>>>,
    audio_tx: Option<SyncSender<Vec<i32>>>,
    audio_channels: usize,
    audio_tracks: usize,
    /// Audio is only accepted once the first video frame is on its way.
    video_started: AtomicBool,
    /// Frames waiting for the encoder, and their buffers once written: a full
    /// queue drops a frame without copying it, and buffers are reused.
    buffers: Arc<FramePool>,
    handle: Option<JoinHandle<Result<(), String>>>,
    audio_handle: Option<JoinHandle<()>>,
    width: usize,
    height: usize,
    row_bytes: usize,
    pub stats: Arc<RecordStats>,
    pub output: PathBuf,
    started: Instant,
}

/// File name of the FFmpeg that the installers ship next to the app (see
/// `scripts/fetch-ffmpeg.sh`). It has its own name so it can't clash with an
/// FFmpeg the system already has (on Linux both would go in /usr/bin).
pub const BUNDLED_FFMPEG: &str = "video-analyser-ffmpeg";

/// The FFmpeg shipped with the app, if this build has one.
pub fn bundled_ffmpeg() -> Option<PathBuf> {
    let name = if cfg!(windows) { format!("{BUNDLED_FFMPEG}.exe") } else { BUNDLED_FFMPEG.to_string() };
    let exe = std::env::current_exe().ok()?;
    let p = exe.parent()?.join(name);
    p.is_file().then_some(p)
}

/// Find FFmpeg: the configured path, the one shipped with the app, the PATH,
/// then the usual install locations (apps started from the macOS Finder
/// don't see Homebrew's PATH).
pub fn locate_ffmpeg(configured: &str) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if !configured.trim().is_empty() {
        let p = PathBuf::from(configured.trim());
        return p.is_file().then_some(p);
    }
    if let Some(p) = bundled_ffmpeg() {
        return Some(p);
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

/// FFmpeg arguments. `audio_port` is the local TCP port FFmpeg reads the audio from.
pub fn ffmpeg_args(opts: &RecordOptions, width: usize, height: usize, fps: f64, audio_port: Option<u16>) -> Vec<String> {
    let (matrix, primaries, trc) = match opts.matrix {
        Matrix::Rec601 => ("smpte170m", "smpte170m", "bt709"),
        Matrix::Rec709 => ("bt709", "bt709", "bt709"),
        Matrix::Rec2020 => ("bt2020nc", "bt2020", "bt2020-10"),
    };
    let mut a: Vec<String> = [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-f", "rawvideo", "-pix_fmt",
        // H.264 gets 8-bit 4:2:0 that the recorder made itself (see
        // `planar_to_420p8`): FFmpeg's own conversion clips super-whites
        // in newer versions.
        if opts.codec == Codec::H264 { "yuv420p" } else { "yuv422p10le" },
        "-s",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    a.push(format!("{width}x{height}"));
    // Tag the input with the same colour properties as the output. If the input
    // stays "unknown", FFmpeg 8 and newer insert a colour conversion through RGB
    // to get to the output's bt709/bt2020, which clips super-whites and blacks.
    let rate = fps_rational(fps);
    a.extend(["-r", rate.as_str(), "-color_range", "tv", "-colorspace", matrix, "-color_primaries", primaries, "-color_trc", trc, "-i", "-"].map(String::from));
    let tracks = if audio_port.is_some() { opts.audio_tracks() } else { 0 };
    if let Some(port) = audio_port.filter(|_| tracks > 0) {
        a.extend(
            // No -thread_queue_size: FFmpeg 7 and newer read every input on its own
            // thread, and 9.x refuses the option here.
            ["-f", "s32le", "-ar", "48000", "-ac"].map(String::from),
        );
        a.push(opts.audio_channels.to_string());
        a.extend(["-i".into(), format!("tcp://127.0.0.1:{port}")]);
        let last = opts.audio_channels - 1;
        let graph: Vec<String> = (0..tracks)
            .map(|t| format!("[1:a]pan=stereo|c0=c{}|c1=c{}[a{t}]", (t * 2).min(last), (t * 2 + 1).min(last)))
            .collect();
        a.extend(["-filter_complex".into(), graph.join(";"), "-map".into(), "0:v".into()]);
        for t in 0..tracks {
            a.extend(["-map".into(), format!("[a{t}]")]);
            a.push(format!("-metadata:s:a:{t}"));
            a.push(format!("title=Channels {}-{}", t * 2 + 1, t * 2 + 2));
        }
        a.extend(["-c:a", "aac", "-b:a", "256k"].map(String::from));
    }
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

/// Planar yuv422p10le (from `v210_to_planar`) to 8-bit yuv420p, keeping
/// super-whites and super-blacks: every code is divided by 4, never clipped to
/// the legal range. Chroma lines are averaged in pairs; for interlaced video
/// within each field (lines 0 and 2, 1 and 3), so the fields don't mix.
pub fn planar_to_420p8(src: &[u8], width: usize, height: usize, interlaced: bool, out: &mut Vec<u8>) {
    let cw = width.div_ceil(2);
    let ch = height.div_ceil(2);
    out.clear();
    out.resize(width * height + 2 * cw * ch, 0);
    let at = |i: usize| u16::from_le_bytes([src[i * 2], src[i * 2 + 1]]) as u32;
    let (yp, rest) = out.split_at_mut(width * height);
    for (i, y) in yp.iter_mut().enumerate() {
        *y = ((at(i) + 2) >> 2).min(255) as u8;
    }
    let (cbp, crp) = rest.split_at_mut(cw * ch);
    let last = height.saturating_sub(1);
    for r in 0..ch {
        let (a, b) = if interlaced {
            let a = ((r / 2) * 4 + r % 2).min(last);
            (a, if a + 2 <= last { a + 2 } else { a })
        } else {
            (2 * r, (2 * r + 1).min(last))
        };
        for (plane_in, plane_out) in [(width * height, &mut *cbp), (width * height + cw * height, &mut *crp)] {
            for x in 0..cw {
                let v = (at(plane_in + a * cw + x) + at(plane_in + b * cw + x) + 4) >> 3;
                plane_out[r * cw + x] = v.min(255) as u8;
            }
        }
    }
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

/// Wait for FFmpeg to connect to the audio port; give up after `timeout`.
fn accept_with_timeout(listener: &TcpListener, timeout: Duration) -> Option<TcpStream> {
    listener.set_nonblocking(true).ok()?;
    let until = Instant::now() + timeout;
    while Instant::now() < until {
        match listener.accept() {
            Ok((sock, _)) => {
                sock.set_nonblocking(false).ok()?;
                return Some(sock);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => return None,
        }
    }
    None
}

impl Recorder {
    pub fn start(opts: RecordOptions, width: usize, height: usize, row_bytes: usize, fps: f64) -> Result<Self, String> {
        let ffmpeg = locate_ffmpeg(&opts.ffmpeg).ok_or_else(|| {
            if opts.ffmpeg.trim().is_empty() {
                "FFmpeg was not found. This build doesn't include it: install it (Windows: winget install ffmpeg, macOS: brew install ffmpeg) or set its location in the recording settings.".to_string()
            } else {
                format!("FFmpeg was not found at {}.", opts.ffmpeg)
            }
        })?;
        if let Some(dir) = opts.output.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
        }
        let tracks = opts.audio_tracks();
        let listener = if tracks > 0 {
            Some(TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Could not open a local port for the audio: {e}"))?)
        } else {
            None
        };
        let port = listener.as_ref().and_then(|l| l.local_addr().ok()).map(|a| a.port());
        let mut child = command(&ffmpeg)
            .args(ffmpeg_args(&opts, width, height, fps, port))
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
        let buffers = Arc::new(FramePool::default());
        let buffers2 = buffers.clone();

        let (audio_tx, audio_handle) = match listener {
            Some(listener) => {
                let (atx, arx) = sync_channel::<Vec<i32>>(QUEUE_AUDIO);
                let h = std::thread::Builder::new()
                    .name("recorder-audio".into())
                    .spawn(move || {
                        let Some(mut sock) = accept_with_timeout(&listener, Duration::from_secs(15)) else { return };
                        let _ = sock.set_nodelay(true);
                        let mut bytes = Vec::new();
                        for packet in arx {
                            bytes.clear();
                            bytes.extend(packet.iter().flat_map(|s| s.to_le_bytes()));
                            if sock.write_all(&bytes).is_err() {
                                break;
                            }
                        }
                        // Closing the socket ends FFmpeg's audio input.
                    })
                    .map_err(|e| e.to_string())?;
                (Some(atx), Some(h))
            }
            None => (None, None),
        };
        let (to_8bit, interlaced) = (opts.codec == Codec::H264, opts.interlaced);
        let handle = std::thread::Builder::new()
            .name("recorder".into())
            .spawn(move || {
                let mut planar = Vec::new();
                let mut eight = Vec::new();
                let mut write_error = None;
                'frames: for frame in rx {
                    v210_to_planar(&frame, width, height, row_bytes, &mut planar);
                    if to_8bit {
                        planar_to_420p8(&planar, width, height, interlaced, &mut eight);
                    }
                    let out = if to_8bit { &eight } else { &planar };
                    buffers2.queued.fetch_sub(1, Ordering::Relaxed);
                    {
                        let mut free = buffers2.free.lock().unwrap();
                        if free.len() < QUEUE_FRAMES {
                            free.push(frame);
                        }
                    }
                    // One write for the frame itself, plus one per dropped frame to make up for.
                    let repeats = stats2.owed.swap(0, Ordering::Relaxed);
                    for _ in 0..=repeats {
                        if let Err(e) = stdin.write_all(out) {
                            write_error = Some(e.to_string());
                            break 'frames;
                        }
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
            audio_tx,
            audio_channels: opts.audio_channels,
            audio_tracks: tracks,
            video_started: AtomicBool::new(false),
            buffers,
            handle: Some(handle),
            audio_handle,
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
        // Only copy the frame when the queue has room for it.
        let room = self.buffers.queued.load(Ordering::Relaxed) < QUEUE_FRAMES;
        let sent = ok
            && room
            && match self.tx.as_ref() {
                Some(tx) => {
                    let mut buf = self.buffers.free.lock().unwrap().pop().unwrap_or_default();
                    buf.clear();
                    buf.extend_from_slice(&data[..needed]);
                    self.buffers.queued.fetch_add(1, Ordering::Relaxed);
                    match tx.try_send(buf) {
                        Ok(()) => true,
                        Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                            self.buffers.queued.fetch_sub(1, Ordering::Relaxed);
                            false
                        }
                    }
                }
                None => false,
            };
        if sent {
            self.video_started.store(true, Ordering::Relaxed);
        } else {
            self.stats.dropped.fetch_add(1, Ordering::Relaxed);
            if self.video_started.load(Ordering::Relaxed) {
                self.stats.owed.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    /// Offer the audio of a frame (interleaved 32-bit). Never blocks.
    pub fn push_audio(&self, samples: &[i32], channels: usize) {
        let Some(tx) = self.audio_tx.as_ref() else { return };
        if channels != self.audio_channels || !self.video_started.load(Ordering::Relaxed) {
            return;
        }
        if tx.try_send(samples.to_vec()).is_err() {
            self.stats.audio_dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn audio_tracks(&self) -> usize {
        self.audio_tracks
    }

    pub fn seconds(&self) -> f64 {
        self.started.elapsed().as_secs_f64()
    }

    /// Stop recording, wait for FFmpeg to finish the file.
    pub fn finish(mut self) -> Result<RecordSummary, String> {
        drop(self.tx.take());
        drop(self.audio_tx.take());
        if let Some(h) = self.audio_handle.take() {
            let _ = h.join();
        }
        let result = self.handle.take().map(|h| h.join().unwrap_or_else(|_| Err("Recorder thread failed".into())));
        let summary = RecordSummary {
            output: self.output.clone(),
            frames: self.stats.frames.load(Ordering::Relaxed),
            dropped: self.stats.dropped.load(Ordering::Relaxed),
            seconds: self.seconds(),
            audio_tracks: self.audio_tracks,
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
        drop(self.audio_tx.take());
        if let Some(h) = self.audio_handle.take() {
            let _ = h.join();
        }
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

    #[test]
    fn eight_bit_conversion_keeps_superwhite_and_fields() {
        // 4 x 4 picture: luma 1000 (super-white) and 40 (super-black).
        let (w, h) = (4, 4);
        let mut src = Vec::new();
        let mut push = |v: u16| src.extend_from_slice(&v.to_le_bytes());
        for i in 0..w * h {
            push(if i % 2 == 0 { 1000 } else { 40 });
        }
        // Cb (2 wide): line n holds 100 * (n + 1); Cr all 512.
        for line in 0..h {
            for _ in 0..2 {
                push(100 * (line as u16 + 1));
            }
        }
        for _ in 0..2 * h {
            push(512);
        }
        let mut out = Vec::new();
        planar_to_420p8(&src, w, h, false, &mut out);
        assert_eq!(out.len(), 16 + 4 + 4);
        assert_eq!(out[0], 250);
        assert_eq!(out[1], 10);
        // Progressive: lines 0+1 and 2+3.
        assert_eq!(&out[16..20], &[38, 38, 88, 88]); // (100+200)/8, (300+400)/8
        assert_eq!(out[20], 128);
        planar_to_420p8(&src, w, h, true, &mut out);
        // Interlaced: lines 0+2 (top field) and 1+3 (bottom field).
        assert_eq!(&out[16..20], &[50, 50, 75, 75]); // (100+300)/8, (200+400)/8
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
            let opts = RecordOptions {
                ffmpeg: String::new(),
                output: output.clone(),
                codec,
                crf: 18,
                matrix: Matrix::Rec709,
                interlaced: false,
                audio: AudioMode::Off,
                audio_channels: 0,
            };
            let (w, h) = (320, 180);
            let rb = v210_row_bytes(w);
            let rec = Recorder::start(opts, w, h, rb, 25.0).expect("start");
            for t in 0..25 {
                let (data, rb) = frame(w, h, t);
                rec.push(&data, w, h, rb);
                // About real time (the clip is 25 fps); a busy CI machine
                // can still be slower, and then frames are dropped by design.
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let summary = rec.finish().expect("finish");
            assert_eq!(summary.frames + summary.dropped, 25);
            assert!(summary.frames >= 12, "{summary:?}");
            assert!(output.metadata().unwrap().len() > 1000);

            // Decode in the file's own bit depth (converting it would let
            // FFmpeg clip again) and look at the super-white quarter.
            let eight = codec == Codec::H264;
            let raw = command(&ffmpeg)
                .args(["-v", "error", "-i"])
                .arg(&output)
                .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", if eight { "yuv420p" } else { "yuv420p10le" }, "-"])
                .output()
                .unwrap()
                .stdout;
            let bytes = if eight { 1 } else { 2 };
            assert!(raw.len() >= w * h * bytes);
            let y = |x: usize, line: usize| {
                let i = (line * w + x) * bytes;
                if eight { raw[i] as u16 * 4 } else { u16::from_le_bytes([raw[i], raw[i + 1]]) }
            };
            let v = y(20, 90);
            match codec {
                // 8-bit keeps super-white too: 1000 / 4 = 250 (100 % would be 235).
                Codec::H264 => assert!(v > 960, "H.264 super-white {v}"),
                Codec::H265 => assert!((990..=1010).contains(&v), "H.265 super-white {v}"),
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Records video with 8 channels of audio (all pairs) and checks the tracks,
    /// the levels and that sound and picture have the same length.
    #[test]
    fn records_audio_tracks() {
        let Some(ffmpeg) = locate_ffmpeg("") else {
            eprintln!("FFmpeg not found, skipping");
            return;
        };
        let encoders = String::from_utf8_lossy(&command(&ffmpeg).args(["-hide_banner", "-encoders"]).output().unwrap().stdout).to_string();
        if !encoders.contains("libx264") {
            eprintln!("libx264 not available, skipping");
            return;
        }
        let dir = std::env::temp_dir().join(format!("va-rec-audio-{}", std::process::id()));
        let output = dir.join("audio.mp4");
        let opts = RecordOptions {
            ffmpeg: String::new(),
            output: output.clone(),
            codec: Codec::H264,
            crf: 23,
            matrix: Matrix::Rec709,
            interlaced: false,
            audio: AudioMode::AllPairs,
            audio_channels: 8,
        };
        let (w, h) = (320, 180);
        let rb = v210_row_bytes(w);
        let rec = Recorder::start(opts, w, h, rb, 25.0).expect("start");
        assert_eq!(rec.audio_tracks(), 4);
        let mut audio = Vec::new();
        for t in 0..50u64 {
            let (data, rb) = frame(w, h, t as usize);
            rec.push(&data, w, h, rb);
            crate::testsignal::render_audio(crate::testsignal::Pattern::Bars, t, &mut audio);
            rec.push_audio(&audio, 8);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let summary = rec.finish().expect("finish");
        assert_eq!(summary.audio_tracks, 4);
        let probe = command(&ffmpeg.with_file_name(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" }))
            .args(["-v", "error", "-show_entries", "stream=codec_type,channels,duration", "-of", "csv=p=0"])
            .arg(&output)
            .output();
        if let Ok(out) = probe {
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            let audio_lines: Vec<&str> = text.lines().filter(|l| l.starts_with("audio")).collect();
            assert_eq!(audio_lines.len(), 4, "{text}");
            let durations: Vec<f64> = text.lines().filter_map(|l| l.rsplit(',').next()?.parse().ok()).collect();
            let (min, max) = durations.iter().fold((f64::MAX, 0.0f64), |a, &d| (a.0.min(d), a.1.max(d)));
            assert!(max - min < 0.1, "durations differ: {text}");
            assert!((max - 2.0).abs() < 0.1, "length: {text}");
        }
        // Track 1 holds the line-up tone: about -18 dBFS on the right channel.
        let pcm = command(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args(["-map", "0:a:0", "-f", "f32le", "-ac", "2", "-"])
            .output()
            .unwrap()
            .stdout;
        let right: Vec<f32> = pcm.chunks_exact(8).map(|c| f32::from_le_bytes([c[4], c[5], c[6], c[7]])).collect();
        assert!(right.len() > 48_000);
        let peak = right[4800..].iter().fold(0.0f32, |a, &v| a.max(v.abs()));
        let dbfs = 20.0 * peak.log10();
        assert!((dbfs + 18.0).abs() < 1.0, "line-up level {dbfs}");
        let _ = std::fs::remove_dir_all(dir);
    }
}
