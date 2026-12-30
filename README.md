# Video Analyser

**Standalone video scopes for Blackmagic DeckLink and UltraStudio capture devices, for Windows, macOS and Linux. Waveform, vectorscope, histogram and picture view with zebra, focus peaking and false colour, measured on the raw 10-bit signal, including super-whites above 100% and super-blacks below 0%.**

![Video Analyser showing the built-in colour bars](docs/screenshot.png)

*Built-in EBU colour bars with a strip of limit levels: picture, YRGB waveform parade, vectorscope with 75 % and 100 % targets, and RGB histogram. Everything outside 0–100% is highlighted and counted in the side panel.*

Video Analyser is the standalone successor to [obs-video-analyser](https://github.com/nielsnot/obs-video-analyser), an OBS Studio plugin. Instead of running inside OBS, this app talks to the capture hardware directly through the Blackmagic SDK. It requests the raw 10-bit YCbCr frames (v210) and analyses the original code values, so out-of-range video shows up exactly as it arrives on the wire. All features of the OBS plugin have been rebuilt from scratch, and the app goes further: audio with EBU R128 loudness, camera matching with a colour chart, face following and recording. See the [changelog](CHANGELOG.md) for what changed in each version.

![Zebra, focus peaking, false colour and markers](docs/overlays.png)

*Picture with zebra (black-and-white stripes above 100 %, blue below 2 %) and focus peaking; false colour with the share per band; a level marker on the waveform and a hue/saturation marker on the vectorscope.*

> **Status: v0.12.0.** [Ready-made installers](../../releases) for Windows, macOS and Linux, with FFmpeg included for recording. Capture and the scopes have been checked with an UltraStudio Recorder 3G; recording on real hardware is next. The analysis, test patterns and UI are covered by tests. Feedback is welcome in the [issues](../../issues).

---

## Contents

- [Features](#features)
- [Download](#download)
- [Supported hardware](#supported-hardware)
- [Requirements](#requirements)
- [Building and running](#building-and-running)
- [Using the app](#using-the-app)
- [Reading the scopes](#reading-the-scopes)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Continuous integration and releases](#continuous-integration-and-releases)
- [Roadmap](#roadmap)

---

## Features

### Capture
- **Direct DeckLink SDK capture.** The app uses Blackmagic's own SDK, not OBS, FFmpeg or a webcam driver.
- **Raw 10-bit YCbCr 4:2:2 (v210).** The app always requests YUV, never RGB, because the card's RGB conversion can clip values outside the legal range. All measurements use the untouched 10-bit code values.
- **Automatic format detection.** When the source changes resolution, frame rate or scan mode (for example from 1080i50 to 1080p25), the app reconfigures the input on the fly.
- **Input selection.** SDI or HDMI, or whatever is configured in Blackmagic Desktop Video Setup.
- **No-signal detection** instead of a frozen picture.
- **Embedded audio:** up to 16 channels (SDI) or 8 (HDMI) at 48 kHz, 32-bit, captured together with each frame.
- **No SDK download needed.** The DeckLink SDK headers ship with the source (see [third_party/decklink-sdk](third_party/decklink-sdk)); users only need the Desktop Video driver. The build also works with a newer SDK: it detects the `IDeckLinkVideoBuffer` API (SDK 14.3 and later) and picks the matching code path.

### Free layout, views and live mode
- **Scope panels on a grid.** Combine any number of the scope types, including several of the same type with different settings.
- **Editing.** In edit mode (**Edit layout**, next to the view tabs) you can move panels by their title bar, resize them from the corner, switch a panel to another scope type, add panels and remove them. **Done** locks the layout. The region tools are greyed out while editing.
- **Views:** tabs above the scopes, each with its own layout, for example one for exposure and one for camera matching. **+** adds a view, a double-click on a tab renames it, **✕** removes it, and **Ctrl+1** to **Ctrl+9** (⌘ on a Mac) switch between them. A hidden view keeps its panels, so markers, stored faces and chart snaps are still there when you come back.
- **Layouts:** a library of layouts to use in the current view or open in a new one. Built in: Picture and scopes, Exposure, Colour, Camera matching, Faces and skin, Audio. **Save this view** adds your own.
- **Live mode** (**Live**, or Shift+V): only the scopes, without the toolbar, tabs, side panel and title bars; the quick controls still appear while hovering. **Esc**, or the button that appears in the top right corner, brings the controls back.
- **Per-panel settings** behind the ⚙ button.
- **Remembered** between sessions; **Reset layout** restores the default layout of the current view.

### Picture
- Live preview of the incoming signal (downscaled to 640 pixels wide, true aspect ratio).
- Fit the whole picture or fill the panel; optional format label.
- **Zebra** for overexposure (black-and-white stripes from an adjustable level, 50–109 %) and underexposure (blue stripes below an adjustable level, −7–20 %).
- **Focus peaking** in red, green, blue, yellow or white with an adjustable threshold. Edges are detected at full resolution, so fine detail is not lost to the downscaled preview.
- **False colour** with presets (Exposure, Clipping only, Skin and mid grey, HDR HLG, HDR PQ, Football, Spectrum) or your own legends, made in the **Legend** editor (quick bar) and kept under a name; a colour bar shows the whole legend as a gradient, adjustable opacity over a grey picture, and a table with the share of the picture in each band. Super-blacks and super-whites have their own bands.
- **Export false colour as a `.cube` 3D LUT** (33 points) to the Downloads folder, for use in a monitor, grading app or OBS.
- **Gamut warning** against Rec. 709 or DCI-P3: pixels whose colour falls outside the chosen gamut, or whose R, G or B is outside 0–100 %, are marked in amber.

### Regions and qualifier
- **Regions of interest:** draw rectangles or ellipses on a picture panel (Shift for squares and circles; right-click to remove one). All scopes and measurements then only use the pixels inside the regions; everything outside is dimmed in the picture.
- **Qualifier:** limit the analysis to a range of hue (vectorscope angle), saturation (relative to the 100 % bars) and luma. Set it in the **Qualifier** sheet, or drag across a hue or saturation histogram.
- Regions and qualifier combine. The side panel shows how much of the picture is being measured.

### Quick controls, full screen and markers
- **Quick controls:** hovering over a scope shows a bar along its bottom with the settings you change most, without opening ⚙. For example **Mark**, **Intensity** (trace brightness), **Grat** (graticule brightness of that scope), **Colors** (colour ring), **Backdrop**, trace style and zoom on the vectorscope; channels, arrangement and scale on the waveform; **Reset** view on the 3D scopes. Drag a slider up or down, scroll on it, or double-click it to reset it. On wide panels choices such as **Y | RGB | CbCr** or **% | IRE | mV** sit side by side; narrow panels get one button that steps through them.
- **Panel settings** (⚙) are split into **Display** (what is measured and shown), **Look** (trace and graticule) and **Panel** (your own title for the panel, update rate, image export).
- **Large in the window:** double-click a scope (or the window button at the right of its quick bar) and it fills the scope area; the toolbar, view tabs and side panel stay, so the source and tools remain at hand. Double-click again or press **Esc** to go back.
- **Full screen:** the arrows at the right of the quick bar put the scope on the whole screen. **Esc** goes back.
- **Markers:** click **Mark**, then click in the scope (hold Shift to place several). Hover **Mark** (or **Pin**) for a list of the markers, to rename them, change their values or remove them.
  - **Waveform:** a level marker, labelled in the current scale.
  - **Vectorscope:** a marker that shows its hue angle and saturation.
  - Right-click a marker to remove it. Markers are stored with the panel and remembered between sessions.

### Waveform
- **Channels:** luma (Y), RGB, chroma (Cb/Cr), YCbCr or YRGB.
- **Arrangement:** parade (side by side), overlay (on top of each other) or stack (above each other).
- **Scales:** percent, IRE, millivolts (700 mV = 100 %), 8-bit codes or 10-bit codes.
- **Pixel ruler** along the top: picture positions in source pixels (0, 192, 384 … 1920 for HD).
- **Extended range:** −7 % to 109 %, the full range a 10-bit signal can carry (code 4 to 1019). The zones above 100 % and below 0 % are tinted, and any trace that lands there turns orange.
- **EBU R103 lines** at −5 % and 105 %, plus dashed lines at the absolute limits.
- **Min / max lines** per channel for the current frame.
- **Histogram along the edge** of the waveform.
- **Trace brightness** and **persistence** (afterglow) controls.
- 512 × 512 resolution with logarithmic intensity, so a few out-of-range pixels stay visible next to large flat areas.

### Vectorscope
- Cb (horizontal) against Cr (vertical), with a **colourised** or plain trace.
- **Bar targets** for Rec. 601, 709 or 2020 at 75 % and/or 100 %, labelled R, Mg, B, Cy, G, Yl. By default the targets follow the signal's colour matrix.
- **Skin tone line** (123°).
- **Degree ring** with ticks every 5° and labels every 30°.
- **Saturation alert ring** at an adjustable level (50–130 % of the 100 % bars), with the share of the picture beyond it.
- **Zoom** 1×, 2× or 4×.
- **Background:** black, a soft colour tint (stronger towards the 100 % ring) or a full colour wheel, at an adjustable brightness, so colours can be read off the scope. The trace is drawn over it unchanged.
- **Rings at 25, 50, 75 and 100 %** with labels.
- **Vectorscope by tone:** three vectorscopes side by side for **Lows**, **Mids** and **Highs** (splits adjustable), each with the share of the picture. A cast that only lives in the shadows or the highlights shows up in that circle only.

### Histogram
- **Channels:** RGB, luma, YCbCr, hue or saturation.
- **Hue** and **saturation** histograms are derived from the vectorscope data (hue is drawn in its own colour; neutral greys are left out).
- **Horizontal or vertical**, linear or **logarithmic** counts, percent / IRE / mV / 8-bit / 10-bit scale, with the out-of-range zones tinted.

### Colour scopes

![CIE diagram, diamond, sat/lum, channel plot and line plot](docs/colour-scopes.png)

*Colour bars in the CIE diagram, diamond, Sat/Lum and channel plot, plus a line plot of the line marked on the picture.*

- **CIE diagram:** the picture's colours in CIE 1931 xy or CIE 1976 u'v', with the spectral locus, D65, the Planckian locus (2000–10000 K) and gamut triangles for Rec. 709, DCI-P3, Rec. 2020, ACES AP0 / AP1, ProPhoto RGB and Adobe RGB.
- **Diamond:** B against G (upper) and R against G (lower), with the legal RGB gamut and the EBU R103 tolerance as outlines, and a dotted outline of everything legal YCbCr can reach: trace between the two outlines is valid YCbCr that turns into illegal RGB (the gamut check of "diamond style" scopes such as OmniScope's Twin Peaks).
- **Sat/Lum:** saturation against luma, with an adjustable saturation limit.
- **Channel plot:** R/G, R/B, G/B, Y/Cb, Y/Cr or Cr/Cb, with the legal range and the R103 tolerance as boxes.
- **Line plot:** luma, RGB or YCbCr along one picture line at full resolution; the line is shown on the picture panels.
- **Neutral:** how far the greys are from neutral, from black to white. Only near-grey pixels count; R − G and B − G are plotted per luma level, with a tolerance band and the cast of the shadows, mid-tones and highlights in words (for example "cool, R −2.8 B +3.5").
- **Split compare:** the histograms of two halves of the picture (left/right or top/bottom), one pointing up and one down, with the average of each half and the difference. Handy for two cameras side by side on a split screen.
- **Vectorscope line trace:** instead of one dot per pixel, every pixel can be connected to its neighbour with a line in their own colours. Smooth areas glow, edges between colours show as thin streaks, so you see how the colours in the picture flow into each other. A **colour ring** around the scale shows which hue belongs to each direction.
- **Vectorscope projections and layouts:** besides Cb/Cr, an HSV hue/saturation projection and an opponent-colour projection (R−G against Y−B); layouts as a full circle, upper half, skin quadrant or a rectangle with a grid.

![Skin tone, colour inspector, colour balance and quad balance](docs/skin-and-balance.png)

*Skin tone view, colour inspector, colour balance and quad balance on the skin tone test pattern.*

- **Skin tone:** the picture in grey with skin-coloured pixels marked as on target, redder or more yellow than the skin tone line, with the skin share, average hue, saturation and luma. One click turns the skin range into the qualifier, so every scope measures only skin.
- **Colour inspector:** a magnified vectorscope around skin or one of the six bar colours, and a table with the share, hue error and saturation near each of them.
- **Colour balance:** the average colour cast of shadows, mid-tones and highlights on a magnified target with a tolerance circle and fading trails.
- **Quad balance:** the picture split into 2 × 2, 3 × 3 or 4 × 4 cells, each with its average colour, luma difference and colour cast compared with the whole picture.

All colour scopes use a 640 × 360 sample of the picture and respect the regions and the qualifier (except the skin tone view and quad balance, which always look at the whole picture).

### Compare and record

![Wipe between a reference snapshot and the live picture, pink reference traces, the snapshot library and a recording in progress](docs/compare-and-record.png)

*A reference snapshot of the colour bars compared with the live skin tone pattern: wipe on the picture, pink reference traces on the waveform, vectorscope and histogram, the snapshot library, and a recording in progress.*

- **Snapshot** keeps the current frame and uses it as the **reference**. Waveforms, vectorscopes and histograms draw the reference in pink on top of the live signal; picture panels compare with a **wipe** (drag the divider) or a **blend**. The scopes name the reference at the top; **Ref ✕** next to Snapshot (or the C key) stops comparing, and the snapshot stays in the Library.
- **Library:** all snapshots of the session with thumbnails; pick another reference, save a snapshot's picture as **PNG** (to Pictures/Video Analyser) or delete it.
- **3D LUT:** load a `.cube` LUT and apply it to the picture, to the scopes and measurements, or both. The LUT is resampled once into a table over the 10-bit YCbCr codes, so it costs one interpolation per pixel. **Bypass** (next to LUT, or the U key) switches it off and on again without unloading it, to compare with and without. Up to 32 LUTs can be loaded at once: pick the one in use (or **No LUT**, which keeps them loaded), mark one **A** and one **B**, and switch between them with **A/B** in the toolbar or the **A** key.
- **Record** the incoming signal with FFmpeg to an MP4 file:
  - **H.264, 8-bit** (plays everywhere) or **H.265, 10-bit** (keeps every 10-bit level);
  - FFmpeg comes with the installers, so recording works without installing anything; another FFmpeg can be chosen in the recording settings;
  - adjustable quality (CRF) and output folder (default Videos/Video Analyser);
  - every captured frame is recorded, independent of the scopes; if the encoder can't keep up, frames are dropped and counted rather than stalling the capture;
  - super-whites and super-blacks are kept in the file (verified by decoding a test recording);
  - colour tags (Rec. 601 / 709 / 2020) and interlaced field order are written into the file;
  - fragmented MP4, so the file stays playable if the app stops unexpectedly.

### 3D views

![Colour chart analysis, 3D RGB cube and HectorScope, timecode and picture relief](docs/chart-and-3d.png)

*The built-in ColorChecker pattern measured against the published values, the same frame as an RGB cube and as a Y'CbCr HectorScope, a time-of-day timecode and a picture relief.*

- **3D colour space:** every pixel placed in an **RGB cube**, a **Y'CbCr cylinder** (HectorScope), **HSV** or **CIE Lab**. Drag to rotate, scroll to zoom, **Reset** in the quick bar, or let it rotate on its own.
- **3D views:** a **3D waveform** (level against position, line by line), a **picture relief** (luma as height) and the **histogram over time** (the last few seconds as a stack of histograms).

### Skin and colour chart

![Colour chart: camera B compared with a snap of camera A, with colour vectors, levels and instructions](docs/camera-matching.png)

*Camera matching: the chart on camera B, found automatically and compared with a snap of camera A. Arrows show where each colour has to go, the levels plot compares the brightness of every patch, and the instructions start with the biggest differences.*

![Face following with the vectorscope line trace](docs/vectorscope-and-faces.png)

*The followed face, outlined on the picture and in close-up, with the vectorscope in line-trace style with its colour ring.*

![Skin analysis of the largest skin area, 3D waveform, Lab space and histogram over time](docs/faces-and-terrain.png)

- **Faces:** faces are found by a **face detector** ([YuNet](third_party/yunet), built in), several at once, a few times a second. **Click a head** in the Picture panel or in the small picture to follow that face; it stays followed while it moves and when it is missed for a moment. Only the **skin** is measured: skin-coloured pixels inside the face's oval, without the eyes and the mouth. It can also take the largest face, the first region you drew, or (without face detection) a skin-coloured area. Shows a close-up with its levels: median and P10–P90 luma, highlights above 95 %, hue relative to the skin tone line and saturation, next to the same numbers for the whole scene, plus plain-language advice. **Store face** keeps the values and a picture of the face as A, B, ...: click one to see it next to the live face with the difference for every value. Detected faces are outlined on the Picture panel; the followed one is labelled.
- **Faces only** (toolbar, Shift+F): every scope measures only the faces in the picture and ignores the rest. Drawn regions are kept for later; with no face in the picture nothing is measured. The side panel shows how many faces are measured.
- **Colour chart, for matching cameras:** point camera A at any chart with coloured and grey patches. The chart is **found automatically**, whatever its number of patches, and followed when it moves (or drag the four corners yourself). Press **Store chart**, switch to camera B, and every live patch is compared with the same patch in the stored chart:
  - **colour vectors:** per patch an arrow from where camera B puts it to where camera A had it;
  - **levels:** the brightness of every patch on camera B against camera A, with the fitted line;
  - **instructions** in plain words, biggest first: exposure in stops, contrast, black and white level, white balance and tint (from the grey patches, including a different cast in shadows and highlights), saturation, and hue and saturation per colour family. Saturation and hue are judged after taking the white balance difference out, because that is fixed first;
  - Delta E 2000 per patch, average and largest.

  You can also compare with the **published ColorChecker Classic** values instead of a snap.
- **Info and timecode:** a large time-of-day timecode (with frames), clock, date, video format and your own text, for example as a label on a recording of the screen.

### Settings, export and help
- **Settings** (sliders icon): colour-blind-friendly status colours (Okabe–Ito palette), graticule colour and brightness, and larger toolbar buttons. Settings are remembered.
- **Per scope** (⚙ on the panel): **update rate** (every frame down to once a second), **Save as PNG** and **Copy image** to the clipboard.
- **Save the whole layout as PNG**, composited from all panels (in Settings, or with a shortcut). Images go to Pictures/Video Analyser.
- **Keyboard shortcuts** for start/stop, pause (**K**), snapshot, record, edit layout, region tools, qualifier, library, PNG export, LUT bypass, LUT A/B, side panel and help. Recording (**Shift+R**) and clearing the regions (**Shift+X**) need Shift, so a stray key press can't start a recording. Click a key in Settings to change it; **Esc** closes sheets and drawing tools, and leaves full screen.
- **Text in scopes** can be made larger in Settings, for a monitor further away.
- **Hints:** hovering over a scope shows in its title bar what the mouse can do there (markers, dragging, following another face).
- **Help** (? icon) shows the **signal path**: which source, matrix, LUT, regions and qualifier are in use, in order. Every scope has an **i** button with a short explanation of what it shows and how to read it.

### Audio

![Audio meters with loudness bars, loudness timeline, goniometer, 7.1 surround meter and third-octave spectrum](docs/audio.png)

*The test signal's audio: EBU line-up tone on channels 1–2, other tones and noise on 3–6 and an inverted pair on 7–8, which the surround meter flags with a correlation of −1.*

Every audio sample is measured, even when the picture analysis skips frames.

- **Audio meters:** a bar per channel with **true peak** (dBTP, 4× oversampled) or sample peak, two-second peak hold, alignment level (−18 dBFS), permitted maximum level (−9 dBFS) and the true-peak limit, with an over counter. Optional **M / S / I loudness bars** on the EBU +9 scale.
- **Loudness (EBU R128 / ITU-R BS.1770-4):** momentary, short-term, **integrated** (with the −70 LUFS and −10 LU gates), **loudness range (LRA)** and maximum true peak, plus a **loudness timeline** of up to an hour with the target and its ±1 LU tolerance. Reset at any time.
- **Loudness channels:** a stereo pair, **5.1** (L R C LFE Ls Rs, surrounds weighted +1.5 dB, LFE left out) or **7.1**. Target **−23 LUFS** (EBU R128), −24 LKFS (ATSC A/85), −16 or −14 LUFS; true-peak limit −1, −2 or 0 dBTP (all in Settings).
- **Goniometer and phase:** left against right of any pair, with automatic or fixed zoom and afterglow, and a **phase correlation** meter.
- **Surround (room):** every speaker of a 5.1 or 7.1 mix at its position around the listener, the LFE as its own bar, and the phase correlation of the front, surround and rear pairs.
- **Audio spectrum:** third-octave RTA bars, a fine log-frequency line or a **waterfall**, with peak hold and fast/medium/slow response; source is the mono sum of a pair or a single channel.
- **A/V sync:** finds a flash in the picture and a beep in the sound and shows the offset in milliseconds and frames against the **EBU R37** tolerance (sound at most 40 ms early or 60 ms late). Works with the A/V sync test pattern, also after it has gone through your own chain.
- **Side panel:** channels, short-term and integrated loudness, maximum true peak and the A/V offset.

### Measurements (side panel)
- **Measuring:** the whole picture, or the share selected by regions and qualifier.
- **Signal:** source, detected video mode and frame rate, resolution, source bit depth (8/10/12-bit) and YUV/RGB, colour matrix, frames analysed vs. received, and the **analysis time** per frame (average and slowest recently; amber when it comes close to the time between frames).
- **Luma:** minimum and maximum (percent and 10-bit code), share of pixels above 100 % and below 0 %.
- **RGB:** range of R, G and B, and the share of pixels where any component falls outside the **EBU R103** range (−5 % to 105 %).
- **Chroma:** range of Cb and Cr in code values.
- Values outside the legal range are shown in red.
- **Make it your own:** hide a section with the ✕ next to its title, hide the whole panel with the side panel button (or the I key), and choose and order the sections in Settings.

### Colour matrix
- **Auto** (Rec. 601 for SD, Rec. 709 for HD and up), or forced to **Rec. 601, 709 or 2020**. The matrix is used to derive RGB and to place the vectorscope targets.

### Test patterns
All 1920 × 1080 at 25 fps, generated as real 10-bit YCbCr, so you can try every scope without hardware:
- **Ramp + limits:** luma ramp from −6.8 % to 109 %, bars at −4 / 0 / 50 / 100 / 105 / 109 %, and a moving 104 % bar.
- **Colour bars (EBU 100/0/75/0)** with 100 % saturated primaries and a strip of limit levels (−7 % to 109 %).
- **SMPTE colour bars (RP 219):** the HD bars as defined by SMPTE: 75 % bars on 40 % grey, 100 % cyan, blue, yellow and red side panels, 75 % white, a 0–100 % luma ramp, and a bottom row with 100 % white and the −2 %, +2 % and +4 % PLUGE bars. Its line-up tone is 1 kHz at −20 dBFS (SMPTE RP 155) on channels 1–2, without the EBU left ident.
- **Steps** from −7 % to 109 %.
- **PLUGE** (−2 %, +2 % and +4 % on black, plus white).
- **Skin tones:** six skin patches on mid grey.
- **A/V sync flash:** a white flash and a 1 kHz beep once per second, on exactly the same frame.
- **Audio (all other patterns, 8 channels):** EBU line-up tone on 1–2 (1 kHz at −18 dBFS, left interrupted for 250 ms every 3 s, so you can tell left from right), 500 Hz on 3, 60 Hz on 4 (LFE), uncorrelated noise on 5–6, and a 400 Hz tone on 7–8 with 8 inverted, to show what a phase problem looks like.
- **Colour chart:** the 24 ColorChecker patches at their published sRGB values, for trying the colour chart scope.

### Performance
- The analysis is **spread over all CPU cores**, each core taking a band of the picture.
- **Only what's visible is computed.** The UI tells the backend which data the open panels need.
- **The capture thread never blocks.** If the analysis is busy, an incoming frame is skipped rather than queued, so latency stays low.
- Results travel to the UI as raw binary data, not JSON.

### Cross-platform
- One codebase for **Windows, macOS and Linux**, built with [Tauri 2](https://tauri.app): a Rust backend with a web-based UI.
- Native installers: `.exe` / `.msi` on Windows, `.app` / `.dmg` on macOS, `.deb` / AppImage on Linux.

---

## Download

Ready-made installers are on the [Releases](../../releases) page: Windows (`.exe` or `.msi`), macOS (one `.dmg` for Apple Silicon and Intel) and Linux (`.deb`, `.rpm` or `.AppImage`).

- Install **Blackmagic Desktop Video 12.0 or newer**, the driver for the capture card. The app talks to the card through it; you don't need the SDK. With an older version the app doesn't see the card.
- Recording works out of the box: FFmpeg (with H.264 and H.265) comes with the app.
- The builds are not signed. **Windows:** click *More info* → *Run anyway*. **macOS:** right-click the app → *Open*, or run `xattr -cr "/Applications/Video Analyser.app"` once.

To build it yourself, see [Building and running](#building-and-running).

---

## Supported hardware

Video Analyser works with Blackmagic devices that have a capture input and support **automatic input format detection** through the DeckLink SDK. That covers most current DeckLink cards and UltraStudio devices.

The primary target device is the **UltraStudio Recorder 3G** (Thunderbolt, 3G-SDI and HDMI input, up to 1080p60, 10-bit). Devices that show up as a USB webcam (such as the ATEM Mini's USB output) do not go through the DeckLink SDK and are not supported.

---

## Requirements

| | Windows | macOS | Linux |
|---|---|---|---|
| Rust | [rustup](https://rustup.rs) (stable) | [rustup](https://rustup.rs) (stable) | [rustup](https://rustup.rs) (stable) |
| Node.js | 18 or newer | 18 or newer | 18 or newer |
| C++ toolchain | Visual Studio 2022 or Build Tools, workload **"Desktop development with C++"** (includes the Windows SDK and MIDL) | Xcode Command Line Tools (`xcode-select --install`) | `build-essential` |
| WebView | WebView2 (included with Windows 10/11) | built in | `libwebkit2gtk-4.1-dev` and the other [Tauri prerequisites](https://tauri.app/start/prerequisites/) |
| Blackmagic Desktop Video | 12.0 or newer | 12.0 or newer | 12.0 or newer |
| FFmpeg (for recording in a local build only) | `winget install ffmpeg` | `brew install ffmpeg` | `sudo apt install ffmpeg` |

The installers ship their own FFmpeg: the build workflows download a static GPL build with libx264 and libx265 with [`scripts/fetch-ffmpeg.sh`](scripts/fetch-ffmpeg.sh) and bundle it as `video-analyser-ffmpeg`. See [`third_party/ffmpeg`](third_party/ffmpeg) for where it comes from and its license. A local `npm run dev` or `npm run build` uses an installed FFmpeg instead; run the script and build with `--config src-tauri/tauri.ffmpeg.conf.json` to bundle it too.

The DeckLink SDK headers are included in [`third_party/decklink-sdk`](third_party/decklink-sdk) (SDK 12.0, from Blackmagic Design under the Boost Software License, as also used by OBS Studio), so there is nothing to download. The Desktop Video driver is backwards compatible with programs built against older SDKs.

---

## Building and running

```bash
npm ci
npm run dev
```

`npm run dev` starts the app in development mode. To build an installer:

```bash
npm run build
```

The installers end up in `src-tauri/target/release/bundle/`.

**Another SDK version:** point `DECKLINK_SDK_DIR` at an unpacked Desktop Video SDK (the folder with `Win`, `Mac` and `Linux`) to build against it instead. Set it to an empty value to build without DeckLink support (test patterns only).

**Running the tests:**

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

---

## Using the app

1. **Free up the device.** A DeckLink input can only be used by one application at a time. Close OBS, Media Express or DaVinci Resolve, or disable their Blackmagic source.
2. **Choose a source.** Under **Source**, pick your device (real devices are selected by default when found; **↻** rescans). Choose **SDI** or **HDMI** under **Input**. For the built-in test signal, pick a **Pattern** instead.
3. Click **Start.** Click **Stop** to release the device again. **Pause** (the button next to it, or **K**) freezes the picture and every scope to look at one moment; the source keeps running and a recording carries on.
4. **Arrange the scopes.** Pick a layout under **Layouts**, or click **Edit layout**, then drag panels by their title bar, resize them from the bottom-right corner, change their type with the dropdown, add panels with **+ Add scope**, or remove them with **✕**. Click **Done** when finished.
5. **Adjust a scope** with its ⚙ button: channels, arrangement, scale, targets, brightness and so on. On a picture panel this is where zebra, focus peaking, false colour, the gamut warning and the framing guides are: action and title safe (93 and 90 %), an aspect ratio marker (4:3, 14:9, 1.85, 2.39, 1:1, 9:16, 4:5), thirds and a centre cross. **Safe** in the quick bar switches the safe areas.
6. **Measure part of the picture:** click **Rectangle** or **Ellipse** and drag on a picture panel, or click **Polygon** (G) and click the corners of any shape; click the first corner, double-click or press **Enter** to close it (**Backspace** takes a corner back, **Esc** cancels). Draw several to combine them, right-click one to remove it, or click **Clear**. Click **Qualifier** to limit the analysis to a hue, saturation and luma range. **Faces only** (Shift+F) finds the people for you and measures their skin, hair, clothing or the background behind them; choose which in **Settings**.
7. **Hover over a scope** for its quick controls; click **Mark** and then click in a waveform or vectorscope to add a marker. The waveform shows the level under the mouse and the vectorscope the hue and saturation. On a picture panel, click **Pin** and then a point in the picture: its values (Y and R, G, B) stay on screen, update live, and show up as numbered dots in the waveform and vectorscope too (up to nine; Shift-click adds more without leaving Pin, right-click a pin to remove it). Hovering over the picture shows the values under the mouse. **Double-click** a scope to fill the window, or use the arrows in its quick bar for full screen; **Esc** goes back. In **Mark** or **Pin** mode, click an existing marker or pin to give it a name; hovering **Mark** or **Pin** lists them all to rename, move or remove. Pins can show values as %, codes, HEX, HSV, CIE xy or nits (Picture panel ⚙).
8. **Zoom in:** in a picture panel, scroll to zoom up to 16× where the mouse is, drag to move, middle-click for 1×; **Zoom** in the quick bar zooms in steps on the face or the upper third. **Ch** shows one channel in grey. In a waveform, **Zoom** shows the blacks (0–20 or 0–10 %) or the whites in detail.
9. **Second screen:** click the window icon in a scope's quick bar to open that scope in a window of its own, or **Window** next to the view tabs for the whole view. Drag it to another screen and use full screen there. The main window starts and stops the source; pause, pins and regions carry over, and closing the main window closes the others.
10. **Compare:** click **Snapshot**; the frame becomes the pink reference. On a picture panel, set **Compare with the reference snapshot** to **Wipe** or **Blend**. **Library** lists the snapshots. **Ref ✕** removes the pink reference again.
11. **Apply a LUT:** click **LUT**, load a `.cube` file and choose whether it applies to the picture, the scopes, or both.
12. **Record:** set the format, quality and audio tracks under ⚙ next to **Record**, then click **Record**. Click again to stop; the notification shows where the file was saved.
13. **Colour matrix:** leave on **Auto** unless your source uses a different matrix than its resolution suggests.
14. **Audio:** add audio scopes with **+ Add scope**. Choose which channels count for loudness, the target and the true-peak limit in **Settings**.
15. **Back up your settings:** in **Settings**, **Back up to a file** saves settings, views and their scopes, saved layouts, pins and recording options as one JSON file in Downloads; **Restore from a file…** brings them back, for example on another computer.

---

## Reading the scopes

**Waveform**
- **Vertical axis:** level in percent of the legal range (0 % = code 64, 100 % = code 940), or in mV / 8-bit / 10-bit codes.
- **Horizontal axis:** horizontal position in the picture.
- **Orange trace in the tinted zones:** super-white (above 100 %) or super-black (below 0 %).
- **Amber dashed lines:** EBU R103 tolerance (−5 % / 105 %). **Red dashed lines:** the absolute limits of the signal (109 % / −7 %).
- **Chroma (Cb/Cr) channels** are centred on code 512 (about 51 % on the percent scale).
- **HDR scales (PQ, HLG):** the axis in nits (cd/m²) through the BT.2100 curve; HLG assumes a 1000-nit display. Blue dashed lines mark the BT.2408 reference levels: 18 % grey (26 nits, 38 %) and reference white (203 nits, 75 % HLG / 58 % PQ).
- **Colour** (quick bar): the luma trace in the pixels' own colours.
- **Peak hold** (⚙): the highest and lowest level per column, held for 1, 3 or 10 seconds or until switched off.
- **HDR source** (Settings): set it to PQ or HLG for an HDR signal. The picture panel then shows it converted for an ordinary screen (⚙: or the raw signal) and can mark everything brighter than a chosen level in nits; the gamut warning uses the right curve; QC measures MaxCLL (brightest pixel) and MaxFALL (brightest frame average) against limits; false colour has HLG and PQ presets with the BT.2408 levels; the histogram has nit scales.

**Vectorscope**
- Distance from the centre is saturation; angle is hue. Neutral greys sit in the centre.
- **Solid boxes:** 75 % bar targets; **dashed boxes:** 100 % bar targets.
- The **skin tone line** shows where skin tones of all ethnicities should fall.

**QC**
- Runs all the time the source runs, also without the panel: signal, luma range (−1 to 103 %; an error when more than 0.1 % of the picture is outside, a warning above 0.01 %) and RGB gamut (−5 to 105 %, 1 % of the picture allowed; EBU R 103), black picture, black borders (letterbox, pillarbox), a frozen picture (not for the test signal), loudness and true peak (EBU R 128, targets from Settings), and audio silence.
- Keys **1–8** add a camera cut marker to the log and the bar. **Pause** stops logging for a while.
- Green is fine, amber a warning, red an error. Every problem is logged with its start, duration and worst value; the bar shows the session.
- **Report** saves the log as an HTML page, **CSV** as a spreadsheet, **EDL** as markers for DaVinci Resolve (Timeline › Import › Timeline Markers from EDL; time-of-day timecode, so set the timeline's start timecode to match). All go to Downloads. **Clear** starts a new log. The thresholds are in the panel's ⚙.

**Shot evaluator**
- Traffic lights for the current picture: exposure (average level), highlights, shadows, contrast, white balance (the colour of the near-neutral parts), saturation and gamut, and with **Faces only** the skin tone against the skin tone line.
- A guide for a quick check, not a verdict: a night scene may well be dark.

**10-bit reference values**

| Level | 10-bit code | 8-bit code | mV |
|---|---|---|---|
| 109% (maximum) | 1019 | 254 | 763 |
| 105% (R103 upper) | 984 | 246 | 735 |
| 100% (white) | 940 | 235 | 700 |
| 50% | 502 | 126 | 350 |
| 0% (black) | 64 | 16 | 0 |
| −5% (R103 lower) | 20 | 5 | −35 |
| −7% (minimum) | 4 | 1 | −48 |

---

## How it works

```
UltraStudio / DeckLink
        │  v210 (10-bit YCbCr 4:2:2)
        ▼
C++ shim (DeckLink SDK)          format detection, SDI/HDMI, no-signal flag, embedded audio
        │  raw frame + audio pointers (callback)
        ▼
FrameSink ──► audio meter (every sample: peaks, loudness, phase, A/V sync)
          ──► recorder (every frame and all audio, through FFmpeg)
          ──► single-slot handoff ──► analysis (Rust, one band per CPU core)
                                       decode v210 → Y, Cb, Cr, R, G, B per pixel
                                       waveforms · vectorscope · histograms
                                       preview · min/max · out-of-range counts
        │  binary frame, only the parts the UI asked for
        ▼
Web UI (HTML / Canvas)           layout, scope rendering, side panel
```

1. **Capture.** The C++ shim opens the device with `EnableVideoInput(…, bmdFormat10BitYUV, bmdVideoInputEnableFormatDetection)`. When the SDK reports a new format, the shim restarts the stream in that mode, still in v210.
2. **Handoff.** Every frame callback offers the frame to the analyser. It is copied only if the analyser is idle; otherwise it is dropped. The DeckLink thread is never held up.
3. **Analysis.** Each line is decoded once into Y, Cb and Cr; RGB is derived in the 10-bit code domain without clamping, so out-of-gamut values are measured too. Each CPU core handles a band of lines; the results are merged afterwards. Runs of identical values are counted locally first, which keeps flat areas fast.
4. **Selection.** When regions or a qualifier are active, each line is filtered first and only the selected pixels go into the measurements; the qualifier uses a precomputed table over Cb/Cr, so it costs one lookup per pixel.
5. **Transfer.** The UI asks for a frame together with a bit mask of what its panels need (picture, waveform channels, vectorscope, histograms). The backend sends only those parts, as one binary message.
6. **Display.** Each panel draws its own part of the data on a canvas, with its own graticule and settings.
7. **Audio.** Each audio packet goes straight to the audio meter: K-weighting and 100 ms blocks for loudness, a 4× polyphase filter for true peak, and smoothed correlation sums per pair. The UI polls the results about 30 times a second while an audio scope is visible; the spectrum (8192-point FFT, Blackman–Harris window) is computed when asked for. For A/V sync, the mean luma of each frame is checked for a flash just before that frame's audio is processed, so both events share one clock: the audio sample count.

---

## Project structure

```
video-analyser/
├── src/                          Web UI (plain ES modules, no bundler)
│   ├── index.html
│   ├── style.css
│   └── js/
│       ├── app.js                toolbar, frame loop, side panel
│       ├── layout.js             free layout: panels, edit mode, persistence
│       ├── frame.js              binary frame decoding
│       ├── selection.js          regions of interest and qualifier
│       ├── falsecolor.js         false colour bands, .cube export, gamut maths
│       ├── samples.js            per-frame pixel samples and density plots for the colour scopes
│       ├── tools.js              snapshots, reference, library, LUT and recording controls
│       ├── settings.js           settings, keyboard shortcuts and the signal path
│       ├── exporter.js           PNG export and copy of a scope or the whole layout
│       ├── colormath.js          Lab and Delta E 2000
│       ├── audio.js              audio polling, meter ballistics, peak hold, loudness timeline
│       └── scopes/
│           ├── common.js         shared drawing helpers and colour maths
│           ├── preview.js        picture
│           ├── waveform.js       waveform
│           ├── vectorscope.js    vectorscope
│           ├── histogram.js      histogram
│           ├── cie.js, diamond.js, satlum.js, channelplot.js, lineplot.js
│           ├── skintone.js, colorinspector.js, colorbalance.js, quadbalance.js
│           ├── view3d.js, terrain.js   3D colour spaces and 3D waveform / relief / history
│           ├── three.js          small 3D projection helpers (no WebGL)
│           ├── faces.js          skin area analysis
│           ├── colorchart.js     finding a chart and matching cameras with it
│           ├── info.js           timecode, clock and labels
│           ├── audiometer.js, loudness.js, goniometer.js, surround.js, spectrum.js, avsync.js
│           ├── audioplot.js      shared helpers for the audio scopes
│           ├── plot.js           shared helpers for x/y plots
│           └── index.js          scope registry
├── src-tauri/
│   ├── cpp/
│   │   ├── decklink_shim.h       C interface used from Rust
│   │   └── decklink_shim.cpp     DeckLink SDK capture (Windows / macOS / Linux)
│   ├── src/
│   │   ├── main.rs               Tauri commands and app state
│   │   ├── decklink.rs           Rust bindings to the shim
│   │   ├── pipeline.rs           capture → analysis handoff, shared state
│   │   ├── analysis.rs           v210 decoding, all measurements, binary encoding (+ tests)
│   │   ├── selection.rs          regions and qualifier applied per pixel (+ tests)
│   │   ├── lut.rs                .cube parsing and the YCbCr LUT table (+ tests)
│   │   ├── audio.rs              peaks, true peak, EBU R128 loudness, correlation, spectrum, A/V sync (+ tests)
│   │   ├── recorder.rs           recording through FFmpeg (+ tests with a real FFmpeg)
│   │   ├── files.rs              saving files from the UI (+ tests)
│   │   └── testsignal.rs         test pattern generator (+ tests)
│   ├── build.rs                  compiles the shim against third_party/decklink-sdk (runs MIDL on Windows)
│   ├── Cargo.toml
│   └── tauri.conf.json
├── third_party/decklink-sdk/ DeckLink SDK 12.0 headers (Boost Software License)
├── docs/                     screenshots used in this README
├── ROADMAP.md
└── .github/workflows/build.yml
```

---

## Troubleshooting

| Problem | Solution |
|---|---|
| **`midl.exe not found` / `midl.exe failed`** (Windows) | On Windows the SDK ships an `.idl` file that has to be compiled with MIDL from the Windows SDK. Install the "Desktop development with C++" workload, or build from the **x64 Native Tools Command Prompt for VS 2022**. You can also set `MIDL` to the full path of `midl.exe`. |
| **"Could not enable video input"** | Another application is using the device. Close OBS, Media Express or DaVinci Resolve. |
| **The device doesn't appear under Source** | The app then says why at the top and in Settings (under the version): Desktop Video not installed or older than 12.0, no device found, or no device with a capture input. Update Desktop Video and restart the computer, and check that Desktop Video Setup sees the device. |
| **"This device does not support automatic input format detection"** | The device can't report its input format. Fixed-mode capture is not implemented yet. |
| **Status shows "no signal"** | Check the cable and the **Input** selection (SDI vs. HDMI). |
| **"Frames analysed" is far below "frames received"** | The analysis can't keep up; **Analysis time** in the side panel shows how close it is to the time between frames. Use an optimised build (`npm run build`, or `npm run dev -- --release`), or close panels you don't need. |
| **The layout looks wrong** | Click **Edit layout** → **Reset layout**. |
| **"FFmpeg was not found"** | Only in a build without the bundled FFmpeg (a local build). Install FFmpeg (see Requirements) or enter its full path in the recording settings (⚙ next to **Record**). **Check FFmpeg** shows which one is used ("Built in" for the bundled one). On macOS, apps started from the Finder don't see your shell's PATH; the usual Homebrew locations are checked automatically. |
| **"Frames dropped" while recording** | The encoder can't keep up. Use H.264, a higher quality number, or close other heavy apps. A dropped frame is replaced by a repeat of the next one, so the sound stays in sync. |
| **The audio meters stay empty** | Check that the source carries embedded audio and that the side panel shows an **Audio** section. HDMI sources only offer 8 channels. |
| **Loudness reads about 3 dB too high or low** | Check **Loudness of** in Settings: a mono signal on one channel of a pair reads 3 dB lower than the same signal on both channels, as BS.1770 prescribes. |
| **A/V sync shows nothing** | The measurement needs a white flash and a beep at the same moment, at least 200 ms of silence before the beep, and the beep on the loudness channels. |
| **The LUT makes super-whites disappear** | Expected: a `.cube` LUT only covers 0–100 %. Apply the LUT to the picture only if you want to keep measuring the original signal. |
| **Where did the `.cube` file go?** | Into your Downloads folder; the notification at the bottom left shows the full path. |
| **The scopes look empty after drawing a region** | The region or qualifier may exclude everything. Check "Measuring" in the side panel, click **Clear**, or switch the qualifier off. |
| **Compile errors about `GetBytes` or `IDeckLinkVideoBuffer`** | The build script couldn't detect the SDK version. Report the SDK version in an issue. |

---

## Known limitations

- **Recording not yet verified on real hardware.** Capture and the scopes have been checked with an UltraStudio Recorder 3G; recording with the bundled FFmpeg still has to be tried on it.
- **Exclusive device access.** The app cannot share an input with OBS at the same time; this is a DeckLink limitation.
- **Requires format detection.** Devices without automatic input format detection (such as the older Intensity Shuttle) are refused; choosing the format by hand is not possible yet.
- **8-bit sources** are captured as v210 too. The values are correct; the extra precision is just zero bits.
- **The picture preview is downscaled** to 640 pixels wide and uses point sampling; the measurements always use every pixel. Zebra, false colour and the gamut warning are drawn on the preview's samples; focus peaking is measured at full resolution.
- **The `.cube` export covers 0–100 % only**, because a normalised LUT cannot hold super-blacks and super-whites.
- **Audio is 48 kHz PCM only.** Dolby E or other data in the audio channels is measured as if it were sound.
- **The A/V sync measurement needs a flash and a beep;** it doesn't estimate the offset of ordinary programme material.
- **Recorded audio is AAC** (256 kbit/s per stereo pair), not PCM.
- **Snapshots are kept in memory** until the app closes; a snapshot's PNG is the 640-pixel-wide preview.
- **Recording uses software encoders** (x264, x265); hardware encoders are not used yet. The bundled FFmpeg makes the installers about 80 MB bigger (macOS: about 160 MB, one copy per processor type).
- **Face detection** finds faces from about 60 pixels tall in an HD picture; set **Face detection: Also small faces** in Settings for wide shots (about four times slower). Side-on faces can be missed. It runs a few times a second, so a fast-moving face is outlined slightly behind.
- **Snaps live in the scope:** they are kept while the app is open, not saved to disk.
- **The timecode is the time of day,** not timecode embedded in the SDI signal (RP 188 / VITC).
- **Copy image** depends on clipboard support in the system web view; if it isn't available, use Save as PNG.
- **The colour chart is found when it faces the camera.** Strongly rotated or tilted charts are not recognised; drag the corners by hand in that case. Published reference values are built in for the ColorChecker Classic 24 only; any other chart is compared with a snap.
- **Matching instructions are advice,** computed from the chart in the picture; camera menus name and scale these settings differently.
- **Unsigned builds.** macOS Gatekeeper and Windows SmartScreen will warn about them.

---

## Continuous integration and releases

GitHub Actions ([`.github/workflows/build.yml`](.github/workflows/build.yml)) runs on every push to `main` and on every pull request:

- Unit tests on Windows, macOS and Linux
- Full app build: NSIS installer (Windows), universal `.app` (macOS), `.deb` (Linux), uploaded as workflow artifacts
- With DeckLink support, so every build can be downloaded and used as a test version (open the run under **Actions**, then **Artifacts** at the bottom)

GitHub's Mac runners are sometimes all busy; a job that gets no runner is re-run automatically ([`retry-macos.yml`](.github/workflows/retry-macos.yml)).

### Making a release

1. Raise the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` (all three the same), add a section for it to [CHANGELOG.md](CHANGELOG.md) (it becomes the release notes), and merge that to `main`.
2. On GitHub, open **Actions → release → Run workflow** and run it on `main`. It tags `main` with the version (for example `v0.8.0`). Pushing that tag yourself works too.
3. [`release.yml`](.github/workflows/release.yml) checks the version numbers, creates a **draft release** and builds the installers for all three platforms into it.
4. Check the draft on the Releases page and click **Publish release**.

---

## Roadmap

The full plan is in [ROADMAP.md](ROADMAP.md). In short:

1. ✅ **Foundation:** picture, free layout, waveform, vectorscope, histogram, test patterns
2. ✅ **Picture overlays and selection:** zebra, focus peaking, false colour, regions of interest, qualifier, markers
3. ✅ **Colour scopes:** CIE diagram, diamond, sat/lum, line and channel plots, skin tone, colour balance, quad balance, colour inspector
4. ✅ **Audio:** meters with EBU R128 loudness, goniometer, surround meter, spectrum, A/V sync, audio in recordings
5. ✅ **Compare and record:** snapshots, reference compare, 3D LUTs, recording to H.264 / H.265
6. ✅ **Advanced analysis:** 3D views, skin area analysis, colour chart analysis, timecode
7. ✅ **Finishing:** settings, PNG export, keyboard shortcuts, built-in help
