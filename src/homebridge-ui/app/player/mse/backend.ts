/**
 * The Built-in player: the browser's own media element, fed the fragmented MP4 the server sends
 * through Media Source Extensions, by whichever way the probe found (a Worker's handle, the source
 * as srcObject, or a blob: URL). The element shows the pictures itself; this keeps it at the live
 * edge, lets go of what it has played, and tells the client which picture is on screen. The sound
 * comes as PCM, as for the Compatibility view, so the meter and the mute button work the same.
 */
import type { PreviewSoundFormat, SoundCodec } from '../../../protocol.js'
import type { Backend, BackendEvents } from '../backend.js'
import type { MseRoute } from './probe.js'
import type { FromSourceWorker, ToSourceWorker } from './protocol.js'

import { decodeS16le } from '../sound.js'
import { SourceFeeder } from './feeder.js'
import { mp4MimeType } from './mp4.js'
import { mseRoute, PROBE_MS } from './probe.js'

/** How far behind the newest picture the element may play before it jumps ahead. */
export const LIVE_LAG_S = 0.6
/** How much played video to keep, and how often to let go of the rest. */
const KEEP_S = 4
const TRIM_EVERY_S = 4
/** How often to look for a new picture where the element has no callback for each one. */
const POLL_MS = 20

export interface MseOptions {
  route?: () => Promise<MseRoute | undefined>
  createWorker?: () => Worker
  MediaSource?: typeof MediaSource
  createObjectURL?: (source: MediaSource) => string
  revokeObjectURL?: (url: string) => void
}

/** Where the fragments go: a MediaSource in a Worker, or one on the page. */
interface Feed {
  opened: Promise<void>
  source: (type: string) => void
  append: (n: number, data: ArrayBuffer) => void
  trim: (before: number) => void
  close: () => void
}

interface FeedEvents {
  appended: (n: number, end: number) => void
  error: (message: string) => void
}

function workerFeed(video: HTMLVideoElement, events: FeedEvents, createWorker: () => Worker): Feed {
  const worker = createWorker()
  const post = (message: ToSourceWorker, transfer: Array<Transferable> = []) => worker.postMessage(message, transfer)
  const opened = new Promise<void>((resolve, reject) => {
    worker.addEventListener('message', (event: MessageEvent<FromSourceWorker>) => {
      const message = event.data
      switch (message.t) {
        case 'handle':
          (video as unknown as { srcObject: MediaSourceHandle }).srcObject = message.handle
          break
        case 'opened':
          resolve()
          break
        case 'appended':
          events.appended(message.n, message.end)
          break
        case 'error':
          reject(new Error(message.message))
          events.error(message.message)
          break
      }
    })
    worker.addEventListener('error', (event) => {
      reject(new Error(event.message || 'The player could not be loaded.'))
    })
  })
  post({ t: 'open' })
  return {
    opened,
    source: type => post({ t: 'source', type }),
    append: (n, data) => post({ t: 'append', n, data }, [data]),
    trim: before => post({ t: 'trim', before }),
    close: () => {
      post({ t: 'close' })
      worker.terminate()
    },
  }
}

function pageFeed(video: HTMLVideoElement, route: 'src-object' | 'blob-url', events: FeedEvents, options: MseOptions): Feed {
  const scope = globalThis as unknown as { MediaSource?: typeof MediaSource, ManagedMediaSource?: typeof MediaSource }
  const Source = options.MediaSource ?? scope.ManagedMediaSource ?? scope.MediaSource!
  const source = new Source()
  const feeder = new SourceFeeder(source, events)
  let url: string | undefined
  const opened = new Promise<void>((resolve) => {
    source.addEventListener('sourceopen', () => resolve(), { once: true })
  })
  if (route === 'src-object') {
    (video as unknown as { srcObject: MediaSource }).srcObject = source
  } else {
    url = (options.createObjectURL ?? (attached => URL.createObjectURL(attached)))(source)
    video.src = url
  }
  return {
    opened,
    source: type => feeder.open(type),
    append: (n, data) => feeder.append(n, data),
    trim: before => feeder.trim(before),
    close: () => {
      if (url) {
        (options.revokeObjectURL ?? (given => URL.revokeObjectURL(given)))(url)
      }
    },
  }
}

export class MseBackend implements Backend {
  private feed?: Feed
  private type?: string
  /** The fragments in the buffer: their number and where they start and end, in seconds. */
  private fragments: Array<{ n: number, start: number, end: number }> = []
  private lastShown = 0
  private trimmedTo = 0
  private sampleRate?: number
  private closed = false
  private watching?: number
  private polling?: ReturnType<typeof setInterval>

  constructor(private readonly element: HTMLVideoElement | undefined, private readonly events: BackendEvents, private readonly options: MseOptions = {}) {}

  async load(): Promise<{ sound: Array<SoundCodec> }> {
    const video = this.element
    if (!video) {
      throw new Error('There is no media element to play in.')
    }
    const route = await (this.options.route ?? mseRoute)()
    if (!route) {
      throw new Error('This page cannot feed a media element.')
    }
    video.muted = true
    video.playsInline = true
    // Safari plays a ManagedMediaSource only where AirPlay is turned off or offered another way.
    video.disableRemotePlayback = true
    const events: FeedEvents = {
      appended: (n, end) => this.appended(n, end),
      error: message => !this.closed && this.events.error('video', message),
    }
    this.feed = route === 'worker'
      ? workerFeed(video, events, this.options.createWorker ?? (() => new Worker(new URL('./source.worker.ts', import.meta.url), { type: 'module' })))
      : pageFeed(video, route, events, this.options)
    let timer: ReturnType<typeof setTimeout> | undefined
    const failed = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(reject, PROBE_MS * 2, new Error('The media element did not open the source.'))
      video.addEventListener('error', () => reject(new Error(video.error?.message || 'The media element failed.')), { once: true })
    })
    try {
      await Promise.race([this.feed.opened, failed])
    } finally {
      clearTimeout(timer)
    }
    this.watch()
    // The sound comes as PCM, beside the video.
    return { sound: [] }
  }

  video(n: number, _key: boolean, data: ArrayBuffer): void {
    if (!this.feed || this.closed) {
      return
    }
    if (!this.type) {
      const type = mp4MimeType(new Uint8Array(data))
      if (!type) {
        // Not the first fragment: the init segment comes with it.
        return
      }
      const Source = this.options.MediaSource ?? (globalThis as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ?? globalThis.MediaSource
      if (!Source.isTypeSupported(type)) {
        this.events.error('video', `This browser cannot play ${type.replace(/^.*codecs="([^"]+)".*$/, '$1')}.`)
        return
      }
      this.type = type
      this.feed.source(type)
    }
    this.feed.append(n, data)
  }

  soundFormat(format: PreviewSoundFormat): void {
    this.sampleRate = format.codec === 'pcm' ? format.sampleRate : undefined
  }

  sound(): void {}

  pcm(data: ArrayBuffer): void {
    if (this.sampleRate) {
      this.events.audio(decodeS16le(new Uint8Array(data)), this.sampleRate)
    }
  }

  dropped(): number {
    return this.element?.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0
  }

  close(): void {
    this.closed = true
    const video = this.element
    if (this.watching !== undefined && video?.cancelVideoFrameCallback) {
      video.cancelVideoFrameCallback(this.watching)
    }
    clearInterval(this.polling)
    this.feed?.close()
    if (video) {
      video.pause()
      video.srcObject = null
      video.removeAttribute('src')
      video.load()
    }
  }

  private appended(n: number, end: number): void {
    const video = this.element
    if (this.closed || !video) {
      return
    }
    const start = this.fragments.at(-1)?.end ?? 0
    this.fragments.push({ n, start, end })
    if (video.paused) {
      void video.play().catch(() => {})
    }
    if (end - video.currentTime > LIVE_LAG_S) {
      // Fallen behind, while loading or after a stall: go to the newest picture.
      video.currentTime = start
    }
    const played = video.currentTime
    if (played - KEEP_S > this.trimmedTo + TRIM_EVERY_S) {
      this.trimmedTo = played - KEEP_S
      this.feed?.trim(this.trimmedTo)
      this.fragments = this.fragments.filter(fragment => fragment.end > this.trimmedTo)
    }
  }

  /** Follows the pictures the element puts on screen. */
  private watch(): void {
    const video = this.element!
    if (typeof video.requestVideoFrameCallback === 'function') {
      const next = () => {
        this.watching = video.requestVideoFrameCallback((_now, frame) => {
          this.frame(frame.mediaTime, frame.width, frame.height)
          if (!this.closed) {
            next()
          }
        })
      }
      next()
    } else {
      let last = -1
      this.polling = setInterval(() => {
        if (video.currentTime !== last) {
          last = video.currentTime
          this.frame(last, video.videoWidth, video.videoHeight)
        }
      }, POLL_MS)
    }
  }

  private frame(time: number, width: number, height: number): void {
    // The picture on screen is the last fragment that starts at or before its time.
    let shown: number | undefined
    for (const fragment of this.fragments) {
      if (fragment.start > time + 0.001) {
        break
      }
      shown = fragment.n
    }
    if (shown !== undefined && shown !== this.lastShown && !this.closed) {
      this.lastShown = shown
      this.events.shown(shown, { width, height })
    }
  }
}
