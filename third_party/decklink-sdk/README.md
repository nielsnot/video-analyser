# DeckLink SDK headers

The include files of the Blackmagic Design Desktop Video SDK 12.0, needed to
compile the DeckLink capture code on Windows (`Win/include`, compiled with
MIDL), macOS (`Mac/include`) and Linux (`Linux/include`).

- **Licence:** Boost Software License 1.0, see [LICENSE](LICENSE) and the
  header of every file.
- **Source:** copied unchanged from OBS Studio, `plugins/decklink/{win,mac,linux}/decklink-sdk`,
  commit `8057a2e642bd3700d3ace9dce987e12d3c99b0b8`.

Nothing here is needed at run time: the app talks to the device through the
Blackmagic Desktop Video driver, which supports programs built against older
SDK versions. To build against a newer SDK, point `DECKLINK_SDK_DIR` at it.
