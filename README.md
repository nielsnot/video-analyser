# Video Analyser

**Standalone video scopes for Blackmagic DeckLink and UltraStudio capture devices, for Windows, macOS and Linux. It measures the signal as it arrives on the wire, including super-whites above 100% and super-blacks below 0%.**

![Video Analyser showing the built-in test signal](docs/screenshot.png)

*The built-in test signal: a full-range luma ramp plus fixed bars. Everything outside 0–100% is drawn in red and counted in the side panel.*

Video Analyser is the successor to [obs-video-analyser](https://github.com/nielsnot/obs-video-analyser). The OBS version analysed video after OBS had converted it to 8-bit RGB, and that conversion clips everything below 0% and above 100%. This app talks to the capture hardware directly. It requests the raw 10-bit YCbCr frames (v210) and analyses the original code values, so out-of-range video shows up exactly as it is.

> **Status: proof of concept (v0.1.0).** The analysis pipeline, the test signal and the UI work and are covered by tests. Capture from a real DeckLink/UltraStudio device is implemented, but has not yet been verified on hardware.

---

## Contents

- [Features](#features)
- [Why a standalone app?](#why-a-standalone-app)
- [Supported hardware](#supported-hardware)
- [Requirements](#requirements)
- [Building and running](#building-and-running)
- [Using the app](#using-the-app)
- [Reading the scope](#reading-the-scope)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Continuous integration](#continuous-integration)
- [Roadmap](#roadmap)

---

## Features

### Capture
- **Direct DeckLink SDK capture.** The app uses Blackmagic's own SDK, not OBS, FFmpeg or a webcam driver.
- **Raw 10-bit YCbCr 4:2:2 (v210).** The app always requests YUV, never RGB, because the card's RGB conversion can clip values outside the legal range. The analysis works on the untouched 10-bit code values.
- **Automatic format detection.** When the source changes resolution, frame rate or scan mode (for example from 1080i50 to 1080p25), the app reconfigures the input on the fly. Nothing needs to be set by hand.
- **Input selection.** Choose SDI or HDMI, or keep whatever is configured in Blackmagic Desktop Video Setup.
- **No-signal detection.** When nothing is connected, the app shows "no signal" instead of a frozen picture.
- **Works with current and older SDKs.** Desktop Video SDK 14.3 changed how frame buffers are accessed (`IDeckLinkVideoBuffer`). The build script detects which API your SDK has and uses the matching code path.

### Waveform scope
- **Luma (Y) waveform** at 720 × 512 resolution. Each row covers two 10-bit code values.
- **Extended scale from −7% to 109%**, the full range a 10-bit signal can carry (code 4 to code 1019).
- **Out-of-range highlighting.** The zones above 100% and below 0% are tinted, and any part of the trace that lands there is drawn in **red** instead of green.
- **Graticule** with lines every 10% and labels at 0, 25, 50, 75 and 100%. Dashed red lines mark the absolute limits at −7% and 109%.
- **Logarithmic intensity**, so a few out-of-range pixels are still visible next to large uniform areas.
- **HiDPI-aware drawing.** The scope scales with the window and stays sharp on Retina and other high-DPI displays.

### Measurements
- **Minimum and maximum luma** for each frame, as a percentage and as the 10-bit code value.
- **Share of pixels above 100%** (super-white) and **below 0%** (super-black), as a percentage of the frame.
- **Red highlighting** of these values as soon as anything leaves the legal range.
- **Signal information:** source, detected video mode and frame rate, resolution, source bit depth (8/10/12-bit) and whether the source is YUV or RGB.
- **Frame counters:** frames received vs. frames analysed, so you can see whether the analysis keeps up.

### Built-in test signal
- A 1080p25 v210 generator, so you can try the app without any hardware.
- **Top half:** a luma ramp from −6.8% (code 4) to 109% (code 1019).
- **Bottom half:** bars at −4%, 0%, 50%, 100%, 105% and 109%.
- **Moving bar:** a 104% super-white bar moves across the bottom so you can see that the scope is live.

### Performance and robustness
- **About 3 ms of analysis per 1080p frame** (optimised build), plenty of headroom for 1080p60.
- **The capture thread never blocks.** Frames go to a separate analysis thread through a single slot. If the analysis is still busy, the incoming frame is skipped rather than queued, so latency stays low and memory use stays flat.
- **Efficient UI transfer.** The scope image goes to the UI as raw bytes, not JSON, and the UI only redraws when a new image is available.

### Cross-platform
- One codebase for **Windows, macOS and Linux**, built with [Tauri 2](https://tauri.app): a Rust backend with a web-based UI.
- Small native installers: `.exe` / `.msi` on Windows, `.app` / `.dmg` on macOS, `.deb` / AppImage on Linux.
- The app also builds **without** the DeckLink SDK (test signal only). This is what CI uses.

---

## Why a standalone app?

| | obs-video-analyser | Video Analyser |
|---|---|---|
| Where the pixels come from | OBS render pipeline (after colour conversion) | Capture card, before any conversion |
| Bit depth analysed | 8-bit RGB | 10-bit YCbCr |
| Values below 0% / above 100% | Clipped to 0% / 100% | Preserved and measured (−7% to 109%) |
| Needs OBS running | Yes | No |
| Platforms | Wherever OBS runs | Windows, macOS, Linux |

Limited-range video puts black at code 64 and white at code 940 (10-bit). Codes 4–63 and 941–1019 are legal to transmit and appear in real footage: overexposed highlights, crushed shadows, some camera log curves, test patterns. Once video is converted to RGB for display, those values are clamped, and a scope that reads the RGB image can never show them.

---

## Supported hardware

Video Analyser works with Blackmagic devices that have a capture input and support **automatic input format detection** through the DeckLink SDK. That covers most current DeckLink cards and UltraStudio devices.

The primary target device is the **UltraStudio Recorder 3G** (Thunderbolt, 3G-SDI and HDMI input, up to 1080p60, 10-bit). Devices that show up as a USB webcam (such as the ATEM Mini's USB output) do not go through the DeckLink SDK and are not supported yet.

---

## Requirements

| | Windows | macOS | Linux |
|---|---|---|---|
| Rust | [rustup](https://rustup.rs) (stable) | [rustup](https://rustup.rs) (stable) | [rustup](https://rustup.rs) (stable) |
| Node.js | 18 or newer | 18 or newer | 18 or newer |
| C++ toolchain | Visual Studio 2022 or Build Tools, workload **"Desktop development with C++"** (includes the Windows SDK and MIDL) | Xcode Command Line Tools (`xcode-select --install`) | `build-essential` |
| WebView | WebView2 (included with Windows 10/11) | built in | `libwebkit2gtk-4.1-dev` and the other [Tauri prerequisites](https://tauri.app/start/prerequisites/) |
| Blackmagic Desktop Video | driver installed | driver installed | driver installed |
| DeckLink SDK | Desktop Video SDK (14.3 or newer recommended) | same | same |

Download the **Desktop Video SDK** from [blackmagicdesign.com/developer](https://www.blackmagicdesign.com/developer/products/capture-and-playback/sdk-and-software) and unpack it anywhere. Do **not** commit the SDK to this repository; `.gitignore` already excludes the usual folder names.

---

## Building and running

Point `DECKLINK_SDK_DIR` at the unpacked SDK folder (the one that contains `Win`, `Mac` and `Linux`). You can also point it directly at the platform's `include` folder.

**Windows (PowerShell):**

```powershell
$env:DECKLINK_SDK_DIR = "C:\SDK\Blackmagic DeckLink SDK 16.0"
npm install
npm run dev
```

**macOS / Linux:**

```bash
export DECKLINK_SDK_DIR="$HOME/SDK/Blackmagic DeckLink SDK 16.0"
npm install
npm run dev
```

`npm run dev` starts the app in development mode. To build an installer:

```bash
npm run build
```

The installers end up in `src-tauri/target/release/bundle/`.

**Without the SDK:** if `DECKLINK_SDK_DIR` is not set, the app still builds, with the test signal as the only source. The line at the bottom of the side panel shows whether DeckLink support is included ("DeckLink support: yes/no").

**Running the tests:**

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

---

## Using the app

1. **Free up the device.** A DeckLink input can only be used by one application at a time. Close OBS, Media Express or DaVinci Resolve, or disable their Blackmagic source.
2. **Choose a source.** Under **Source**, pick your device. Real devices are selected by default when they are found. Click **↻** to rescan after plugging a device in.
3. **Choose the input.** Under **Input**, pick **SDI** or **HDMI**, or keep **As in Desktop Video Setup**. (Not used for the test signal.)
4. Click **Start.** The scope runs live. Click **Stop** to release the device again.

---

## Reading the scope

- **Vertical axis:** luma level in percent of the legal range (0% = code 64, 100% = code 940).
- **Horizontal axis:** horizontal position in the picture, from left to right.
- **Green trace:** luma within the legal range.
- **Red trace in the tinted zones:** super-white (above 100%) or super-black (below 0%).
- **Dashed red lines:** the highest and lowest values a 10-bit signal can carry (109% / −7%). A trace that sits on these lines is at the absolute limit of the signal.
- **Brightness of the trace:** how many pixels share that level at that position.

10-bit reference values:

| Level | 10-bit code | 8-bit code |
|---|---|---|
| 109% (maximum) | 1019 | 254 |
| 100% (white) | 940 | 235 |
| 50% | 502 | 126 |
| 0% (black) | 64 | 16 |
| −7% (minimum) | 4 | 1 |

---

## How it works

```
UltraStudio / DeckLink
        │  v210 (10-bit YCbCr 4:2:2)
        ▼
C++ shim (DeckLink SDK)          format detection, SDI/HDMI, no-signal flag
        │  raw frame pointer (callback)
        ▼
FrameSink ──► single-slot handoff ──► analysis thread (Rust)
                                       v210 decode → waveform counts → 8-bit image
                                       min / max / out-of-range statistics
        │  raw bytes via Tauri IPC
        ▼
Web UI (HTML / Canvas)           graticule, colouring, side panel
```

1. **Capture.** The C++ shim opens the device with `EnableVideoInput(…, bmdFormat10BitYUV, bmdVideoInputEnableFormatDetection)`. When the SDK reports a new format, the shim restarts the stream in that mode, still in v210.
2. **Handoff.** Every frame callback offers the frame to the analyser. It is copied only if the analyser is idle; otherwise it is dropped. The DeckLink thread is never held up.
3. **Analysis.** v210 packs 6 pixels into 16 bytes. The analyser extracts the 10-bit Y values, adds them to a 720 × 512 histogram per column (the waveform), and tracks min, max and out-of-range counts.
4. **Rendering.** The counts are turned into an 8-bit intensity image on a logarithmic curve, with a 16-byte header (columns, rows, sequence number).
5. **Display.** The UI polls for new images, colours each row green or red depending on its level, and draws it over the graticule.

---

## Project structure

```
video-analyser/
├── src/                      Web UI (no bundler)
│   ├── index.html
│   ├── main.js               scope drawing, polling, controls
│   └── style.css
├── src-tauri/
│   ├── cpp/
│   │   ├── decklink_shim.h   C interface used from Rust
│   │   └── decklink_shim.cpp DeckLink SDK capture (Windows / macOS / Linux)
│   ├── src/
│   │   ├── main.rs           Tauri commands and app state
│   │   ├── decklink.rs       Rust bindings to the shim
│   │   ├── pipeline.rs       capture → analysis handoff, shared status
│   │   ├── analysis.rs       v210 decoding, waveform, statistics (+ tests)
│   │   └── testsignal.rs     built-in test signal generator (+ tests)
│   ├── build.rs              compiles the shim when DECKLINK_SDK_DIR is set (runs MIDL on Windows)
│   ├── Cargo.toml
│   └── tauri.conf.json
├── docs/screenshot.png
└── .github/workflows/build.yml
```

---

## Troubleshooting

| Problem | Solution |
|---|---|
| **`midl.exe not found` / `midl.exe failed`** (Windows) | On Windows the SDK ships an `.idl` file that has to be compiled with MIDL from the Windows SDK. Install the "Desktop development with C++" workload, or build from the **x64 Native Tools Command Prompt for VS 2022**. You can also set `MIDL` to the full path of `midl.exe`. |
| **"Could not enable video input"** | Another application is using the device. Close OBS, Media Express or DaVinci Resolve. |
| **The device doesn't appear under Source** | Check that Blackmagic Desktop Video Setup sees the device, and that the side panel says "DeckLink support: yes". If it says "no", `DECKLINK_SDK_DIR` was not set when the app was built. |
| **"This device does not support automatic input format detection"** | The device can't report its input format. Fixed-mode capture is not implemented yet. |
| **Status shows "no signal"** | Check the cable and the **Input** selection (SDI vs. HDMI). |
| **"Frames analysed" is far below "frames received"** | The analysis can't keep up. Use an optimised build (`npm run build`, or `npm run dev -- --release`). |
| **Compile errors about `GetBytes` or `IDeckLinkVideoBuffer`** | The build script couldn't detect the SDK version. Report the SDK version in an issue. |

---

## Known limitations

- **Not yet verified on real hardware.** The capture code follows the SDK documentation and was syntax-checked against a mock of the SDK headers, but it has not run against a device yet.
- **Luma only.** There is no chroma scope (vectorscope or RGB parade) yet.
- **Exclusive device access.** The app cannot share an input with OBS at the same time; this is a DeckLink limitation.
- **Requires format detection.** Devices without automatic input format detection are refused.
- **8-bit sources** are captured as v210 too. The values are correct, but the extra precision is just zero bits.
- **CI builds have no DeckLink support,** because the SDK can't be downloaded automatically. Build locally for real capture.
- **Unsigned builds.** macOS Gatekeeper and Windows SmartScreen will warn about them.

---

## Continuous integration

GitHub Actions ([`.github/workflows/build.yml`](.github/workflows/build.yml)) runs on every push to `main` and on every pull request:

- Unit tests on Windows, macOS and Linux
- Full app build: NSIS installer (Windows), `.app` (macOS), `.deb` (Linux)
- The builds are uploaded as workflow artifacts (test signal only)

---

## Roadmap

- [ ] Verify capture on the UltraStudio Recorder 3G
- [ ] RGB parade and vectorscope (the chroma is already in the v210 data)
- [ ] Luma histogram
- [ ] Gamut warnings for YCbCr values that fall outside RGB
- [ ] Selectable scale (percent, millivolts, code values)
- [ ] WebGPU rendering and higher waveform resolution
- [ ] Optional sources: USB capture devices and webcams via FFmpeg, NDI
- [ ] Signed and notarised installers, release builds with DeckLink support
