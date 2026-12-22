# Third-party software in this package

## libav.js, with FFmpeg and Opus

The settings page's preview decodes H.264 and H.265 video, and AAC and Opus sound, in the browser
when the browser offers no decoder of its own to the page (a Homebridge UI opened over plain HTTP).
For that it loads a WebAssembly build of [libav.js](https://github.com/Yahweasel/libav.js) 6.11.9,
which contains decoders from [FFmpeg](https://ffmpeg.org) 9.0.2 and
[Opus](https://opus-codec.org) 1.6.1. Nothing else in the plugin uses it, and the browser fetches it only when a preview starts.

| Part     | Licence                                               |
| -------- | ----------------------------------------------------- |
| libav.js | LGPL-2.1                                              |
| FFmpeg   | LGPL-2.1 or later (only LGPL parts are in this build) |
| Opus     | BSD 3-clause                                          |

The files are in `dist/homebridge-ui/public/vendor/libav/` in the package, as the libav.js build
wrote them, with the licence texts (`COPYING.LGPLv2.1`, `COPYING.opus`, and the headers at the
top of `libav-6.11.9.0.2-camera-ffmpeg.wasm.mjs`), the list of build fragments (`variant.json`),
and their checksums (`SHA256SUMS`).

They are built by [`scripts/build-libav.sh`](scripts/build-libav.sh) from unmodified upstream
sources: the npm package [`libav.js@6.11.9`](https://www.npmjs.com/package/libav.js/v/6.11.9)
carries libav.js and every library it builds in its `sources/` folder. The script builds the
libav.js variant `camera-ffmpeg` (FFmpeg's `h264`, `hevc`, `aac` and `libopus` decoders, their
parsers, and `swscale`) with libav.js's own `configs/mkconfig.js` and Makefile. To replace the decoder with
another build, run the script, or put your own build of the same variant in that folder.

## libavjs-webcodecs-polyfill

The preview's decoder Worker (`dist/homebridge-ui/public/assets/decoder.worker-*.js`) includes
[libavjs-webcodecs-polyfill](https://github.com/ennuicastr/libavjs-webcodecs-polyfill) 0.5.5,
which puts the WebCodecs API over libav.js, and the few lines of
[@ungap/global-this](https://github.com/ungap/global-this) 0.4.4 that it carries.

libavjs-webcodecs-polyfill: Copyright (c) 2021-2024 Yahweasel. Licensed under the BSD Zero Clause
License (0BSD).

@ungap/global-this: Copyright (c) 2020, Andrea Giammarchi, @WebReflection. ISC License:

> Permission to use, copy, modify, and/or distribute this software for any purpose with or without
> fee is hereby granted, provided that the above copyright notice and this permission notice
> appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
> SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
> AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
> WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
> NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
> OF THIS SOFTWARE.

## The voice of PLAY TEST TONE

The two recordings the settings page plays through a camera's speaker
(`dist/homebridge-ui/public/sounds/mic-check.wav` and `testing.wav`) are synthesized speech, made
with [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) v1.0, voice `af_heart`, through
[kokoro-js](https://www.npmjs.com/package/kokoro-js/v/1.2.1) 1.2.1, then trimmed, levelled and
resampled to 16 kHz with FFmpeg. Kokoro-82M and kokoro-js are licensed under the Apache License 2.0.
Neither is in the package.
