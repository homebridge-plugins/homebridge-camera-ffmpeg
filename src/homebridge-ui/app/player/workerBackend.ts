/**
 * The players that decode in a Worker: the browser's own WebCodecs, or the same API over libav.js
 * in WebAssembly. Media goes to the Worker as transferred buffers; pictures come back scaled to the
 * canvas, and sound as samples.
 */
import type { PreviewSoundFormat, SoundCodec } from '../../protocol.js'
import type { Backend, BackendEvents } from './backend.js'
import type { DecoderKind, FromWorker, ToWorker, VideoCodec } from './workerProtocol.js'

function defaultWorker(): Worker {
  return new Worker(new URL('./decoder.worker.ts', import.meta.url), { type: 'module' })
}

export class WorkerBackend implements Backend {
  private readonly worker: Worker

  constructor(decoder: DecoderKind, video: VideoCodec, size: { width: number, height: number }, private readonly events: BackendEvents, createWorker: () => Worker = defaultWorker) {
    this.worker = createWorker()
    this.post({ t: 'init', decoder, video, ...size })
  }

  load(): Promise<{ sound: Array<SoundCodec> }> {
    const worker = this.worker
    return new Promise((resolve, reject) => {
      const loading = (event: MessageEvent<FromWorker>) => {
        if (event.data.t === 'ready') {
          worker.removeEventListener('message', loading)
          worker.addEventListener('message', message => this.fromWorker(message.data))
          resolve({ sound: event.data.sound })
        } else if (event.data.t === 'failed') {
          worker.removeEventListener('message', loading)
          reject(new Error(event.data.message))
        }
      }
      worker.addEventListener('message', loading)
      worker.addEventListener('error', event => reject(new Error(event.message || 'The decoder could not be loaded.')))
    })
  }

  video(n: number, key: boolean, data: ArrayBuffer): void {
    this.post({ t: 'video', n, key, data }, [data])
  }

  soundFormat(format: PreviewSoundFormat): void {
    this.post({ t: 'sound-format', format })
  }

  sound(packets: Array<[number, ArrayBuffer]>): void {
    this.post({ t: 'sound', packets }, packets.map(([, data]) => data))
  }

  pcm(data: ArrayBuffer): void {
    this.post({ t: 'pcm', data }, [data])
  }

  close(): void {
    this.post({ t: 'close' })
    this.worker.terminate()
  }

  private post(message: ToWorker, transfer: Array<Transferable> = []): void {
    this.worker.postMessage(message, transfer)
  }

  private fromWorker(message: FromWorker): void {
    switch (message.t) {
      case 'frame': {
        const bitmap = message.bitmap
        this.events.shown(message.n, { width: message.width, height: message.height }, { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() })
        break
      }
      case 'audio':
        this.events.audio(message.samples, message.sampleRate)
        break
      case 'error':
        this.events.error(message.what, message.message)
        break
    }
  }
}
