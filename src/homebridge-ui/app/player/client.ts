/**
 * Plays a preview on a canvas: picks the player, asks the page's server for the stream, hands the
 * pictures to the player's backend, draws what comes back, and tells the server what it has shown.
 */
import type { Signal } from '@preact/signals'

import type {
  FailureKind,
  PreviewAckAnswer,
  PreviewEndReason,
  PreviewEvent,
  PreviewFailure,
  PreviewMode,
  PreviewSimulation,
  PreviewSoundFormat,
  PreviewStarted,
  PreviewStats,
  PreviewStreamFormat,
} from '../../protocol.js'
import type { Host } from '../host.js'
import type { SoundOutputOptions } from './audio.js'
import type { Backend, BackendEvents, Picture } from './backend.js'
import type { MseOptions } from './mse/backend.js'
import type { PlayerEntry } from './players.js'

import { signal } from '@preact/signals'

import { PREVIEW_EVENT, PREVIEW_PATHS } from '../../protocol.js'
import { Heartbeat } from '../heartbeat.js'
import { SoundOutput } from './audio.js'
import { joinBase64 } from './h264.js'
import { MseBackend } from './mse/backend.js'
import { PictureBackend } from './pictures.js'
import { usablePlayers } from './players.js'
import { WorkerBackend } from './workerBackend.js'

export type PreviewPhase = 'idle' | 'loading' | 'connecting' | 'playing' | 'ended' | 'failed'

/** Why the page ended a preview itself: the page was hidden, or its server is gone. */
export type EndReason = PreviewEndReason | 'hidden' | 'lost'

/**
 * Why the Compatibility view plays: the camera's video is H.265 and no decoder for it could be
 * loaded; no decoder could be loaded at all; or this device could not decode fast enough, even
 * keyframes only.
 */
export type CompatReason = 'h265' | 'load' | 'slow'

export interface PreviewRequest {
  videoConfig: Record<string, unknown>
  mode: PreviewMode
  simulate: PreviewSimulation
}

export interface PreviewFailureState extends Partial<PreviewFailure> {
  kind: FailureKind
}

export interface PlayerOptions {
  /** The players to try, best first; by default those this page can use. */
  players?: () => Promise<Array<PlayerEntry>>
  createWorker?: () => Worker
  /** Decodes the Compatibility view's JPEG pictures. */
  decodeJpeg?: (jpeg: ArrayBuffer) => Promise<Picture>
  /** The element the Built-in player plays in, in place of the canvas. */
  video?: HTMLVideoElement
  mse?: MseOptions
  /** How long the page may be hidden before the preview stops. */
  hiddenMs?: number
  now?: () => number
  sound?: SoundOutputOptions
}

/** How far behind the decoder may fall before the page asks for keyframes only, and fails. */
const BEHIND_MS = 1500
const BEHIND_FOR_MS = 2000
const SLOW_FOR_MS = 5000
/** A decoder that has had a keyframe this long and shown nothing cannot play this stream. */
const SILENT_MS = 5000
/** The delay shown is the median of this many pictures. */
const DELAY_SAMPLES = 25

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer as ArrayBuffer
    : bytes.slice().buffer as ArrayBuffer
}

export class PreviewPlayer {
  readonly phase: Signal<PreviewPhase> = signal('idle')
  readonly player: Signal<PlayerEntry | undefined> = signal(undefined)
  readonly started: Signal<PreviewStarted | undefined> = signal(undefined)
  readonly stats: Signal<PreviewStats | undefined> = signal(undefined)
  /** Pictures shown in the last second. */
  readonly fps = signal(0)
  /** The size of the pictures as decoded. */
  readonly pictureSize: Signal<{ width: number, height: number } | undefined> = signal(undefined)
  readonly remainingSeconds = signal(0)
  readonly keyframesOnly = signal(false)
  readonly endReason: Signal<EndReason | undefined> = signal(undefined)
  readonly failure: Signal<PreviewFailureState | undefined> = signal(undefined)
  /** How the sound arrives, once the server says; none for a camera without sound. */
  readonly soundFormat: Signal<PreviewSoundFormat | undefined> = signal(undefined)
  /** Why the sound cannot be played, when it cannot. */
  readonly soundError: Signal<string | undefined> = signal(undefined)
  /** Why the Compatibility view plays, when it does. */
  readonly compatReason: Signal<CompatReason | undefined> = signal(undefined)
  /** How long a picture takes from its arrival to the screen, of late, in milliseconds. */
  readonly delayMs: Signal<number | undefined> = signal(undefined)
  /** Pictures the browser's media element left out, for the Built-in player. */
  readonly browserDropped: Signal<number> = signal(0)
  readonly sound: SoundOutput

  private backend?: Backend
  private id?: string
  private run = 0
  private request?: PreviewRequest
  private candidates: Array<PlayerEntry> = []
  private index = 0
  /** A player loaded but could not show the stream, so the stream, not the browser, is in doubt. */
  private undecoded = false
  /** The camera's video is H.265, passed through: players that decode it ask for it as it is. */
  private h265 = false
  private early: Array<PreviewEvent> = []
  private pieces = new Map<number, Array<string>>()
  private lastShown = 0
  private lastSent = 0
  private waitForKey = true
  /** Pictures handed to the decoder and not yet shown: number and when. */
  private pending: Array<[number, number]> = []
  /** The last pictures' delays from arrival to the screen. */
  private delays: Array<number> = []
  /** When the current player was handed its first picture. */
  private firstPostedAt?: number
  private behindSince?: number
  private shownTimes: Array<number> = []
  private ackTimer?: ReturnType<typeof setInterval>
  private heartbeat?: Heartbeat
  private hiddenTimer?: ReturnType<typeof setTimeout>
  private readonly stopListening: () => void
  private readonly now: () => number

  constructor(private readonly host: Host, private readonly canvas: HTMLCanvasElement, private readonly options: PlayerOptions = {}) {
    this.now = options.now ?? (() => performance.now())
    this.sound = new SoundOutput(options.sound)
    this.stopListening = host.onEvent(PREVIEW_EVENT, data => this.event(data as PreviewEvent))
    document.addEventListener('visibilitychange', this.visibility)
  }

  /** Starts a preview, with the first player that loads. */
  async start(request: PreviewRequest): Promise<void> {
    this.stop()
    const run = ++this.run
    this.reset()
    this.request = request
    this.phase.value = 'loading'
    this.candidates = await (this.options.players ?? (() => usablePlayers()))()
    await this.tryPlayers(run, 0, '')
  }

  /** Loads the players from `from` on, in order, and plays with the first that loads. */
  private async tryPlayers(run: number, from: number, lastError: string): Promise<void> {
    for (let index = from; index < this.candidates.length; index++) {
      const player = this.candidates[index]!
      if (run !== this.run) {
        return
      }
      if (player.fallbackOnly && this.undecoded && !this.compatReason.value) {
        // A player loaded and could not decode this stream: the stream is in doubt, not the browser.
        continue
      }
      if (player.fallbackOnly) {
        // Reached in order: every player before it failed to load, for H.265 if that is the video.
        this.compatReason.value ??= this.h265 ? 'h265' : 'load'
      }
      const backend = this.load(player)
      const ready = await backend.load().catch((error: unknown) => {
        lastError = error instanceof Error ? error.message : String(error)
        return undefined
      })
      if (run !== this.run) {
        // Stopped, or started again, while this player loaded.
        backend.close()
        return
      }
      if (!ready) {
        continue
      }
      this.index = index
      this.player.value = player
      this.phase.value = 'connecting'
      try {
        const started = await this.host.request<PreviewStarted>(PREVIEW_PATHS.start, { ...this.request, stream: this.streamFor(player), sound: ready.sound })
        if (run !== this.run) {
          void this.host.request(PREVIEW_PATHS.stop, { id: started.id }).catch(() => {})
          return
        }
        this.id = started.id
        this.started.value = started
        this.remainingSeconds.value = started.limitSeconds
        this.heartbeat = new Heartbeat(() => this.lost(started.id), this.now)
        this.ackTimer = setInterval(() => {
          this.browserDropped.value = this.backend?.dropped?.() ?? 0
          this.checkSilent()
          // Also with no picture coming in: keyframes only can leave seconds between them.
          this.checkBehind()
          this.acknowledge()
        }, 1000)
        const early = this.early
        this.early = []
        early.forEach(event => this.event(event))
      } catch (error) {
        this.fail({ kind: 'unknown', line: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) })
      }
      return
    }
    this.fail({ kind: this.undecoded ? 'undecodable' : 'no-player', line: lastError })
  }

  /** The format a player asks for: H.265 as it is from a camera that sends it. */
  private streamFor(player: PlayerEntry): PreviewStreamFormat {
    return player.stream === 'h264' && this.h265 ? 'h265' : player.stream
  }

  /** The player cannot decode this stream before its first picture: the next one tries. */
  private fallThrough(message: string): void {
    this.undecoded = true
    this.restartFrom(this.index + 1, message)
  }

  /**
   * Hands the preview to the Compatibility view, for one of its reasons; false when there is none,
   * or it is the one playing.
   */
  private switchToCompat(reason: CompatReason): boolean {
    const index = this.candidates.findIndex(candidate => candidate.fallbackOnly)
    if (index < 0 || this.player.value?.fallbackOnly) {
      return false
    }
    this.compatReason.value = reason
    this.keyframesOnly.value = false
    this.behindSince = undefined
    this.restartFrom(index, '')
    return true
  }

  /** Stops the stream and the player, and starts again with the players from `index` on. */
  private restartFrom(index: number, message: string): void {
    if (this.id) {
      void this.host.request(PREVIEW_PATHS.stop, { id: this.id }).catch(() => {})
      this.id = undefined
    }
    clearInterval(this.ackTimer)
    this.pieces.clear()
    this.pending = []
    this.firstPostedAt = undefined
    // The next stream counts its pictures from one again.
    this.lastSent = 0
    this.lastShown = 0
    this.shownTimes = []
    this.waitForKey = true
    this.soundFormat.value = undefined
    this.sound.reset()
    this.phase.value = 'loading'
    void this.tryPlayers(this.run, index, message)
  }

  /** Stops the preview, if one runs. */
  stop(): void {
    this.run += 1
    if (this.id) {
      void this.host.request(PREVIEW_PATHS.stop, { id: this.id }).catch(() => {})
    }
    if (this.phase.value !== 'idle' && this.phase.value !== 'ended' && this.phase.value !== 'failed') {
      this.end('stopped')
    }
    this.teardown()
  }

  async extend(): Promise<void> {
    if (!this.id) {
      return
    }
    const answer = await this.host.request<PreviewAckAnswer>(PREVIEW_PATHS.extend, { id: this.id }).catch(() => undefined)
    if (answer?.running) {
      this.remainingSeconds.value = answer.remainingSeconds
    }
  }

  /** Stops for good: the panel is gone. */
  dispose(): void {
    this.stop()
    this.sound.close()
    this.stopListening()
    document.removeEventListener('visibilitychange', this.visibility)
  }

  private reset(): void {
    this.undecoded = false
    this.h265 = false
    this.player.value = undefined
    this.started.value = undefined
    this.stats.value = undefined
    this.fps.value = 0
    this.pictureSize.value = undefined
    this.keyframesOnly.value = false
    this.endReason.value = undefined
    this.failure.value = undefined
    this.soundFormat.value = undefined
    this.soundError.value = undefined
    this.compatReason.value = undefined
    this.delayMs.value = undefined
    this.browserDropped.value = 0
    this.delays = []
    this.sound.reset()
    this.pieces.clear()
    this.early = []
    this.pending = []
    this.lastShown = 0
    this.lastSent = 0
    this.firstPostedAt = undefined
    this.waitForKey = true
    this.behindSince = undefined
    this.shownTimes = []
  }

  private teardown(): void {
    clearInterval(this.ackTimer)
    clearTimeout(this.hiddenTimer)
    this.ackTimer = undefined
    this.id = undefined
    this.backend?.close()
    this.backend = undefined
  }

  /** Starts a player's backend. */
  private load(player: PlayerEntry): Backend {
    this.teardown()
    const scale = Math.min(2, globalThis.devicePixelRatio || 1)
    const size = { width: Math.round(this.canvas.clientWidth * scale) || 800, height: Math.round(this.canvas.clientHeight * scale) || 450 }
    // What a backend says once another has taken its place is not heard.
    let backend: Backend | undefined
    const current = (): boolean => backend === this.backend
    const events: BackendEvents = {
      shown: (n, pictureSize, picture) => current() ? this.shown(n, pictureSize, picture) : picture?.close(),
      audio: (samples, sampleRate) => current() && this.audio(samples, sampleRate),
      error: (what, message) => current() && this.backendError(what, message),
      unsupported: message => current() && this.phase.value === 'connecting' && this.restartFrom(this.index + 1, message),
    }
    backend = player.stream === 'jpeg'
      ? new PictureBackend(events, this.options.decodeJpeg)
      : player.stream === 'fmp4'
        ? new MseBackend(this.options.video, events, this.options.mse)
        : new WorkerBackend(player.decoder ?? 'wasm', this.h265 ? 'h265' : 'h264', size, events, this.options.createWorker)
    this.backend = backend
    return backend
  }

  private end(reason: EndReason): void {
    this.endReason.value = reason
    this.phase.value = 'ended'
    this.teardown()
  }

  private fail(failure: PreviewFailureState): void {
    if (this.id) {
      void this.host.request(PREVIEW_PATHS.stop, { id: this.id }).catch(() => {})
    }
    this.failure.value = failure
    this.endReason.value = 'failed'
    this.phase.value = 'failed'
    this.teardown()
  }

  private event(event: PreviewEvent): void {
    if (!event) {
      return
    }
    if (!this.id && this.phase.value === 'connecting' && this.early.length < 100) {
      // The server's first events can overtake its answer to the start.
      this.early.push(event)
      return
    }
    if (event.id !== this.id) {
      return
    }
    switch (event.t) {
      case 'video':
        this.videoPiece(event)
        break
      case 'stats':
        this.stats.value = { ...this.stats.value, ...event.stats, report: event.stats.report ?? this.stats.value?.report }
        break
      case 'sound-format':
        this.soundFormat.value = event.format
        this.soundError.value = undefined
        this.backend?.soundFormat(event.format)
        break
      case 'sound':
        this.backend?.sound(event.packets.map(([ms, data]): [number, ArrayBuffer] => [ms, toArrayBuffer(joinBase64([data]))]))
        break
      case 'pcm':
        this.backend?.pcm(toArrayBuffer(joinBase64([event.data])))
        break
      case 'end':
        if (event.reason === 'failed') {
          this.id = undefined
          if (event.failure?.kind === 'h265' && !this.h265) {
            // The camera's H.265, passed through: the players try again, asking for it as it is.
            this.h265 = true
            this.restartFrom(this.index, '')
            return
          }
          this.fail({ ...event.failure, kind: event.failure?.kind ?? 'unknown' })
        } else {
          this.id = undefined
          this.end(event.reason)
        }
        break
    }
  }

  private videoPiece(event: Extract<PreviewEvent, { t: 'video' }>): void {
    let pieces = this.pieces.get(event.n)
    if (!pieces) {
      pieces = []
      this.pieces.set(event.n, pieces)
    }
    pieces[event.i] = event.data
    if (pieces.filter(piece => piece !== undefined).length < event.of) {
      return
    }
    this.pieces.delete(event.n)
    // Pieces of pictures the server gave up on are not coming.
    for (const n of this.pieces.keys()) {
      if (n < event.n) {
        this.pieces.delete(n)
      }
    }
    // A picture missing in between leaves the decoder nothing to build the next ones on.
    if (event.n !== this.lastSent + 1 && !event.key) {
      this.waitForKey = true
    }
    this.lastSent = event.n
    if (this.waitForKey && !event.key) {
      return
    }
    this.waitForKey = false
    const data = toArrayBuffer(joinBase64(pieces))
    this.pending.push([event.n, this.now()])
    this.firstPostedAt ??= this.now()
    this.backend?.video(event.n, event.key, data)
    this.checkBehind()
  }

  private audio(samples: Float32Array, sampleRate: number): void {
    try {
      this.sound.push(samples, sampleRate)
    } catch (error) {
      // A browser that cannot make a buffer at this rate, say: the meter goes on, the sound not.
      this.soundError.value ??= error instanceof Error ? error.message : String(error)
    }
  }

  private backendError(what: 'video' | 'sound', message: string): void {
    if (what === 'sound') {
      this.soundError.value = message
      return
    }
    if (this.phase.value === 'connecting') {
      this.fallThrough(message)
      return
    }
    // The decoder starts again at the next keyframe.
    this.waitForKey = true
    this.pending = []
  }

  /** Picture `n` is ready; draws it, unless the backend has shown it itself. */
  private shown(n: number, size: { width: number, height: number }, picture?: Picture): void {
    const context = picture && this.canvas.getContext('2d')
    if (picture && context) {
      const { width, height } = this.canvas
      const scale = Math.min(width / picture.width, height / picture.height)
      const w = picture.width * scale
      const h = picture.height * scale
      context.clearRect(0, 0, width, height)
      context.drawImage(picture.image, (width - w) / 2, (height - h) / 2, w, h)
    }
    picture?.close()
    // Pictures can come out of the decoder in another order than they went in.
    this.lastShown = Math.max(this.lastShown, n)
    this.pictureSize.value = size
    const now = this.now()
    const arrived = this.pending.find(([posted]) => posted === n)?.[1]
    if (arrived !== undefined) {
      this.delays.push(now - arrived)
      if (this.delays.length > DELAY_SAMPLES) {
        this.delays.shift()
      }
      this.delayMs.value = [...this.delays].sort((a, b) => a - b)[this.delays.length >> 1]
    }
    while (this.pending.length > 0 && this.pending[0]![0] <= n) {
      this.pending.shift()
    }
    this.shownTimes.push(now)
    while (this.shownTimes.length > 0 && this.shownTimes[0]! < now - 1000) {
      this.shownTimes.shift()
    }
    this.fps.value = this.shownTimes.length
    if (this.phase.value === 'connecting') {
      this.phase.value = 'playing'
    }
    this.checkBehind()
  }

  /**
   * A decoder that cannot keep up falls further behind with every picture. Then the page asks the
   * server for keyframes only, and gives up if even that is too much.
   */
  private checkBehind(): void {
    const now = this.now()
    const oldest = this.pending[0]
    if (!oldest || now - oldest[1] < BEHIND_MS) {
      this.behindSince = undefined
      return
    }
    this.behindSince ??= now
    const behindFor = now - this.behindSince
    if (!this.keyframesOnly.value && behindFor > BEHIND_FOR_MS) {
      this.keyframesOnly.value = true
      this.behindSince = undefined
      // What is queued is stale: start again at the next keyframe.
      this.waitForKey = true
      this.pending = []
      this.acknowledge()
    } else if (this.keyframesOnly.value && behindFor > SLOW_FOR_MS && !this.switchToCompat('slow')) {
      this.fail({ kind: 'slow-browser' })
    }
  }

  /**
   * A decoder can take pictures and give back neither a picture nor an error, as one that does not
   * take this stream's form may. Before the first picture, that hands over to the next player.
   */
  private checkSilent(): void {
    if (this.phase.value === 'connecting' && this.firstPostedAt !== undefined && this.now() - this.firstPostedAt > SILENT_MS) {
      this.fallThrough('The decoder showed no picture.')
    }
  }

  private acknowledge(): void {
    const id = this.id
    if (!id) {
      return
    }
    this.heartbeat?.follow(this.host.request<PreviewAckAnswer>(PREVIEW_PATHS.ack, { id, shown: this.lastShown, keyframesOnly: this.keyframesOnly.value }).then((answer) => {
      if (id === this.id && answer.running) {
        this.remainingSeconds.value = answer.remainingSeconds
      }
      return answer.running
    }))
  }

  /** The server no longer runs this preview, or no longer answers. */
  private lost(id: string): void {
    if (id !== this.id) {
      return
    }
    // Should it still run after all, nothing shows it any more.
    void this.host.request(PREVIEW_PATHS.stop, { id }).catch(() => {})
    this.end('lost')
  }

  private readonly visibility = (): void => {
    clearTimeout(this.hiddenTimer)
    if (document.visibilityState === 'hidden' && this.id) {
      this.hiddenTimer = setTimeout(() => {
        this.stop()
        this.endReason.value = 'hidden'
      }, this.options.hiddenMs ?? 10_000)
    }
  }
}
