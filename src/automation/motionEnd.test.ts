import type { CameraEvents } from './cameraEvents.js'
import type { MotionEndMode, ProvenStore } from './motionEnd.js'

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { eventStatePath, fileProvenStore, forgetProven, MotionEnd } from './motionEnd.js'

function setUp(mode: MotionEndMode, options: { proven?: boolean, hold?: number } = {}) {
  const motion: Array<boolean> = []
  const lines: Array<string> = []
  const proven = new Set(options.proven ? ['Porch'] : [])
  const store: ProvenStore = {
    isProven: name => proven.has(name),
    setProven: (name, value) => (value ? proven.add(name) : proven.delete(name)),
  }
  const events: CameraEvents = {
    name: 'Porch',
    reportMotion: (active, report) => {
      motion.push(active)
      if (active) {
        expect(report).toEqual({ hold: true })
      }
    },
    ringDoorbell: () => {},
  }
  const end = new MotionEnd({ mode, holdSeconds: options.hold ?? 30, events, store, log: line => lines.push(line) })
  return { end, motion, lines, proven }
}

async function seconds(s: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(s * 1000)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('motion that ends on a timer', () => {
  it('ends 30 s after the last motion event, and ignores stop events', async () => {
    const { end, motion } = setUp('timer')
    end.start()
    await seconds(20)
    end.start()
    end.end()
    await seconds(29)
    expect(motion).toEqual([true, true])
    await seconds(1)
    expect(motion).toEqual([true, true, false])
  })

  it('takes the hold from the config', async () => {
    const { end, motion } = setUp('timer', { hold: 5 })
    end.start()
    await seconds(5)
    expect(motion).toEqual([true, false])
  })

  it('never learns, however the camera behaves', async () => {
    const { end, proven } = setUp('timer')
    end.start()
    await seconds(45)
    end.end()
    expect(proven.size).toBe(0)
  })
})

describe('motion that ends with the camera\'s stop event', () => {
  it('stays on until the stop event', async () => {
    const { end, motion } = setUp('camera')
    end.start()
    await seconds(600)
    expect(motion).toEqual([true])
    end.end()
    expect(motion).toEqual([true, false])
  })

  it('takes a repeated "off" (Initialized) as the end too', async () => {
    const { end, motion } = setUp('camera')
    end.start()
    end.end(true)
    expect(motion).toEqual([true, false])
  })

  it('turns off after an hour without a stop event, with one line in the log', async () => {
    const { end, motion, lines } = setUp('camera')
    end.start()
    await seconds(3599)
    expect(motion).toEqual([true])
    await seconds(1)
    expect(motion).toEqual([true, false])
    expect(lines).toEqual([expect.stringContaining('No stop event came for an hour')])
  })
})

describe('motion that ends automatically', () => {
  it('ends on the timer until the camera proves its stop events', async () => {
    const { end, motion, proven, lines } = setUp('auto')
    end.start()
    end.end()
    await seconds(30)
    expect(motion).toEqual([true, false])
    expect(proven.size).toBe(0)
    expect(lines).toEqual([])
  })

  it('takes a stop event 30 s or more after the motion began as proof, says so once, and trusts it from then on', async () => {
    const { end, motion, proven, lines } = setUp('auto')
    end.start()
    await seconds(20)
    end.start()
    await seconds(15)
    end.end()

    expect(motion).toEqual([true, true, false])
    expect(proven.has('Porch')).toBe(true)
    expect(lines).toEqual(['The camera reports when motion stops: motion now ends when it says so.'])
    end.start()
    await seconds(300)
    expect(motion).toEqual([true, true, false, true])
    end.end()
    expect(motion).toEqual([true, true, false, true, false])
    expect(lines).toHaveLength(1)
  })

  it('learns from a stop that comes after the timer ended the motion', async () => {
    const { end, motion, proven } = setUp('auto')
    end.start()
    await seconds(40)
    end.end()
    expect(motion).toEqual([true, false])
    expect(proven.has('Porch')).toBe(true)
  })

  it('does not learn from a camera that says "off" right after each "on", nor from repeated states', async () => {
    const { end, proven } = setUp('auto')
    for (let i = 0; i < 5; i++) {
      end.start()
      await seconds(10)
      end.end()
      await seconds(10)
    }
    end.start()
    await seconds(40)
    end.end(true)
    expect(proven.size).toBe(0)
  })

  it('reads the proof again at each start, so a reset from the settings page counts', async () => {
    const { end, motion, proven } = setUp('auto', { proven: true })
    end.start()
    end.end()
    expect(motion).toEqual([true, false])
    proven.clear()
    end.start()
    end.end()
    await seconds(30)
    expect(motion).toEqual([true, false, true, false])
  })

  it('takes the proof back when an hour passes without a stop event', async () => {
    const { end, motion, proven, lines } = setUp('auto', { proven: true })
    end.start()
    await seconds(3600)
    expect(motion).toEqual([true, false])
    expect(proven.size).toBe(0)
    expect(lines).toEqual(['No stop event came for an hour: motion ends 30 seconds after the last motion event again.'])
  })

  it('stops its timers at shutdown', async () => {
    const { end, motion } = setUp('auto')
    end.start()
    end.stop()
    await seconds(60)
    expect(motion).toEqual([true])
  })
})

describe('the proofs on disk', () => {
  let storage: string

  beforeEach(() => {
    vi.useRealTimers()
    storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-events-'))
  })

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true })
  })

  it('are kept per camera in the plugin\'s folder, and the settings page can take one back', () => {
    const store = fileProvenStore(storage)
    expect(store.isProven('Porch')).toBe(false)
    store.setProven('Porch', true)
    store.setProven('Garage', true)
    expect(store.isProven('Porch')).toBe(true)
    expect(Object.keys(JSON.parse(readFileSync(eventStatePath(storage), 'utf8')).cameras)).toEqual(['Porch', 'Garage'])

    expect(forgetProven(storage, 'Porch')).toBe(true)
    expect(forgetProven(storage, 'Porch')).toBe(false)
    expect(store.isProven('Porch')).toBe(false)
    expect(store.isProven('Garage')).toBe(true)
  })

  it('prove nothing when the file is broken, and say when it cannot be written', () => {
    writeFileSync(join(storage, 'camera-ffmpeg'), 'not a folder')
    const errors: Array<Error> = []
    const store = fileProvenStore(storage, error => errors.push(error))
    store.setProven('Porch', true)
    expect(store.isProven('Porch')).toBe(false)
    expect(errors).toHaveLength(1)
  })
})
