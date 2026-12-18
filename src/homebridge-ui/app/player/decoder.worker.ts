/**
 * The preview's decoder, in a Worker so that decoding never holds up the page. It decodes H.264
 * with the browser's own WebCodecs, or with the same API over libav.js compiled to WebAssembly
 * where the browser lends a page none (plain HTTP), and sends back pictures scaled to the canvas.
 *
 * The libav.js files are loaded here, by URL, only when the page asks for the WebAssembly decoder.
 */
import type { DecoderKind, FromWorker, ToWorker } from './workerProtocol.js'

import * as polyfill from 'libavjs-webcodecs-polyfill'

import { avcCodecString } from './h264.js'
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

let codecs: Codecs | undefined
let kind: DecoderKind = 'native'
let video: VideoDecoder | undefined
let waitForKey = true
let size = { width: 640, height: 360 }

function post(message: FromWorker, transfer: Array<Transferable> = []): void {
  self.postMessage(message, transfer)
}

/**
 * Loads libav.js from the plugin's own files. The WebAssembly is fetched and compiled here, from
 * an ArrayBuffer, so neither its MIME type nor a blob: URL matters to the page's content policy.
 */
async function loadWasm(): Promise<Codecs> {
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
    // The WebAssembly decoder takes any H.264; the browser's wants the profile and level.
    video.configure(kind === 'native'
      ? { codec: avcCodecString(data) ?? 'avc1.42e01f', optimizeForLatency: true }
      : { codec: { libavjs: { codec: 'h264' } } } as unknown as VideoDecoderConfig)
  }
  waitForKey = false
  video.decode(new codecs.EncodedVideoChunk({ type: message.key ? 'key' : 'delta', timestamp: message.n * TIMESTAMP_STEP, data }))
}

self.addEventListener('message', (event: MessageEvent<ToWorker>) => {
  const message = event.data
  switch (message.t) {
    case 'init':
      kind = message.decoder
      size = { width: message.width, height: message.height }
      Promise.resolve(kind === 'native' ? nativeCodecs() : loadWasm()).then((loaded) => {
        codecs = loaded
        post({ t: 'ready', sound: [] })
      }, (error: unknown) => {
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
    case 'close':
      video?.close()
      self.close()
      break
  }
})
