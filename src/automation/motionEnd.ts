/**
 * When motion from a camera's own detection ends. HomeKit needs an end, and cameras differ: some
 * send a true stop event when the motion is over, some send "false" a moment after every "true",
 * some never send one. So the end is the plugin's choice, per camera (onvif.motion.end):
 *
 * - `timer`: motion ends `hold` seconds (30 by default) after the last motion event; stop events
 *   are ignored.
 * - `camera`: motion ends `join` seconds (10 by default) after the camera's stop event, unless it
 *   starts again before. As a failsafe, it ends after an hour without a stop event.
 * - `auto` (the default): as `timer`, until the camera proves that it reports real stops: a stop
 *   event that comes `hold` seconds or more after the motion began. From then on as `camera`. The
 *   proof is kept in <storage>/camera-ffmpeg/onvif-events.json and read again at each start of
 *   motion, so that the settings page can reset it; the failsafe takes it back.
 *
 * Several events can count as motion, so a stop event ends only what it is about: the start of the
 * same topic and source. Motion ends when the last of them has stopped. An event that has no stop,
 * such as a line crossing, keeps motion on for `hold` seconds each time, also where stop events end
 * the others.
 *
 * The wait after a stop event joins motions close together, as cameras stop and start again while
 * someone walks past: HomeKit ends a recording with the motion and starts the next one anew, and
 * would miss what happens in between.
 *
 * Each change of the proof is one line in the log.
 */
import type { CameraEvents } from './cameraEvents.js'

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'

export type MotionEndMode = 'auto' | 'camera' | 'timer'

/** Seconds motion stays on after the last motion event, unless the config says otherwise. */
export const DEFAULT_HOLD_SECONDS = 30
/** Seconds motion stays on after the camera's stop event, unless the config says otherwise. */
export const DEFAULT_JOIN_SECONDS = 10
/** How long motion stays on without a stop event when the camera's stop events end it. */
export const FAILSAFE_MS = 60 * 60_000

/** Which cameras proved that they report when motion stops. */
export interface ProvenStore {
  isProven: (name: string) => boolean
  setProven: (name: string, proven: boolean) => void
}

export function eventStatePath(storagePath: string): string {
  return join(storagePath, 'camera-ffmpeg', 'onvif-events.json')
}

interface EventState {
  cameras: Record<string, { provenAt?: string }>
}

function readState(path: string): EventState {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    const cameras = (parsed as EventState | null)?.cameras
    return { cameras: typeof cameras === 'object' && cameras !== null && !Array.isArray(cameras) ? cameras : {} }
  } catch {
    return { cameras: {} }
  }
}

/** Writes beside the file and renames, so that a reader never sees half of it. */
function writeState(path: string, state: EventState): void {
  const temporary = `${path}.${process.pid}.tmp`
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`)
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** The proofs, in the plugin's storage folder. A file that cannot be read or written proves nothing. */
export function fileProvenStore(storagePath: string, onError?: (error: Error) => void): ProvenStore {
  const path = eventStatePath(storagePath)
  return {
    isProven: name => typeof readState(path).cameras[name]?.provenAt === 'string',
    setProven: (name, proven) => {
      try {
        const state = readState(path)
        if (proven) {
          state.cameras[name] = { ...state.cameras[name], provenAt: new Date().toISOString() }
        } else {
          delete state.cameras[name]
        }
        writeState(path, state)
      } catch (error) {
        onError?.(error as Error)
      }
    },
  }
}

/** Takes a camera's proof back, as the settings page's Reset does; true if it had one. */
export function forgetProven(storagePath: string, name: string): boolean {
  const path = eventStatePath(storagePath)
  const state = readState(path)
  if (!(name in state.cameras)) {
    return false
  }
  delete state.cameras[name]
  writeState(path, state)
  return true
}

export interface MotionEndOptions {
  mode: MotionEndMode
  holdSeconds: number
  joinSeconds: number
  events: CameraEvents
  store: ProvenStore
  /** One line for each change of the proof, and for the failsafe. */
  log: (message: string) => void
}

/** Which of the camera's events said that motion goes on or is over. */
export interface MotionEvent {
  /** The topic without prefixes. */
  topic: string
  /** The topic with its source: one detector of the camera, which starts and stops by itself. */
  key: string
  /** Whether the event says on or off, so that a stop can follow; not so for a line crossing. */
  stops: boolean
}

/** A detector that said motion goes on and has not said that it is over; times as performance.now(). */
interface OpenStart {
  topic: string
  /** When its motion began, for the proof. */
  began: number
  last: number
}

export class MotionEnd {
  private on = false
  /** Whether stop events end this motion; decided when it starts. */
  private trusting = false
  private readonly open = new Map<string, OpenStart>()
  /** Detectors whose stop did not come within an hour, in auto: their starts count as events without one. */
  private readonly silent = new Set<string>()
  /** The last motion event of any kind, and the last one that has no stop. */
  private last = 0
  private lastPulse = Number.NEGATIVE_INFINITY
  /** The last stop event that was about a start. */
  private lastStop = Number.NEGATIVE_INFINITY
  private timer?: NodeJS.Timeout

  constructor(private readonly options: MotionEndOptions) {}

  private get holdMs(): number {
    return this.options.holdSeconds * 1000
  }

  /** An event that says motion is going on. */
  start(event: MotionEvent): void {
    const now = performance.now()
    if (!this.on) {
      this.trusting = this.options.mode === 'camera' || (this.options.mode === 'auto' && this.options.store.isProven(this.options.events.name))
      if (this.trusting) {
        // A start from before the camera was trusted may have lost its stop.
        this.open.clear()
      }
    }
    this.last = now
    if (event.stops && !this.silent.has(event.key)) {
      this.open.set(event.key, { topic: event.topic, began: this.open.get(event.key)?.began ?? now, last: now })
    } else {
      this.lastPulse = now
    }
    this.on = true
    this.options.events.reportMotion(true, { hold: true })
    this.plan()
  }

  /** An event that says motion is over; `initialized` when the camera repeated a state. */
  end(event: MotionEvent, initialized = false): void {
    if (initialized && !this.trusting) {
      return
    }
    this.silent.delete(event.key)
    const closed = this.close(event, initialized)
    if (closed === undefined) {
      return
    }
    const now = performance.now()
    this.lastStop = now
    if (!this.trusting && this.options.mode === 'auto' && now - closed >= this.holdMs) {
      this.options.store.setProven(this.options.events.name, true)
      this.options.log('The camera reports when motion stops: motion now ends when it says so.')
      this.trusting = true
      // What the timer would have ended by now has lost its stop, or never had one.
      for (const [key, start] of this.open) {
        if (now - start.last >= this.holdMs) {
          this.open.delete(key)
        }
      }
    }
    if (this.trusting) {
      this.plan()
    }
  }

  /**
   * Takes out the starts a stop event is about, and says when the first of them began. Some cameras
   * name the source in one of the two events only, so news without a start of its own stops its
   * whole topic; a repeated state is only about itself.
   */
  private close(event: MotionEvent, initialized: boolean): number | undefined {
    const keys = this.open.has(event.key)
      ? [event.key]
      : initialized ? [] : [...this.open].filter(([, start]) => start.topic === event.topic).map(([key]) => key)
    const began = keys.map(key => this.open.get(key)!.began)
    keys.forEach(key => this.open.delete(key))
    return began.length > 0 ? Math.min(...began) : undefined
  }

  /** Stops the timer, as at shutdown; the sensor stays as it is. */
  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Turns motion off when nothing keeps it on, or waits for the time that could be. */
  private plan(): void {
    this.stop()
    if (!this.on) {
      return
    }
    const until = !this.trusting
      ? this.last + this.holdMs
      : this.open.size > 0
        ? Math.min(...[...this.open.values()].map(start => start.last)) + FAILSAFE_MS
        : Math.max(this.lastPulse + this.holdMs, this.lastStop + this.options.joinSeconds * 1000)
    const wait = until - performance.now()
    if (wait > 0) {
      this.timer = setTimeout(() => this.due(), Math.ceil(wait))
    } else {
      this.on = false
      this.options.events.reportMotion(false)
    }
  }

  private due(): void {
    if (this.trusting) {
      this.failsafe()
    }
    this.plan()
  }

  /** Lets go of the starts whose stop did not come within an hour. */
  private failsafe(): void {
    const { mode, store, events, log, holdSeconds } = this.options
    const late = [...this.open].filter(([, start]) => performance.now() - start.last >= FAILSAFE_MS)
    if (late.length === 0) {
      return
    }
    for (const [key] of late) {
      this.open.delete(key)
      if (mode === 'auto') {
        this.silent.add(key)
      }
    }
    if (mode === 'auto') {
      store.setProven(events.name, false)
      log(`No stop event came for an hour: motion ends ${holdSeconds} seconds after the last motion event again.`)
    } else {
      log('No stop event came for an hour, so motion was turned off. If this happens often, let motion end a set time after the last motion event.')
    }
  }
}
