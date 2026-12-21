import type { ProbeEnvironment } from './probe.js'
import type { FromSourceWorker, ToSourceWorker } from './protocol.js'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SourceFeeder } from './feeder.js'
import { PROBE_MS, PROBE_TYPE, probeInit, probeMse } from './probe.js'

/** What the element does when a source is attached to it. */
type Attach = 'open' | 'blocked' | 'nothing' | 'throws'

class FakeSourceBuffer extends EventTarget {
  updating = false
  mode = 'segments'
  readonly appended: Array<number> = []
  private end = 0
  get buffered() {
    return { length: this.end ? 1 : 0, end: () => this.end }
  }

  appendBuffer(data: ArrayBuffer): void {
    this.updating = true
    this.appended.push(data.byteLength)
    queueMicrotask(() => {
      this.updating = false
      // An init segment alone, as the probe appends, buffers no picture.
      this.dispatchEvent(new Event('updateend'))
    })
  }
}

let supported = true
let inWorkers = false

class FakeMediaSource extends EventTarget {
  static isTypeSupported(type: string): boolean {
    return supported && type === PROBE_TYPE
  }

  static get canConstructInDedicatedWorker(): boolean {
    return inWorkers
  }

  readyState = 'closed'
  readonly buffers: Array<FakeSourceBuffer> = []
  addSourceBuffer(type: string): FakeSourceBuffer {
    if (!FakeMediaSource.isTypeSupported(type)) {
      throw new DOMException('Unsupported', 'NotSupportedError')
    }
    const buffer = new FakeSourceBuffer()
    this.buffers.push(buffer)
    return buffer
  }

  open(): void {
    this.readyState = 'open'
    this.dispatchEvent(new Event('sourceopen'))
  }
}

const urls = new Map<string, unknown>()

class FakeVideo extends EventTarget {
  private source: unknown
  private url = ''
  constructor(private readonly attach: (source: unknown) => void) {
    super()
  }

  get srcObject(): unknown {
    return this.source
  }

  set srcObject(source: unknown) {
    this.source = source
    if (source) {
      this.attach(source)
    }
  }

  get src(): string {
    return this.url
  }

  set src(url: string) {
    this.url = url
    this.attach(urls.get(url))
  }

  removeAttribute(): void {}
  load(): void {}
}

/** Runs what source.worker.ts runs, with the fakes. */
class FakeWorker extends EventTarget {
  terminated = false
  private source = new FakeMediaSource()
  private feeder = new SourceFeeder(this.source as unknown as MediaSource, {
    appended: (n, end) => this.reply({ t: 'appended', n, end }),
    error: message => this.reply({ t: 'error', message }),
  })

  postMessage(message: ToSourceWorker): void {
    if (message.t === 'open') {
      this.source.addEventListener('sourceopen', () => this.reply({ t: 'opened' }))
      this.reply({ t: 'handle', handle: { source: this.source } as unknown as MediaSourceHandle })
    } else if (message.t === 'source') {
      this.feeder.open(message.type)
    } else if (message.t === 'append') {
      this.feeder.append(message.n, message.key, message.data)
    }
  }

  reply(message: FromSourceWorker): void {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: message })))
  }

  terminate(): void {
    this.terminated = true
  }
}

describe('the Built-in player\'s probe', () => {
  let policy: EventTarget
  let videos: Array<FakeVideo>
  let workers: Array<FakeWorker>
  let revoked: Array<string>

  /** Each way of attaching does what `attaches` says, in the probe's order. */
  function environment(attaches: { worker?: Attach, srcObject?: Attach, blob?: Attach }, managed = false): ProbeEnvironment {
    const act = (how: Attach | undefined, open: () => void) => {
      switch (how) {
        case 'open':
          queueMicrotask(open)
          break
        case 'blocked':
          queueMicrotask(() => policy.dispatchEvent(new Event('securitypolicyviolation')))
          break
        case 'throws':
          throw new TypeError('The provided value is not of type \'(MediaSourceHandle or MediaStream)\'.')
      }
    }
    return {
      MediaSource: managed ? undefined : FakeMediaSource as unknown as typeof MediaSource,
      ManagedMediaSource: managed ? FakeMediaSource as unknown as typeof MediaSource : undefined,
      createVideo: () => {
        const video = new FakeVideo((attached) => {
          const handle = attached as { source?: FakeMediaSource }
          if (handle.source) {
            act(attaches.worker, () => handle.source!.open())
          } else if (typeof attached === 'object' && attached instanceof FakeMediaSource && !urls.size) {
            act(attaches.srcObject, () => attached.open())
          } else {
            act(attaches.blob, () => (attached as FakeMediaSource).open())
          }
        })
        videos.push(video)
        return video as unknown as HTMLVideoElement
      },
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker as unknown as Worker
      },
      createObjectURL: (source) => {
        urls.set('blob:1', source)
        return 'blob:1'
      },
      revokeObjectURL: (url) => {
        urls.delete(url)
        revoked.push(url)
      },
      policy,
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    policy = new EventTarget()
    videos = []
    workers = []
    revoked = []
    supported = true
    inWorkers = false
    urls.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('carries an init segment of the type it asks for', () => {
    const init = new Uint8Array(probeInit())
    expect(new TextDecoder().decode(init.subarray(4, 8))).toBe('ftyp')
    expect(init.length).toBeLessThan(1024)
  })

  it('passes with a Worker\'s handle first, where the browser has one, and lets the Worker go', async () => {
    inWorkers = true
    expect(await probeMse(environment({ worker: 'open' }))).toBe('worker')
    expect(videos).toHaveLength(1)
    expect(workers.map(worker => worker.terminated)).toEqual([true])
  })

  it('passes with the MediaSource itself as srcObject, Safari\'s ManagedMediaSource first', async () => {
    expect(await probeMse(environment({ srcObject: 'open' }, true))).toBe('src-object')
    expect(workers).toEqual([])
  })

  it('passes with a blob: URL where srcObject takes no MediaSource, and gives the URL back', async () => {
    expect(await probeMse(environment({ srcObject: 'throws', blob: 'open' }))).toBe('blob-url')
    expect(revoked).toEqual(['blob:1'])
  })

  it('fails at once when the content policy blocks every way, as Homebridge UI 5.30.2 does', async () => {
    inWorkers = true
    // No time passes: the policy's violation events end each attempt.
    expect(await probeMse(environment({ worker: 'blocked', srcObject: 'throws', blob: 'blocked' }))).toBeUndefined()
    expect(videos).toHaveLength(3)
    expect(workers.map(worker => worker.terminated)).toEqual([true])
  })

  it('fails without touching an element when the browser cannot play the init segment\'s codec', async () => {
    supported = false
    expect(await probeMse(environment({ srcObject: 'open', blob: 'open' }))).toBeUndefined()
    expect(videos).toEqual([])
  })

  it('gives each way a second to open the source, then fails', async () => {
    inWorkers = true
    let answer: string | undefined = 'pending'
    void probeMse(environment({ worker: 'nothing', srcObject: 'nothing', blob: 'nothing' })).then((route) => {
      answer = route
    })
    await vi.advanceTimersByTimeAsync(PROBE_MS * 3 - 10)
    expect(answer).toBe('pending')
    await vi.advanceTimersByTimeAsync(20)
    expect(answer).toBeUndefined()
  })
})
