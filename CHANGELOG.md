# Changelog

All notable changes to Video Analyser. The release workflow takes the notes
for a release from the section with its version number.

## [Unreleased]

### Added
- **Why no Blackmagic device is listed:** when no capture device shows up, the app now says why, from the driver's own answer. It reports that Desktop Video is not installed or older than 12.0, that it sees no device, or that no device has a capture input. Settings also shows the installed Desktop Video version. The README now states that Desktop Video 12.0 or newer is needed.

### Changed
- **HDR light levels cost less:** MaxCLL and MaxFALL are now measured in the same pass as the scopes instead of a second pass over the frame. With a PQ source and the RGB parade open, one 1080p frame takes about 4 ms less (29 → 25 ms on one core); with only the picture open, about 1–2 ms less. They are still measured on every untouched pixel, whatever the regions, LUT or R 103 filter.
- **Less memory:** the analyser allocates its waveform and vectorscope buffers when a scope first needs them, instead of all of them at start. With 8 analysis threads that is 0.2 MB instead of 50 MB at start, and 8 MB with the picture and the luma waveform.
- **The Windows installer works without internet:** it now carries the WebView2 runtime (the part of Windows that draws the interface) instead of downloading it when a PC doesn't have it yet, for example a PC that is never connected to the internet. The installer is about 130 MB bigger because of this.

## [0.12.0] - 2026-12-24

### Added
- **Several LUTs and A/B comparison:** load up to 32 `.cube` LUTs at once (several files in one go too). In the LUT sheet you pick the one in use, or **No LUT** to switch them all off without unloading them. Mark one LUT **A** and another **B**, then switch between them with **A/B** in the toolbar or the **A** key. The analyser keeps the tables of the 8 most recently used LUTs, so switching back and forth is instant.
- **Edit markers without removing them:** hover **Mark** (or **Pin** on the picture) for a list of the markers. Each has its name and its values (waveform level in %, vectorscope hue and saturation, pin position) to change in place, and a remove button.

### Fixed
- The quick bar could be wider than a mid-sized panel (for example the waveform with Show and Scale as segments), which put Mark and the window buttons out of reach. The bar now measures itself and folds the segments into single buttons, and drops the labels if that is still too wide.

## [0.11.0] - 2026-12-23

### Added
- **Colour waveform:** the luma trace can show the pixels' own colours (quick bar **Colour**, or ⚙ Luma trace colour), like a colourised vectorscope, so you see which part of the picture sits at which level.
- **Your own false colour legends:** **Legend** in the picture panel's quick bar opens an editor: bands with a range, a colour and a name, saved under a name and chosen like any preset. A built-in **Football** preset marks the pitch around 50 %. A colour bar along the bottom of the picture shows the whole legend as a gradient (band colours, grey between). Legends are part of the settings backup.
- **Names for markers and pins:** in Mark or Pin mode, click an existing marker or pin to name it (e.g. "Cam 1 face"); the name shows next to it.
- **Pins:** up to 30, averaged over 1×1 to 9×9 pixels, and shown as %, 10-bit or 8-bit codes, HEX, HSV, CIE xy or nits (Picture panel settings).
- **Vectorscope:** a skin tone tolerance band (±5° to ±20°), I and Q lines, and a max ring that follows the farthest saturation of the last seconds. New vectorscopes have a soft colour backdrop and colour ring by default; existing ones get it once.
- **Skin tone:** **From face** fits the skin range to the detected face; a saturation alarm hatches skin that is too saturated.
- **Separate windows** come back where they were when the app starts again.
- **HDR source** (Settings: SDR, PQ or HLG). With HDR, the picture panel shows the signal converted for an ordinary screen (or the raw signal), can mark everything brighter than 203, 400, 600 or 1000 nits, and checks the gamut through the right curve (for example P3 inside Rec. 2020). QC measures MaxCLL and MaxFALL (CTA-861.3) with limits; the report gives the highest values. New HDR false colour presets for HLG and PQ (BT.2408 levels), and HDR nit scales in the histogram. Choosing the HDR bars sets the HDR source.
- **QC:** luma limits are judged by the share of the picture outside them (error above 0.1 %, warning above 0.01 %), not by a single pixel. New checks for black borders (letterbox, pillarbox) and a frozen picture. Keys 1–8 add a camera cut marker. Logging can be paused, and the log can be saved as CSV, or as EDL markers for DaVinci Resolve.
- **Zoom in the picture panel** up to 16×: the mouse wheel zooms where the mouse is, dragging moves around, the middle button goes back to 1×. **Zoom** in the quick bar steps 2×, 4×, 8× on the followed face, or the upper third of the picture. While zoomed in, the backend sends the visible part at full resolution, so single pixels stay sharp; a small overview shows where you are.
- **One channel in grey** in the picture panel (R, G, B or luma), also in the quick bar (**Ch**).
- **Waveform zoom** on the blacks (0–20 % or 0–10 %) or the whites (80–109 %), with a line every percent.
- **EBU R 103 filter** (Settings): measure through a horizontal low-pass filter, so one-pixel overshoots on sharp edges don't count as errors in the scopes, the statistics and QC.

### Changed
- The HDR light levels (MaxCLL, MaxFALL) are measured on all CPU cores instead of one, together with the other frame measurements, so turning on an HDR source costs less analysis time.
- The bar that appears when you hover over a scope no longer changes size or jumps: controls that don't apply right now are greyed out instead of hidden, and buttons that step through choices keep one width.

### Fixed
- With an HDR source (PQ or HLG) and the matrix on Auto, HD pictures were read with the Rec. 709 matrix; BT.2100 signals now always use BT.2020. This affected MaxCLL/MaxFALL, the RGB waveforms, the gamut check and the vectorscope targets.
- Two zoomed picture panels in different windows no longer take each other's sharp cut-out: each window gets its own.
- A frozen picture is now timed in seconds, so it is reported correctly when the analysis drops frames.
- The app didn't build after the QC changes: black borders and the frame fingerprint were measured after the frame buffer had been handed back.
- A small vertical scrollbar next to the view tabs (the active tab overlapped the bottom line by one pixel).

## [0.10.0] - 2026-12-22

### Added
- **Automatic selection:** Faces only can measure the skin, the hair (above each face), the clothing (below each chin) or the background (everything but the people), set in Settings. The Picture panel outlines what is measured.
- **Backup and restore** of settings, views, saved layouts, pins and recording options as a JSON file (Settings).
- **HDR:** waveform scales in nits for PQ and HLG (BT.2100), with the BT.2408 reference levels (18 % grey, reference white) as targets, and two HDR test patterns (HLG and PQ bars in BT.2020; choosing one sets the matrix to Rec. 2020).
- **Peak hold** in the waveform: the highest and lowest level per column, held for 1, 3 or 10 seconds or until switched off.
- **QC** scope: continuous checks of signal, luma range and RGB gamut (EBU R 103), black picture, loudness and true peak (EBU R 128) and audio silence, with a log, a session timeline and an HTML report. QC runs whether or not the panel is shown.
- **Shot evaluator** scope: traffic lights for exposure, highlights, shadows, contrast, white balance, saturation and (with Faces only) skin tone.
- **Polygon regions** (toolbar, G): measure any shape, not only rectangles and ellipses. Combines with the other regions; right-click removes it.
- **Framing guides** on the picture: action and title safe (SMPTE ST 2046-1 / EBU R 95), aspect ratio markers with the outside shaded, rule of thirds and a centre cross.
- **Separate windows:** open a scope (window icon in its quick bar) or a whole view (Window, next to the view tabs) in a window of its own, for a second screen. Each window asks the analysis only for what its panels need; the main window controls the source, and pause, pins and regions carry over.
- **Readout under the mouse:** the picture shows position and Y/R/G/B values, the waveform the level in the chosen scale and the picture column, the vectorscope the hue and saturation. Each scope can turn it off in its settings.
- **Colour pins** (Pin in the Picture panel's quick bar): numbered points whose values stay on screen and update live, also as dots in the waveform and vectorscope. Up to nine, kept between sessions; right-click removes one.
- **Pause** (toolbar, K): freezes the picture and every scope, audio meters included, while the source keeps running and a recording carries on. The Picture panel says "Paused".
- **Face detection** with YuNet (built in, BSD-licensed): real faces instead of skin-coloured areas, several at once, with eyes, nose and mouth. Faces measures only the skin: inside the face's oval, without the eyes and the mouth.
- **Face detection setting** (Settings): fast (faces from about 60 pixels tall in HD, about 30 ms) or also small faces for wide shots (about 140 ms).
- **Click a head** in the Picture panel (or in the Faces scope) to follow that face.
- **Faces only** (toolbar, Shift+F): every scope measures only the faces and ignores the rest of the picture.
- **Diamond:** outline of everything legal YCbCr can reach, next to the legal RGB outline.

### Changed
- Toolbar breakpoints adjusted for the new buttons: one row from 1200 px wide, labels from 2460 px.
- **Locked dependencies:** `Cargo.lock` and `package-lock.json` are in the repository; CI and the release build use exactly those versions (`--locked`, `npm ci`), so a release can be rebuilt as it was.
- If face detection fails, Faces and Faces only say so (with the reason) instead of reporting no face.
- *Twin Peaks* is renamed *Split compare*: OmniScope's Twin Peaks is a diamond-style gamut scope, which our Diamond now covers.

## [0.9.0] - 2026-12-21

### Added
- **Views:** tabs with a layout each (+ to add, double-click to rename, Ctrl/⌘+1–9 to switch). Hidden views keep their panels, markers and snaps.
- **Layouts library:** built-in layouts (Picture and scopes, Exposure, Colour, Camera matching, Faces and skin, Audio) and your own saved ones, to use in the current view or open in a new view.
- **Live mode** (Live or Shift+V): only the scopes, without controls; Esc or the button in the top right corner brings them back.
- **New scopes:** *Vectorscope by tone* (Lows / Mids / Highs side by side), *Neutral* (how far the greys are from neutral, per luma level) and *Twin Peaks* (histograms of two halves of the picture, up and down).
- **Vectorscope:** a coloured background (soft tint or colour wheel, adjustable brightness) and rings at 25/50/75/100 % with labels.
- **Waveform:** a pixel ruler along the top and an IRE scale (also on the histogram).
- **Quick bar:** choices side by side on wide panels (e.g. Y | RGB | CbCr, % | IRE | mV).
- **Panel settings** in tabs (Display, Look, Panel), with your own title per panel.
- **Large in the window:** double-click a scope (or its window button in the quick bar) to let it fill the scope area while the toolbar, tabs and side panel stay. The arrows in the quick bar still give full screen.
- **Analysis time** per frame in the side panel (average and slowest recently), amber when it comes close to the time between frames.
- **Recording works out of the box:** the installers ship FFmpeg with H.264 and H.265 (a static GPL build, run as a separate program; license and source notes are included). Check FFmpeg shows "Built in". Another FFmpeg can still be chosen in the recording settings.
- **Quick controls:** hovering over a scope shows a bar with its most-used settings, such as Mark, Intensity, Grat (graticule brightness of that scope), Colors and Zoom. Sliders work by dragging up or down, scrolling, or double-clicking to reset.
- **Full screen:** double-click a scope, or use the button in its quick bar. Double-click again or press Esc to go back.

### Fixed
- Settings, Library and the other sheets now open below the view tabs and scroll when they are taller than the window (the bottom of Settings was out of reach on smaller screens).
- Vectorscope at 2× and 4× zoom: the line trace and the HSV projection were drawn twice or four times too far from the centre compared with the targets.

### Changed
- **Faster:** Colour inspector about 6× faster (hue histogram instead of comparing every pixel with every target), CIE diagram about 40 % faster (gamma lookup table), less garbage collection (sample arrays are reused between frames), and the frame data is sent to the interface without temporary copies (about half the time).
- **Edit layout**, **Add scope** and **Reset layout** moved next to the view tabs, with **Layouts** and **Live**: everything that acts on the current view in one place.
- The active view tab stands out more; Twin Peaks draws its halves in light and mid grey (orange means out of range in this app).
- **Markers** are placed with **Mark** in the quick bar followed by a click (Shift keeps placing), because double-click now means full screen.
- The 3D scopes reset their view with **Reset** in the quick bar instead of a double-click.

## [0.8.0] - 2026-12-20

The first release with ready-made installers for Windows, macOS (Apple Silicon and Intel) and Linux, with DeckLink capture support included.

### Added
- **Camera matching with the colour chart.** The chart is found automatically, with any number of patches, and followed while it moves. Snap camera A, switch to camera B, and every patch is compared with the snap:
  - colour vectors showing where each patch has to go;
  - a levels plot;
  - written instructions for exposure, contrast, black and white level, white balance, tint, saturation and hue per colour family.
- **Faces follows the face** from frame to frame and outlines it on the Picture panel. Click another skin area to follow that one.
- **Store face / Store chart** in Faces and Colour chart, to compare the live picture with an earlier state side by side. (Named differently from the toolbar's Snapshot, which keeps a whole frame as the pink reference.)
- **Vectorscope line trace** in the colours of the picture, and a colour ring around the scale.
- **LUT bypass:** switch a loaded LUT off and on without unloading it (U).
- **Customisable side panel:** hide sections, change their order, or hide the whole panel (I).
- **Ref ✕** next to Snapshot removes the pink reference trace (C). The scopes name the reference they show.
- **Releases:** pushing a version tag builds the installers into a draft release.
- **Text size in scopes** (Settings), and **hints** in each scope's title bar about what the mouse can do there.

### Changed
- The DeckLink SDK headers (SDK 12.0, Boost Software License) now ship with the source. Every build has capture support, and no SDK download is needed. Users only need the Blackmagic Desktop Video driver.
- The region tools are greyed out while the layout is being edited.
- The toolbar stays on one row from 1240 to 2660 pixels wide, and no longer shifts when a LUT or reference is loaded: Bypass and Ref ✕ are always in place and greyed out when they don't apply.
- Recording and clearing the regions need **Shift** (Shift+R, Shift+X), so a stray key press can't start a recording.
- Faces follows the face, and the colour chart follows the chart, at the full frame rate, also when the scope itself updates less often. The followed chart position is no longer written into the saved layout.
- Faces keeps its text inside the panel; when the column is full, the advice is shown over the close-up.
- Audio meters can be read by more than one reader (peaks cover a time window instead of being reset on each reading), the spectrum is computed without holding up the capture thread, and the audio data format is checked.
- Captured frames reuse their buffers, and the recorder only copies a frame when its queue has room, which saves hundreds of megabytes of allocations per second at 1080p50.
- Audio commands reject invalid input with an error instead of silently using a default.

## [0.7.1] - 2026-12-01

### Added
- SMPTE RP 219 colour bars test pattern, with a −20 dBFS line-up tone.

### Fixed
- The macOS build no longer fails when GitHub has no Mac runner free: such jobs are retried, and the Mac app is now universal (Apple Silicon and Intel).

## [0.7.0] - 2026-12-01

### Added
- Embedded audio: up to 16 channels from the DeckLink input.
- Audio meters with true peak, and EBU R128 loudness with a timeline.
- Goniometer and phase correlation, surround meter for 5.1 and 7.1, and an audio spectrum with a waterfall.
- A/V sync measurement.
- Audio tracks in recordings.

## [0.6.0] - 2026-11-30

### Added
- 3D colour spaces (RGB, HectorScope, HSV, Lab), 3D waveform, picture relief and histogram over time.
- Skin analysis, colour chart analysis, and timecode / info display.
- Settings with colour-blind-friendly status colours, and PNG export of a scope or the whole layout.
- Configurable keyboard shortcuts, help per scope, and the signal path.

## [0.5.0] - 2026-11-30

### Added
- Snapshots with a library, and the reference drawn in pink with wipe and blend.
- 3D LUTs (`.cube`).
- Recording to H.264 / H.265 with FFmpeg, keeping super-whites.

## [0.4.0] - 2026-11-30

### Added
- Colour scopes: CIE diagram, diamond, saturation against luma, channel and line plots, skin tone, colour balance and colour inspector.

## [0.3.0] - 2026-11-30

### Added
- Zebra, focus peaking, false colour and gamut warning.
- Rectangle and ellipse regions, the qualifier, and markers.

## [0.2.0] - 2026-11-30

### Added
- Picture, free layout, waveform, vectorscope and histogram.
- Test patterns.
- Neutral, colour-critical interface.

## [0.1.0] - 2026-11-30

### Added
- Proof of concept: a standalone DeckLink waveform app in Tauri, reading raw v210 so values above 100 % and below 0 % are kept.
