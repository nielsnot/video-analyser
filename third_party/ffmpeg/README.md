# FFmpeg

The installers ship a static FFmpeg build so recording works without
installing anything. It is downloaded at build time by
[`scripts/fetch-ffmpeg.sh`](../../scripts/fetch-ffmpeg.sh); no FFmpeg binary is
kept in this repository.

| Platform | Build |
|---|---|
| Windows x64, Linux x64 | [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds), `gpl` variant of the 9.1 release branch |
| macOS (Apple Silicon and Intel, joined into one universal binary) | [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de), release 9.1 |

These builds include libx264 and libx265 and are licensed under the GNU GPL.
FFmpeg runs as a separate program (`video-analyser-ffmpeg`) that the app starts
and feeds through a pipe; the installers ship its license
(`FFMPEG-LICENSE.txt`) and a note on where the build and its source come from
(`FFMPEG-NOTICE.txt`).

`COPYING.GPLv3` is the license text shipped with the macOS build, whose
download has no license file of its own.
