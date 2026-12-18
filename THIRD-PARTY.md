# Third-party software in this package

## libav.js, with FFmpeg and Opus

The settings page's preview decodes H.264 video, and AAC and Opus sound, in the browser when the
browser offers no decoder of its own to the page (a Homebridge UI opened over plain HTTP). For
that it loads a WebAssembly build of [libav.js](https://github.com/Yahweasel/libav.js) 6.11.9,
which contains decoders from [FFmpeg](https://ffmpeg.org) 9.0.2 and [Opus](https://opus-codec.org)
1.6.1. Nothing else in the plugin uses it, and the browser fetches it only when a preview starts.

| Part     | Licence                                                   |
| -------- | --------------------------------------------------------- |
| libav.js | LGPL-2.1                                                  |
| FFmpeg   | LGPL-2.1 or later (only LGPL parts are in this build)     |
| Opus     | BSD 3-clause                                              |

The files are in `dist/homebridge-ui/public/vendor/libav/` in the package, as the libav.js build
wrote them, with the licence texts (`COPYING.LGPLv2.1`, `COPYING.opus`, and the headers at the
top of `libav-6.11.9.0.2-camera-ffmpeg.wasm.mjs`), the list of build fragments (`variant.json`),
and their checksums (`SHA256SUMS`).

They are built by [`scripts/build-libav.sh`](scripts/build-libav.sh) from unmodified upstream
sources: the npm package [`libav.js@6.11.9`](https://www.npmjs.com/package/libav.js/v/6.11.9)
carries libav.js and every library it builds in its `sources/` folder. The script builds the
libav.js variant `camera-ffmpeg` (FFmpeg's `h264`, `aac` and `libopus` decoders, their parsers,
and `swscale`) with libav.js's own `configs/mkconfig.js` and Makefile. To replace the decoder with
another build, run the script, or put your own build of the same variant in that folder.
