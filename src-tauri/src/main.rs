#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analysis;
mod audio;
#[cfg(has_decklink)]
mod decklink;
mod faces;
mod files;
mod hdr;
mod lut;
mod pipeline;
mod recorder;
mod selection;
mod testsignal;
mod wants;

use analysis::{code_to_percent, encode_empty, CH_B, CH_CB, CH_CR, CH_G, CH_R, CH_Y};
use pipeline::{Analyzer, FrameSink, Shared, Status};
use std::sync::atomic::Ordering;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Arc, Mutex};
use tauri::ipc::Response;
use tauri::State;

enum Capture {
    Test(#[allow(dead_code)] testsignal::TestSignal),
    #[cfg(has_decklink)]
    DeckLink(#[allow(dead_code)] decklink::DeckLinkCapture),
}

/// A running capture plus its analyser. Field order matters: the capture is
/// dropped (stopped) before the analyser thread.
struct Session {
    _capture: Capture,
    _analyzer: Analyzer,
}

struct AppState {
    shared: Arc<Shared>,
    session: Mutex<Option<Session>>,
    /// Result of the last finished recording, for the UI to show once.
    last_recording: Mutex<Option<serde_json::Value>>,
    luts: Mutex<lut::LutBank>,
}

#[derive(Serialize)]
struct SourceInfo {
    id: String,
    name: String,
    kind: &'static str,
}

#[tauri::command]
fn build_info() -> serde_json::Value {
    json!({ "decklink": cfg!(has_decklink), "version": env!("CARGO_PKG_VERSION") })
}

/// Whether the Blackmagic driver answers, with a report for the user (driver
/// version and devices, or why none can be used). Async so it runs off the
/// main thread, like `list_sources`.
#[tauri::command]
async fn decklink_status() -> serde_json::Value {
    #[cfg(has_decklink)]
    {
        let (driver, report) = decklink::probe();
        json!({ "built": true, "driver": driver, "devices": decklink::list_devices().len(), "report": report })
    }
    #[cfg(not(has_decklink))]
    json!({ "built": false, "driver": false, "devices": 0, "report": "This build has no DeckLink support." })
}

// Async so it runs off the main (UI) thread; on Windows the DeckLink COM
// objects are created in the multithreaded apartment.
#[tauri::command]
async fn list_sources() -> Result<Vec<SourceInfo>, String> {
    #[allow(unused_mut)]
    let mut sources = vec![SourceInfo { id: "test".into(), name: "Test signal (built-in)".into(), kind: "test" }];
    #[cfg(has_decklink)]
    for (i, name) in decklink::list_devices().into_iter().enumerate() {
        sources.push(SourceInfo { id: format!("decklink:{i}"), name, kind: "decklink" });
    }
    Ok(sources)
}

#[cfg(has_decklink)]
fn open_decklink(index: usize, connection: &str, sink: FrameSink) -> Result<Capture, String> {
    use decklink::Connection;
    let conn = match connection {
        "sdi" => Connection::Sdi,
        "hdmi" => Connection::Hdmi,
        _ => Connection::Default,
    };
    decklink::DeckLinkCapture::open(index, conn, sink).map(Capture::DeckLink)
}

#[cfg(not(has_decklink))]
fn open_decklink(_index: usize, _connection: &str, _sink: FrameSink) -> Result<Capture, String> {
    Err("This build has no DeckLink support (DECKLINK_SDK_DIR was not set).".into())
}

#[tauri::command]
async fn start(state: State<'_, AppState>, source: String, connection: String) -> Result<(), String> {
    // Stop whatever is running first, so the device is free again.
    finish_recording(&state);
    let previous = state.session.lock().unwrap().take();
    drop(previous);
    state.shared.reset_for_new_source();

    let (analyzer, sink) = Analyzer::start(state.shared.clone());
    let (capture, label) = if source == "test" {
        let s = sink.clone();
        let cap = testsignal::TestSignal::start(state.shared.test_pattern.clone(), move |data, w, h, rb, audio| {
            s.push_v210(data, w, h, rb);
            s.push_audio(audio, testsignal::AUDIO_CHANNELS);
        });
        sink.set_format("1080p25 (test)".into(), testsignal::FPS, Some(10), false);
        (Capture::Test(cap), "Test signal".to_string())
    } else if let Some(idx) = source.strip_prefix("decklink:") {
        let index: usize = idx.parse().map_err(|_| format!("Invalid source: {source}"))?;
        match open_decklink(index, &connection, sink) {
            Ok(cap) => (cap, format!("DeckLink {}", index + 1)),
            Err(e) => {
                state.shared.status.lock().unwrap().error = Some(e.clone());
                return Err(e);
            }
        }
    } else {
        return Err(format!("Unknown source: {source}"));
    };

    {
        let mut st = state.shared.status.lock().unwrap();
        st.running = true;
        st.source = label;
    }
    *state.session.lock().unwrap() = Some(Session { _capture: capture, _analyzer: analyzer });
    Ok(())
}

#[tauri::command]
async fn stop(state: State<'_, AppState>) -> Result<(), String> {
    // A recording can't continue without a source.
    finish_recording(&state);
    let previous = state.session.lock().unwrap().take();
    drop(previous);
    state.shared.status.lock().unwrap().running = false;
    Ok(())
}

#[derive(Serialize)]
struct PatternInfo {
    id: &'static str,
    name: &'static str,
}

#[tauri::command]
fn list_test_patterns() -> Vec<PatternInfo> {
    testsignal::Pattern::ALL.into_iter().map(|p| PatternInfo { id: p.id(), name: p.label() }).collect()
}

/// Switch the test pattern; takes effect on the next frame.
#[tauri::command]
fn set_test_pattern(state: State<'_, AppState>, pattern: String) -> Result<(), String> {
    let p = testsignal::Pattern::from_id(&pattern).ok_or_else(|| format!("Unknown test pattern: {pattern}"))?;
    state.shared.test_pattern.store(p as u8, Ordering::Relaxed);
    Ok(())
}

/// Colour matrix used to derive RGB: "auto", "601", "709" or "2020".
#[tauri::command]
fn set_matrix(state: State<'_, AppState>, matrix: String) -> Result<(), String> {
    let m = analysis::MatrixSetting::from_name(&matrix).ok_or_else(|| format!("Unknown matrix: {matrix}"))?;
    state.shared.update_settings(|s| s.matrix = m);
    Ok(())
}

#[derive(Deserialize)]
struct ShapeIn {
    ellipse: bool,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QualifierIn {
    hue_lo: f32,
    hue_hi: f32,
    sat_lo: f32,
    sat_hi: f32,
    y_lo: i32,
    y_hi: i32,
}

#[derive(Deserialize)]
struct SelectionIn {
    shapes: Vec<ShapeIn>,
    /// Outlines as [x, y] points in fractions of the picture.
    #[serde(default)]
    polygons: Vec<Vec<[f32; 2]>>,
    qualifier: Option<QualifierIn>,
}

/// Limit the analysis to regions and/or a qualifier. Empty = whole picture.
#[tauri::command]
fn set_selection(state: State<'_, AppState>, selection: SelectionIn) -> Result<(), String> {
    let sel = crate::selection::Selection {
        shapes: selection
            .shapes
            .into_iter()
            .map(|s| crate::selection::Shape { ellipse: s.ellipse, x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 })
            .collect(),
        polygons: selection
            .polygons
            .into_iter()
            .filter(|p| p.len() >= 3)
            .map(|p| p.into_iter().take(256).map(|[x, y]| (x, y)).collect())
            .collect(),
        qualifier: selection.qualifier.map(|q| crate::selection::Qualifier {
            hue_lo: q.hue_lo,
            hue_hi: q.hue_hi,
            sat_lo: q.sat_lo,
            sat_hi: q.sat_hi,
            y_lo: q.y_lo,
            y_hi: q.y_hi,
        }),
    };
    *state.shared.selection.lock().unwrap() = sel;
    Ok(())
}

// ---------- 3D LUT ----------

/// Load a .cube LUT (its text) and choose where it applies.
/// Load a .cube LUT into the bank (it isn't used until it is selected).
/// Returns its id and title.
#[tauri::command]
fn add_lut(state: State<'_, AppState>, name: String, text: String) -> Result<serde_json::Value, String> {
    let cube = lut::parse_cube(&text)?;
    let title = if cube.title.is_empty() { name } else { cube.title.clone() };
    let id = state.luts.lock().unwrap().add(title.clone(), cube)?;
    Ok(json!({ "id": id, "title": title }))
}

/// Use one of the loaded LUTs, or none.
#[tauri::command]
fn select_lut(state: State<'_, AppState>, id: Option<u64>, view: bool, measure: bool) -> Result<(), String> {
    let setting = match id {
        None => None,
        Some(id) => {
            let bank = state.luts.lock().unwrap();
            let (title, cube) = bank.get(id).ok_or("That LUT is no longer loaded.")?;
            Some(pipeline::LutSetting { name: title.to_string(), cube: cube.clone(), view, measure, id })
        }
    };
    *state.shared.lut.lock().unwrap() = setting;
    Ok(())
}

/// Change where the LUT in use applies.
#[tauri::command]
fn set_lut_options(state: State<'_, AppState>, view: bool, measure: bool) {
    if let Some(l) = state.shared.lut.lock().unwrap().as_mut() {
        l.view = view;
        l.measure = measure;
    }
}

/// Unload a LUT; if it was in use, no LUT is used any more.
#[tauri::command]
fn remove_lut(state: State<'_, AppState>, id: u64) {
    state.luts.lock().unwrap().remove(id);
    let mut active = state.shared.lut.lock().unwrap();
    if active.as_ref().is_some_and(|l| l.id == id) {
        *active = None;
    }
}

// ---------- recording ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordIn {
    codec: String,
    crf: u32,
    folder: String,
    file_name: String,
    ffmpeg: String,
    /// "off", "first" (channels 1-2) or "all" (every pair as a track).
    #[serde(default)]
    audio: String,
}

/// Which FFmpeg would be used, and its version.
#[tauri::command]
async fn check_ffmpeg(path: String) -> Result<serde_json::Value, String> {
    let exe = recorder::locate_ffmpeg(&path).ok_or_else(|| {
        if path.trim().is_empty() { "FFmpeg was not found.".to_string() } else { format!("FFmpeg was not found at {path}.") }
    })?;
    let version = recorder::ffmpeg_version(&exe)?;
    let bundled = recorder::bundled_ffmpeg().is_some_and(|b| b == exe);
    Ok(json!({ "path": exe.display().to_string(), "version": version, "bundled": bundled }))
}

#[tauri::command]
async fn start_recording(app: tauri::AppHandle, state: State<'_, AppState>, options: RecordIn) -> Result<String, String> {
    use tauri::Manager;
    if state.shared.recorder.lock().unwrap().is_some() {
        return Err("Already recording.".into());
    }
    let st = state.shared.status.lock().unwrap().clone();
    if !st.running || st.width == 0 || st.row_bytes == 0 {
        return Err("Start a source first: recording needs an incoming signal.".into());
    }
    if st.no_signal {
        return Err("There is no input signal to record.".into());
    }
    let folder = if options.folder.trim().is_empty() {
        app.path().video_dir().map_err(|e| format!("No Videos folder found: {e}"))?.join("Video Analyser")
    } else {
        std::path::PathBuf::from(options.folder.trim())
    };
    let name = files::safe_file_name(&options.file_name).ok_or("Invalid file name")?;
    let codec = if options.codec == "h265" { recorder::Codec::H265 } else { recorder::Codec::H264 };
    let mode = st.mode.clone().unwrap_or_default();
    let interlaced = mode.contains('i') && !mode.contains('p');
    let settings = state.shared.settings();
    let matrix = settings.matrix.resolve(st.height, settings.transfer);
    let opts = recorder::RecordOptions {
        ffmpeg: options.ffmpeg,
        output: folder.join(name),
        codec,
        crf: options.crf.clamp(0, 51),
        matrix,
        interlaced,
        audio: match options.audio.as_str() {
            "off" => recorder::AudioMode::Off,
            "all" => recorder::AudioMode::AllPairs,
            _ => recorder::AudioMode::FirstPair,
        },
        audio_channels: st.audio_channels,
    };
    let fps = st.fps.unwrap_or(25.0);
    let rec = recorder::Recorder::start(opts, st.width, st.height, st.row_bytes, fps)?;
    let path = rec.output.display().to_string();
    *state.shared.recorder.lock().unwrap() = Some(rec);
    *state.last_recording.lock().unwrap() = None;
    Ok(path)
}

/// Stop the recording (if any) and remember how it went.
fn finish_recording(state: &AppState) -> Option<serde_json::Value> {
    let rec = state.shared.recorder.lock().unwrap().take()?;
    let result = match rec.finish() {
        Ok(s) => json!({
            "ok": true, "path": s.output.display().to_string(), "frames": s.frames,
            "dropped": s.dropped, "seconds": s.seconds, "audioTracks": s.audio_tracks,
        }),
        Err(e) => json!({ "ok": false, "error": e }),
    };
    *state.last_recording.lock().unwrap() = Some(result.clone());
    Some(result)
}

#[tauri::command]
async fn stop_recording(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    finish_recording(&state).ok_or_else(|| "Not recording.".to_string())
}

// ---------- files ----------

/// Save base64 data (e.g. a PNG from a canvas) to the Pictures or Downloads folder.
#[tauri::command]
async fn save_binary_file(app: tauri::AppHandle, name: String, base64: String, folder: String) -> Result<String, String> {
    use tauri::Manager;
    let dir = match folder.as_str() {
        "pictures" => app.path().picture_dir().map(|d| d.join("Video Analyser")),
        _ => app.path().download_dir(),
    }
    .map_err(|e| format!("Folder not found: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let file = files::safe_file_name(&name).ok_or("Invalid file name")?;
    let data = files::decode_base64(base64.split(',').next_back().unwrap_or(""))?;
    let path = dir.join(file);
    std::fs::write(&path, data).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(path.display().to_string())
}

/// Position of the line shown by line plots: 0 = top, 1 = bottom.
#[tauri::command]
fn set_probe_line(state: State<'_, AppState>, position: f32) {
    state.shared.update_settings(|s| s.probe = position.clamp(0.0, 1.0));
}

/// Save a text file (e.g. a .cube LUT) to the user's Downloads folder. Returns the full path.
#[tauri::command]
async fn save_text_file(app: tauri::AppHandle, name: String, contents: String) -> Result<String, String> {
    use tauri::Manager;
    let dir = app.path().download_dir().map_err(|e| format!("No Downloads folder found: {e}"))?;
    let file = std::path::Path::new(&name).file_name().ok_or_else(|| "Invalid file name".to_string())?;
    let path = dir.join(file);
    std::fs::write(&path, contents).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(path.display().to_string())
}

fn range_json(st: &Status, c: usize) -> serde_json::Value {
    match st.stats.and_then(|s| s.ranges[c]) {
        Some(r) => json!({
            "min": r.min, "max": r.max,
            "minPct": code_to_percent(r.min as f32), "maxPct": code_to_percent(r.max as f32),
        }),
        None => serde_json::Value::Null,
    }
}

#[tauri::command]
fn get_status(state: State<'_, AppState>) -> serde_json::Value {
    let st = state.shared.status.lock().unwrap().clone();
    let stats = st.stats.map(|s| s.luma);
    let frame = st.stats;
    json!({
        "matrix": frame.and_then(|s| s.matrix).map(|m| m.name()),
        "rgbOutsideR103Pct": frame.and_then(|s| s.rgb_outside_r103_pct()),
        "selectedPct": frame.and_then(|s| s.selected_pct),
        "recording": state.shared.recorder.lock().unwrap().as_ref().map(|r| json!({
            "path": r.output.display().to_string(),
            "seconds": r.seconds(),
            "frames": r.stats.frames.load(Ordering::Relaxed),
            "dropped": r.stats.dropped.load(Ordering::Relaxed),
            "audioTracks": r.audio_tracks(),
            "audioDropped": r.stats.audio_dropped.load(Ordering::Relaxed),
        })),
        "lastRecording": state.last_recording.lock().unwrap().clone(),
        "lut": state.shared.lut.lock().unwrap().as_ref().map(|l| json!({ "id": l.id, "name": l.name, "view": l.view, "measure": l.measure })),
        "ranges": {
            "y": range_json(&st, CH_Y), "cb": range_json(&st, CH_CB), "cr": range_json(&st, CH_CR),
            "r": range_json(&st, CH_R), "g": range_json(&st, CH_G), "b": range_json(&st, CH_B),
        },
        "running": st.running,
        "source": st.source,
        "mode": st.mode,
        "fps": st.fps,
        "sourceBitDepth": st.source_bit_depth,
        "sourceIsRgb": st.source_is_rgb,
        "width": st.width,
        "height": st.height,
        "noSignal": st.no_signal,
        "audioChannels": st.audio_channels,
        "framesReceived": st.frames_received,
        "framesAnalyzed": st.frames_analyzed,
        "analysisMs": st.analysis_ms,
        "analysisPeakMs": st.analysis_peak_ms,
        "minCode": stats.map(|s| s.min_code),
        "maxCode": stats.map(|s| s.max_code),
        "minPct": st.min_pct(),
        "maxPct": st.max_pct(),
        "belowBlackPct": stats.map(|s| s.below_black_pct()),
        "aboveWhitePct": stats.map(|s| s.above_white_pct()),
        "underLimitPct": stats.map(|s| s.under_limit_pct()),
        "overLimitPct": stats.map(|s| s.over_limit_pct()),
        "blanking": frame.map(|s| s.blanking),
        "frameCll": frame.and_then(|s| s.light).map(|l| l.0),
        "frameFall": frame.and_then(|s| s.light).map(|l| l.1),
        "frozenSeconds": frame.map(|s| s.frozen_seconds),
        "error": st.error,
    })
}

/// Latest analysis as raw bytes (see `Products::encode`). `want` tells the
/// analyser which products the visible scopes need; `after` is the last
/// sequence number the UI has, so an unchanged frame is not sent twice.
#[tauri::command]
fn get_frame(window: tauri::Window, state: State<'_, AppState>, want: u32, after: u32) -> Response {
    state.shared.wants.lock().unwrap().update(window.label(), want, std::time::Instant::now());
    let products = state.shared.products.lock().unwrap().clone();
    if products.seq == 0 || products.seq == after {
        return Response::new(encode_empty(products.seq));
    }
    Response::new(products.encode_for(want, Some(window.label())))
}

// ---------- audio ----------

/// Where the spectrum comes from: `{"pair": n}` (mono sum of a pair) or `{"channel": n}`.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum SpectrumSourceIn {
    Pair(usize),
    Channel(usize),
}

/// Audio measurements as raw little-endian f32 values (see `AudioMeter::snapshot`).
/// Empty when the source has no audio. `after` is the last loudness block the
/// UI has; `window_ms` is how far back the peaks go (about the polling interval).
#[tauri::command]
fn get_audio(
    state: State<'_, AppState>,
    after: f64,
    pair: usize,
    source: SpectrumSourceIn,
    gonio: usize,
    window_ms: u32,
) -> Response {
    let source = match source {
        SpectrumSourceIn::Pair(n) => audio::SpectrumSource::Pair(n),
        SpectrumSourceIn::Channel(n) => audio::SpectrumSource::Channel(n),
    };
    // Take the reading under the lock; the spectrum is computed after releasing it,
    // so the capture thread isn't kept waiting.
    let snapshot = {
        let guard = state.shared.audio.lock().unwrap();
        let Some(meter) = guard.as_ref() else { return Response::new(Vec::new()) };
        meter.snapshot(after.max(0.0) as u64, pair, source, gonio.min(4096), window_ms)
    };
    let values = snapshot.finish();
    Response::new(values.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>())
}

/// Which channels count for loudness.
#[derive(Deserialize, Clone, Copy)]
enum LoudnessLayoutIn {
    #[serde(rename = "stereo")]
    Stereo,
    #[serde(rename = "5.1")]
    Surround51,
    #[serde(rename = "7.1")]
    Surround71,
}

/// Which channels count for loudness: a stereo pair (with `pair`), 5.1 or 7.1.
/// Changing it starts a new integrated measurement.
#[tauri::command]
fn set_audio_options(state: State<'_, AppState>, layout: LoudnessLayoutIn, pair: usize) -> Result<(), String> {
    if pair > 7 {
        return Err(format!("There is no stereo pair {}: pairs go from 0 to 7.", pair));
    }
    let layout = match layout {
        LoudnessLayoutIn::Surround51 => audio::Layout::Surround51,
        LoudnessLayoutIn::Surround71 => audio::Layout::Surround71,
        LoudnessLayoutIn::Stereo => audio::Layout::Stereo(pair),
    };
    let options = audio::AudioOptions { layout };
    *state.shared.audio_options.lock().unwrap() = options;
    if let Some(m) = state.shared.audio.lock().unwrap().as_mut() {
        m.set_options(options);
    }
    Ok(())
}

/// Start a new integrated loudness, loudness range and maximum measurement.
#[tauri::command]
fn reset_loudness(state: State<'_, AppState>) {
    if let Some(m) = state.shared.audio.lock().unwrap().as_mut() {
        m.reset_loudness();
    }
}

/// Look for faces (`detect`), measure only the faces (`only`), and use the
/// slower model that also finds small faces (`small`).
#[tauri::command]
fn set_face_detection(state: State<'_, AppState>, detect: bool, only: bool, small: bool) {
    state.shared.update_settings(|s| {
        s.faces.detect = detect;
        s.faces.only = only;
        s.faces.small = small;
    });
}

/// Measure through the EBU R 103 low-pass filter (horizontal 1-4-6-4-1).
#[tauri::command]
fn set_lowpass(state: State<'_, AppState>, on: bool) {
    state.shared.update_settings(|s| s.lowpass = on);
}

/// QC luma limits in percent; pixels outside are counted (`underLimitPct`, `overLimitPct`).
#[tauri::command]
fn set_qc_limits(state: State<'_, AppState>, low: f32, high: f32) {
    let limits = (analysis::percent_to_code(low), analysis::percent_to_code(high));
    state.shared.update_settings(|s| s.qc_limits = limits);
}

/// The source's HDR transfer: "sdr", "pq" or "hlg" (for MaxCLL / MaxFALL).
#[tauri::command]
fn set_hdr_transfer(state: State<'_, AppState>, transfer: String) -> Result<(), String> {
    let t = analysis::Transfer::from_name(&transfer).ok_or_else(|| format!("Unknown transfer: {transfer}"))?;
    state.shared.update_settings(|s| s.transfer = t);
    Ok(())
}

/// The part of the picture this window's zoomed picture panel shows, in fractions.
#[tauri::command]
fn set_zoom(window: tauri::Window, state: State<'_, AppState>, x0: f32, y0: f32, x1: f32, y1: f32) {
    let ok = [x0, y0, x1, y1].iter().all(|v| v.is_finite());
    if ok && x1 > x0 && y1 > y0 {
        state.shared.wants.lock().unwrap().set_zoom(window.label(), [x0, y0, x1, y1], std::time::Instant::now());
    }
}

/// What Faces only measures: "skin", "hair", "clothing" or "background".
#[tauri::command]
fn set_auto_part(state: State<'_, AppState>, part: String) -> Result<(), String> {
    let p = crate::selection::Part::from_name(&part).ok_or_else(|| format!("Unknown part: {part}"))?;
    state.shared.update_settings(|s| s.faces.part = p);
    Ok(())
}

/// The faces found in the latest preview, in fractions of the picture.
#[tauri::command]
fn get_faces(state: State<'_, AppState>) -> pipeline::FaceState {
    state.shared.faces.lock().unwrap().clone()
}

fn main() {
    let shared = Arc::new(Shared::default());
    pipeline::start_face_detection(shared.clone());
    tauri::Builder::default()
        .manage(AppState {
            shared,
            session: Mutex::new(None),
            last_recording: Mutex::new(None),
            luts: Mutex::new(lut::LutBank::default()),
        })
        .invoke_handler(tauri::generate_handler![
            build_info,
            decklink_status,
            list_sources,
            list_test_patterns,
            set_test_pattern,
            set_matrix,
            set_selection,
            set_probe_line,
            save_text_file,
            save_binary_file,
            add_lut,
            select_lut,
            set_lut_options,
            remove_lut,
            check_ffmpeg,
            start_recording,
            stop_recording,
            start,
            stop,
            get_status,
            get_frame,
            get_audio,
            set_audio_options,
            reset_loudness,
            set_face_detection,
            set_auto_part,
            set_lowpass,
            set_qc_limits,
            set_hdr_transfer,
            set_zoom,
            get_faces
        ])
        .on_window_event(|window, event| {
            // Closing the main window closes the separate scope windows too,
            // so the app quits instead of leaving them behind.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                for (label, other) in window.app_handle().webview_windows() {
                    if label != "main" {
                        let _ = other.close();
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Video Analyser");
}
