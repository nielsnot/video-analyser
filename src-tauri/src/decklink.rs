//! Rust side of the DeckLink shim (only compiled with `cfg(has_decklink)`).

use crate::pipeline::FrameSink;
use std::ffi::{c_char, c_void, CStr};

type FrameCb = extern "C" fn(
    user: *mut c_void,
    data: *const u8,
    width: i32,
    height: i32,
    row_bytes: i32,
    no_signal: i32,
    audio: *const i32,
    audio_frames: i32,
    audio_channels: i32,
);
type FormatCb = extern "C" fn(user: *mut c_void, mode_name: *const c_char, fps: f64, bit_depth: i32, is_rgb: i32);

extern "C" {
    fn dl_device_count() -> i32;
    fn dl_probe(buf: *mut c_char, buf_len: i32) -> i32;
    fn dl_device_name(index: i32, buf: *mut c_char, buf_len: i32) -> i32;
    fn dl_open(
        index: i32,
        connection: i32,
        on_frame: FrameCb,
        on_format: FormatCb,
        user: *mut c_void,
        err: *mut c_char,
        err_len: i32,
    ) -> *mut c_void;
    fn dl_close(session: *mut c_void);
}

/// Whether the Desktop Video driver answers, and a short report for the user:
/// the driver version, or why no device can be used.
pub fn probe() -> (bool, String) {
    let mut buf = [0 as c_char; 512];
    let n = unsafe { dl_probe(buf.as_mut_ptr(), buf.len() as i32) };
    (n >= 0, unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned())
}

/// Names of all DeckLink devices that have a capture input.
pub fn list_devices() -> Vec<String> {
    let n = unsafe { dl_device_count() };
    (0..n)
        .map(|i| {
            let mut buf = [0 as c_char; 256];
            if unsafe { dl_device_name(i, buf.as_mut_ptr(), buf.len() as i32) } == 0 {
                unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned()
            } else {
                format!("DeckLink device {}", i + 1)
            }
        })
        .collect()
}

#[derive(Clone, Copy, Debug)]
pub enum Connection {
    /// Whatever is selected in Blackmagic Desktop Video Setup.
    Default = 0,
    Sdi = 1,
    Hdmi = 2,
}

/// A running DeckLink capture. Capture stops when this is dropped.
pub struct DeckLinkCapture {
    session: *mut c_void,
    sink: *mut FrameSink,
}

// The session handle is only touched from `open` and `drop`; the SDK itself is thread-safe.
unsafe impl Send for DeckLinkCapture {}

impl DeckLinkCapture {
    pub fn open(index: usize, connection: Connection, sink: FrameSink) -> Result<Self, String> {
        let sink = Box::into_raw(Box::new(sink));
        let mut err = [0 as c_char; 512];
        let session = unsafe {
            dl_open(index as i32, connection as i32, on_frame, on_format, sink as *mut c_void, err.as_mut_ptr(), err.len() as i32)
        };
        if session.is_null() {
            drop(unsafe { Box::from_raw(sink) });
            let msg = unsafe { CStr::from_ptr(err.as_ptr()) }.to_string_lossy().into_owned();
            return Err(if msg.is_empty() { "Could not open DeckLink device".into() } else { msg });
        }
        Ok(Self { session, sink })
    }
}

impl Drop for DeckLinkCapture {
    fn drop(&mut self) {
        unsafe {
            dl_close(self.session);
            // No callbacks can arrive after dl_close, so the sink can go.
            drop(Box::from_raw(self.sink));
        }
    }
}

#[allow(clippy::too_many_arguments)]
extern "C" fn on_frame(
    user: *mut c_void,
    data: *const u8,
    width: i32,
    height: i32,
    row_bytes: i32,
    no_signal: i32,
    audio: *const i32,
    audio_frames: i32,
    audio_channels: i32,
) {
    let sink = unsafe { &*(user as *const FrameSink) };
    if no_signal != 0 {
        sink.no_signal();
        return;
    }
    // Picture first, then its sound: the A/V sync measurement relies on this order.
    if !data.is_null() && width > 0 && height > 0 && row_bytes > 0 {
        let len = row_bytes as usize * height as usize;
        let bytes = unsafe { std::slice::from_raw_parts(data, len) };
        sink.push_v210(bytes, width as usize, height as usize, row_bytes as usize);
    }
    if !audio.is_null() && audio_frames > 0 && audio_channels > 0 {
        let n = audio_frames as usize * audio_channels as usize;
        let samples = unsafe { std::slice::from_raw_parts(audio, n) };
        sink.push_audio(samples, audio_channels as usize);
    }
}

extern "C" fn on_format(user: *mut c_void, mode_name: *const c_char, fps: f64, bit_depth: i32, is_rgb: i32) {
    let sink = unsafe { &*(user as *const FrameSink) };
    let name = if mode_name.is_null() {
        String::from("?")
    } else {
        unsafe { CStr::from_ptr(mode_name) }.to_string_lossy().into_owned()
    };
    let depth = if bit_depth > 0 { Some(bit_depth as u32) } else { None };
    sink.set_format(name, fps, depth, is_rgb != 0);
}
