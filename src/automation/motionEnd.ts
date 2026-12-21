/**
 * When motion from a camera's own detection ends. HomeKit needs an end, and cameras differ: some
 * send a true stop event when the motion is over, some send "false" a moment after every "true",
 * some never send one. So the end is the plugin's choice, per camera (onvif.motion.end):
 *
 * - `timer`: motion ends `hold` seconds (30 by default) after the last motion event; stop events
 *   are ignored.
 * - `camera`: motion ends with the camera's stop event. As a failsafe, it ends after an hour
 *   without one.
 * - `auto` (the default): as `timer`, until the camera proves that it reports real stops: a stop
 *   event that comes `hold` seconds or more after the motion began. From then on as `camera`. The
 *   proof is kept in <storage>/camera-ffmpeg/onvif-events.json and read again at each start of
 *   motion, so that the settings page can reset it; the failsafe takes it back.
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
  events: CameraEvents
  store: ProvenStore
  /** One line for each change of the proof, and for the failsafe. */
  log: (message: string) => void
}

export class MotionEnd {
  private on = false
  /** Whether stop events end this motion; decided when it starts. */
  private trusting = false
  /** When the motion began, for the proof; cleared by a stop event. */
  private began?: number
  private holdTimer?: NodeJS.Timeout
  private failsafeTimer?: NodeJS.Timeout

  constructor(private readonly options: MotionEndOptions) {}

  private get holdMs(): number {
    return this.options.holdSeconds * 1000
  }

  /** An event that says motion is going on. */
  start(): void {
    if (!this.on) {
      this.trusting = this.options.mode === 'camera' || (this.options.mode === 'auto' && this.options.store.isProven(this.options.events.name))
    }
    this.began ??= Date.now()
    this.on = true
    this.options.events.reportMotion(true, { hold: true })
    this.clearTimers()
    if (this.trusting) {
      this.failsafeTimer = setTimeout(() => this.failsafe(), FAILSAFE_MS)
    } else {
      this.holdTimer = setTimeout(() => this.off(), this.holdMs)
    }
  }

  /** An event that says motion is over; `initialized` when the camera repeated a state. */
  end(initialized = false): void {
    if (this.trusting) {
      this.began = undefined
      if (this.on) {
        this.off()
      }
      return
    }
    if (initialized) {
      return
    }
    const began = this.began
    this.began = undefined
    if (this.options.mode === 'auto' && began !== undefined && Date.now() - began >= this.holdMs) {
      this.options.store.setProven(this.options.events.name, true)
      this.options.log('The camera reports when motion stops: motion now ends when it says so.')
      this.trusting = true
      if (this.on) {
        this.off()
      }
    }
  }

  /** Stops the timers, as at shutdown; the sensor stays as it is. */
  stop(): void {
    this.clearTimers()
  }

  private clearTimers(): void {
    clearTimeout(this.holdTimer)
    clearTimeout(this.failsafeTimer)
    this.holdTimer = undefined
    this.failsafeTimer = undefined
  }

  private off(): void {
    this.clearTimers()
    this.on = false
    this.options.events.reportMotion(false)
  }

  private failsafe(): void {
    this.began = undefined
    this.off()
    if (this.options.mode === 'auto') {
      this.options.store.setProven(this.options.events.name, false)
      this.trusting = false
      this.options.log(`No stop event came for an hour: motion ends ${this.options.holdSeconds} seconds after the last motion event again.`)
    } else {
      this.options.log('No stop event came for an hour, so motion was turned off. If this happens often, let motion end a set time after the last motion event.')
    }
  }
}
