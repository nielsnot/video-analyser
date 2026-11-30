#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analysis;
#[cfg(has_decklink)]
mod decklink;
mod pipeline;
mod testsignal;

use analysis::{code_to_percent, encode_empty, CH_B, CH_CB, CH_CR, CH_G, CH_R, CH_Y};
use pipeline::{Analyzer, FrameSink, Shared, Status};
use std::sync::atomic::Ordering;
use serde::Serialize;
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
    let previous = state.session.lock().unwrap().take();
    drop(previous);
    *state.shared.status.lock().unwrap() = Status::default();
    *state.shared.products.lock().unwrap() = Default::default();

    let (analyzer, sink) = Analyzer::start(state.shared.clone());
    let (capture, label) = if source == "test" {
        let s = sink.clone();
        let cap = testsignal::TestSignal::start(state.shared.test_pattern.clone(), move |data, w, h, rb| {
            s.push_v210(data, w, h, rb)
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
    let v = match matrix.as_str() {
        "auto" => 0,
        "601" => 1,
        "709" => 2,
        "2020" => 3,
        _ => return Err(format!("Unknown matrix: {matrix}")),
    };
    state.shared.matrix.store(v, Ordering::Relaxed);
    Ok(())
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
        "framesReceived": st.frames_received,
        "framesAnalyzed": st.frames_analyzed,
        "minCode": stats.map(|s| s.min_code),
        "maxCode": stats.map(|s| s.max_code),
        "minPct": st.min_pct(),
        "maxPct": st.max_pct(),
        "belowBlackPct": stats.map(|s| s.below_black_pct()),
        "aboveWhitePct": stats.map(|s| s.above_white_pct()),
        "error": st.error,
    })
}

/// Latest analysis as raw bytes (see `Products::encode`). `want` tells the
/// analyser which products the visible scopes need; `after` is the last
/// sequence number the UI has, so an unchanged frame is not sent twice.
#[tauri::command]
fn get_frame(state: State<'_, AppState>, want: u32, after: u32) -> Response {
    state.shared.want.store(want, Ordering::Relaxed);
    let products = state.shared.products.lock().unwrap().clone();
    if products.seq == 0 || products.seq == after {
        return Response::new(encode_empty(products.seq));
    }
    Response::new(products.encode(want))
}

fn main() {
    tauri::Builder::default()
        .manage(AppState { shared: Arc::new(Shared::default()), session: Mutex::new(None) })
        .invoke_handler(tauri::generate_handler![
            build_info,
            list_sources,
            list_test_patterns,
            set_test_pattern,
            set_matrix,
            start,
            stop,
            get_status,
            get_frame
        ])
        .run(tauri::generate_context!())
        .expect("error while running Video Analyser");
}
