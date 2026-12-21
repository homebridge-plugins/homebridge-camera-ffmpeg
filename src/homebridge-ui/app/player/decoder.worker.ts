/**
 * The preview's decoder, in a Worker so that decoding never holds up the page. It decodes H.264 or
 * H.265 with the browser's own WebCodecs, or with the same API over libav.js compiled to
 * WebAssembly where the browser lends a page none (plain HTTP), and sends back pictures scaled to
 * the canvas.
 * Sound comes back as samples: AAC and Opus through an AudioDecoder (the browser's, or libav.js's
 * where the browser has none for the codec), G.711 and PCM through tables.
 *
 * The libav.js files are loaded here, by URL, only when a decoder needs them.
 */
import type { PreviewSoundFormat, SoundCodec } from '../../protocol.js'
import type { DecoderKind, FromWorker, ToWorker, VideoCodec } from './workerProtocol.js'

import * as polyfill from 'libavjs-webcodecs-polyfill'

import { avcCodecString } from './h264.js'
import { hevcCodecString } from './hevc.js'
import { decodeG711, decodeS16le, toMono } from './sound.js'
import { LIBAV_FOLDER, LIBAV_NAME } from './vendor.js'

// The Worker's global scope; the DOM library this project compiles with does not describe it.
declare const self: {
  postMessage: (message: FromWorker, transfer: Array<Transferable>) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<ToWorker>) => void) => void
  close: () => void
}

/** The WebCodecs a decoder kind provides. */
interface Codecs {
  VideoDecoder: typeof VideoDecoder
  EncodedVideoChunk: typeof EncodedVideoChunk
  createImageBitmap: (frame: VideoFrame, options: ImageBitmapOptions) => Promise<ImageBitmap>
}

/**
 * Pictures go through the decoder with their number as the time, in milliseconds: the polyfill
 * keeps whole milliseconds only.
 */
const TIMESTAMP_STEP = 1000

/** Pictures queued in the decoder past which the Worker waits for the next keyframe. */
const MAX_QUEUE = 30

/** H.265 Main at level 3.1, to ask the browser whether it decodes H.265 at all. */
const SOME_HEVC = 'hvc1.1.6.L93.B0'

let codecs: Codecs | undefined
let kind: DecoderKind = 'native'
let videoCodec: VideoCodec = 'h264'
let video: VideoDecoder | undefined
let waitForKey = true
let size = { width: 640, height: 360 }

function post(message: FromWorker, transfer: Array<Transferable> = []): void {
  self.postMessage(message, transfer)
}

let wasm: Promise<void> | undefined

/** Loads libav.js once, for the first decoder that needs it. */
function loadWasmOnce(): Promise<void> {
  wasm ??= loadWasm()
  wasm.catch(() => {
    wasm = undefined
  })
  return wasm
}

/**
 * Loads libav.js from the plugin's own files. The WebAssembly is fetched and compiled here, from
 * an ArrayBuffer, so neither its MIME type nor a blob: URL matters to the page's content policy.
 */
async function loadWasm(): Promise<void> {
  const base = new URL(LIBAV_FOLDER, import.meta.url).href
  const response = await fetch(`${base}${LIBAV_NAME}.wasm.wasm`)
  if (!response.ok) {
    throw new Error(`The decoder could not be loaded (HTTP ${response.status}).`)
  }
  const module = await WebAssembly.compile(await response.arrayBuffer())
  const factory = (await import(/* @vite-ignore */ `${base}${LIBAV_NAME}.wasm.mjs`)).default
  const LibAV = (await import(/* @vite-ignore */ `${base}${LIBAV_NAME}.mjs`)).default
  await polyfill.load({
    LibAV,
    polyfill: false,
    libavOptions: {
      noworker: true,
      factory: (options: object) => factory({
        ...options,
        instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
          void WebAssembly.instantiate(module, imports).then(instance => done(instance, module))
          return {}
        },
      }),
    },
  })
}

async function wasmCodecs(): Promise<Codecs> {
  await loadWasmOnce()
  return {
    VideoDecoder: polyfill.VideoDecoder as unknown as typeof VideoDecoder,
    EncodedVideoChunk: polyfill.EncodedVideoChunk as unknown as typeof EncodedVideoChunk,
    createImageBitmap: (frame, options) => polyfill.createImageBitmap(frame as never, options as never),
  }
}

function nativeCodecs(): Codecs {
  if (typeof VideoDecoder === 'undefined') {
    throw new TypeError('This browser lends the page no video decoder.')
  }
  return {
    VideoDecoder,
    EncodedVideoChunk,
    createImageBitmap: (frame, options) => createImageBitmap(frame, options),
  }
}

/**
 * Whether the decoder takes H.265: the browser's says so for some H.265, and libav.js opens its
 * decoder, which an older build of it, still in a browser's cache, would not have.
 */
async function decodesHevc(loaded: Codecs): Promise<boolean> {
  const config = kind === 'native' ? { codec: SOME_HEVC } : { codec: { libavjs: { codec: 'hevc' } } } as unknown as VideoDecoderConfig
  const answer = await loaded.VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false }))
  return answer.supported === true
}

/** The largest size within the canvas with the picture's shape, so nothing is scaled twice. */
function fit(width: number, height: number): { resizeWidth: number, resizeHeight: number } {
  const scale = Math.min(1, size.width / width, size.height / height)
  return { resizeWidth: Math.max(2, Math.round(width * scale)), resizeHeight: Math.max(2, Math.round(height * scale)) }
}

function openVideo(codecs: Codecs): VideoDecoder {
  return new codecs.VideoDecoder({
    output: (frame) => {
      const n = Math.round(frame.timestamp / TIMESTAMP_STEP)
      const width = frame.displayWidth
      const height = frame.displayHeight
      codecs.createImageBitmap(frame, fit(width, height)).then((bitmap) => {
        post({ t: 'frame', n, bitmap, width, height }, [bitmap])
      }, (error: unknown) => {
        post({ t: 'error', what: 'video', message: String(error) })
      }).finally(() => frame.close())
    },
    error: (error) => {
      post({ t: 'error', what: 'video', message: error.message })
      video = undefined
      waitForKey = true
    },
  })
}

function decodeVideo(message: Extract<ToWorker, { t: 'video' }>): void {
  if (!codecs) {
    return
  }
  if (video && video.decodeQueueSize > MAX_QUEUE) {
    waitForKey = true
  }
  if (waitForKey && !message.key) {
    return
  }
  const data = new Uint8Array(message.data)
  if (!video || video.state !== 'configured') {
    video = openVideo(codecs)
    // The WebAssembly decoder takes any H.264 or H.265; the browser's wants the profile and level.
    const codec = videoCodec === 'h265' ? hevcCodecString(data) ?? SOME_HEVC : avcCodecString(data) ?? 'avc1.42e01f'
    video.configure(kind === 'native'
      ? { codec, optimizeForLatency: true }
      : { codec: { libavjs: { codec: videoCodec === 'h265' ? 'hevc' : 'h264' } } } as unknown as VideoDecoderConfig)
  }
  waitForKey = false
  video.decode(new codecs.EncodedVideoChunk({ type: message.key ? 'key' : 'delta', timestamp: message.n * TIMESTAMP_STEP, data }))
}

/**
 * The sound every player takes as packets: the browser's AudioDecoder where it has one for the
 * codec, libav.js where it does not, and tables for G.711.
 */
const SOUND_CODECS: Array<SoundCodec> = ['opus', 'aac', 'g711']

interface SoundDecoder {
  decoder: AudioDecoder
  EncodedAudioChunk: typeof EncodedAudioChunk
}

let soundFormat: PreviewSoundFormat | undefined
let sound: Promise<SoundDecoder> | undefined
let soundFailed = false

function base64Bytes(text: string): Uint8Array {
  const binary = atob(text)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

function postSamples(samples: Float32Array, sampleRate: number): void {
  if (samples.length > 0) {
    post({ t: 'audio', samples, sampleRate }, [samples.buffer])
  }
}

function soundError(error: unknown): void {
  if (!soundFailed) {
    soundFailed = true
    post({ t: 'error', what: 'sound', message: error instanceof Error ? error.message : String(error) })
  }
}

/** Interleaved sample formats, as typed arrays, and how to bring them to -1..1. */
const INTERLEAVED = {
  u8: { Samples: Uint8Array, zero: 0x80, scale: 0x80 },
  s16: { Samples: Int16Array, zero: 0, scale: 0x8000 },
  s32: { Samples: Int32Array, zero: 0, scale: 0x80000000 },
  f32: { Samples: Float32Array, zero: 0, scale: 1 },
} as const

/** Decoded sound, every channel mixed to one; the rate is the decoder's, not the container's. */
function audioOutput(data: AudioData): void {
  try {
    const frames = data.numberOfFrames
    const channels = data.numberOfChannels
    const interleaved = INTERLEAVED[data.format as keyof typeof INTERLEAVED] as (typeof INTERLEAVED)[keyof typeof INTERLEAVED] | undefined
    if (interleaved) {
      // Copied as it is and converted here: libav.js's AudioData converts only the first channel
      // of interleaved sound (libopus decodes to interleaved) correctly.
      const raw = new interleaved.Samples(frames * channels)
      data.copyTo(raw, { planeIndex: 0 })
      const samples = interleaved.scale === 1 && interleaved.zero === 0
        ? raw as Float32Array
        : Float32Array.from(raw, sample => (sample - interleaved.zero) / interleaved.scale)
      postSamples(toMono(samples, channels), data.sampleRate)
      return
    }
    const mono = new Float32Array(frames)
    const plane = new Float32Array(frames)
    for (let channel = 0; channel < channels; channel++) {
      data.copyTo(plane, { planeIndex: channel, format: 'f32-planar' })
      for (let i = 0; i < frames; i++) {
        mono[i]! += plane[i]! / channels
      }
    }
    postSamples(mono, data.sampleRate)
  } finally {
    data.close()
  }
}

/**
 * An AudioDecoder for AAC or Opus packets. Opus gets no description: libav.js turns down the
 * OpusHead that Matroska carries, and without one every decoder takes the usual layout of one or
 * two channels, which is what cameras and HomeKit send.
 */
async function openSound(format: Extract<PreviewSoundFormat, { codec: 'opus' | 'aac' }>): Promise<SoundDecoder> {
  const description = format.codec === 'aac' && format.config ? base64Bytes(format.config) : undefined
  const base = { sampleRate: format.sampleRate ?? 48000, numberOfChannels: format.channels ?? 1 }
  const init = { output: audioOutput, error: soundError }
  if (kind === 'native' && typeof AudioDecoder !== 'undefined') {
    // The object type, in the first five bits of the AAC configuration: LC, HE or HE v2.
    const codec = format.codec === 'opus' ? 'opus' : `mp4a.40.${description ? description[0]! >> 3 : 2}`
    const config: AudioDecoderConfig = { codec, ...base, ...(description ? { description } : {}) }
    const supported = await AudioDecoder.isConfigSupported(config).catch(() => ({ supported: false }))
    if (supported.supported) {
      const decoder = new AudioDecoder(init)
      decoder.configure(config)
      return { decoder, EncodedAudioChunk }
    }
  }
  await loadWasmOnce()
  const Decoder = polyfill.AudioDecoder as unknown as typeof AudioDecoder
  const decoder = new Decoder(init)
  decoder.configure({
    ...base,
    ...(format.codec === 'aac' ? { codec: { libavjs: { codec: 'aac' } }, description } : { codec: 'opus' }),
  } as unknown as AudioDecoderConfig)
  return { decoder, EncodedAudioChunk: polyfill.EncodedAudioChunk as unknown as typeof EncodedAudioChunk }
}

function soundPackets(packets: Array<[number, ArrayBuffer]>): void {
  const format = soundFormat
  if (!format || soundFailed) {
    return
  }
  if (format.codec === 'g711') {
    for (const [, data] of packets) {
      postSamples(toMono(decodeG711(new Uint8Array(data), format.law), format.channels), format.sampleRate)
    }
    return
  }
  if (format.codec === 'pcm') {
    return
  }
  sound ??= openSound(format)
  sound.then(({ decoder, EncodedAudioChunk: Chunk }) => {
    for (const [ms, data] of packets) {
      decoder.decode(new Chunk({ type: 'key', timestamp: ms * 1000, data }))
    }
  }).catch(soundError)
}

self.addEventListener('message', (event: MessageEvent<ToWorker>) => {
  const message = event.data
  switch (message.t) {
    case 'init':
      // A decoder for another stream, if any, goes with it.
      video?.close()
      video = undefined
      waitForKey = true
      kind = message.decoder
      videoCodec = message.video
      size = { width: message.width, height: message.height }
      Promise.resolve(kind === 'native' ? nativeCodecs() : wasmCodecs()).then(async (loaded) => {
        if (videoCodec === 'h265' && !await decodesHevc(loaded)) {
          throw new Error('This decoder cannot decode H.265.')
        }
        codecs = loaded
        post({ t: 'ready', sound: SOUND_CODECS })
      }).catch((error: unknown) => {
        post({ t: 'failed', message: error instanceof Error ? error.message : String(error) })
      })
      break
    case 'video':
      try {
        decodeVideo(message)
      } catch (error) {
        post({ t: 'error', what: 'video', message: String(error) })
        video = undefined
        waitForKey = true
      }
      break
    case 'sound-format':
      // A new format is a new stream: the decoder of the last one goes.
      void sound?.then(({ decoder }) => decoder.state !== 'closed' && decoder.close()).catch(() => {})
      sound = undefined
      soundFailed = false
      soundFormat = message.format
      break
    case 'sound':
      soundPackets(message.packets)
      break
    case 'pcm':
      if (soundFormat?.codec === 'pcm') {
        postSamples(decodeS16le(new Uint8Array(message.data)), soundFormat.sampleRate)
      }
      break
    case 'close':
      video?.close()
      void sound?.then(({ decoder }) => decoder.close()).catch(() => {})
      self.close()
      break
  }
})
