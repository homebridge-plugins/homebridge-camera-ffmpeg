/**
 * The preview's sound: a level meter worked out from the samples, so it moves while the sound is
 * off, and the sound itself through Web Audio once the user turns it on. Off at first: a camera is
 * often in the same room, and a browser lets a page make sound only after a click.
 *
 * Buffers are scheduled one after the other on an AudioContext; an AudioWorklet would need HTTPS.
 */
import type { Signal } from '@preact/signals'

import { signal } from '@preact/signals'

import { peakDb, SILENCE_DB } from './sound.js'

/** The parts of an AudioContext the output uses. */
export type SoundContext = Pick<AudioContext, 'currentTime' | 'state' | 'destination' | 'createBuffer' | 'createBufferSource' | 'resume' | 'suspend' | 'close'>

export interface SoundOutputOptions {
  createContext?: () => SoundContext
  now?: () => number
}

/** How far ahead of the clock sound is scheduled, and the most it may get ahead before some is left out. */
const LEAD_SECONDS = 0.15
const MAX_AHEAD_SECONDS = 0.6

/** How fast the meter falls back, and how long its peak line stays. */
const RELEASE_DB_PER_SECOND = 30
const PEAK_HOLD_MS = 1500
const METER_TICK_MS = 100

export class SoundOutput {
  /** The level now, in dB below full scale. */
  readonly level: Signal<number> = signal(SILENCE_DB)
  /** The highest level of the last moments. */
  readonly peak: Signal<number> = signal(SILENCE_DB)
  readonly muted = signal(true)
  /** Sound has arrived. */
  readonly heard = signal(false)

  private context?: SoundContext
  private nextTime = 0
  private lastAt?: number
  private peakAt = 0
  private timer?: ReturnType<typeof setInterval>
  private readonly now: () => number

  constructor(private readonly options: SoundOutputOptions = {}) {
    this.now = options.now ?? (() => performance.now())
  }

  /**
   * Turns the sound on or off. Turning it on must happen in the click that asks for it: only then
   * does the browser let the page start sound.
   */
  setMuted(muted: boolean): void {
    this.muted.value = muted
    if (muted) {
      void this.context?.suspend().catch(() => {})
      return
    }
    this.context ??= (this.options.createContext ?? (() => new AudioContext({ latencyHint: 'interactive' })))()
    void this.context.resume().catch(() => {})
    this.nextTime = 0
  }

  /** Samples between -1 and 1, one channel. */
  push(samples: Float32Array, sampleRate: number): void {
    this.heard.value = true
    this.meter(peakDb(samples))
    this.timer ??= setInterval(() => this.meter(SILENCE_DB), METER_TICK_MS)
    const context = this.context
    if (this.muted.value || !context || context.state !== 'running' || samples.length === 0) {
      return
    }
    const now = context.currentTime
    if (this.nextTime < now) {
      // The sound ran dry: start again a little ahead of the clock.
      this.nextTime = now + LEAD_SECONDS
    } else if (this.nextTime > now + MAX_AHEAD_SECONDS) {
      // Too far ahead, after a burst: leave this piece out so the sound keeps up with the picture.
      return
    }
    const buffer = context.createBuffer(1, samples.length, sampleRate)
    buffer.getChannelData(0).set(samples)
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    source.start(this.nextTime)
    this.nextTime += buffer.duration
  }

  /** Back to silence, for a new preview; the user's choice of sound on or off stays. */
  reset(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.level.value = SILENCE_DB
    this.peak.value = SILENCE_DB
    this.heard.value = false
    this.nextTime = 0
    this.lastAt = undefined
  }

  close(): void {
    this.reset()
    void this.context?.close().catch(() => {})
    this.context = undefined
  }

  /** Rises at once, falls back slowly; the peak line holds a moment, then follows. */
  private meter(db: number): void {
    const now = this.now()
    const seconds = this.lastAt === undefined ? 0 : (now - this.lastAt) / 1000
    this.lastAt = now
    this.level.value = Math.max(db, this.level.value - RELEASE_DB_PER_SECOND * seconds, SILENCE_DB)
    if (db >= this.peak.value) {
      this.peak.value = db
      this.peakAt = now
    } else if (now - this.peakAt > PEAK_HOLD_MS) {
      this.peak.value = Math.max(this.level.value, this.peak.value - RELEASE_DB_PER_SECOND * seconds)
    }
  }
}
