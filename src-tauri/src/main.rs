#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analysis;
#[cfg(has_decklink)]
mod decklink;
mod pipeline;
mod testsignal;

use pipeline::{Analyzer, FrameSink, Shared, Status};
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
    let mut sources = vec![SourceInfo { id: "test".into(), name: "Testsignaal (ingebouwd)".into(), kind: "test" }];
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
    Err("Deze build heeft geen DeckLink-ondersteuning (DECKLINK_SDK_DIR was niet gezet).".into())
}

#[tauri::command]
async fn start(state: State<'_, AppState>, source: String, connection: String) -> Result<(), String> {
    // Stop whatever is running first, so the device is free again.
    let previous = state.session.lock().unwrap().take();
    drop(previous);
    *state.shared.status.lock().unwrap() = Status::default();
    state.shared.waveform.lock().unwrap().clear();

    let (analyzer, sink) = Analyzer::start(state.shared.clone());
    let (capture, label) = if source == "test" {
        let s = sink.clone();
        let cap = testsignal::TestSignal::start(move |data, w, h, rb| s.push_v210(data, w, h, rb));
        sink.set_format("1080p25 (test)".into(), testsignal::FPS, Some(10), false);
        (Capture::Test(cap), "Testsignaal".to_string())
    } else if let Some(idx) = source.strip_prefix("decklink:") {
        let index: usize = idx.parse().map_err(|_| format!("Ongeldige bron: {source}"))?;
        match open_decklink(index, &connection, sink) {
            Ok(cap) => (cap, format!("DeckLink {}", index + 1)),
            Err(e) => {
                state.shared.status.lock().unwrap().error = Some(e.clone());
                return Err(e);
            }
        }
    } else {
        return Err(format!("Onbekende bron: {source}"));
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

#[tauri::command]
fn get_status(state: State<'_, AppState>) -> serde_json::Value {
    let st = state.shared.status.lock().unwrap().clone();
    let stats = st.stats;
    json!({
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

/// Latest waveform as raw bytes (16-byte header + 8-bit intensity image).
#[tauri::command]
fn get_waveform(state: State<'_, AppState>) -> Response {
    Response::new(state.shared.waveform.lock().unwrap().clone())
}

fn main() {
    tauri::Builder::default()
        .manage(AppState { shared: Arc::new(Shared::default()), session: Mutex::new(None) })
        .invoke_handler(tauri::generate_handler![build_info, list_sources, start, stop, get_status, get_waveform])
        .run(tauri::generate_context!())
        .expect("error while running Video Analyser");
}
