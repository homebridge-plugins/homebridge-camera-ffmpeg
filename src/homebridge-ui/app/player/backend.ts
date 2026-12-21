/**
 * What plays a preview's stream for the client. The client picks the player, talks to the server
 * and keeps the time; its backend takes the stream's pieces, shows the pictures and gives back the
 * sound, and says what it has shown.
 */
import type { PreviewSoundFormat, SoundCodec } from '../../protocol.js'

/** A picture for the client to draw on the canvas, and to let go of once drawn. */
export interface Picture {
  image: CanvasImageSource
  width: number
  height: number
  close: () => void
}

export interface BackendEvents {
  /**
   * Picture `n` is ready: `picture` for the client to draw, or none when the backend has put it on
   * screen itself. `size` is the size it was decoded at.
   */
  shown: (n: number, size: { width: number, height: number }, picture?: Picture) => void
  /** Decoded sound, one channel. */
  audio: (samples: Float32Array, sampleRate: number) => void
  error: (what: 'video' | 'sound', message: string) => void
  /**
   * The player cannot take this stream's codec at all, which says nothing about the stream: the
   * next player tries, as when one fails to load.
   */
  unsupported?: (message: string) => void
}

export interface Backend {
  /** Resolves once it can play, with the sound it decodes from packets; rejects when it cannot. */
  load: () => Promise<{ sound: Array<SoundCodec> }>
  video: (n: number, key: boolean, data: ArrayBuffer) => void
  soundFormat: (format: PreviewSoundFormat) => void
  sound: (packets: Array<[number, ArrayBuffer]>) => void
  pcm: (data: ArrayBuffer) => void
  /** Pictures the browser itself left out, for a backend whose element shows them. */
  dropped?: () => number
  close: () => void
}
