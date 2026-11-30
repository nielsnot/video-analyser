# video-analyser

Standalone video scopes for Blackmagic capture devices (DeckLink / UltraStudio) on **Windows, macOS and Linux**.

The successor to [obs-video-analyser](https://github.com/nielsnot/obs-video-analyser). The key difference: the app reads the **raw 10-bit YUV frames (v210)** straight from the card, before any conversion to RGB. That means values **above 100% (super-whites) and below 0% (super-blacks)** stay visible and measurable, from −7% (code 4) to 109% (code 1019).

> Status: proof of concept. Currently provides a luma waveform plus statistics (min/max and the share of pixels above 100% and below 0%).

## How it works

```
UltraStudio / DeckLink ──v210──▶ C++ shim (DeckLink SDK) ──▶ Rust: analysis thread ──▶ Web UI (Tauri)
                                 format detection, SDI/HDMI    waveform + statistics      canvas rendering
```

- `src-tauri/cpp/decklink_shim.cpp` opens the card in **v210** with automatic format detection. When the source changes resolution or frame rate, the app follows automatically. RGB is deliberately never requested, because the hardware conversion to RGB can clip values.
- `src-tauri/src/analysis.rs` decodes v210 and builds the waveform and statistics (about 3 ms per 1080p frame).
- `src-tauri/src/pipeline.rs` hands frames to the analysis thread without blocking the capture callback.
- `src-tauri/src/testsignal.rs` is a built-in test signal (ramp and bars from −4% to 109%), so you can try the app without a card.
- `src/` is the UI: plain HTML, CSS and JS, no bundler.

## Requirements

| | Windows | macOS |
|---|---|---|
| Rust | [rustup](https://rustup.rs) | [rustup](https://rustup.rs) |
| Node.js | 18 or newer | 18 or newer |
| C++ compiler | Visual Studio 2022 (or Build Tools) with **"Desktop development with C++"**, including the Windows SDK | Xcode Command Line Tools (`xcode-select --install`) |
| Blackmagic Desktop Video | driver installed | driver installed |
| **DeckLink SDK** | Desktop Video SDK 14.3 or newer | Desktop Video SDK 14.3 or newer |

Download the SDK from [blackmagicdesign.com/developer](https://www.blackmagicdesign.com/developer/products/capture-and-playback/sdk-and-software) ("Desktop Video SDK") and unpack it. Do **not** put the SDK in this repository.

## Build and run

Point `DECKLINK_SDK_DIR` at the unpacked SDK folder (the one containing `Win`, `Mac` and `Linux`).

**Windows (PowerShell):**

```powershell
$env:DECKLINK_SDK_DIR = "C:\SDK\Blackmagic DeckLink SDK 16.0"
npm install
npm run dev
```

**macOS:**

```bash
export DECKLINK_SDK_DIR="$HOME/SDK/Blackmagic DeckLink SDK 16.0"
npm install
npm run dev
```

For an installable version (.msi/.exe on Windows, .app/.dmg on macOS), run `npm run build`. The output ends up in `src-tauri/target/release/bundle/`.

Without `DECKLINK_SDK_DIR` the app still builds, but with the test signal only. The bottom of the side panel shows whether DeckLink support was included.

> If you change `DECKLINK_SDK_DIR` after an earlier build, Cargo picks it up automatically.

## Usage

1. **Close OBS** (or disable its Blackmagic source). A DeckLink input can only be used by one application at a time.
2. Select your UltraStudio under **Source** and choose SDI or HDMI under **Input** (or leave it as configured in Desktop Video Setup).
3. Click **Start**. Everything above 100% and below 0% is drawn in red in the waveform, and the statistics on the right are highlighted.

## Troubleshooting

- **"midl.exe not found" / "midl.exe failed" (Windows):** on Windows the SDK only ships an `.idl` file, which is converted with MIDL from the Windows SDK. Install the "Desktop development with C++" workload, or start the build from the **"x64 Native Tools Command Prompt for VS 2022"**. You can also set `MIDL` to the full path of `midl.exe`.
- **"Could not enable video input":** another application (OBS, Media Express, DaVinci Resolve) is already using the card.
- **No devices in the list:** check in Blackmagic Desktop Video Setup that the UltraStudio is detected, and that the app was built with DeckLink support.
- **Older SDK (before 14.3):** detected automatically; the build script checks whether `IDeckLinkVideoBuffer` appears in the headers.

## CI

GitHub Actions builds for Windows, macOS and Linux on every push and runs the unit tests. Because the DeckLink SDK can't be downloaded automatically, those builds contain the test signal only.

## Roadmap

- [ ] RGB parade and vectorscope (the chroma is already in the v210 data)
- [ ] Histogram
- [ ] WebGPU rendering / higher waveform resolution
- [ ] Gamut warnings (YUV values that fall outside RGB)
- [ ] Optional: USB capture and webcams via FFmpeg
- [ ] Signed installers
