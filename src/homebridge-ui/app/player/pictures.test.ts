import type { BackendEvents, Picture } from './backend.js'

import { describe, expect, it, vi } from 'vitest'

import { PictureBackend } from './pictures.js'

function picture(width: number): Picture & { closed: boolean } {
  const made = { image: {} as CanvasImageSource, width, height: width / 2, closed: false, close: () => {
    made.closed = true
  } }
  return made
}

function backend(decode: (jpeg: ArrayBuffer) => Promise<Picture>) {
  const events = { shown: vi.fn(), audio: vi.fn(), error: vi.fn() } satisfies BackendEvents
  return { events, player: new PictureBackend(events, decode) }
}

describe('the Compatibility view', () => {
  it('decodes nothing but pictures, and takes its sound as PCM', async () => {
    const { player } = backend(async () => picture(640))
    expect(await player.load()).toEqual({ sound: [] })
  })

  it('hands on each picture once decoded, and leaves out one that comes after a newer one', async () => {
    const pictures = [picture(640), picture(640), picture(640)]
    const pending: Array<(made: Picture) => void> = []
    const { events, player } = backend(() => new Promise(resolve => pending.push(resolve)))
    player.video(1, true, new ArrayBuffer(4))
    player.video(2, true, new ArrayBuffer(4))
    player.video(3, true, new ArrayBuffer(4))
    pending[0]!(pictures[0]!)
    pending[2]!(pictures[2]!)
    pending[1]!(pictures[1]!)
    await vi.waitFor(() => expect(pictures[1]!.closed).toBe(true))
    expect(events.shown.mock.calls.map(([n, size]) => [n, size])).toEqual([[1, { width: 640, height: 320 }], [3, { width: 640, height: 320 }]])
    expect(events.shown.mock.calls[1]![2]).toBe(pictures[2])
  })

  it('says so when a picture cannot be decoded', async () => {
    const { events, player } = backend(async () => {
      throw new Error('The source image could not be decoded.')
    })
    player.video(1, true, new ArrayBuffer(4))
    await vi.waitFor(() => expect(events.error).toHaveBeenCalledWith('video', 'The source image could not be decoded.'))
  })

  it('plays the PCM at the rate the server says', () => {
    const { events, player } = backend(async () => picture(640))
    player.soundFormat({ codec: 'pcm', sampleRate: 8000, channels: 1 })
    player.pcm(new Int16Array([0x4000, -0x8000]).buffer)
    expect(events.audio).toHaveBeenCalledWith(new Float32Array([0.5, -1]), 8000)
  })

  it('lets go of what arrives once it is closed', async () => {
    const made = picture(640)
    const { events, player } = backend(async () => made)
    player.video(1, true, new ArrayBuffer(4))
    player.close()
    player.pcm(new ArrayBuffer(4))
    await vi.waitFor(() => expect(made.closed).toBe(true))
    expect(events.shown).not.toHaveBeenCalled()
    expect(events.audio).not.toHaveBeenCalled()
  })
})
