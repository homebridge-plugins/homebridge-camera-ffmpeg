# libav.js decoder for the preview

Built by `scripts/build-libav.sh` from libav.js 6.11.9, unchanged, as the variant
`camera-ffmpeg` with the fragments in `variant.json`. The settings page loads these files only when
a preview starts in a browser that has no video decoder of its own for the page.

- libav.js: https://github.com/Yahweasel/libav.js (LGPL-2.1; the sources of this build are in the
  npm package libav.js@6.11.9, folder `sources/`: https://www.npmjs.com/package/libav.js/v/6.11.9)
- FFmpeg: https://ffmpeg.org (LGPL-2.1 or later, `COPYING.LGPLv2.1`)
- Opus: https://opus-codec.org (BSD, `COPYING.opus`)

`libav-6.11.9.0.2-camera-ffmpeg.wasm.mjs` starts with the licence texts of everything the build contains.
