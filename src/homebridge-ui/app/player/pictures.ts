/**
 * The Compatibility view: JPEG pictures that FFmpeg makes on the server, ten a second, drawn on the
 * canvas, and the sound as PCM through Web Audio. It decodes no video itself and runs no Worker, so
 * it plays where no decoder loads and whatever the camera sends; the browser's own image decoder
 * reads the pictures.
 */
import type { PreviewSoundFormat, SoundCodec } from '../../protocol.js'
import type { Backend, BackendEvents, Picture } from './backend.js'

import { decodeS16le } from './sound.js'

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * A JPEG as a picture to draw. A `blob:` URL would be turned down by the page's content policy,
 * which allows `data:` images; createImageBitmap takes the bytes without a URL at all.
 */
export async function decodeJpeg(jpeg: ArrayBuffer): Promise<Picture> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }))
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
  }
  const image = new Image()
  image.src = `data:image/jpeg;base64,${base64(new Uint8Array(jpeg))}`
  await image.decode()
  return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => {} }
}

export class PictureBackend implements Backend {
  private sampleRate = 16000
  /** The newest picture handed on: one decoded after it is late, and is left out. */
  private newest = 0
  private closed = false

  constructor(private readonly events: BackendEvents, private readonly decode: (jpeg: ArrayBuffer) => Promise<Picture> = decodeJpeg) {}

  async load(): Promise<{ sound: Array<SoundCodec> }> {
    // The server sends this player's sound as PCM whatever the camera's codec.
    return { sound: [] }
  }

  video(n: number, _key: boolean, data: ArrayBuffer): void {
    this.decode(data).then((picture) => {
      if (this.closed || n < this.newest) {
        picture.close()
        return
      }
      this.newest = n
      this.events.shown(n, { width: picture.width, height: picture.height }, picture)
    }, (error: unknown) => {
      if (!this.closed) {
        this.events.error('video', error instanceof Error ? error.message : String(error))
      }
    })
  }

  soundFormat(format: PreviewSoundFormat): void {
    if (format.codec === 'pcm') {
      this.sampleRate = format.sampleRate
    }
  }

  sound(): void {}

  pcm(data: ArrayBuffer): void {
    if (!this.closed) {
      this.events.audio(decodeS16le(new Uint8Array(data)), this.sampleRate)
    }
  }

  close(): void {
    this.closed = true
  }
}
