import type { SoundContext } from './audio.js'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SoundOutput } from './audio.js'
import { SILENCE_DB } from './sound.js'

class FakeContext {
  currentTime = 10
  state: AudioContextState = 'suspended'
  readonly destination = {} as AudioDestinationNode
  readonly started: Array<{ at: number, duration: number, rate: number, first: number }> = []
  resume = vi.fn(async () => {
    this.state = 'running'
  })

  suspend = vi.fn(async () => {
    this.state = 'suspended'
  })

  close = vi.fn(async () => {
    this.state = 'closed'
  })

  createBuffer(_channels: number, length: number, rate: number): AudioBuffer {
    const data = new Float32Array(length)
    return { duration: length / rate, sampleRate: rate, getChannelData: () => data } as unknown as AudioBuffer
  }

  createBufferSource(): AudioBufferSourceNode {
    const source = {
      buffer: undefined as AudioBuffer | undefined,
      connect: () => {},
      start: (at: number) => {
        this.started.push({ at, duration: source.buffer!.duration, rate: source.buffer!.sampleRate, first: source.buffer!.getChannelData(0)[0]! })
      },
    }
    return source as unknown as AudioBufferSourceNode
  }
}

const tone = (length: number, value = 0.125) => new Float32Array(length).fill(value)

describe('the preview\'s sound', () => {
  let context: FakeContext
  let created: number
  let clock: number
  let output: SoundOutput

  beforeEach(() => {
    vi.useFakeTimers()
    context = new FakeContext()
    created = 0
    clock = 0
    output = new SoundOutput({
      createContext: () => {
        created += 1
        return context as unknown as SoundContext
      },
      now: () => clock,
    })
  })

  afterEach(() => {
    output.close()
    vi.useRealTimers()
  })

  it('is off at first, and its meter moves anyway', () => {
    expect(output.muted.value).toBe(true)
    output.push(tone(1600), 16000)
    expect(created).toBe(0)
    expect(output.heard.value).toBe(true)
    expect(output.level.value).toBeCloseTo(-18.06, 1)
    expect(output.peak.value).toBeCloseTo(-18.06, 1)
  })

  it('starts sound only when turned on, then plays the pieces one after the other', async () => {
    output.setMuted(false)
    expect(created).toBe(1)
    expect(context.resume).toHaveBeenCalled()
    await Promise.resolve()
    output.push(tone(1600, 0.5), 16000)
    output.push(tone(800, 0.25), 8000)
    expect(context.started).toEqual([
      { at: 10.15, duration: 0.1, rate: 16000, first: 0.5 },
      { at: expect.closeTo(10.25, 6), duration: 0.1, rate: 8000, first: 0.25 },
    ])
  })

  it('starts again a little ahead when the sound ran dry, and leaves out what comes too fast', async () => {
    output.setMuted(false)
    await Promise.resolve()
    output.push(tone(1600), 16000)
    context.currentTime = 12
    output.push(tone(1600), 16000)
    expect(context.started.at(-1)!.at).toBeCloseTo(12.15, 6)
    for (let i = 0; i < 10; i++) {
      output.push(tone(1600), 16000)
    }
    // 0.15 s of lead and at most 0.6 s ahead: pieces of 0.1 s start at 12.15 to 12.55, the rest are left out.
    expect(context.started.filter(piece => piece.at >= 12)).toHaveLength(5)
  })

  it('stops making sound when turned off', async () => {
    output.setMuted(false)
    await Promise.resolve()
    output.setMuted(true)
    await Promise.resolve()
    expect(context.suspend).toHaveBeenCalled()
    output.push(tone(1600), 16000)
    expect(context.started).toHaveLength(0)
    output.setMuted(false)
    expect(created).toBe(1)
  })

  it('lets the meter fall back slowly, with its peak line held a moment', () => {
    output.push(tone(1600, 1), 16000)
    expect(output.level.value).toBe(0)
    clock += 500
    vi.advanceTimersByTime(100)
    expect(output.level.value).toBeCloseTo(-15, 0)
    expect(output.peak.value).toBe(0)
    clock += 2000
    vi.advanceTimersByTime(100)
    expect(output.level.value).toBe(SILENCE_DB)
    expect(output.peak.value).toBeLessThan(0)
  })

  it('goes back to silence for a new preview, keeping the choice of sound on', async () => {
    output.setMuted(false)
    output.push(tone(1600), 16000)
    output.reset()
    expect(output.level.value).toBe(SILENCE_DB)
    expect(output.heard.value).toBe(false)
    expect(output.muted.value).toBe(false)
  })
})
