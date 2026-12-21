#!/bin/sh
# Builds the WebAssembly decoder the settings page's preview uses where the browser lends it no
# video decoder of its own (pages opened over plain HTTP): libav.js with FFmpeg's H.264, H.265, AAC
# and Opus decoders, and nothing that encodes, reads files or writes them.
#
# The build is upstream libav.js, unchanged, with a variant of its own made by libav.js's own
# configs/mkconfig.js from the fragment list below. Its sources are the ones the libav.js package
# on npm carries (sources/), so the result can be rebuilt from what is published. The files it
# writes are committed; CI does not run this script.
#
#   scripts/build-libav.sh             build, then copy the files into the page
#   LIBAV_BUILD_DIR=dir scripts/...    build in dir (default: a new temporary folder)
#
# Needs: Emscripten (emcc on PATH), pkg-config, make, node, npm, curl, xz, shasum.
set -eu

LIBAVJS_VERSION=6.11.9
# sha256 of the npm package libav.js@6.11.9, which holds the sources.
LIBAVJS_PACKAGE_SHA256=05de5b7a98d7eb651ac1f2e01840001fe030c848d6c135360db39593266365a4
VARIANT=camera-ffmpeg
FRAGMENTS='["avcodec","swscale","parser-h264","decoder-h264","parser-hevc","decoder-hevc","parser-aac","decoder-aac","parser-opus","decoder-libopus"]'

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$ROOT/src/homebridge-ui/public/vendor/libav
BUILD=${LIBAV_BUILD_DIR:-$(mktemp -d)}
mkdir -p "$BUILD"
BUILD=$(cd "$BUILD" && pwd)

for tool in emcc pkg-config make node npm; do
  command -v "$tool" > /dev/null || { echo "$tool not found." >&2; exit 1; }
done
echo "Building in $BUILD with $(emcc --version | head -1)"

cd "$BUILD"
PACKAGE=libav.js-$LIBAVJS_VERSION.tgz
if [ ! -f "$PACKAGE" ]; then
  curl -fsSL -o "$PACKAGE" "https://registry.npmjs.org/libav.js/-/$PACKAGE"
fi
echo "$LIBAVJS_PACKAGE_SHA256  $PACKAGE" | shasum -a 256 -c -
rm -rf package src
tar -xzf "$PACKAGE"
mkdir src
tar -xJf package/sources/libav.js.tar.xz -C src
# The Makefile downloads what it does not find in build/; the package has it all.
mkdir -p src/build
for source in package/sources/*; do
  case $source in
    *libav.js.tar.xz) ;;
    *) cp "$source" src/build/ ;;
  esac
done

# FFmpeg's configure takes the system's ar and ranlib, and on macOS those cannot index WebAssembly
# objects, so the libraries would link to nothing. Emscripten's own versions do; on Linux, which
# libav.js is built on upstream, the system ar is GNU ar and works either way.
mkdir -p "$BUILD/bin"
printf '#!/bin/sh\nexec emar "$@"\n' > "$BUILD/bin/ar"
printf '#!/bin/sh\nexec emranlib "$@"\n' > "$BUILD/bin/ranlib"
chmod +x "$BUILD/bin/ar" "$BUILD/bin/ranlib"
PATH=$BUILD/bin:$PATH

cd src
npm ci --ignore-scripts --no-audit --no-fund
(cd configs && node mkconfig.js "$VARIANT" "$FRAGMENTS")
FULL_VERSION=$(sed -n 's/^LIBAVJS_VERSION_BASE=//p' Makefile).$(sed -n 's/^FFMPEG_VERSION_MAJOR=//p' Makefile).$(sed -n 's/^FFMPEG_VERSION_MINREV=//p' Makefile)
NAME=libav-$FULL_VERSION-$VARIANT
make -j"$(getconf _NPROCESSORS_ONLN)" "dist/$NAME.mjs" "dist/$NAME.wasm.mjs"

rm -rf "$OUT"
mkdir -p "$OUT"
cp "dist/$NAME.mjs" "dist/$NAME.wasm.mjs" "dist/$NAME.wasm.wasm" "$OUT/"
cp "configs/configs/$VARIANT/config.json" "$OUT/variant.json"
FFMPEG=$(ls -d build/ffmpeg-*/ | head -1)
cp "$FFMPEG/COPYING.LGPLv2.1" "$OUT/COPYING.LGPLv2.1"
OPUS=$(ls -d build/opus-*/ | head -1)
cp "$OPUS/COPYING" "$OUT/COPYING.opus"
cat > "$OUT/README.md" <<README
# libav.js decoder for the preview

Built by \`scripts/build-libav.sh\` from libav.js $LIBAVJS_VERSION, unchanged, as the variant
\`$VARIANT\` with the fragments in \`variant.json\`. The settings page loads these files only when
a preview starts in a browser that has no video decoder of its own for the page.

- libav.js: https://github.com/Yahweasel/libav.js (LGPL-2.1; the sources of this build are in the
  npm package libav.js@$LIBAVJS_VERSION, folder \`sources/\`: https://www.npmjs.com/package/libav.js/v/$LIBAVJS_VERSION)
- FFmpeg: https://ffmpeg.org (LGPL-2.1 or later, \`COPYING.LGPLv2.1\`)
- Opus: https://opus-codec.org (BSD, \`COPYING.opus\`)

\`$NAME.wasm.mjs\` starts with the licence texts of everything the build contains.
README
(cd "$OUT" && shasum -a 256 "$NAME.mjs" "$NAME.wasm.mjs" "$NAME.wasm.wasm" > SHA256SUMS)
ls -l "$OUT"
