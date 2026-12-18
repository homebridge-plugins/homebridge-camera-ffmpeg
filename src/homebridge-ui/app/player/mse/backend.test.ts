import type { BackendEvents } from '../backend.js'
import type { FromSourceWorker, ToSourceWorker } from './protocol.js'

import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { Mp4FragmentSplitter } from '../../../server/bitstream.js'
import { LIVE_JUMP_S, MseBackend } from './backend.js'

const fixture = (name: string) => readFileSync(new URL(`../../../server/fixtures/${name}`, import.meta.url))

/** The fixture's 20 fragments of 160 x 120 at 10 fps, the first with the init segment. */
function fragments(): Array<{ n: number, key: boolean, data: ArrayBuffer }> {
  const splitter = new Mp4FragmentSplitter()
  return splitter.push(fixture('testsrc.fmp4')).map((unit, i) => ({ n: i + 1, key: unit.key, data: new Uint8Array(unit.data).buffer }))
}

/** A source buffer where each append adds a tenth of a second. */
class FakeSourceBuffer extends EventTarget {
  updating = false
  mode = 'segments'
  readonly log: Array<string> = []
  private end = 0
  get buffered() {
    return { length: this.end ? 1 : 0, start: () => 0, end: () => this.end }
  }

  appendBuffer(): void {
    this.updating = true
    this.log.push('append')
    queueMicrotask(() => {
      this.end = Math.round((this.end + 0.1) * 10) / 10
      this.updating = false
      this.dispatchEvent(new Event('updateend'))
    })
  }

  remove(_start: number, end: number): void {
    this.updating = true
    this.log.push(`remove ${end}`)
    queueMicrotask(() => {
      this.updating = false
      this.dispatchEvent(new Event('updateend'))
    })
  }
}

class FakeMediaSource extends EventTarget {
  static isTypeSupported(type: string): boolean {
    return type.includes('avc1')
  }

  readyState = 'closed'
  buffer?: FakeSourceBuffer
  type?: string
  addSourceBuffer(type: string): FakeSourceBuffer {
    this.type = type
    this.buffer = new FakeSourceBuffer()
    return this.buffer
  }

  open(): void {
    this.readyState = 'open'
    this.dispatchEvent(new Event('sourceopen'))
  }
}

const sources = new Map<string, FakeMediaSource>()

class FakeVideo extends EventTarget {
  muted = false
  playsInline = false
  disableRemotePlayback = false
  paused = true
  currentTime = 0
  playbackRate = 1
  videoWidth = 160
  videoHeight = 120
  error = null
  released = false
  attached?: unknown
  frameCallback?: (now: number, frame: { mediaTime: number, width: number, height: number }) => void
  set srcObject(source: unknown) {
    this.attached = source
    const opens = (source as { open?: () => void } | null)?.open
    if (opens) {
      queueMicrotask(() => opens.call(source))
    }
  }

  get srcObject(): unknown {
    return this.attached
  }

  set src(url: string) {
    const source = sources.get(url)
    queueMicrotask(() => source?.open())
  }

  get src(): string {
    return ''
  }

  async play(): Promise<void> {
    this.paused = false
  }

  pause(): void {
    this.paused = true
  }

  removeAttribute(): void {}
  load(): void {
    this.released = true
  }

  requestVideoFrameCallback(callback: FakeVideo['frameCallback']): number {
    this.frameCallback = callback
    return 7
  }

  cancelVideoFrameCallback(): void {
    this.frameCallback = undefined
  }

  getVideoPlaybackQuality() {
    return { droppedVideoFrames: 3 }
  }

  /** The element puts the picture at `mediaTime` on screen. */
  show(mediaTime: number): void {
    this.frameCallback?.(0, { mediaTime, width: 160, height: 120 })
  }
}

function setUp(route: 'blob-url' | 'src-object' | 'worker' | undefined) {
  const video = new FakeVideo()
  const shown: Array<number> = []
  const errors: Array<string> = []
  const audio: Array<[number, number]> = []
  const unsupported: Array<string> = []
  const events: BackendEvents = {
    shown: n => shown.push(n),
    audio: (samples, rate) => audio.push([samples.length, rate]),
    error: (_what, message) => errors.push(message),
    unsupported: message => unsupported.push(message),
  }
  const created: Array<FakeMediaSource> = []
  const worker = new FakeWorker()
  const backend = new MseBackend(video as unknown as HTMLVideoElement, events, {
    route: async () => route,
    MediaSource: class extends FakeMediaSource {
      constructor() {
        super()
        created.push(this)
      }
    } as unknown as typeof MediaSource,
    createObjectURL: (created) => {
      sources.set('blob:preview', created as unknown as FakeMediaSource)
      return 'blob:preview'
    },
    revokeObjectURL: url => sources.delete(url),
    createWorker: () => worker as unknown as Worker,
  })
  return { video, shown, errors, audio, unsupported, backend, source: () => created[0]!, worker }
}

/** The Worker's side, with a fake MediaSource of its own. */
class FakeWorker extends EventTarget {
  readonly posted: Array<ToSourceWorker> = []
  terminated = false
  readonly source = new FakeMediaSource()
  postMessage(message: ToSourceWorker): void {
    this.posted.push(message)
    if (message.t === 'open') {
      this.source.addEventListener('sourceopen', () => this.reply({ t: 'opened' }))
      this.reply({ t: 'handle', handle: this.source as unknown as MediaSourceHandle })
    } else if (message.t === 'append') {
      this.reply({ t: 'appended', n: message.n, end: message.n / 10 })
    }
  }

  reply(message: FromSourceWorker): void {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: message })))
  }

  terminate(): void {
    this.terminated = true
  }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5))

describe('the Built-in player', () => {
  it('plays fragmented MP4 in the media element through a blob: URL, and says which picture is on screen', async () => {
    const { video, shown, backend, source } = setUp('blob-url')
    expect(await backend.load()).toEqual({ sound: [] })
    expect(video).toMatchObject({ muted: true, playsInline: true, disableRemotePlayback: true })
    for (const fragment of fragments().slice(0, 3)) {
      backend.video(fragment.n, fragment.key, fragment.data)
    }
    await settle()
    expect(source().type).toBe('video/mp4; codecs="avc1.42C00A"')
    expect(source().buffer!.log).toEqual(['append', 'append', 'append'])
    expect(video.paused).toBe(false)
    video.show(0)
    video.show(0.1)
    video.show(0.12)
    video.show(0.2)
    expect(shown).toEqual([1, 2, 3])
    expect(backend.dropped()).toBe(3)
  })

  it('plays a little faster when behind the newest picture, and jumps to it after a stall', async () => {
    const { video, backend } = setUp('blob-url')
    await backend.load()
    const all = fragments()
    // Four pictures of a tenth of a second while the element stood at 0.
    for (const fragment of all.slice(0, 4)) {
      backend.video(fragment.n, fragment.key, fragment.data)
      await settle()
    }
    expect(video.playbackRate).toBe(1.1)
    expect(video.currentTime).toBe(0)
    video.currentTime = 0.4
    backend.video(5, false, all[4].data)
    await settle()
    expect(video.playbackRate).toBe(1)
    video.currentTime = 0
    for (const fragment of all.slice(5, 16)) {
      backend.video(fragment.n, fragment.key, fragment.data)
      await settle()
    }
    // 1.6 s behind: on to the newest picture, at 1.5 s.
    expect(LIVE_JUMP_S).toBeLessThan(1.6)
    expect(video.currentTime).toBe(1.5)
  })

  it('lets go of what it has played up to the keyframe the picture on screen needs, never past it', async () => {
    const { video, backend, source } = setUp('blob-url')
    await backend.load()
    const all = fragments()
    for (let n = 1; n <= 60; n++) {
      // A keyframe every tenth picture, as in the fixture.
      backend.video(n, all[(n - 1) % 20].key, all[(n - 1) % 20].data)
      await settle()
      video.currentTime = n / 10 - 0.05
    }
    // The keyframes start at 0, 1, 2 … s; the first that is more than 4 s on is at 5 s.
    expect(source().buffer!.log.filter(entry => entry.startsWith('remove'))).toEqual(['remove 4.99'])
  })

  it('says when the browser cannot play the stream\'s codec, as a player that cannot take it at all', async () => {
    const { backend, errors, source, unsupported } = setUp('src-object')
    await backend.load()
    backend.video(1, true, new Uint8Array(fixture('testsrc-hevc-init.mp4')).buffer)
    expect(unsupported).toEqual(['This browser cannot play hvc1.1.6.L60.90.'])
    expect(errors).toEqual([])
    expect(source().buffer).toBeUndefined()
  })

  it('hands the fragments to a Worker that owns the source, where the probe found that way', async () => {
    const { video, worker, backend, shown } = setUp('worker')
    await backend.load()
    expect(video.srcObject).toBe(worker.source)
    for (const fragment of fragments().slice(0, 2)) {
      backend.video(fragment.n, fragment.key, fragment.data)
    }
    await settle()
    expect(worker.posted.map(message => message.t)).toEqual(['open', 'source', 'append', 'append'])
    video.show(0.15)
    expect(shown).toEqual([2])
    backend.close()
    expect(worker.posted.at(-1)).toEqual({ t: 'close' })
    expect(worker.terminated).toBe(true)
    expect(video.released).toBe(true)
  })

  it('plays the sound as the PCM the server sends', async () => {
    const { backend, audio } = setUp('blob-url')
    await backend.load()
    backend.pcm(new ArrayBuffer(4))
    backend.soundFormat({ codec: 'pcm', sampleRate: 16000, channels: 1 })
    backend.pcm(new ArrayBuffer(640))
    expect(audio).toEqual([[320, 16000]])
  })

  it('does not load where the probe found no way, or the page has no element', async () => {
    await expect(setUp(undefined).backend.load()).rejects.toThrow('This page cannot feed a media element.')
    const events = { shown: vi.fn(), audio: vi.fn(), error: vi.fn() }
    await expect(new MseBackend(undefined, events).load()).rejects.toThrow('There is no media element to play in.')
  })
})
