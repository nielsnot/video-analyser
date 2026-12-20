#!/usr/bin/env bash
# Downloads a static FFmpeg build with libx264 and libx265 for this platform and
# puts it where the Tauri bundler expects an external binary:
#
#   src-tauri/binaries/video-analyser-ffmpeg-<target triple>[.exe]
#
# The installers then ship it next to the app (src-tauri/tauri.ffmpeg.conf.json),
# so recording works without installing FFmpeg. Used by the build and release
# workflows; a local build without it still works and uses an installed FFmpeg.
#
# These builds are GPL (FFmpeg with x264 and x265). The license and a note on
# where the build and its source come from are shipped along with it.
#
# Usage: scripts/fetch-ffmpeg.sh            (Windows x64, Linux x64, macOS universal)

set -euo pipefail

FFMPEG_VERSION="9.1"
# Windows and Linux: BtbN's static builds of the FFmpeg 9.1 release branch.
BTBN="https://github.com/BtbN/FFmpeg-Builds/releases/download/latest"
WIN_URL="$BTBN/ffmpeg-n${FFMPEG_VERSION}-latest-win64-gpl-${FFMPEG_VERSION}.zip"
LINUX_URL="$BTBN/ffmpeg-n${FFMPEG_VERSION}-latest-linux64-gpl-${FFMPEG_VERSION}.tar.xz"
# macOS: Martin Riedl's static, signed builds, pinned to one release.
MAC_ARM_URL="https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip"
MAC_X64_URL="https://ffmpeg.martin-riedl.de/download/macos/amd64/1795212433_9.1/ffmpeg.zip"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/src-tauri/binaries"
NAME="video-analyser-ffmpeg"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

fetch() { # url file
  echo "Downloading $1"
  curl -fsSL --retry 3 --retry-delay 5 -o "$2" "$1"
  echo "  sha256 $(shasum -a 256 "$2" 2>/dev/null | cut -d' ' -f1 || sha256sum "$2" | cut -d' ' -f1)"
}

# Fails the build if the binary can't encode what the recorder asks for.
check() { # binary
  "$1" -hide_banner -version | head -n 1
  local enc
  enc="$("$1" -hide_banner -encoders)"
  for e in libx264 libx265; do
    grep -q " $e " <<<"$enc" || { echo "::error::$1 has no $e encoder"; exit 1; }
  done
  # The formats the recorder uses: 8-bit H.264 and 10-bit H.265.
  "$1" -hide_banner -v error -f lavfi -i testsrc2=s=128x72:d=0.2 \
    -c:v libx264 -pix_fmt yuv420p -profile:v high -f null - &&
  "$1" -hide_banner -v error -f lavfi -i testsrc2=s=128x72:d=0.2 \
    -c:v libx265 -pix_fmt yuv420p10le -x265-params log-level=error -f null - ||
    { echo "::error::$1 can't encode H.264 / 10-bit H.265"; exit 1; }
  echo "  encodes H.264 and 10-bit H.265"
}

notice() { # where the build came from
  cat >"$OUT/FFMPEG-NOTICE.txt" <<EOF
Video Analyser records with FFmpeg (https://ffmpeg.org), which is shipped with
the app as a separate program: $NAME. It is not part of Video Analyser's own
code; the app starts it and sends it the video and audio to encode.

This FFmpeg build includes libx264 and libx265 and is therefore distributed
under the GNU General Public License (see FFMPEG-LICENSE.txt).

Build:  FFmpeg $FFMPEG_VERSION
$1

The source code of FFmpeg is at https://ffmpeg.org/download.html and
https://git.ffmpeg.org/ffmpeg.git (release branch $FFMPEG_VERSION); the scripts
used to build this binary, with the exact versions of every library in it, are
linked above.
EOF
}

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    fetch "$WIN_URL" "$WORK/ffmpeg.zip"
    # Git Bash on the Windows runners has no unzip; 7-Zip is there.
    if command -v unzip >/dev/null; then unzip -q "$WORK/ffmpeg.zip" -d "$WORK"; else 7z x -y -o"$WORK" "$WORK/ffmpeg.zip" >/dev/null; fi
    dir="$(dirname "$(find "$WORK" -name ffmpeg.exe | head -n 1)")/.."
    cp "$dir/bin/ffmpeg.exe" "$OUT/$NAME-x86_64-pc-windows-msvc.exe"
    cp "$dir/LICENSE.txt" "$OUT/FFMPEG-LICENSE.txt"
    check "$OUT/$NAME-x86_64-pc-windows-msvc.exe"
    notice "From:   $WIN_URL
Builds: https://github.com/BtbN/FFmpeg-Builds"
    ;;
  Linux)
    fetch "$LINUX_URL" "$WORK/ffmpeg.tar.xz"
    tar -xJf "$WORK/ffmpeg.tar.xz" -C "$WORK"
    dir="$(dirname "$(find "$WORK" -path '*/bin/ffmpeg' | head -n 1)")/.."
    install -m 755 "$dir/bin/ffmpeg" "$OUT/$NAME-x86_64-unknown-linux-gnu"
    cp "$dir/LICENSE.txt" "$OUT/FFMPEG-LICENSE.txt"
    check "$OUT/$NAME-x86_64-unknown-linux-gnu"
    notice "From:   $LINUX_URL
Builds: https://github.com/BtbN/FFmpeg-Builds"
    ;;
  Darwin)
    fetch "$MAC_ARM_URL" "$WORK/arm64.zip"
    fetch "$MAC_X64_URL" "$WORK/x64.zip"
    mkdir "$WORK/arm64" "$WORK/x64"
    unzip -q "$WORK/arm64.zip" -d "$WORK/arm64"
    unzip -q "$WORK/x64.zip" -d "$WORK/x64"
    arm="$(find "$WORK/arm64" -type f -name ffmpeg | head -n 1)"
    x64="$(find "$WORK/x64" -type f -name ffmpeg | head -n 1)"
    # The per-architecture copies are what a build for a single target looks
    # for; the universal one goes into the universal app.
    install -m 755 "$arm" "$OUT/$NAME-aarch64-apple-darwin"
    install -m 755 "$x64" "$OUT/$NAME-x86_64-apple-darwin"
    lipo -create "$arm" "$x64" -output "$OUT/$NAME-universal-apple-darwin"
    # Apple Silicon only runs signed code: if joining the two lost their
    # signatures, sign it again (ad hoc, like the app itself).
    codesign --verify "$OUT/$NAME-universal-apple-darwin" 2>/dev/null ||
      codesign --force --sign - "$OUT/$NAME-universal-apple-darwin"
    lipo -info "$OUT/$NAME-universal-apple-darwin"
    check "$OUT/$NAME-universal-apple-darwin"
    # The macOS zips have no license file; FFmpeg with x264/x265 is GPL v2 or later.
    cp "$ROOT/third_party/ffmpeg/COPYING.GPLv3" "$OUT/FFMPEG-LICENSE.txt"
    notice "From:   $MAC_ARM_URL
        $MAC_X64_URL
Builds: https://ffmpeg.martin-riedl.de (build scripts: https://git.martin-riedl.de/ffmpeg/build-script)"
    ;;
  *)
    echo "::error::No FFmpeg build for $(uname -s)"
    exit 1
    ;;
esac

ls -l "$OUT"
