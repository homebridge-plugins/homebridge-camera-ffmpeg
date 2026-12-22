import type { CameraEvents } from './cameraEvents.js'
import type { MotionEndMode, MotionEvent, ProvenStore } from './motionEnd.js'

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { eventStatePath, fileProvenStore, forgetProven, MotionEnd } from './motionEnd.js'

/** One detector's event: a topic and the source it names. */
function detector(topic: string, source = 'VideoSource_1', stops = true): MotionEvent {
  return { topic, key: `${topic} ${source}`, stops }
}

const CELL = detector('RuleEngine/CellMotionDetector/Motion')
const PEOPLE = detector('RuleEngine/MyRuleDetector/PeopleDetect')
const LINE = detector('RuleEngine/LineDetector/Crossed', 'VideoSource_1', false)

function setUp(mode: MotionEndMode, options: { proven?: boolean, hold?: number, join?: number } = {}) {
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
  const end = new MotionEnd({ mode, holdSeconds: options.hold ?? 30, joinSeconds: options.join ?? 0, events, store, log: line => lines.push(line) })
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
    end.start(CELL)
    await seconds(20)
    end.start(CELL)
    end.end(CELL)
    await seconds(29)
    expect(motion).toEqual([true, true])
    await seconds(1)
    expect(motion).toEqual([true, true, false])
  })

  it('takes the hold from the config', async () => {
    const { end, motion } = setUp('timer', { hold: 5 })
    end.start(CELL)
    await seconds(5)
    expect(motion).toEqual([true, false])
  })

  it('never learns, however the camera behaves', async () => {
    const { end, proven } = setUp('timer')
    end.start(CELL)
    await seconds(45)
    end.end(CELL)
    expect(proven.size).toBe(0)
  })
})

describe('motion that ends with the camera\'s stop event', () => {
  it('stays on until the stop event', async () => {
    const { end, motion } = setUp('camera')
    end.start(CELL)
    await seconds(600)
    expect(motion).toEqual([true])
    end.end(CELL)
    expect(motion).toEqual([true, false])
  })

  it('takes a repeated "off" (Initialized) as the end too', async () => {
    const { end, motion } = setUp('camera')
    end.start(CELL)
    end.end(CELL, true)
    expect(motion).toEqual([true, false])
  })

  it('turns off after an hour without a stop event, with one line in the log', async () => {
    const { end, motion, lines } = setUp('camera')
    end.start(CELL)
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
    end.start(CELL)
    end.end(CELL)
    await seconds(30)
    expect(motion).toEqual([true, false])
    expect(proven.size).toBe(0)
    expect(lines).toEqual([])
  })

  it('takes a stop event 30 s or more after the motion began as proof, says so once, and trusts it from then on', async () => {
    const { end, motion, proven, lines } = setUp('auto')
    end.start(CELL)
    await seconds(20)
    end.start(CELL)
    await seconds(15)
    end.end(CELL)

    expect(motion).toEqual([true, true, false])
    expect(proven.has('Porch')).toBe(true)
    expect(lines).toEqual(['The camera reports when motion stops: motion now ends when it says so.'])
    end.start(CELL)
    await seconds(300)
    expect(motion).toEqual([true, true, false, true])
    end.end(CELL)
    expect(motion).toEqual([true, true, false, true, false])
    expect(lines).toHaveLength(1)
  })

  it('learns from a stop that comes after the timer ended the motion', async () => {
    const { end, motion, proven } = setUp('auto')
    end.start(CELL)
    await seconds(40)
    end.end(CELL)
    expect(motion).toEqual([true, false])
    expect(proven.has('Porch')).toBe(true)
  })

  it('does not learn from a camera that says "off" right after each "on", nor from repeated states', async () => {
    const { end, proven } = setUp('auto')
    for (let i = 0; i < 5; i++) {
      end.start(CELL)
      await seconds(10)
      end.end(CELL)
      await seconds(10)
    }
    end.start(CELL)
    await seconds(40)
    end.end(CELL, true)
    expect(proven.size).toBe(0)
  })

  it('reads the proof again at each start, so a reset from the settings page counts', async () => {
    const { end, motion, proven } = setUp('auto', { proven: true })
    end.start(CELL)
    end.end(CELL)
    expect(motion).toEqual([true, false])
    proven.clear()
    end.start(CELL)
    end.end(CELL)
    await seconds(30)
    expect(motion).toEqual([true, false, true, false])
  })

  it('takes the proof back when an hour passes without a stop event', async () => {
    const { end, motion, proven, lines } = setUp('auto', { proven: true })
    end.start(CELL)
    await seconds(3600)
    expect(motion).toEqual([true, false])
    expect(proven.size).toBe(0)
    expect(lines).toEqual(['No stop event came for an hour: motion ends 30 seconds after the last motion event again.'])
  })

  it('stops its timers at shutdown', async () => {
    const { end, motion } = setUp('auto')
    end.start(CELL)
    end.stop()
    await seconds(60)
    expect(motion).toEqual([true])
  })
})

describe('motion from several events', () => {
  it('ends when the last of them has stopped, not the first', async () => {
    const { end, motion } = setUp('camera')
    end.start(CELL)
    await seconds(2)
    end.start(PEOPLE)
    end.end(PEOPLE)
    await seconds(60)
    expect(motion).toEqual([true, true])
    end.end(CELL)
    expect(motion).toEqual([true, true, false])
  })

  it('keeps the channels of a recorder apart', () => {
    const { end, motion } = setUp('camera')
    const second = detector(CELL.topic, 'VideoSource_2')
    end.start(CELL)
    end.start(second)
    end.end(CELL)
    expect(motion).toEqual([true, true])
    // A repeated state is only about its own channel.
    end.end(CELL, true)
    expect(motion).toEqual([true, true])
    end.end(second)
    expect(motion).toEqual([true, true, false])
  })

  it('takes a stop that names no source of its own for its whole topic', () => {
    const { end, motion } = setUp('camera')
    end.start(CELL)
    end.end(detector(CELL.topic, ''), true)
    expect(motion).toEqual([true])
    end.end(detector(CELL.topic, ''))
    expect(motion).toEqual([true, false])
  })

  it('ignores a stop that is about nothing that started', async () => {
    const { end, motion } = setUp('camera')
    end.end(PEOPLE)
    end.start(CELL)
    end.end(PEOPLE)
    await seconds(60)
    expect(motion).toEqual([true])
  })

  it('ends motion from an event that has no stop after the hold, also where stops end motion', async () => {
    const { end, motion, proven, lines } = setUp('auto', { proven: true })
    end.start(LINE)
    await seconds(20)
    end.start(LINE)
    await seconds(29)
    expect(motion).toEqual([true, true])
    await seconds(1)
    expect(motion).toEqual([true, true, false])
    expect(proven.has('Porch')).toBe(true)
    expect(lines).toEqual([])
  })

  it('lets an event without a stop and one with it keep motion on, whichever ends later', async () => {
    const { end, motion } = setUp('camera')
    end.start(CELL)
    end.start(LINE)
    await seconds(10)
    end.end(CELL)
    await seconds(19)
    expect(motion).toEqual([true, true])
    await seconds(1)
    expect(motion).toEqual([true, true, false])

    end.start(LINE)
    end.start(CELL)
    await seconds(120)
    expect(motion).toHaveLength(5)
    end.end(CELL)
    expect(motion).toEqual([true, true, false, true, true, false])
  })

  it('learns nothing from an event without a stop, nor from another detector\'s stop', async () => {
    const { end, proven } = setUp('auto')
    end.start(LINE)
    await seconds(20)
    end.start(PEOPLE)
    end.end(PEOPLE)
    await seconds(20)
    end.start(CELL)
    await seconds(5)
    end.end(CELL)
    expect(proven.size).toBe(0)
  })

  it('goes on after the stop that proves the camera while another event started lately', async () => {
    const { end, motion, proven } = setUp('auto')
    end.start(CELL)
    // This one's stop is lost.
    end.start(detector('RuleEngine/FieldDetector/ObjectsInside'))
    await seconds(25)
    end.start(PEOPLE)
    await seconds(10)
    end.end(CELL)
    expect(proven.has('Porch')).toBe(true)
    expect(motion).toEqual([true, true, true])
    end.end(PEOPLE)
    expect(motion).toEqual([true, true, true, false])
  })

  it('lets go of the one whose stop never comes, and goes by the timer for it from then on', async () => {
    const { end, motion, lines } = setUp('auto', { proven: true })
    end.start(PEOPLE)
    for (let minute = 0; minute < 59; minute++) {
      end.start(CELL)
      await seconds(30)
      end.end(CELL)
      await seconds(30)
    }
    await seconds(59)
    expect(motion).not.toContain(false)
    await seconds(1)
    expect(motion.at(-1)).toBe(false)
    expect(lines).toEqual([expect.stringContaining('No stop event came for an hour')])

    // The other proves the camera's stops again; the silent one now has the hold.
    end.start(CELL)
    await seconds(40)
    end.end(CELL)
    expect(lines).toHaveLength(2)
    end.start(PEOPLE)
    await seconds(29)
    expect(motion.at(-1)).toBe(true)
    await seconds(1)
    expect(motion.at(-1)).toBe(false)
  })
})

describe('motions close together', () => {
  it('are one when the next starts within the wait after a stop', async () => {
    const { end, motion } = setUp('camera', { join: 10 })
    for (let i = 0; i < 4; i++) {
      end.start(CELL)
      await seconds(20)
      end.end(CELL)
      await seconds(9)
    }
    expect(motion).toEqual([true, true, true, true])
    await seconds(1)
    expect(motion).toEqual([true, true, true, true, false])
  })

  it('end on time after a stop that proves the camera, and are not held by one repeated later', async () => {
    const { end, motion } = setUp('auto', { join: 10 })
    end.start(CELL)
    await seconds(20)
    end.start(CELL)
    await seconds(20)
    end.end(CELL)
    await seconds(5)
    end.end(CELL, true)
    end.end(CELL)
    await seconds(4)
    expect(motion).toEqual([true, true])
    await seconds(1)
    expect(motion).toEqual([true, true, false])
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
