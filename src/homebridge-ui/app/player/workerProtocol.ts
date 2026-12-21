/**
 * What the page and the decoder's Worker say to each other. Media goes as transferred buffers.
 */
import type { PreviewSoundFormat, PreviewStreamFormat, SoundCodec } from '../../protocol.js'

/** Native WebCodecs, or the polyfill over libav.js. */
export type DecoderKind = 'native' | 'wasm'

/** The video a Worker decodes, Annex B. */
export type VideoCodec = Extract<PreviewStreamFormat, 'h264' | 'h265'>

export type ToWorker
  = | { t: 'init', decoder: DecoderKind, video: VideoCodec, width: number, height: number }
    | { t: 'video', n: number, key: boolean, data: ArrayBuffer }
    | { t: 'sound-format', format: PreviewSoundFormat }
    | { t: 'sound', packets: Array<[number, ArrayBuffer]> }
    | { t: 'pcm', data: ArrayBuffer }
    | { t: 'close' }

export type FromWorker
  /** Ready to decode; the sound it can decode from packets. */
  = | { t: 'ready', sound: Array<SoundCodec> }
  /** It cannot load, or cannot decode the video it was given. */
    | { t: 'failed', message: string }
  /** Picture `n`, scaled to fit the size given at init. */
    | { t: 'frame', n: number, bitmap: ImageBitmap, width: number, height: number }
  /** Decoded sound, mixed to one channel. */
    | { t: 'audio', samples: Float32Array, sampleRate: number }
    | { t: 'error', what: 'video' | 'sound', message: string }
