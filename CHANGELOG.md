# Changelog

All notable changes to Video Analyser. The release workflow takes the notes
for a release from the section with its version number.

## [0.8.0] - 2026-12-20

The first release with ready-made installers for Windows, macOS (Apple Silicon and Intel) and Linux, with DeckLink capture support included.

### Added
- **Camera matching with the colour chart.** The chart is found automatically, with any number of patches, and followed while it moves. Snap camera A, switch to camera B, and every patch is compared with the snap:
  - colour vectors showing where each patch has to go;
  - a levels plot;
  - written instructions for exposure, contrast, black and white level, white balance, tint, saturation and hue per colour family.
- **Faces follows the face** from frame to frame and outlines it on the Picture panel. Click another skin area to follow that one.
- **Snaps** in Faces and Colour chart, to compare the live picture with an earlier state side by side.
- **Vectorscope line trace** in the colours of the picture, and a colour ring around the scale.
- **LUT bypass:** switch a loaded LUT off and on without unloading it (U).
- **Customisable side panel:** hide sections, change their order, or hide the whole panel (I).
- **Ref ✕** next to Snapshot removes the pink reference trace (C). The scopes name the reference they show.
- **Releases:** pushing a version tag builds the installers into a draft release.

### Changed
- The DeckLink SDK headers (SDK 12.0, Boost Software License) now ship with the source. Every build has capture support, and no SDK download is needed. Users only need the Blackmagic Desktop Video driver.
- The region tools are greyed out while the layout is being edited.
- The toolbar stays on one row from 1280 to 1920 pixels wide.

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
