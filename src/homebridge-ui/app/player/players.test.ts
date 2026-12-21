import type { PlayerEntry } from './players.js'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { PLAYERS, usablePlayers } from './players.js'

function entry(name: string, probe: () => Promise<boolean>): PlayerEntry {
  return { name: name as PlayerEntry['name'], stream: 'h264', decoder: 'wasm', probe }
}

describe('the players', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const named = (name: PlayerEntry['name']) => PLAYERS.find(player => player.name === name)!

  it('tries the browser\'s own decoder first, then its media element, then the WebAssembly decoder, and the Compatibility view last', () => {
    expect(PLAYERS.map(player => [player.name, player.decoder, player.stream, player.fallbackOnly ?? false])).toEqual([
      ['hardware', 'native', 'h264', false],
      ['builtin', undefined, 'fmp4', false],
      ['browser', 'wasm', 'h264', false],
      ['compat', undefined, 'jpeg', true],
    ])
  })

  it('uses the Built-in player only where the probe finds a way to feed a media element', async () => {
    // No MediaSource here, as in a browser without Media Source Extensions.
    expect(await named('builtin').probe()).toBe(false)
  })

  it('has the Compatibility view wherever the browser draws a JPEG', async () => {
    const compat = PLAYERS.at(-1)!
    vi.stubGlobal('createImageBitmap', undefined)
    vi.stubGlobal('Image', undefined)
    expect(await compat.probe()).toBe(false)
    vi.stubGlobal('Image', class {})
    expect(await compat.probe()).toBe(true)
  })

  it('uses the browser\'s own decoder only on a secure page that has one for H.264', async () => {
    const hardware = named('hardware')
    const isConfigSupported = vi.fn(async () => ({ supported: true }))
    vi.stubGlobal('VideoDecoder', { isConfigSupported })
    vi.stubGlobal('isSecureContext', false)
    expect(await hardware.probe()).toBe(false)
    expect(isConfigSupported).not.toHaveBeenCalled()
    vi.stubGlobal('isSecureContext', true)
    expect(await hardware.probe()).toBe(true)
    isConfigSupported.mockResolvedValueOnce({ supported: false })
    expect(await hardware.probe()).toBe(false)
    vi.stubGlobal('VideoDecoder', undefined)
    expect(await hardware.probe()).toBe(false)
  })

  it('uses the WebAssembly decoder where Workers and WebAssembly exist, without loading it', async () => {
    const browser = named('browser')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('Worker', class {})
    expect(await browser.probe()).toBe(true)
    vi.stubGlobal('Worker', undefined)
    expect(await browser.probe()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps the order of the list, and asks each probe once per page', async () => {
    const first = vi.fn(async () => false)
    const second = vi.fn(async () => true)
    const third = vi.fn(async () => {
      throw new Error('no')
    })
    const fourth = vi.fn(async () => true)
    const players = [entry('a', first), entry('b', second), entry('c', third), entry('d', fourth)]
    expect((await usablePlayers(players)).map(player => player.name)).toEqual(['b', 'd'])
    expect((await usablePlayers(players)).map(player => player.name)).toEqual(['b', 'd'])
    expect(first).toHaveBeenCalledTimes(1)
    expect(third).toHaveBeenCalledTimes(1)
  })

  it('takes a new player in front without changing the others', async () => {
    const later = entry('later', async () => true)
    const players = [later, ...PLAYERS]
    vi.stubGlobal('isSecureContext', false)
    vi.stubGlobal('Worker', class {})
    vi.stubGlobal('Image', class {})
    expect((await usablePlayers(players)).map(player => player.name)).toEqual(['later', 'browser', 'compat'])
  })
})
