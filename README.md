# video-analyser

Losstaande videoscopes voor Blackmagic-capture (DeckLink / UltraStudio) op **Windows, macOS en Linux**.

De opvolger van [obs-video-analyser](https://github.com/nielsnot/obs-video-analyser). Het belangrijkste verschil: de app leest de **ruwe 10-bit YUV-frames (v210)** rechtstreeks van de kaart, nog vóórdat ze naar RGB worden omgezet. Daardoor zijn waarden **boven 100% (super-whites) en onder 0% (super-blacks)** gewoon zichtbaar en meetbaar, van −7% (code 4) tot 109% (code 1019).

> Status: proof-of-concept. Op dit moment is er een luma-waveform plus statistieken (min/max en het aandeel pixels boven 100% en onder 0%).

## Hoe het werkt

```
UltraStudio / DeckLink ──v210──▶ C++ shim (DeckLink SDK) ──▶ Rust: analyse-thread ──▶ Web-UI (Tauri)
                                 formaatdetectie, SDI/HDMI     waveform + statistiek      canvas-weergave
```

- `src-tauri/cpp/decklink_shim.cpp` opent de kaart in **v210** met automatische formaatdetectie. Wisselt de bron van resolutie of framerate, dan schakelt de app vanzelf mee. Er wordt bewust nooit RGB opgevraagd, omdat de hardwareconversie naar RGB waarden kan afkappen.
- `src-tauri/src/analysis.rs` decodeert v210 en bouwt de waveform op en de statistieken (ongeveer 3 ms per 1080p-frame).
- `src-tauri/src/pipeline.rs` geeft de frames door aan de analyse-thread zonder de capture-callback te blokkeren.
- `src-tauri/src/testsignal.rs` is een ingebouwd testsignaal (ramp en balken van −4% tot 109%), zodat je de app ook zonder kaart kunt proberen.
- `src/` is de interface: gewone HTML, CSS en JS, zonder bundler.

## Wat je nodig hebt

| | Windows | macOS |
|---|---|---|
| Rust | [rustup](https://rustup.rs) | [rustup](https://rustup.rs) |
| Node.js | 18 of nieuwer | 18 of nieuwer |
| C++-compiler | Visual Studio 2022 (of Build Tools) met **"Desktop development with C++"**, inclusief de Windows SDK | Xcode Command Line Tools (`xcode-select --install`) |
| Blackmagic Desktop Video | driver geïnstalleerd | driver geïnstalleerd |
| **DeckLink SDK** | Desktop Video SDK 14.3 of nieuwer | Desktop Video SDK 14.3 of nieuwer |

Download de SDK via [blackmagicdesign.com/developer](https://www.blackmagicdesign.com/developer/products/capture-and-playback/sdk-and-software) ("Desktop Video SDK") en pak hem uit. Zet de SDK **niet** in deze repo.

## Bouwen en starten

Wijs `DECKLINK_SDK_DIR` naar de uitgepakte SDK-map (de map met `Win`, `Mac` en `Linux` erin).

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

Voor een installeerbare versie (.msi/.exe op Windows, .app/.dmg op macOS) gebruik je `npm run build`. Het resultaat staat in `src-tauri/target/release/bundle/`.

Zonder `DECKLINK_SDK_DIR` bouwt de app ook, maar dan alleen met het testsignaal. Onderin het zijpaneel staat of DeckLink-ondersteuning is meegebouwd.

> Wijzig je `DECKLINK_SDK_DIR` na een eerdere build, dan pakt Cargo dat automatisch op.

## Gebruik

1. **Sluit OBS** (of zet de Blackmagic-bron daar uit). Een DeckLink-ingang kan maar door één programma tegelijk gebruikt worden.
2. Kies je UltraStudio bij **Bron** en kies bij **Ingang** SDI of HDMI (of laat het staan zoals ingesteld in Desktop Video Setup).
3. Klik **Start**. Alles boven 100% en onder 0% wordt in de waveform rood weergegeven, en de statistieken rechts lichten op.

## Problemen oplossen

- **"midl.exe not found" / "midl.exe failed" (Windows):** de SDK levert op Windows alleen een `.idl`-bestand, dat met MIDL uit de Windows SDK wordt omgezet. Installeer de workload "Desktop development with C++", of start de build vanuit de **"x64 Native Tools Command Prompt for VS 2022"**. Je kunt ook `MIDL` op het volledige pad naar `midl.exe` zetten.
- **"Could not enable video input":** een ander programma (OBS, Media Express, DaVinci Resolve) gebruikt de kaart al.
- **Geen apparaten in de lijst:** controleer in Blackmagic Desktop Video Setup of de UltraStudio herkend wordt, en of de app met DeckLink-ondersteuning is gebouwd.
- **Oudere SDK (vóór 14.3):** wordt automatisch herkend, omdat het buildscript kijkt of `IDeckLinkVideoBuffer` in de headers staat.

## CI

GitHub Actions bouwt bij elke push voor Windows, macOS en Linux en draait de unit-tests. Omdat de DeckLink SDK niet automatisch te downloaden is, bevatten die builds alleen het testsignaal.

## Roadmap

- [ ] RGB-parade en vectorscope (de chroma zit al in de v210-data)
- [ ] Histogram
- [ ] Rendering via WebGPU / hogere resolutie van de waveform
- [ ] Gamut-waarschuwingen (YUV-waarden die buiten RGB vallen)
- [ ] Optioneel: USB-capture en webcams via FFmpeg
- [ ] Gesigneerde installers
