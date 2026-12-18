/**
 * Plays a preview on a canvas: picks the player, asks the page's server for the stream, hands the
 * pictures to the decoder's Worker, draws what comes back, and tells the server what it has shown.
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
} from '../../protocol.js'
import type { Host } from '../host.js'
import type { SoundOutputOptions } from './audio.js'
import type { PlayerEntry } from './players.js'
import type { FromWorker, ToWorker } from './workerProtocol.js'

import { signal } from '@preact/signals'

import { PREVIEW_EVENT, PREVIEW_PATHS } from '../../protocol.js'
import { SoundOutput } from './audio.js'
import { joinBase64 } from './h264.js'
import { usablePlayers } from './players.js'

export type PreviewPhase = 'idle' | 'loading' | 'connecting' | 'playing' | 'ended' | 'failed'

/** Why the page ended a preview itself: the page was hidden. */
export type EndReason = PreviewEndReason | 'hidden'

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

function defaultWorker(): Worker {
  return new Worker(new URL('./decoder.worker.ts', import.meta.url), { type: 'module' })
}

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
  readonly sound: SoundOutput

  private worker?: Worker
  private id?: string
  private run = 0
  private request?: PreviewRequest
  private candidates: Array<PlayerEntry> = []
  private index = 0
  /** A player loaded but could not show the stream, so the stream, not the browser, is in doubt. */
  private undecoded = false
  private early: Array<PreviewEvent> = []
  private pieces = new Map<number, Array<string>>()
  private lastShown = 0
  private lastSent = 0
  private waitForKey = true
  /** Pictures handed to the decoder and not yet shown: number and when. */
  private pending: Array<[number, number]> = []
  /** When the current player was handed its first picture. */
  private firstPostedAt?: number
  private behindSince?: number
  private shownTimes: Array<number> = []
  private ackTimer?: ReturnType<typeof setInterval>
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
      const worker = this.load(player)
      const ready = await this.loaded(worker).catch((error: unknown) => {
        lastError = error instanceof Error ? error.message : String(error)
        return undefined
      })
      if (run !== this.run) {
        // Stopped, or started again, while this player loaded.
        worker.terminate()
        return
      }
      if (!ready) {
        continue
      }
      this.index = index
      this.player.value = player
      this.phase.value = 'connecting'
      try {
        const started = await this.host.request<PreviewStarted>(PREVIEW_PATHS.start, { ...this.request, stream: player.stream, sound: ready.sound })
        if (run !== this.run) {
          void this.host.request(PREVIEW_PATHS.stop, { id: started.id }).catch(() => {})
          return
        }
        this.id = started.id
        this.started.value = started
        this.remainingSeconds.value = started.limitSeconds
        this.ackTimer = setInterval(() => {
          this.checkSilent()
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

  /** The player cannot decode this stream before its first picture: the next one tries. */
  private fallThrough(message: string): void {
    this.undecoded = true
    if (this.id) {
      void this.host.request(PREVIEW_PATHS.stop, { id: this.id }).catch(() => {})
      this.id = undefined
    }
    clearInterval(this.ackTimer)
    this.pieces.clear()
    this.pending = []
    this.firstPostedAt = undefined
    this.lastSent = 0
    this.waitForKey = true
    this.soundFormat.value = undefined
    this.sound.reset()
    this.phase.value = 'loading'
    void this.tryPlayers(this.run, this.index + 1, message)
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
    if (this.worker) {
      this.post({ t: 'close' })
      this.worker.terminate()
      this.worker = undefined
    }
  }

  /** Starts a player's Worker. */
  private load(player: PlayerEntry): Worker {
    this.teardown()
    const worker = (this.options.createWorker ?? defaultWorker)()
    this.worker = worker
    const scale = Math.min(2, globalThis.devicePixelRatio || 1)
    this.post({ t: 'init', decoder: player.decoder, width: Math.round(this.canvas.clientWidth * scale) || 800, height: Math.round(this.canvas.clientHeight * scale) || 450 })
    return worker
  }

  /** Resolves once the Worker can decode, with the sound it can decode. */
  private loaded(worker: Worker): Promise<Extract<FromWorker, { t: 'ready' }>> {
    return new Promise((resolve, reject) => {
      const loading = (event: MessageEvent<FromWorker>) => {
        if (event.data.t === 'ready') {
          worker.removeEventListener('message', loading)
          worker.addEventListener('message', message => this.fromWorker(message.data))
          resolve(event.data)
        } else if (event.data.t === 'failed') {
          worker.removeEventListener('message', loading)
          reject(new Error(event.data.message))
        }
      }
      worker.addEventListener('message', loading)
      worker.addEventListener('error', event => reject(new Error(event.message || 'The decoder could not be loaded.')))
    })
  }

  private post(message: ToWorker, transfer: Array<Transferable> = []): void {
    this.worker?.postMessage(message, transfer)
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
        this.post({ t: 'sound-format', format: event.format })
        break
      case 'sound': {
        const packets = event.packets.map(([ms, data]): [number, ArrayBuffer] => [ms, toArrayBuffer(joinBase64([data]))])
        this.post({ t: 'sound', packets }, packets.map(([, data]) => data))
        break
      }
      case 'pcm': {
        const data = toArrayBuffer(joinBase64([event.data]))
        this.post({ t: 'pcm', data }, [data])
        break
      }
      case 'end':
        if (event.reason === 'failed') {
          this.id = undefined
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
    this.post({ t: 'video', n: event.n, key: event.key, data }, [data])
    this.checkBehind()
  }

  private fromWorker(message: FromWorker): void {
    switch (message.t) {
      case 'frame':
        this.draw(message)
        break
      case 'audio':
        try {
          this.sound.push(message.samples, message.sampleRate)
        } catch (error) {
          // A browser that cannot make a buffer at this rate, say: the meter goes on, the sound not.
          this.soundError.value ??= error instanceof Error ? error.message : String(error)
        }
        break
      case 'error':
        if (message.what === 'sound') {
          this.soundError.value = message.message
        }
        if (message.what === 'video') {
          if (this.phase.value === 'connecting') {
            this.fallThrough(message.message)
            return
          }
          // The decoder starts again at the next keyframe.
          this.waitForKey = true
          this.pending = []
        }
        break
    }
  }

  private draw(frame: Extract<FromWorker, { t: 'frame' }>): void {
    const context = this.canvas.getContext('2d')
    if (context) {
      const { width, height } = this.canvas
      const scale = Math.min(width / frame.bitmap.width, height / frame.bitmap.height)
      const w = frame.bitmap.width * scale
      const h = frame.bitmap.height * scale
      context.clearRect(0, 0, width, height)
      context.drawImage(frame.bitmap, (width - w) / 2, (height - h) / 2, w, h)
    }
    frame.bitmap.close()
    // Pictures can come out of the decoder in another order than they went in.
    this.lastShown = Math.max(this.lastShown, frame.n)
    this.pictureSize.value = { width: frame.width, height: frame.height }
    while (this.pending.length > 0 && this.pending[0]![0] <= frame.n) {
      this.pending.shift()
    }
    const now = this.now()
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
    } else if (this.keyframesOnly.value && behindFor > SLOW_FOR_MS) {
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
    this.host.request<PreviewAckAnswer>(PREVIEW_PATHS.ack, { id, shown: this.lastShown, keyframesOnly: this.keyframesOnly.value }).then((answer) => {
      if (id !== this.id) {
        return
      }
      if (answer.running) {
        this.remainingSeconds.value = answer.remainingSeconds
      }
    }, () => {})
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
