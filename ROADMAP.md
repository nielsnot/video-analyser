# Roadmap

Video Analyser is rebuilt step by step from the feature set of [obs-video-analyser](https://github.com/nielsnot/obs-video-analyser). Features are written from scratch, not ported, so this project is free to choose its own licence.

Each phase is released and tested before the next one starts.

## Phase 1: Foundation (v0.2.0) ✅

- [x] Picture preview of the incoming signal
- [x] Free layout: add, remove, move and resize scope panels; edit and live mode; layout is remembered
- [x] Waveform: luma, RGB, chroma (Cb/Cr), YCbCr and YRGB; parade, overlay or stack; % / mV / 8-bit / 10-bit scales; EBU R103 lines; min/max lines per channel; histogram along the edge; persistence; out-of-range highlighting
- [x] Vectorscope: Rec. 601/709/2020 targets at 75 % and 100 %; skin tone line; degree ring; saturation alert ring with share beyond it; colourised trace; zoom
- [x] Histogram: RGB, luma, YCbCr, hue and saturation; horizontal or vertical; logarithmic counts
- [x] Test patterns: ramp, EBU colour bars, steps, PLUGE, skin tones, A/V sync flash (audio follows in phase 4)
- [x] Colour matrix selection (auto / Rec. 601 / 709 / 2020) and RGB measurements with EBU R103 check
- [x] Analysis spread over all CPU cores

## Phase 2: Picture overlays and selection (v0.3.0) ✅

- [x] Zebra (adjustable over- and underexposure thresholds)
- [x] Focus peaking (adjustable colour and threshold, detected at full resolution)
- [x] False colour: presets (exposure, clipping only, skin and mid grey, spectrum) and custom bands; sub-black and super-white; opacity; band-share table; `.cube` export
- [x] Gamut warning against Rec. 709 / DCI-P3
- [x] Regions of interest: rectangles and ellipses that limit all scopes to that area
- [x] Qualifier: limit analysis to a hue, saturation and luma range (including drag-to-select on the histogram)
- [x] Markers on waveforms and vectorscopes

## Phase 3: Colour scopes (v0.4.0) ✅

- [x] CIE 1931 xy / 1976 u'v' diagram with gamut triangles, D65 and Planckian locus
- [x] Diamond (RGB gamut view)
- [x] Sat/Lum plot
- [x] Line plot (R, G, B and luma along a chosen line)
- [x] Channel plot (R/G, R/B, G/B, Y/Cb, Y/Cr, Cb/Cr with legal and R103 boxes)
- [x] Skin tone view with statistics (and "measure only skin")
- [x] Colour balance (shadows, mids and highlights)
- [x] Quad balance (grid comparison)
- [x] Colour inspector (magnified vectorscope on skin and six colours)
- [x] Vectorscope extras: HSV and opponent projections; semicircle, skin quadrant and rectangle layouts

## Phase 4: Audio (v0.7.0) ✅

- [x] Embedded audio capture from the DeckLink input (up to 16 channels, 48 kHz, 32-bit)
- [x] Audio meter with true peak, peak hold and over counter; EBU R128 loudness (momentary, short-term, integrated, LRA) and loudness timeline
- [x] Phase correlation, goniometer and room meter for 5.1 / 7.1
- [x] Audio spectrum (third-octave RTA, line, peak hold, waterfall)
- [x] A/V sync measurement (with a beep in the A/V sync test pattern), judged against EBU R37
- [x] Audio in recordings (AAC, one stereo track per pair)

## Phase 5: Compare and record (v0.5.0) ✅

- [x] Snapshot and compare (pink reference traces; wipe or blend on the picture)
- [x] Snapshot library with thumbnails and PNG export
- [x] Apply a 3D LUT (`.cube`) to the picture and/or the measured data
- [x] Recording of the input to H.264 (8-bit) / H.265 (10-bit) with FFmpeg (video only until phase 4)

## Phase 6: Advanced analysis (v0.6.0) ✅

- [x] 3D views: RGB cube, HectorScope (Y'CbCr), HSV and Lab; 3D waveform, picture relief, histogram over time
- [x] Face levels and skin analysis, based on the largest skin-coloured area or a drawn region (no face recognition model)
- [x] Colour chart analysis (ColorChecker 24, or a custom grid against the reference snapshot) with Delta E 2000, exposure and white balance
- [x] Info and timecode display (time of day; embedded SDI timecode is not read yet)

## Phase 7: Finishing (v0.6.0) ✅

- [x] Settings screen (colour-blind-friendly status colours, graticule colour and brightness, larger buttons; update rate per scope)
- [x] PNG export of a scope or the whole layout, copy to clipboard
- [x] Configurable keyboard shortcuts
- [x] Help button per scope and a signal-path panel

## After the first test (v0.8.0) ✅

- [x] Ready-made installers on the Releases page, with DeckLink support included (SDK headers shipped with the source)
- [x] Camera matching with the colour chart: automatic chart finding (any grid), snaps, colour vectors, levels and written instructions
- [x] Faces follows the face and outlines it on the picture; snaps to compare
- [x] Vectorscope line trace and colour ring
- [x] LUT bypass, customisable side panel, a visible way to remove the reference snapshot

## Recording out of the box, quick controls, full screen

- [x] Capture and scopes verified on real hardware (UltraStudio Recorder 3G)
- [x] FFmpeg shipped with the installers, so recording needs nothing extra
- [x] Quick controls while hovering over a scope (Mark, Intensity, Grat, Colors, Zoom and more)
- [x] Full screen for a single scope (double-click, Esc to go back)

## Back from the OBS version

- [x] Views (tabs), a layouts library and live mode
- [ ] Separate window on another screen
- [ ] Pause
- [ ] Readout under the cursor and colour pins
- [ ] Polygon regions and guides (safe areas, thirds, centre cross)
- [ ] QC and shot evaluator
- [ ] HDR (HLG/PQ)
- [ ] IRE scale and peak hold on the waveform
- [ ] Automatic selection (skin, hair, clothing, background)
- [ ] Backup and restore of settings

## Next

- [ ] Verify recording on real hardware with the bundled FFmpeg
- [ ] Choose the input format by hand, for devices without automatic format detection
- [ ] Read embedded SDI timecode (RP 188) for the timecode display
- [ ] Recognise rotated or tilted charts
- [ ] Signed installers for macOS and Windows

## Not planned for now

Data analyser, and sources other than DeckLink.
