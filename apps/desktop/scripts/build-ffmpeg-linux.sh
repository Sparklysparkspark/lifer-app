#!/usr/bin/env bash
# Builds the ffmpeg binary the Linux desktop app, the Docker image and CI's tests use, from pinned,
# checksum-verified sources.
#
# Why: ffmpeg-static's Linux binaries (John Van Sickle's static builds, 7.0.2 and 6.0 alike) crash
# on any MPEG-TS input, so AVCHD clips (.mts, .m2ts) can't be read. This is the macOS build's
# configuration (build-ffmpeg-macos.sh: GPL, x264, nothing nonfree) plus the audio formats and
# the clips the tests generate. zlib is linked statically, so the binary needs only glibc.
# prepare-resources.js copies the result over node_modules/ffmpeg-static/ffmpeg in the bundle
# when LIFER_FFMPEG_DIR points at the output directory; the Dockerfile and CI copy it the same way.
#
# Usage: apps/desktop/scripts/build-ffmpeg-linux.sh <output-dir> [x86_64|aarch64]
# Writes <output-dir>/ffmpeg, ffmpeg.LICENSE and ffmpeg.README for x86_64 or aarch64 (default: this
# machine's). A different architecture is cross-compiled with <arch>-linux-gnu-gcc, and its run
# checks are skipped (the Docker image runs it on the target). Needs gcc, make, pkg-config, curl,
# xz, bzip2 and binutils; on Debian or Ubuntu: apt-get install build-essential pkg-config curl
# ca-certificates xz-utils bzip2, plus gcc-<arch>-linux-gnu for a cross build.
#
# This script and the pinned tarballs below are the corresponding source for the GPL.
# Changing anything here changes the CI cache key, so the next build rebuilds.
set -euo pipefail

# The same FFmpeg and x264 as build-ffmpeg-macos.sh; see there for where they come from.
FFMPEG_VERSION="8.1.3"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
FFMPEG_SHA256="7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3"
X264_COMMIT="b35605ace3ddf7c1a5d67a2eb553f034aef41d55"
X264_URL="https://github.com/Sparklysparkspark/lifer-app/releases/download/third-party-sources/x264-${X264_COMMIT}.tar.bz2"
X264_SHA256="6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224"
NASM_VERSION="3.02"
NASM_URL="https://www.nasm.us/pub/nasm/releasebuilds/${NASM_VERSION}/nasm-${NASM_VERSION}.tar.xz"
NASM_SHA256="87336eba53b4acfe917424ab5d500d2b0054d9f5148d35c2273ccf2cfb712f0d"
# For the PNG encoder. Static, since a distro's libz.so may be missing from a minimal system.
ZLIB_VERSION="1.3.1"
ZLIB_URL="https://github.com/madler/zlib/releases/download/v${ZLIB_VERSION}/zlib-${ZLIB_VERSION}.tar.gz"
ZLIB_SHA256="9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23"

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "usage: $0 <output-dir> [x86_64|aarch64]" >&2
  exit 2
fi
HOST_ARCH="$(uname -m)"
ARCH="${2:-$HOST_ARCH}"
case "$ARCH" in
  x86_64 | aarch64) ;;
  *)
    echo "[build-ffmpeg] unknown architecture $ARCH (expected x86_64 or aarch64)" >&2
    exit 2
    ;;
esac
if [ "$(uname -s)" != "Linux" ]; then
  echo "[build-ffmpeg] run this on Linux (on a Mac, use build-ffmpeg-macos.sh)" >&2
  exit 1
fi
CROSS=""
if [ "$ARCH" != "$HOST_ARCH" ]; then CROSS="${ARCH}-linux-gnu-"; fi
for tool in "${CROSS}gcc" make pkg-config curl xz bzip2 readelf sha256sum; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "[build-ffmpeg] missing $tool (see the usage notes at the top of this script)" >&2
    exit 1
  fi
done

mkdir -p "$1"
OUT_DIR="$(cd "$1" && pwd)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lifer-ffmpeg.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
PREFIX="$WORK_DIR/prefix"
JOBS="$(nproc)"

fetch() {
  local url="$1" sha="$2" dest="$3"
  curl -fsSL --retry 3 -o "$dest" "$url"
  echo "$sha  $dest" | sha256sum -c -
}

cd "$WORK_DIR"
fetch "$FFMPEG_URL" "$FFMPEG_SHA256" ffmpeg.tar.xz
fetch "$X264_URL" "$X264_SHA256" x264.tar.bz2
fetch "$ZLIB_URL" "$ZLIB_SHA256" zlib.tar.gz
tar xf ffmpeg.tar.xz
tar xf x264.tar.bz2
tar xf zlib.tar.gz

X264_HOST_FLAGS=()
FFMPEG_ARCH_FLAGS=(--arch="$ARCH")
if [ -n "$CROSS" ]; then
  X264_HOST_FLAGS=(--host="${ARCH}-linux-gnu" --cross-prefix="$CROSS")
  FFMPEG_ARCH_FLAGS=(--enable-cross-compile --cross-prefix="$CROSS" --target-os=linux --arch="$ARCH")
fi
if [ "$ARCH" = "x86_64" ]; then
  echo "[build-ffmpeg] building NASM ${NASM_VERSION} (a build tool for the x86 assembly)"
  fetch "$NASM_URL" "$NASM_SHA256" nasm.tar.xz
  tar xf nasm.tar.xz
  (
    cd "nasm-${NASM_VERSION}"
    # Built for this machine: it runs here and only emits x86 object code.
    ./configure --prefix="$WORK_DIR/tools"
    make -j"$JOBS" nasm
    mkdir -p "$WORK_DIR/tools/bin"
    cp nasm "$WORK_DIR/tools/bin/nasm"
  )
  export PATH="$WORK_DIR/tools/bin:$PATH"
  FFMPEG_ARCH_FLAGS+=(--x86asmexe=nasm)
fi

echo "[build-ffmpeg] building zlib ${ZLIB_VERSION}"
(
  cd "zlib-${ZLIB_VERSION}"
  CC="${CROSS}gcc" CFLAGS="-O2 -fPIC" ./configure --prefix="$PREFIX" --static
  make -j"$JOBS"
  make install
)

echo "[build-ffmpeg] building x264 ${X264_COMMIT}"
(
  cd "x264-${X264_COMMIT}"
  # Default bit depths (8 and 10), as on macOS: 10-bit sources must encode.
  ./configure --prefix="$PREFIX" ${X264_HOST_FLAGS[@]+"${X264_HOST_FLAGS[@]}"} \
    --enable-static --enable-pic --disable-cli \
    --disable-opencl --disable-avs --disable-swscale --disable-lavf --disable-ffms --disable-gpac --disable-lsmash
  make -j"$JOBS"
  make install
)

echo "[build-ffmpeg] building FFmpeg ${FFMPEG_VERSION}"
# PKG_CONFIG_LIBDIR (not _PATH) so only our static x264 and zlib can be found.
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig"
unset PKG_CONFIG_PATH
# The commas below are configure's own list syntax, not mistaken array separators.
# shellcheck disable=SC2054
FFMPEG_CONFIGURE_FLAGS=(
  --prefix="$PREFIX"
  "${FFMPEG_ARCH_FLAGS[@]}"
  --pkg-config=pkg-config
  --pkg-config-flags=--static
  --extra-cflags="-I$PREFIX/include"
  --extra-ldflags="-L$PREFIX/lib"
  --enable-gpl
  --disable-nonfree
  --enable-libx264
  # Nothing is picked up from the build machine, as on macOS; threads and zlib come back explicitly.
  --disable-autodetect
  --enable-pthreads
  --enable-zlib
  --disable-ffplay
  --disable-ffprobe
  --disable-doc
  --disable-debug
  --disable-network
  --disable-hwaccels
  # Every native decoder, parser and bitstream filter stays; everything else is off, then only
  # what image.ts, jp2.ts and the tests use comes back.
  --disable-encoders
  --disable-muxers
  --disable-demuxers
  --disable-protocols
  --disable-filters
  --disable-indevs
  --disable-outdevs
  --disable-devices
  # image.ts and jp2.ts: libx264, aac, mjpeg, png. The rest only make the tests' clips: mpeg4,
  # ffv1 (an HDR clip), mpeg2video (an .mts's default), pcm_s16le (a .wav's) and flac.
  --enable-encoder=libx264,aac,mjpeg,png,mpeg4,ffv1,mpeg2video,pcm_s16le,flac
  # FFMPEG_INPUT_RESTRICTIONS' video containers, AUDIO_INPUT_RESTRICTIONS' wav, flac and mp3, and
  # JPEG 2000 photos (configure's name for j2k_pipe is image_j2k_pipe).
  --enable-demuxer=mov,image_j2k_pipe,mpegts,mxf,avi,matroska,wav,flac,mp3
  # mp4 for previews, image2pipe for frames; the rest only for the tests' clips and debugging.
  --enable-muxer=mp4,mov,image2pipe,image2,avi,null,mpegts,matroska,nut,wav,flac,ipod
  --enable-protocol=file,pipe
  # The same list as the macOS build; showwavespic draws a recording's waveform.
  --enable-filter=buffer,buffersink,abuffer,abuffersink,format,aformat,null,anull,scale,aresample,trim,atrim,transpose,hflip,vflip,rotate,crop,setpts,asetpts,testsrc,sine,showwavespic,setparams
  --enable-indev=lavfi
)
(
  cd "ffmpeg-${FFMPEG_VERSION}"
  ./configure "${FFMPEG_CONFIGURE_FLAGS[@]}"
  make -j"$JOBS"
  make install
)

BIN="$PREFIX/bin/ffmpeg"
"${CROSS}strip" "$BIN"

echo "[build-ffmpeg] checking the result"
case "$ARCH" in
  x86_64) MACHINE="X86-64" ;;
  aarch64) MACHINE="AArch64" ;;
esac
if ! readelf -h "$BIN" | grep -q "Machine:.*$MACHINE"; then
  echo "[build-ffmpeg] ERROR: not an $ARCH binary" >&2
  exit 1
fi
# Only glibc may be linked: anything else might not exist on a user's system.
NEEDED="$(readelf -d "$BIN" | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p')"
echo "$NEEDED"
if grep -v -E '^(libc\.so\.6|libm\.so\.6|libpthread\.so\.0|libdl\.so\.2|ld-linux.*\.so\.[0-9]+)$' <<<"$NEEDED"; then
  echo "[build-ffmpeg] ERROR: the libraries above aren't part of glibc" >&2
  exit 1
fi
echo "[build-ffmpeg] needs glibc $(readelf -V "$BIN" | grep -o 'GLIBC_[0-9.]*' | sort -uV | tail -n1)"
if grep -aq -- "--enable-nonfree" "$BIN"; then
  echo "[build-ffmpeg] ERROR: this ffmpeg includes nonfree code and can't be redistributed" >&2
  exit 1
fi
if [ -z "$CROSS" ]; then
  "$BIN" -hide_banner -version
  if ! "$BIN" -hide_banner -demuxers 2>&1 | grep -q " j2k_pipe "; then
    echo "[build-ffmpeg] ERROR: no j2k_pipe demuxer, so JPEG 2000 photos can't be read" >&2
    exit 1
  fi
  # The reason this build exists: an MPEG-TS clip reads under Lifer's input restrictions.
  "$BIN" -hide_banner -loglevel error -y -f lavfi -i testsrc=duration=1:size=64x64:rate=10 -c:v mpeg4 "$WORK_DIR/check.mts"
  PROBE="$("$BIN" -hide_banner -protocol_whitelist file,pipe -format_whitelist mpegts -i "$WORK_DIR/check.mts" 2>&1 || true)"
  if ! grep -q "Input #0, mpegts" <<<"$PROBE"; then
    echo "$PROBE"
    echo "[build-ffmpeg] ERROR: can't read an MPEG-TS clip" >&2
    exit 1
  fi
else
  echo "[build-ffmpeg] cross build: run checks skipped"
fi

cp "$BIN" "$OUT_DIR/ffmpeg"
# Same names as ffmpeg-static's own license and readme, which this build replaces.
{
  cat "ffmpeg-${FFMPEG_VERSION}/LICENSE.md"
  printf '\n\nThis build is configured with --enable-gpl and includes x264, so it is distributed under\nthe GNU General Public License version 2 or later, reproduced below. It also includes zlib,\nunder the zlib license.\n\n'
  cat "ffmpeg-${FFMPEG_VERSION}/COPYING.GPLv2"
} >"$OUT_DIR/ffmpeg.LICENSE"
cat >"$OUT_DIR/ffmpeg.README" <<EOF
FFmpeg ${FFMPEG_VERSION} for Lifer (Linux ${ARCH}), with x264 ${X264_COMMIT} and zlib ${ZLIB_VERSION}.
GPL-2.0-or-later. Built by apps/desktop/scripts/build-ffmpeg-linux.sh in the Lifer repository
(https://github.com/Sparklysparkspark/lifer-app) from these sources:
  ${FFMPEG_URL}
    sha256 ${FFMPEG_SHA256}
  ${X264_URL}
    sha256 ${X264_SHA256}
  ${ZLIB_URL}
    sha256 ${ZLIB_SHA256}
EOF

echo "[build-ffmpeg] wrote $OUT_DIR/ffmpeg ($(du -h "$OUT_DIR/ffmpeg" | cut -f1))"
