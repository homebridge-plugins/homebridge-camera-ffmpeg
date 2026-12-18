// Runs the decoder's Worker in Node with the WebAssembly decoder: the libav.js build in the vendor
// folder, through the polyfill, with the fixture's pictures.
import type { FromWorker, ToWorker } from './workerProtocol.js'

import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AccessUnitSplitter } from '../../server/bitstream.js'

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
    listener({ data: { t: 'init', decoder: 'wasm', width: 160, height: 160 } })
    const [ready] = await next('ready')
    expect(ready).toEqual({ t: 'ready', sound: [] })
    expect(fetched).toEqual([expect.stringMatching(/\/public\/vendor\/libav\/libav-[^/]+\.wasm\.wasm$/)])

    const splitter = new AccessUnitSplitter()
    const units = [...splitter.push(await readFile(new URL('../../server/fixtures/testsrc-aud.h264', import.meta.url))), ...splitter.flush()]
    expect(units[0]!.key).toBe(true)
    units.forEach((unit, i) => listener({ data: { t: 'video', n: i + 1, key: unit.key, data: new Uint8Array(unit.data).buffer } }))
    const frames = await next('frame', units.length) as Array<Extract<FromWorker, { t: 'frame' }>>
    expect(frames[0]).toMatchObject({ n: 1, width: 320, height: 240, bitmap: { width: 160, height: 120 } })
    expect(messages.filter(message => message.t === 'error')).toEqual([])
  }, 30_000)
})
