/**
 * The preview's server side: runs the preview's FFmpeg command for the page and sends what comes out
 * as `preview` events. One preview at a time, which is one per settings window, since the Homebridge
 * UI starts a server for each. A preview stops on its own after a minute (the page can extend it to
 * five), when the page stops acknowledging pictures, and when the server is told to close.
 *
 * The Compatibility view's `jpeg` format runs two: the preview's own FFmpeg, and a second one that
 * reads its video and makes the pictures. The first one's messages and exit say how it went.
 */
import type { FfmpegExit } from '../../ffmpegRunner.js'
import type { VideoConfig } from '../../settings.js'
import type {
  PreviewAckAnswer,
  PreviewEndReason,
  PreviewEvent,
  PreviewFailure,
  PreviewSoundFormat,
  PreviewStartBody,
  PreviewStarted,
  SoundCodec,
} from '../protocol.js'
import type { AccessUnit, SoundTrack } from './bitstream.js'

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import readline from 'node:readline'

import { PREVIEW_PCM_RATE, PREVIEW_PIPES, PREVIEW_SIMULATIONS, PREVIEW_STREAM_FORMATS, previewCommand } from '../../ffmpeg/preview.js'
import { ProgressReader, StreamReportReader, stripLogPrefix } from '../../ffmpeg/probe.js'
import { FfmpegRun } from '../../ffmpegRunner.js'
import { redactCredentials } from '../../logger.js'
import { PLATFORM_NAME } from '../../settings.js'
import { CAMERA_STATUS_PATH, ONVIF_PATHS } from '../protocol.js'
import { AccessUnitSplitter, base64Chunks, MatroskaSoundReader, Mp4FragmentSplitter, MultipartJpegSplitter } from './bitstream.js'
import { classifyFailure } from './failures.js'

export const PREVIEW_LIMITS = {
  /** How long a preview runs, and how much longer each extension makes it. */
  stepMs: 60_000,
  /** The longest a preview can be extended to. */
  maxMs: 5 * 60_000,
  /** A preview ends when the page has not acknowledged anything for this long. */
  heartbeatMs: 15_000,
  /** A preview fails when no picture has arrived by then. */
  firstPictureMs: 30_000,
  /** The server leaves out pictures until the next keyframe once the page is this far behind… */
  backlogMs: 2_500,
  /** …or once the channel to the page has stayed backed up for this long. */
  backedUpMs: 500,
  /** The lines of FFmpeg's output kept for a failure. */
  outputLines: 200,
}

export type PreviewLimits = typeof PREVIEW_LIMITS

/** PCM is sent in pieces of a tenth of a second. */
const PCM_PIECE = PREVIEW_PCM_RATE / 10 * 2

/** How long the pictures' FFmpeg, having failed, waits for the preview's own to say why. */
const PICTURES_FAILED_WAIT_MS = 500

export class PreviewRequestError extends Error {}

export interface PreviewServiceOptions {
  /** The FFmpeg to run: the one the plugin runs. */
  ffmpegPath: () => string | Promise<string>
  /** Sends an event to the page; false when the channel is backed up. */
  send: (event: PreviewEvent) => boolean
  limits?: Partial<PreviewLimits>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function startBody(body: unknown): PreviewStartBody {
  if (!isRecord(body) || !isRecord(body.videoConfig)) {
    throw new PreviewRequestError('The preview needs the camera\'s videoConfig.')
  }
  if (typeof body.videoConfig.source !== 'string' || body.videoConfig.source.trim() === '') {
    throw new PreviewRequestError('This camera has no source to preview.')
  }
  if (body.mode !== 'homekit' && body.mode !== 'camera') {
    throw new PreviewRequestError('Unknown preview mode.')
  }
  if (typeof body.simulate !== 'string' || !Object.hasOwn(PREVIEW_SIMULATIONS, body.simulate)) {
    throw new PreviewRequestError('Unknown device to simulate.')
  }
  if (!PREVIEW_STREAM_FORMATS.includes(body.stream as never)) {
    throw new PreviewRequestError('Unknown stream format.')
  }
  const sound = Array.isArray(body.sound) ? body.sound.filter((codec): codec is SoundCodec => codec === 'opus' || codec === 'aac' || codec === 'g711') : []
  return { videoConfig: body.videoConfig, mode: body.mode, simulate: body.simulate as PreviewStartBody['simulate'], stream: body.stream as PreviewStartBody['stream'], sound }
}

function idOf(body: unknown): string | undefined {
  return isRecord(body) && typeof body.id === 'string' ? body.id : undefined
}

/**
 * The format of sound packets from Matroska, if the page can decode them; undefined to send PCM.
 */
export function packetFormat(track: SoundTrack, decodable: Array<SoundCodec>): PreviewSoundFormat | undefined {
  const config = track.codecPrivate?.toString('base64')
  const sampleRate = track.sampleRate ?? 8000
  const channels = track.channels ?? 1
  if (track.codecId === 'A_OPUS' && decodable.includes('opus')) {
    return { codec: 'opus', config, sampleRate, channels }
  }
  if (track.codecId === 'A_AAC' && decodable.includes('aac') && track.codecPrivate && track.codecPrivate.length >= 2) {
    // The object type in the first five bits: LC, or LC carrying SBR or PS. Not ELD, which
    // browsers do not decode.
    const objectType = track.codecPrivate[0]! >> 3
    if (objectType === 2 || objectType === 5 || objectType === 29) {
      return { codec: 'aac', config, sampleRate, channels }
    }
  }
  if (track.codecId === 'A_MS/ACM' && decodable.includes('g711') && track.codecPrivate && track.codecPrivate.length >= 2) {
    // WAVEFORMATEX: format 7 is mu-law, 6 is A-law.
    const tag = track.codecPrivate.readUInt16LE(0)
    if (tag === 6 || tag === 7) {
      return { codec: 'g711', law: tag === 7 ? 'mu' : 'a', sampleRate, channels }
    }
  }
  return undefined
}

class PreviewSession {
  readonly id = randomUUID()
  readonly startedAt = Date.now()
  readonly started: PreviewStarted
  private readonly run: FfmpegRun
  /** The second FFmpeg of the `jpeg` format, which makes the pictures. */
  private readonly pictures?: FfmpegRun
  private readonly picturesOutput: Array<string> = []
  /** The last JPEG sent: the same picture again is not sent again. */
  private lastJpeg?: Buffer
  /** When the last picture was sent. */
  private lastSentAt = 0
  private deadline: number
  private ended = false
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly output: Array<string> = []
  private readonly report = new StreamReportReader()
  private reportChanged = false
  private readonly progress = new ProgressReader()
  private readonly splitter: AccessUnitSplitter | Mp4FragmentSplitter
  private readonly soundReader = new MatroskaSoundReader()
  private soundRoute?: 'packets' | 'pcm'
  private pcm: Array<Buffer> = []
  private pcmBytes = 0
  private sequence = 0
  private sent = 0
  private dropped = 0
  /** Pictures sent and not yet acknowledged: number and time sent. */
  private readonly unacknowledged: Array<[number, number]> = []
  private catchingUp = false
  /** Since when every picture sent found the channel backed up. */
  private backedUpSince?: number
  private keyframesOnly = false
  private firstPictureMs?: number

  constructor(
    private readonly body: PreviewStartBody,
    private readonly ffmpegPath: string,
    private readonly limits: PreviewLimits,
    private readonly send: (event: PreviewEvent) => boolean,
    private readonly onEnd: (session: PreviewSession) => void,
  ) {
    const command = previewCommand(body.videoConfig as VideoConfig, { mode: body.mode, simulate: body.simulate, format: body.stream })
    this.splitter = body.stream === 'fmp4'
      ? new Mp4FragmentSplitter()
      : new AccessUnitSplitter(undefined, body.stream === 'h265' ? 'h265' : 'h264')
    this.deadline = this.startedAt + limits.stepMs
    this.started = { id: this.id, limitSeconds: limits.stepMs / 1000, maxSeconds: limits.maxMs / 1000, video: command.video }
    this.run = new FfmpegRun({
      path: ffmpegPath,
      args: command.args,
      extraPipes: 3,
      onStderrLine: line => this.stderrLine(line),
    })
    if (command.pictures) {
      const pictures = new FfmpegRun({
        path: ffmpegPath,
        args: command.pictures,
        // Its stdin carries the video.
        quitOnStdin: false,
        onStderrLine: line => this.picturesLine(line),
      })
      this.pictures = pictures
      this.run.process.stdout!.pipe(pictures.process.stdin!)
      const jpegs = new MultipartJpegSplitter()
      pictures.process.stdout!.on('data', (data: Buffer) => this.video(jpegs.push(data).map(jpeg => ({ data: jpeg, key: true }))))
      void pictures.exited.then(exit => this.picturesExited(exit))
    } else {
      // Every pipe is read to its end, used or not: FFmpeg stops when one fills up.
      this.run.process.stdout!.on('data', (data: Buffer) => this.video(this.splitter.push(data)))
    }
    readline.createInterface({ input: this.run.pipe(PREVIEW_PIPES.progress)!, terminal: false }).on('line', line => this.progressLine(line))
    this.run.pipe(PREVIEW_PIPES.soundPackets)!.on('data', (data: Buffer) => this.soundPackets(data))
    this.run.pipe(PREVIEW_PIPES.pcm)!.on('data', (data: Buffer) => this.pcmData(data))
    if (command.sound && !command.sound.packets) {
      // AAC-ELD for HomeKit: the page hears the same sound as PCM.
      this.routeSound('pcm')
    }
    void this.run.exited.then((exit) => {
      if (!this.ended) {
        if (exit.code === 0) {
          this.end('finished')
        } else {
          this.fail({ exit: { code: exit.code, signal: exit.signal, error: exit.error?.message } })
        }
      }
    })
    this.timer('limit', limits.stepMs, () => this.end('limit'))
    this.timer('heartbeat', limits.heartbeatMs, () => this.end('heartbeat'))
    this.timer('first picture', limits.firstPictureMs, () => this.fail({ noPicture: { connected: this.report.report.inputFormats.length > 0, seconds: limits.firstPictureMs / 1000 } }))
  }

  private timer(name: string, ms: number, then: () => void): void {
    clearTimeout(this.timers.get(name))
    const timer = setTimeout(then, ms)
    timer.unref()
    this.timers.set(name, timer)
  }

  private emit(event: PreviewEvent): boolean {
    return this.ended ? true : this.send(event)
  }

  get remainingSeconds(): number {
    return this.ended ? 0 : Math.max(0, Math.round((this.deadline - Date.now()) / 1000))
  }

  acknowledge(shown: number, keyframesOnly: boolean): void {
    this.timer('heartbeat', this.limits.heartbeatMs, () => this.end('heartbeat'))
    this.keyframesOnly = keyframesOnly
    while (this.unacknowledged.length > 0 && this.unacknowledged[0]![0] <= shown) {
      this.unacknowledged.shift()
    }
  }

  extend(): void {
    this.deadline = Math.min(this.deadline + this.limits.stepMs, this.startedAt + this.limits.maxMs)
    this.timer('limit', this.deadline - Date.now(), () => this.end('limit'))
  }

  /** Ends the preview: FFmpeg is asked to stop, or killed when the server is about to exit. */
  end(reason: PreviewEndReason, failure?: PreviewFailure, kill = false): void {
    if (this.ended) {
      if (kill) {
        this.run.kill()
        this.pictures?.kill()
      }
      return
    }
    this.send({ id: this.id, t: 'end', reason, ...(failure ? { failure } : {}) })
    this.ended = true
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    if (kill) {
      this.run.kill()
      this.pictures?.kill()
    } else {
      this.run.stop()
      this.pictures?.stop()
    }
    this.onEnd(this)
  }

  private fail(failure: Omit<PreviewFailure, 'output'>): void {
    const found: PreviewFailure = { ...failure, output: [...this.output] }
    const videoConfig = this.body.videoConfig as VideoConfig
    const classified = classifyFailure(found, { source: String(videoConfig.source), ffmpegPath: this.ffmpegPath, mode: this.body.mode, audio: !!videoConfig.audio })
    this.end('failed', { ...found, ...classified })
  }

  private stderrLine(raw: string): void {
    const line = redactCredentials(raw)
    this.output.push(line)
    if (this.output.length > this.limits.outputLines) {
      this.output.shift()
    }
    if (this.report.line(line)) {
      this.reportChanged = true
    }
  }

  private picturesLine(raw: string): void {
    this.picturesOutput.push(redactCredentials(raw))
    if (this.picturesOutput.length > this.limits.outputLines) {
      this.picturesOutput.shift()
    }
  }

  /**
   * The pictures' FFmpeg ends when the preview's own does, having read all of its video. Failing
   * on its own, it fails the preview with its last line; but when the preview's own FFmpeg has
   * failed first, which leaves the second without video, the first one's lines say why.
   */
  private async picturesExited(exit: FfmpegExit): Promise<void> {
    if (this.ended || exit.code === 0) {
      return
    }
    await Promise.race([this.run.exited, new Promise(resolve => setTimeout(resolve, PICTURES_FAILED_WAIT_MS).unref())])
    if (this.ended || !this.run.running) {
      return
    }
    const line = this.picturesOutput.at(-1)
    this.end('failed', {
      exit: { code: exit.code, signal: exit.signal, error: exit.error?.message },
      output: [...this.output, ...this.picturesOutput],
      kind: exit.error && /ENOENT|EACCES/.test(exit.error.message) ? 'ffmpeg-missing' : 'unknown',
      ...(line ? { line: stripLogPrefix(line).trim() } : {}),
    })
  }

  private progressLine(line: string): void {
    const progress = this.progress.line(line)
    if (!progress) {
      return
    }
    this.emit({
      id: this.id,
      t: 'stats',
      stats: {
        progress,
        ...(this.reportChanged ? { report: this.report.report } : {}),
        ...(this.firstPictureMs !== undefined ? { firstPictureMs: this.firstPictureMs } : {}),
        dropped: this.dropped,
        sent: this.sent,
      },
    })
    this.reportChanged = false
  }

  private video(units: Array<AccessUnit>): void {
    for (const unit of units) {
      this.picture(unit)
    }
  }

  private picture(unit: AccessUnit): void {
    if (this.ended) {
      return
    }
    const now = Date.now()
    if (this.firstPictureMs === undefined) {
      this.firstPictureMs = now - this.startedAt
      clearTimeout(this.timers.get('first picture'))
      // The stream lines are complete by now; the page shows them at once.
      this.emit({ id: this.id, t: 'stats', stats: { report: this.report.report, firstPictureMs: this.firstPictureMs, dropped: 0, sent: 0 } })
      this.reportChanged = false
    }
    this.sequence += 1
    if (this.keyframesOnly && !unit.key) {
      return
    }
    if (this.pictures && this.lastJpeg?.equals(unit.data)) {
      // FFmpeg repeats a picture to keep ten a second; the page has it already.
      return
    }
    if (this.pictures ? !this.roomForJpeg(now) : !this.roomForAccessUnit(unit, now)) {
      this.dropped += 1
      return
    }
    const chunks = base64Chunks(unit.data)
    let backedUp = false
    chunks.forEach((data, i) => {
      backedUp = !this.emit({ id: this.id, t: 'video', n: this.sequence, key: unit.key, i, of: chunks.length, at: now, data }) || backedUp
    })
    this.sent += 1
    this.lastSentAt = now
    if (this.pictures) {
      this.lastJpeg = unit.data
    }
    this.unacknowledged.push([this.sequence, now])
    if (!backedUp) {
      this.backedUpSince = undefined
    } else if (this.backedUpSince === undefined) {
      this.backedUpSince = now
    }
  }

  /** Whether to send this access unit: once the page is behind, only from the next keyframe on. */
  private roomForAccessUnit(unit: AccessUnit, now: number): boolean {
    const oldest = this.unacknowledged[0]
    if (oldest && now - oldest[1] > this.limits.backlogMs) {
      this.catchingUp = true
    }
    // One send the channel did not take at once is a burst, such as a large keyframe; a channel
    // that stays backed up is a channel too slow for the stream.
    if (this.backedUpSince !== undefined && now - this.backedUpSince > this.limits.backedUpMs) {
      this.catchingUp = true
      this.backedUpSince = undefined
    }
    if (this.catchingUp) {
      if (!unit.key) {
        return false
      }
      // Start again from this keyframe, and give the page time to show it.
      this.catchingUp = false
      this.unacknowledged.length = 0
    }
    return true
  }

  /**
   * Whether to send this JPEG. Each stands alone: one the page has no room for is left out, and
   * the next can go. While the channel is backed up, one goes now and then to see whether it
   * still is.
   */
  private roomForJpeg(now: number): boolean {
    const oldest = this.unacknowledged[0]
    if ((oldest && now - oldest[1] > this.limits.backlogMs)
      || (this.backedUpSince !== undefined && now - this.lastSentAt < this.limits.backedUpMs)) {
      return false
    }
    return true
  }

  private routeSound(route: 'packets' | 'pcm', format?: PreviewSoundFormat): void {
    if (this.soundRoute) {
      return
    }
    this.soundRoute = route
    this.emit({ id: this.id, t: 'sound-format', format: format ?? { codec: 'pcm', sampleRate: PREVIEW_PCM_RATE, channels: 1 } })
    if (route === 'pcm') {
      this.flushPcm(true)
    } else {
      this.pcm = []
      this.pcmBytes = 0
    }
  }

  private soundPackets(data: Buffer): void {
    const packets = this.soundReader.push(data)
    const track = this.soundReader.track
    if (track && !this.soundRoute) {
      // The HomeKit mode sends Opus whatever the page says; the camera mode, what the page can take.
      const format = packetFormat(track, this.body.mode === 'homekit' ? ['opus'] : this.body.sound)
      this.routeSound(format ? 'packets' : 'pcm', format)
    }
    if (this.soundRoute === 'packets' && packets.length > 0) {
      this.emit({ id: this.id, t: 'sound', packets: packets.map(packet => [packet.ms, packet.data.toString('base64')]) })
    }
  }

  private pcmData(data: Buffer): void {
    if (this.soundRoute === 'packets') {
      return
    }
    this.pcm.push(data)
    this.pcmBytes += data.length
    if (this.soundRoute === 'pcm') {
      this.flushPcm(false)
    } else if (this.pcmBytes > PREVIEW_PCM_RATE * 2) {
      // A second of PCM and still no packets: there will be none.
      this.routeSound('pcm')
    }
  }

  private flushPcm(all: boolean): void {
    if (this.pcmBytes < (all ? 2 : PCM_PIECE)) {
      return
    }
    const joined = Buffer.concat(this.pcm)
    // Whole samples only; an odd byte waits for the next piece.
    const length = joined.length - (joined.length % 2)
    this.emit({ id: this.id, t: 'pcm', data: joined.subarray(0, length).toString('base64') })
    this.pcm = length < joined.length ? [joined.subarray(length)] : []
    this.pcmBytes = joined.length - length
  }
}

/**
 * The FFmpeg the plugin runs, as the saved config says: its videoProcessor, or the one it comes
 * with. Not the page's: what the page sends is not run as a program.
 */
export async function configuredFfmpeg(configPath: string | undefined, fallback: string): Promise<string> {
  if (!configPath) {
    return fallback
  }
  try {
    const config: unknown = JSON.parse(await readFile(configPath, 'utf8'))
    const platforms = isRecord(config) && Array.isArray(config.platforms) ? config.platforms : []
    const block = platforms.find(platform => isRecord(platform) && platform.platform === PLATFORM_NAME)
    return isRecord(block) && typeof block.videoProcessor === 'string' && block.videoProcessor.trim() !== '' ? block.videoProcessor : fallback
  } catch {
    return fallback
  }
}

/** The previews of one settings window: at most one at a time. */
export class PreviewService {
  private session?: PreviewSession
  private readonly limits: PreviewLimits

  constructor(private readonly options: PreviewServiceOptions) {
    this.limits = { ...PREVIEW_LIMITS, ...options.limits }
  }

  async start(body: unknown): Promise<PreviewStarted> {
    const request = startBody(body)
    this.session?.end('replaced')
    const path = await this.options.ffmpegPath()
    // Another start may have come in while this one waited.
    this.session?.end('replaced')
    const session = new PreviewSession(request, path, this.limits, this.options.send, (ended) => {
      if (this.session === ended) {
        this.session = undefined
      }
    })
    this.session = session
    return session.started
  }

  private current(body: unknown): PreviewSession | undefined {
    const id = idOf(body)
    return id !== undefined && this.session?.id === id ? this.session : undefined
  }

  ack(body: unknown): PreviewAckAnswer {
    const session = this.current(body)
    if (!session || !isRecord(body)) {
      return { running: false, remainingSeconds: 0 }
    }
    session.acknowledge(typeof body.shown === 'number' ? body.shown : 0, body.keyframesOnly === true)
    return { running: true, remainingSeconds: session.remainingSeconds }
  }

  extend(body: unknown): PreviewAckAnswer {
    const session = this.current(body)
    if (!session) {
      return { running: false, remainingSeconds: 0 }
    }
    session.extend()
    return { running: true, remainingSeconds: session.remainingSeconds }
  }

  stop(body: unknown): PreviewAckAnswer {
    this.current(body)?.end('stopped')
    return { running: false, remainingSeconds: 0 }
  }

  /** Ends the preview and kills its FFmpeg at once, for a server that is about to exit. */
  close(): void {
    this.session?.end('stopped', undefined, true)
  }
}

/**
 * plugin-ui-utils writes a line for every request it answers, and the Homebridge UI puts each in its
 * log: once a second while a preview runs, every five while the page listens to a camera's
 * events, and every fifteen for how a camera is doing. Those lines are left out; others stay.
 */
export function quietRepeatedRequests(target: Pick<Console, 'log'> = console): void {
  const log = target.log.bind(target)
  target.log = (...args: Array<unknown>) => {
    if (args[0] === 'Incoming Request:' && typeof args[1] === 'string' && (args[1].startsWith('/preview/') || args[1] === ONVIF_PATHS.listenBeat || args[1] === CAMERA_STATUS_PATH)) {
      return
    }
    log(...args)
  }
}
