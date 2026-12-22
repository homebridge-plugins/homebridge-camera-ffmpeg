// @vitest-environment happy-dom
import type { PreviewEvent } from '../../protocol.js'
import type { Host } from '../host.js'
import type { SoundContext } from './audio.js'
import type { Picture } from './backend.js'
import type { PlayerOptions } from './client.js'
import type { PlayerEntry } from './players.js'
import type { FromWorker, ToWorker } from './workerProtocol.js'

import { readFileSync } from 'node:fs'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PREVIEW_EVENT, PREVIEW_PATHS } from '../../protocol.js'
import { PreviewPlayer } from './client.js'

class FakeWorker extends EventTarget {
  readonly posted: Array<ToWorker> = []
  terminated = false
  constructor(readonly answer: FromWorker | undefined) {
    super()
  }

  postMessage(message: ToWorker): void {
    this.posted.push(message)
    if (message.t === 'init' && this.answer) {
      queueMicrotask(() => this.reply(this.answer!))
    }
  }

  reply(message: FromWorker): void {
    this.dispatchEvent(new MessageEvent('message', { data: message }))
  }

  terminate(): void {
    this.terminated = true
  }

  videos(): Array<Extract<ToWorker, { t: 'video' }>> {
    return this.posted.filter(message => message.t === 'video')
  }
}

const hardware: PlayerEntry = { name: 'hardware', stream: 'h264', decoder: 'native', probe: async () => true }
const browser: PlayerEntry = { name: 'browser', stream: 'h264', decoder: 'wasm', probe: async () => true }
const compat: PlayerEntry = { name: 'compat', stream: 'jpeg', fallbackOnly: true, probe: async () => true }
const builtin: PlayerEntry = { name: 'builtin', stream: 'fmp4', probe: async () => true }

/** Just enough of a media element and a MediaSource for the Built-in player to play in. */
function mediaElement(plays: (type: string) => boolean = () => true) {
  const sources: Array<Source> = []
  let frame: ((now: number, metadata: { mediaTime: number, width: number, height: number }) => void) | undefined
  class FakeBuffer extends EventTarget {
    updating = false
    mode = 'segments'
    end = 0
    get buffered() {
      return { length: this.end ? 1 : 0, end: () => this.end }
    }

    appendBuffer(): void {
      queueMicrotask(() => {
        this.end += 0.1
        this.dispatchEvent(new Event('updateend'))
      })
    }
  }
  class Source extends EventTarget {
    static isTypeSupported = plays
    readyState = 'closed'
    constructor() {
      super()
      sources.push(this)
    }

    addSourceBuffer(): FakeBuffer {
      return new FakeBuffer()
    }
  }
  class Video extends EventTarget {
    paused = true
    currentTime = 0
    get src(): string {
      return ''
    }

    set src(_url: string) {
      queueMicrotask(() => {
        const source = sources.at(-1)!
        source.readyState = 'open'
        source.dispatchEvent(new Event('sourceopen'))
      })
    }

    async play(): Promise<void> {
      this.paused = false
    }

    pause(): void {}
    removeAttribute(): void {}
    load(): void {}
    requestVideoFrameCallback(callback: typeof frame): number {
      frame = callback
      return 1
    }

    getVideoPlaybackQuality() {
      return { droppedVideoFrames: 2 }
    }
  }
  return {
    video: new Video() as unknown as HTMLVideoElement,
    mse: { route: async () => 'blob-url' as const, MediaSource: Source as unknown as typeof MediaSource, createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} },
    show: (mediaTime: number) => frame?.(0, { mediaTime, width: 160, height: 120 }),
  }
}

function picture(n: number, key: boolean, of = 1): Array<PreviewEvent> {
  return Array.from({ length: of }, (_, i) => ({ id: 'p1', t: 'video', n, key, i, of, at: 0, data: btoa(`${n}:${i}`) }) as PreviewEvent)
}

describe('the preview player', () => {
  let listeners: Array<(data: unknown) => void>
  let requests: Array<[string, unknown]>
  let host: Host
  let workers: Array<FakeWorker>
  let answers: Array<FromWorker | undefined>
  let clock: number
  let player: PreviewPlayer

  function send(...events: Array<PreviewEvent | Array<PreviewEvent>>): void {
    for (const event of events.flat()) {
      listeners.forEach(listener => listener(event))
    }
  }

  function create(players: Array<PlayerEntry> = [hardware, browser], options: PlayerOptions = {}): PreviewPlayer {
    player = new PreviewPlayer(host, document.createElement('canvas'), {
      ...options,
      players: async () => players,
      createWorker: () => {
        const worker = new FakeWorker(answers.shift())
        workers.push(worker)
        return worker as unknown as Worker
      },
      now: () => clock,
      hiddenMs: 1000,
    })
    return player
  }

  function drawn(n: number, worker = workers.at(-1)!): void {
    worker.reply({ t: 'frame', n, bitmap: { width: 320, height: 180, close: () => {} } as unknown as ImageBitmap, width: 1280, height: 720 })
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    listeners = []
    requests = []
    workers = []
    answers = [{ t: 'ready', sound: [] }, { t: 'ready', sound: [] }]
    clock = 0
    host = {
      loadConfig: async () => [],
      cachedAccessoryNames: async () => [],
      runningInDocker: () => false,
      language: async () => undefined,
      pluginVersion: () => undefined,
      pushConfig: async () => {},
      enableSave: () => {},
      showClassicForm: () => {},
      onConfigChanged: () => () => {},
      onReady: () => () => {},
      request: async <T>(path: string, body?: unknown) => {
        requests.push([path, body])
        if (path === PREVIEW_PATHS.start) {
          return { id: 'p1', limitSeconds: 60, maxSeconds: 300, video: 'h264' } as T
        }
        return { running: true, remainingSeconds: 42 } as T
      },
      onEvent: (name, listener) => {
        expect(name).toBe(PREVIEW_EVENT)
        listeners.push(listener)
        return () => {
          listeners = listeners.filter(other => other !== listener)
        }
      },
    }
  })

  afterEach(() => {
    player?.dispose()
    vi.useRealTimers()
  })

  const request = { videoConfig: { source: '-i x' }, mode: 'camera', simulate: 'phone' } as const

  it('plays with the first player that loads, and asks for that player\'s stream', async () => {
    create()
    await player.start(request)
    expect(player.player.value?.name).toBe('hardware')
    expect(player.phase.value).toBe('connecting')
    expect(workers).toHaveLength(1)
    expect(workers[0]!.posted[0]).toMatchObject({ t: 'init', decoder: 'native' })
    expect(requests[0]).toEqual([PREVIEW_PATHS.start, { ...request, stream: 'h264', sound: [] }])
  })

  it('goes on to the next player when one does not load', async () => {
    answers = [{ t: 'failed', message: 'no decoder' }, { t: 'ready', sound: [] }]
    create()
    await player.start(request)
    expect(player.player.value?.name).toBe('browser')
    expect(workers[0]!.terminated).toBe(true)
    expect(workers[1]!.posted[0]).toMatchObject({ t: 'init', decoder: 'wasm' })
    expect(requests.filter(([path]) => path === PREVIEW_PATHS.start)).toHaveLength(1)
  })

  it('says so when no player loads', async () => {
    answers = [{ t: 'failed', message: 'no decoder' }, { t: 'failed', message: 'HTTP 404' }]
    create()
    await player.start(request)
    expect(player.phase.value).toBe('failed')
    expect(player.failure.value).toEqual({ kind: 'no-player', line: 'HTTP 404' })
    expect(requests).toHaveLength(0)
  })

  it('plays the Built-in player\'s fragmented MP4 in the media element, with the sound as PCM', async () => {
    const element = mediaElement()
    create([builtin, browser], { video: element.video, mse: element.mse })
    await player.start(request)
    expect(player.player.value?.name).toBe('builtin')
    expect(requests[0]).toEqual([PREVIEW_PATHS.start, expect.objectContaining({ stream: 'fmp4', sound: [] })])
    expect(workers).toEqual([])
    // happy-dom gives this module an http: URL: the fixture is found from the project's folder.
    const init = readFileSync('src/homebridge-ui/server/fixtures/testsrc.fmp4')
    const first = init.subarray(0, init.indexOf('mdat') + init.readUInt32BE(init.indexOf('mdat') - 4) - 4)
    send({ id: 'p1', t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: first.toString('base64') })
    await vi.waitFor(() => expect(element.video.paused).toBe(false))
    clock += 40
    element.show(0)
    await vi.waitFor(() => expect(player.phase.value).toBe('playing'))
    expect(player.delayMs.value).toBe(40)
    await vi.advanceTimersByTimeAsync(1000)
    expect(player.browserDropped.value).toBe(2)
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.ack, { id: 'p1', shown: 1, keyframesOnly: false }])
  })

  it('goes on to the decoders when the Built-in player cannot play the codec, and still to the Compatibility view', async () => {
    answers = [{ t: 'failed', message: 'HTTP 404' }]
    const element = mediaElement(type => !type.includes('hvc1'))
    create([builtin, browser, compat], { video: element.video, mse: element.mse })
    await player.start(request)
    expect(player.player.value?.name).toBe('builtin')
    const init = readFileSync('src/homebridge-ui/server/fixtures/testsrc-hevc-init.mp4')
    send({ id: 'p1', t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: init.toString('base64') })
    // The H.265 says nothing about the stream: the Browser decoder then fails to load, so on to the end.
    await vi.waitFor(() => expect(player.player.value?.name).toBe('compat'))
    expect(player.compatReason.value).toBe('load')
    expect(player.failure.value).toBeUndefined()
    expect(requests.filter(([path]) => path === PREVIEW_PATHS.start).map(([, body]) => (body as { stream: string }).stream)).toEqual(['fmp4', 'jpeg'])
  })

  it('falls back to the Compatibility view when no decoder loads, and shows its pictures', async () => {
    answers = [{ t: 'failed', message: 'no decoder' }, { t: 'failed', message: 'HTTP 404' }]
    const decoded: Array<string> = []
    create([hardware, browser, compat], {
      decodeJpeg: async (jpeg) => {
        decoded.push(new TextDecoder().decode(jpeg))
        return { image: {} as CanvasImageSource, width: 640, height: 360, close: () => {} } satisfies Picture
      },
    })
    await player.start(request)
    expect(player.player.value?.name).toBe('compat')
    expect(player.compatReason.value).toBe('load')
    expect(workers.every(worker => worker.terminated)).toBe(true)
    expect(requests[0]).toEqual([PREVIEW_PATHS.start, { ...request, stream: 'jpeg', sound: [] }])
    send(picture(1, true), picture(3, true))
    await vi.waitFor(() => expect(player.phase.value).toBe('playing'))
    expect(decoded).toEqual(['1:0', '3:0'])
    expect(player.pictureSize.value).toEqual({ width: 640, height: 360 })
    send({ id: 'p1', t: 'sound-format', format: { codec: 'pcm', sampleRate: 16000, channels: 1 } } as PreviewEvent)
    send({ id: 'p1', t: 'pcm', data: btoa('\u0000\u0040') } as PreviewEvent)
    expect(player.sound.heard.value).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.ack, { id: 'p1', shown: 3, keyframesOnly: false }])
  })

  const hevcFailure: PreviewEvent = { id: 'p1', t: 'end', reason: 'failed', failure: { kind: 'h265', output: ['Codec \'hevc\' (173) is not supported by the bitstream filter'] } }
  const streams = () => requests.filter(([path]) => path === PREVIEW_PATHS.start).map(([, body]) => (body as { stream: string }).stream)
  const inits = () => workers.map(worker => worker.posted[0])

  it('asks again for a camera\'s H.265 as it is, for the Hardware decoder where the browser decodes it', async () => {
    // A secure page whose browser decodes H.265.
    answers = [{ t: 'ready', sound: [] }, { t: 'ready', sound: [] }, { t: 'ready', sound: [] }]
    create([hardware, browser, compat])
    await player.start(request)
    send(hevcFailure)
    await vi.waitFor(() => expect(streams()).toEqual(['h264', 'h265']))
    expect(inits()).toEqual([
      { t: 'init', decoder: 'native', video: 'h264', width: expect.any(Number), height: expect.any(Number) },
      { t: 'init', decoder: 'native', video: 'h265', width: expect.any(Number), height: expect.any(Number) },
    ])
    expect(player.player.value?.name).toBe('hardware')
    send(picture(1, true))
    drawn(1)
    await vi.waitFor(() => expect(player.phase.value).toBe('playing'))
    expect(player.compatReason.value).toBeUndefined()
    expect(player.failure.value).toBeUndefined()
    // A new preview asks for H.264 first again.
    await player.start(request)
    expect(streams().at(-1)).toBe('h264')
  })

  it('plays H.265 with the Browser decoder where the browser\'s own cannot, or the page is not secure', async () => {
    // Secure: the browser's own decoder takes H.264 but says no to H.265.
    answers = [{ t: 'ready', sound: [] }, { t: 'failed', message: 'This decoder cannot decode H.265.' }, { t: 'ready', sound: [] }]
    create([hardware, browser, compat])
    await player.start(request)
    send(hevcFailure)
    await vi.waitFor(() => expect(player.player.value?.name).toBe('browser'))
    expect(inits().map(init => init && 'video' in init ? [init.decoder, init.video] : [])).toEqual([['native', 'h264'], ['native', 'h265'], ['wasm', 'h265']])
    expect(streams()).toEqual(['h264', 'h265'])
    player.stop()

    // Plain HTTP: no Hardware decoder at all.
    workers = []
    requests = []
    answers = [{ t: 'ready', sound: [] }, { t: 'ready', sound: [] }]
    create([browser, compat])
    await player.start(request)
    send(hevcFailure)
    await vi.waitFor(() => expect(streams()).toEqual(['h264', 'h265']))
    expect(player.player.value?.name).toBe('browser')
    expect(inits().map(init => init && 'video' in init ? [init.decoder, init.video] : [])).toEqual([['wasm', 'h264'], ['wasm', 'h265']])
  })

  it('shows the Compatibility view for H.265 when no decoder for it loads', async () => {
    answers = [{ t: 'ready', sound: [] }, { t: 'failed', message: 'This decoder cannot decode H.265.' }]
    create([browser, compat], { decodeJpeg: async () => ({ image: {} as CanvasImageSource, width: 640, height: 360, close: () => {} }) })
    await player.start(request)
    send(hevcFailure)
    await vi.waitFor(() => expect(player.player.value?.name).toBe('compat'))
    expect(player.compatReason.value).toBe('h265')
    expect(player.failure.value).toBeUndefined()
    expect(streams()).toEqual(['h264', 'jpeg'])
    send(picture(1, true))
    await vi.waitFor(() => expect(player.phase.value).toBe('playing'))
  })

  it('switches to the Compatibility view when even keyframes only are too much, and counts its pictures from one', async () => {
    create([hardware, browser, compat], { decodeJpeg: async () => ({ image: {} as CanvasImageSource, width: 640, height: 360, close: () => {} }) })
    await player.start(request)
    send(picture(1, true))
    drawn(1)
    for (let n = 2; n <= 40; n++) {
      clock += 100
      send(picture(n, n === 30))
    }
    expect(player.keyframesOnly.value).toBe(true)
    for (let n = 60; n <= 300 && player.player.value?.name === 'hardware'; n += 30) {
      clock += 1000
      send(picture(n, true))
    }
    await vi.waitFor(() => expect(player.player.value?.name).toBe('compat'))
    expect(player.compatReason.value).toBe('slow')
    expect(player.keyframesOnly.value).toBe(false)
    expect(requests.slice(-2).map(([path, body]) => [path, (body as { stream?: string }).stream])).toEqual([[PREVIEW_PATHS.stop, undefined], [PREVIEW_PATHS.start, 'jpeg']])
    send(picture(1, true))
    await vi.waitFor(() => expect(player.phase.value).toBe('playing'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.ack, { id: 'p1', shown: 1, keyframesOnly: false }])
  })

  it('finds the decoder too slow while no picture comes in, as keyframes only can leave seconds between them', async () => {
    create([hardware, browser, compat], { decodeJpeg: async () => ({ image: {} as CanvasImageSource, width: 640, height: 360, close: () => {} }) })
    await player.start(request)
    send(picture(1, true))
    drawn(1)
    for (let n = 2; n <= 40; n++) {
      clock += 100
      send(picture(n, n === 30))
    }
    expect(player.keyframesOnly.value).toBe(true)
    send(picture(60, true))
    for (let second = 0; second < 8 && player.player.value?.name === 'hardware'; second++) {
      clock += 1000
      await vi.advanceTimersByTimeAsync(1000)
    }
    await vi.waitFor(() => expect(player.player.value?.name).toBe('compat'))
    expect(player.compatReason.value).toBe('slow')
  })

  it('keeps the Compatibility view out of it when a decoder loaded and could not decode the stream', async () => {
    create([browser, compat])
    await player.start(request)
    send(picture(1, true))
    workers[0]!.reply({ t: 'error', what: 'video', message: 'unsupported' })
    await vi.waitFor(() => expect(player.phase.value).toBe('failed'))
    expect(player.failure.value).toEqual({ kind: 'undecodable', line: 'unsupported' })
  })

  it('goes on to the next player, and starts the stream again, when the first cannot decode it', async () => {
    create()
    await player.start(request)
    send(picture(1, true))
    workers[0]!.reply({ t: 'error', what: 'video', message: 'unsupported' })
    await vi.waitFor(() => expect(player.player.value?.name).toBe('browser'))
    expect(requests.map(([path]) => path)).toEqual([PREVIEW_PATHS.start, PREVIEW_PATHS.stop, PREVIEW_PATHS.start])
    expect(workers[0]!.terminated).toBe(true)
  })

  it('goes on to the next player when the first shows nothing at all', async () => {
    create()
    await player.start(request)
    send(picture(1, true), picture(2, false))
    clock += 3000
    await vi.advanceTimersByTimeAsync(3000)
    expect(player.player.value?.name).toBe('hardware')
    clock += 3000
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(() => expect(player.player.value?.name).toBe('browser'))
    expect(requests.filter(([path]) => path === PREVIEW_PATHS.start)).toHaveLength(2)
    expect(workers[0]!.terminated).toBe(true)
    send(picture(1, true))
    expect(workers[1]!.videos().map(video => video.n)).toEqual([1])
  })

  it('fails when no player is left to show a picture', async () => {
    create([browser])
    await player.start(request)
    send(picture(1, true))
    clock += 6000
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(() => expect(player.phase.value).toBe('failed'))
    expect(player.failure.value).toEqual({ kind: 'undecodable', line: 'The decoder showed no picture.' })
  })

  it('blames the stream, not the browser, when every player loaded but none could decode it', async () => {
    answers.push({ t: 'ready', sound: [] })
    create()
    await player.start(request)
    send(picture(1, true))
    workers[0]!.reply({ t: 'error', what: 'video', message: 'unsupported' })
    await vi.waitFor(() => expect(player.player.value?.name).toBe('browser'))
    send(picture(1, true))
    workers[1]!.reply({ t: 'error', what: 'video', message: 'Invalid data found when processing input' })
    await vi.waitFor(() => expect(player.phase.value).toBe('failed'))
    expect(player.failure.value).toEqual({ kind: 'undecodable', line: 'Invalid data found when processing input' })
    await player.start(request)
    expect(player.phase.value).toBe('connecting')
    expect(player.failure.value).toBeUndefined()
  })

  it('joins the pieces of a picture and starts at a keyframe', async () => {
    create()
    await player.start(request)
    send(picture(1, false), picture(2, true, 3), picture(3, false))
    const videos = workers[0]!.videos()
    expect(videos.map(video => [video.n, video.key])).toEqual([[2, true], [3, false]])
    expect(new TextDecoder().decode(videos[0]!.data)).toBe('2:02:12:2')
  })

  it('waits for a keyframe after a picture went missing', async () => {
    create()
    await player.start(request)
    send(picture(1, true), picture(2, false), picture(4, false), picture(5, false), picture(6, true), picture(7, false))
    expect(workers[0]!.videos().map(video => video.n)).toEqual([1, 2, 6, 7])
  })

  it('ignores another preview\'s events', async () => {
    create()
    await player.start(request)
    send({ ...picture(1, true)[0]!, id: 'other' } as PreviewEvent)
    expect(workers[0]!.videos()).toHaveLength(0)
  })

  it('tells the server the newest picture it has shown', async () => {
    create()
    await player.start(request)
    send(picture(1, true), picture(2, false), picture(3, false))
    drawn(2)
    drawn(1)
    expect(player.phase.value).toBe('playing')
    expect(player.pictureSize.value).toEqual({ width: 1280, height: 720 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.ack, { id: 'p1', shown: 2, keyframesOnly: false }])
    expect(player.remainingSeconds.value).toBe(42)
  })

  it('asks for keyframes only when the decoder falls behind, and gives up when even that is too much', async () => {
    create()
    await player.start(request)
    send(picture(1, true))
    drawn(1)
    for (let n = 2; n <= 40; n++) {
      clock += 100
      send(picture(n, n === 30))
    }
    expect(player.keyframesOnly.value).toBe(true)
    expect(requests.at(-1)).toMatchObject([PREVIEW_PATHS.ack, { keyframesOnly: true }])
    for (let n = 60; n <= 300 && player.phase.value === 'playing'; n += 30) {
      clock += 1000
      send(picture(n, true))
    }
    expect(clock).toBeGreaterThan(9000)
    expect(player.phase.value).toBe('failed')
    expect(player.failure.value?.kind).toBe('slow-browser')
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.stop, { id: 'p1' }])
  })

  it('keeps going when the decoder catches up', async () => {
    create()
    await player.start(request)
    for (let n = 1; n <= 60; n++) {
      clock += 33
      send(picture(n, n === 1))
      drawn(n)
    }
    expect(player.keyframesOnly.value).toBe(false)
    expect(player.fps.value).toBeGreaterThan(25)
  })

  it('shows why the server ended the preview', async () => {
    create()
    await player.start(request)
    send({ id: 'p1', t: 'end', reason: 'failed', failure: { kind: 'auth', output: ['401'], host: 'cam:554' } })
    expect(player.phase.value).toBe('failed')
    expect(player.failure.value).toMatchObject({ kind: 'auth', host: 'cam:554' })
    expect(workers[0]!.terminated).toBe(true)
    expect(requests.some(([path]) => path === PREVIEW_PATHS.stop)).toBe(false)
  })

  it('keeps events that come before the answer to the start', async () => {
    let answer!: () => void
    const request0 = host.request
    host.request = async <T>(path: string, body?: unknown) => {
      if (path === PREVIEW_PATHS.start) {
        await new Promise<void>((resolve) => {
          answer = resolve
        })
      }
      return request0<T>(path, body)
    }
    create()
    const starting = player.start(request)
    await vi.waitFor(() => expect(answer).toBeDefined())
    send(picture(1, true))
    answer()
    await starting
    expect(workers[0]!.videos().map(video => video.n)).toEqual([1])
  })

  it('stops the preview, and the server\'s, when asked', async () => {
    create()
    await player.start(request)
    player.stop()
    expect(player.phase.value).toBe('ended')
    expect(player.endReason.value).toBe('stopped')
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.stop, { id: 'p1' }])
    expect(workers[0]!.terminated).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(requests.filter(([path]) => path === PREVIEW_PATHS.ack)).toHaveLength(0)
  })

  it('stops a preview that started after it was stopped', async () => {
    create()
    const starting = player.start(request)
    player.stop()
    await starting
    expect(requests).toHaveLength(0)
    expect(workers.every(worker => worker.terminated)).toBe(true)
    expect(player.phase.value).toBe('ended')
  })

  it('stops a player that was still loading when the preview was stopped', async () => {
    answers = []
    create()
    const starting = player.start(request)
    await vi.waitFor(() => expect(workers).toHaveLength(1))
    player.stop()
    workers[0]!.reply({ t: 'ready', sound: [] })
    await starting
    expect(requests).toHaveLength(0)
    expect(workers[0]!.terminated).toBe(true)
  })

  it('stops when the page stays hidden', async () => {
    create()
    await player.start(request)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(1000)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    expect(player.phase.value).toBe('ended')
    expect(player.endReason.value).toBe('hidden')
  })

  it.each<[string, () => Promise<unknown>, number]>([
    ['the server no longer runs it', async () => ({ running: false, remainingSeconds: 0 }), 1],
    ['three answers in a row fail', async () => Promise.reject(new Error('gone')), 3],
    ['no answer comes at all', async () => new Promise(() => {}), 16],
  ])('ends the preview when %s', async (_, answer, seconds) => {
    create()
    const ask = host.request
    await player.start(request)
    host.request = async <T>(path: string, body?: unknown) => path === PREVIEW_PATHS.ack ? await answer() as T : ask<T>(path, body)
    const wait = async (ms: number): Promise<void> => {
      clock += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    for (let second = 1; second < seconds; second++) {
      await wait(1000)
      expect(player.phase.value).toBe('connecting')
    }
    await wait(1000)
    expect(player.phase.value).toBe('ended')
    expect(player.endReason.value).toBe('lost')
    expect(workers[0]!.terminated).toBe(true)
    // Nothing goes on asking, and the next preview starts with a clean count.
    host.request = ask
    await player.start(request)
    await wait(1000)
    expect(player.phase.value).toBe('connecting')
    expect(player.remainingSeconds.value).toBe(42)
  })

  it('goes on after a failed answer or two', async () => {
    create()
    const ask = host.request
    await player.start(request)
    let beats = 0
    host.request = async <T>(path: string, body?: unknown) => path === PREVIEW_PATHS.ack && ++beats % 3 !== 0 ? Promise.reject(new Error('busy')) : ask<T>(path, body)
    await vi.advanceTimersByTimeAsync(9000)
    expect(beats).toBe(9)
    expect(player.phase.value).toBe('connecting')
  })

  it('hands the sound to the decoder and plays what comes back', async () => {
    create()
    await player.start(request)
    send({ id: 'p1', t: 'sound-format', format: { codec: 'g711', law: 'mu', sampleRate: 8000, channels: 1 } } as PreviewEvent)
    send({ id: 'p1', t: 'sound', packets: [[0, btoa('\u00FF\u0080')], [20, btoa('\u007F')]] } as PreviewEvent)
    send({ id: 'p1', t: 'pcm', data: btoa('\u0000\u0040') } as PreviewEvent)
    expect(player.soundFormat.value).toEqual({ codec: 'g711', law: 'mu', sampleRate: 8000, channels: 1 })
    const sound = workers[0]!.posted.filter(message => message.t !== 'init')
    expect(sound.map(message => message.t)).toEqual(['sound-format', 'sound', 'pcm'])
    const packets = (sound[1] as Extract<ToWorker, { t: 'sound' }>).packets
    expect(packets.map(([ms, data]) => [ms, [...new Uint8Array(data)]])).toEqual([[0, [0xFF, 0x80]], [20, [0x7F]]])
    expect([...new Uint8Array((sound[2] as Extract<ToWorker, { t: 'pcm' }>).data)]).toEqual([0x00, 0x40])
    workers[0]!.reply({ t: 'audio', samples: new Float32Array(800).fill(0.5), sampleRate: 8000 })
    expect(player.sound.heard.value).toBe(true)
    expect(player.sound.level.value).toBeCloseTo(-6.02, 1)
    workers[0]!.reply({ t: 'error', what: 'sound', message: 'Decoder closed' })
    expect(player.soundError.value).toBe('Decoder closed')
    expect(player.phase.value).toBe('connecting')
  })

  it('says so when the browser cannot play the sound it decoded', async () => {
    player = new PreviewPlayer(host, document.createElement('canvas'), {
      players: async () => [browser],
      createWorker: () => {
        const worker = new FakeWorker(answers.shift())
        workers.push(worker)
        return worker as unknown as Worker
      },
      now: () => clock,
      sound: {
        createContext: () => ({
          state: 'running',
          currentTime: 0,
          resume: async () => {},
          close: async () => {},
          createBuffer: () => {
            throw new Error('The sample rate is not supported.')
          },
        }) as unknown as SoundContext,
      },
    })
    await player.start(request)
    send({ id: 'p1', t: 'sound-format', format: { codec: 'g711', law: 'a', sampleRate: 8000, channels: 1 } } as PreviewEvent)
    player.sound.setMuted(false)
    workers[0]!.reply({ t: 'audio', samples: new Float32Array(160).fill(0.25), sampleRate: 8000 })
    expect(player.soundError.value).toBe('The sample rate is not supported.')
    expect(player.sound.level.value).toBeCloseTo(-12.04, 1)
  })

  it('starts each preview with the meter at rest', async () => {
    create()
    await player.start(request)
    send({ id: 'p1', t: 'sound-format', format: { codec: 'pcm', sampleRate: 16000, channels: 1 } } as PreviewEvent)
    workers[0]!.reply({ t: 'audio', samples: new Float32Array(10).fill(1), sampleRate: 16000 })
    await player.start(request)
    expect(player.soundFormat.value).toBeUndefined()
    expect(player.sound.heard.value).toBe(false)
  })

  it('extends the preview', async () => {
    create()
    await player.start(request)
    await player.extend()
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.extend, { id: 'p1' }])
    expect(player.remainingSeconds.value).toBe(42)
  })
})
