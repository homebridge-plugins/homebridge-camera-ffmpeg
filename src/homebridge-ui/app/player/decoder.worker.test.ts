// Runs the decoder's Worker in Node with the WebAssembly decoder: the libav.js build in the vendor
// folder, through the polyfill, with the fixture's pictures.
import type { FromWorker, ToWorker } from './workerProtocol.js'

import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AccessUnitSplitter, MatroskaSoundReader } from '../../server/bitstream.js'
import { packetFormat } from '../../server/preview.js'
import { peakDb } from './sound.js'

vi.mock('./vendor.js', async importOriginal => ({
  ...await importOriginal<typeof import('./vendor.js')>(),
  // From this folder in the sources, not from assets/ in the build.
  LIBAV_FOLDER: '../../public/vendor/libav/',
}))

describe('the decoder\'s worker', () => {
  const messages: Array<FromWorker> = []
  let listener: (event: { data: ToWorker }) => void
  const fetched: Array<string> = []

  function next(t: FromWorker['t'], count = 1): Promise<Array<FromWorker>> {
    return vi.waitFor(() => {
      const found = messages.filter(message => message.t === t)
      if (found.length < count) {
        throw new Error(`${found.length} of ${count} ${t}: ${JSON.stringify(messages.filter(message => message.t !== t).slice(-2))}`)
      }
      return found
    }, { timeout: 15_000, interval: 20 })
  }

  beforeAll(async () => {
    vi.stubGlobal('self', {
      postMessage: (message: FromWorker) => messages.push(message),
      addEventListener: (_type: string, added: typeof listener) => {
        listener = added
      },
      close: () => {},
    })
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url)
      return new Response(await readFile(new URL(url)))
    })
    vi.stubGlobal('ImageData', class {
      readonly data: Uint8ClampedArray
      readonly width: number
      readonly height: number
      constructor(...args: [number, number] | [Uint8ClampedArray, number, number]) {
        [this.data, this.width, this.height] = typeof args[0] === 'number'
          ? [new Uint8ClampedArray(args[0] * args[1] * 4), args[0], args[1]]
          : args as [Uint8ClampedArray, number, number]
      }
    })
    vi.stubGlobal('DOMRect', class Rect {
      static fromRect(rect: { x?: number, y?: number, width?: number, height?: number } = {}) {
        return new Rect(rect.x, rect.y, rect.width, rect.height)
      }

      constructor(readonly x = 0, readonly y = 0, readonly width = 0, readonly height = 0) {}
      get left() {
        return this.x
      }

      get top() {
        return this.y
      }

      get right() {
        return this.x + this.width
      }

      get bottom() {
        return this.y + this.height
      }
    })
    vi.stubGlobal('createImageBitmap', async (image: { width: number, height: number }) => ({ width: image.width, height: image.height, close: () => {} }))
    await import('./decoder.worker.js')
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('loads the WebAssembly decoder from the vendor folder and decodes H.264 into pictures that fit', async () => {
    listener({ data: { t: 'init', decoder: 'wasm', video: 'h264', width: 160, height: 160 } })
    const [ready] = await next('ready')
    expect(ready).toEqual({ t: 'ready', sound: ['opus', 'aac', 'g711'] })
    expect(fetched).toEqual([expect.stringMatching(/\/public\/vendor\/libav\/libav-[^/]+\.wasm\.wasm$/)])

    const splitter = new AccessUnitSplitter()
    const units = [...splitter.push(await readFile(new URL('../../server/fixtures/testsrc-aud.h264', import.meta.url))), ...splitter.flush()]
    expect(units[0]!.key).toBe(true)
    units.forEach((unit, i) => listener({ data: { t: 'video', n: i + 1, key: unit.key, data: new Uint8Array(unit.data).buffer } }))
    const frames = await next('frame', units.length) as Array<Extract<FromWorker, { t: 'frame' }>>
    expect(frames[0]).toMatchObject({ n: 1, width: 320, height: 240, bitmap: { width: 160, height: 120 } })
    expect(messages.filter(message => message.t === 'error')).toEqual([])
  }, 30_000)

  it('decodes H.265 when asked to, with the same build', async () => {
    messages.length = 0
    listener({ data: { t: 'init', decoder: 'wasm', video: 'h265', width: 160, height: 160 } })
    expect(await next('ready')).toEqual([{ t: 'ready', sound: ['opus', 'aac', 'g711'] }])
    const splitter = new AccessUnitSplitter(undefined, 'h265')
    const units = [...splitter.push(await readFile(new URL('../../server/fixtures/testsrc-aud.hevc', import.meta.url))), ...splitter.flush()]
    expect(units).toHaveLength(10)
    units.forEach((unit, i) => listener({ data: { t: 'video', n: i + 1, key: unit.key, data: new Uint8Array(unit.data).buffer } }))
    const frames = await next('frame', units.length) as Array<Extract<FromWorker, { t: 'frame' }>>
    expect(frames.map(frame => frame.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(frames[0]).toMatchObject({ width: 320, height: 240, bitmap: { width: 160, height: 120 } })
    expect(messages.filter(message => message.t === 'error')).toEqual([])
  }, 30_000)

  async function hear(fixture: string): Promise<{ rate: number, samples: number, peak: number }> {
    messages.length = 0
    const reader = new MatroskaSoundReader()
    const packets = reader.push(await readFile(new URL(`../../server/fixtures/${fixture}`, import.meta.url)))
    const format = packetFormat(reader.track!, ['opus', 'aac', 'g711'])!
    listener({ data: { t: 'sound-format', format } })
    listener({ data: { t: 'sound', packets: packets.map(packet => [packet.ms, new Uint8Array(packet.data).buffer]) } })
    await vi.waitFor(() => {
      const heard = messages.filter(message => message.t === 'audio').reduce((total, message) => total + message.samples.length, 0)
      if (heard < 4000) {
        throw new Error(`${heard} samples: ${JSON.stringify(messages.filter(message => message.t !== 'audio'))}`)
      }
    }, { timeout: 10_000, interval: 20 })
    const audio = messages.filter(message => message.t === 'audio') as Array<Extract<FromWorker, { t: 'audio' }>>
    const all = new Float32Array(audio.reduce((total, message) => total + message.samples.length, 0))
    let offset = 0
    for (const message of audio) {
      all.set(message.samples, offset)
      offset += message.samples.length
    }
    expect(messages.filter(message => message.t === 'error')).toEqual([])
    return { rate: audio[0]!.sampleRate, samples: all.length, peak: Math.round(peakDb(all)) }
  }

  it('decodes a camera\'s AAC with its configuration', async () => {
    // camera-aac.mka: 16 kHz mono AAC-LC of a sine at -18 dB, 17 packets of 1024 samples.
    expect(await hear('camera-aac.mka')).toMatchObject({ rate: 16000, samples: 17 * 1024 })
  })

  it('decodes Opus, at the rate the decoder gives', async () => {
    // HomeKit asks for 24 kHz; libopus decodes at 48 kHz.
    const heard = await hear('sine-opus.mka')
    expect(heard.rate).toBe(48000)
    expect(heard.peak).toBeGreaterThan(-24)
  })

  it('mixes the channels of stereo Opus into one', async () => {
    // sine-opus-stereo.mka: a sine at -18 dB on the left, silence on the right.
    const heard = await hear('sine-opus-stereo.mka')
    expect(heard.rate).toBe(48000)
    expect(heard.peak).toBeGreaterThanOrEqual(-26)
    expect(heard.peak).toBeLessThanOrEqual(-22)
  })

  it('decodes G.711 by table', async () => {
    expect(await hear('sine-mulaw.mka')).toEqual({ rate: 8000, samples: 4000, peak: -18 })
  })

  it('reads PCM', async () => {
    messages.length = 0
    listener({ data: { t: 'sound-format', format: { codec: 'pcm', sampleRate: 16000, channels: 1 } } })
    listener({ data: { t: 'pcm', data: new Uint8Array([0x00, 0x40, 0x00, 0xC0]).buffer } })
    await next('audio')
    expect(messages[0]).toMatchObject({ t: 'audio', sampleRate: 16000, samples: new Float32Array([0.5, -0.5]) })
  })
})
