import type { Readable, Writable } from 'node:stream'

import type { Logger } from './logger.js'
import type { MP4Atom, Mp4Session, PrebufferFmp4 } from './settings.js'

import { Buffer } from 'node:buffer'
import EventEmitter from 'node:events'

import { FfmpegRun } from './ffmpegRunner.js'
import { parseFragmentedMP4 } from './recordingDelegate.js'
import { PREBUFFER_LENGTH } from './settings.js'

// Wait this long before restarting a prebuffer that stopped, doubling after each quick failure.
export const PREBUFFER_RESTART_DELAY = 5 * 1000
export const PREBUFFER_MAX_RESTART_DELAY = 5 * 60 * 1000
// A run this long counts as healthy, so the next restart waits the shortest delay again.
const PREBUFFER_HEALTHY_RUN = 60 * 1000
// Restart the prebuffer when FFmpeg receives no frame from the camera for this long.
export const PREBUFFER_STALL_TIMEOUT = 30 * 1000
// Video waiting for a recording that cannot keep up with the camera. Past this, end the recording.
export const MAX_PENDING_RECORDING_BYTES = 32 * 1024 * 1024
// The lines FFmpeg's -progress writes, such as "frame=25", as opposed to its error messages.
const PROGRESS_LINE = /^[a-z0-9_]+=/

/** The newest keyframe of a running prebuffer, for a snapshot. */
export interface PrebufferKeyframe {
  /** About when the camera sent the keyframe, in milliseconds since the epoch. */
  time: number
  /** The fragment that starts with the keyframe: the same object for as long as it is the newest. */
  fragment: MP4Atom
  /** The keyframe as an MP4 that FFmpeg can read: the stream header and the whole fragment. */
  mp4: () => Buffer
}

/** The index of the newest fragment in the buffer, or -1. */
function newestFragmentIndex(buffer: Array<PrebufferFmp4>): number {
  for (let index = buffer.length - 1; index >= 0; index--) {
    if (buffer[index].atom.type === 'moof') {
      return index
    }
  }
  return -1
}

export class PreBuffer {
  prebufferFmp4: Array<PrebufferFmp4> = []
  events = new EventEmitter()
  released = false
  private prebufferSession?: Mp4Session
  private starting?: Promise<Mp4Session>
  private watchdog?: NodeJS.Timeout
  private restartTimer?: NodeJS.Timeout
  private restartDelay = PREBUFFER_RESTART_DELAY
  private stallTimeout = PREBUFFER_STALL_TIMEOUT
  private lastFrame = 0
  private stopped = false
  private startTime = 0
  private lastData = 0
  private lastFfmpegError?: string
  ftyp?: MP4Atom
  moov?: MP4Atom
  idrInterval = 0
  prevIdr = 0

  private readonly log: Logger
  private readonly ffmpegInput: string
  private readonly cameraName: string
  private readonly ffmpegPath: string
  private readonly audio: boolean

  // `audio` says whether recordings may carry the camera's audio. Without it, the prebuffer leaves
  // the audio out instead of encoding it all the time for nothing.
  constructor(log: Logger, ffmpegInput: string, cameraName: string, videoProcessor: string, audio = true) {
    this.log = log
    this.ffmpegInput = ffmpegInput
    this.cameraName = cameraName
    this.ffmpegPath = videoProcessor
    this.audio = audio
  }

  /**
   * True while the prebuffer runs and has the camera's stream header, so a recording can use it.
   */
  get ready(): boolean {
    return !!this.prebufferSession && !!this.moov
  }

  async startPreBuffer(): Promise<Mp4Session> {
    this.stopped = false
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.prebufferSession) {
      return this.prebufferSession
    }
    // Startup and a recording request can both ask at once; start only one FFmpeg.
    if (!this.starting) {
      this.starting = this.launch().finally(() => {
        this.starting = undefined
      })
    }
    return this.starting
  }

  /**
   * Stops the prebuffer for good, for example when Homebridge shuts down.
   */
  stop(): void {
    this.stopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.prebufferSession) {
      this.end(this.prebufferSession, 'stopped')
    }
  }

  private async launch(): Promise<Mp4Session> {
    this.log.debug('start prebuffer', this.cameraName)

    if (this.stopped) {
      throw new Error('The prebuffer was stopped while it was starting.')
    }

    // FFmpeg sends the video on stdout, straight to this process: nothing else on the machine can
    // read it or send video in its place. Its progress goes to stderr, between its error messages.
    // The source first, for a videoProcessor script that reads its first argument.
    const args: Array<string> = this.ffmpegInput.split(/\s+/).filter(arg => arg.length > 0)
    args.push('-hide_banner', '-loglevel', 'error', '-progress', 'pipe:2')
    args.push('-f', 'mp4', '-vcodec', 'copy', ...(this.audio ? [] : ['-an']), '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1')

    const run = new FfmpegRun({
      path: this.ffmpegPath,
      args,
      stdin: false,
      onStderrLine: (line: string) => {
        // Fragments only arrive at each keyframe, which some cameras send less than once a
        // minute, so the frame count tells whether video still flows.
        if (PROGRESS_LINE.test(line)) {
          if (line.startsWith('frame=')) {
            const frame = Number.parseInt(line.slice(6), 10)
            if (frame > this.lastFrame) {
              this.lastFrame = frame
              this.lastData = Date.now()
            }
          }
          return
        }
        // Keep the last message, so the log can say why FFmpeg stopped.
        if (line.trim().length > 0) {
          this.lastFfmpegError = line.trim()
        }
        this.log.debug(line, `${this.cameraName}] [Prebuffer`)
      },
    })
    const created: Mp4Session = { process: run }
    this.prebufferSession = created
    this.startTime = Date.now()
    this.lastData = this.startTime
    this.lastFrame = 0
    this.lastFfmpegError = undefined
    this.readAtoms(created, run.process.stdout!)
    // FFmpeg has exited and stderr is read by then, so the last FFmpeg message is known.
    run.exited.then(({ code, signal, error }) => {
      this.end(created, error ? `FFmpeg could not be started: ${error.message}` : `FFmpeg exited with code ${code} and signal ${signal}`)
    })

    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastData > this.stallTimeout) {
        this.end(created, `no video from the camera for ${this.stallTimeout / 1000} seconds`)
      }
    }, this.stallTimeout / 3)
    this.watchdog.unref()

    return created
  }

  private async readAtoms(session: Mp4Session, video: Readable): Promise<void> {
    try {
      for await (const atom of parseFragmentedMP4(video)) {
        if (this.prebufferSession !== session) {
          return
        }
        const now = Date.now()
        this.lastData = now
        if (!this.ftyp) {
          this.ftyp = atom
        } else if (!this.moov) {
          this.moov = atom
        } else {
          if (atom.type === 'mdat') {
            if (this.prevIdr) {
              this.idrInterval = now - this.prevIdr
            }
            this.prevIdr = now
          }

          this.prebufferFmp4.push({
            atom,
            time: now,
          })
        }

        this.trim(now)

        this.events.emit('atom', atom)
      }
    } catch (error) {
      // FFmpeg usually exits right after its output closes. Give its exit a moment to say why,
      // and end the run here only if FFmpeg keeps running.
      const reason = `the video stream from FFmpeg ended (${(error as Error).message})`
      setTimeout(() => this.end(session, reason), 2000).unref()
    }
  }

  /**
   * Drops the video that no recording can ask for: everything that arrived before the longest
   * prebuffer HomeKit may request, but never the newest whole fragment, so that a camera whose
   * keyframes are further apart than that still has one to give.
   */
  private trim(now: number): void {
    const buffer = this.prebufferFmp4
    let keepFrom = 0
    while (keepFrom < buffer.length && buffer[keepFrom].time < now - PREBUFFER_LENGTH) {
      keepFrom++
    }
    const newestFragment = newestFragmentIndex(buffer)
    if (newestFragment >= 0 && newestFragment < keepFrom) {
      keepFrom = newestFragment
    }
    if (keepFrom > 0) {
      buffer.splice(0, keepFrom)
    }
  }

  /**
   * Cleans up after a prebuffer run, whatever ended it, and schedules a restart unless stopped.
   */
  private end(session: Mp4Session, reason: string): void {
    if (this.prebufferSession !== session) {
      return
    }
    this.prebufferSession = undefined

    if (this.watchdog) {
      clearInterval(this.watchdog)
      this.watchdog = undefined
    }
    session.process.kill()

    // The next FFmpeg run sends a new stream header.
    this.ftyp = undefined
    this.moov = undefined
    this.prebufferFmp4 = []
    this.prevIdr = 0
    this.idrInterval = 0
    // Ends the recordings reading from this run.
    this.events.emit('killed')

    if (this.stopped) {
      this.log.debug('Prebuffer stopped.', this.cameraName)
      return
    }

    if (Date.now() - this.startTime > PREBUFFER_HEALTHY_RUN) {
      this.restartDelay = PREBUFFER_RESTART_DELAY
    }
    const delay = this.restartDelay
    this.restartDelay = Math.min(this.restartDelay * 2, PREBUFFER_MAX_RESTART_DELAY)

    const detail = this.lastFfmpegError ? ` FFmpeg said: ${this.lastFfmpegError}` : ''
    this.log.warn(`The prebuffer stopped: ${reason}.${detail} Restarting it in ${delay / 1000} seconds.`, this.cameraName)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      this.startPreBuffer().catch((error: Error) => {
        this.log.error(`Could not restart the prebuffer: ${error.message}`, this.cameraName)
      })
    }, delay)
    this.restartTimer.unref()
  }

  /**
   * The newest keyframe, from the newest fragment that has arrived whole: each fragment starts with
   * a keyframe. FFmpeg writes a fragment out when the next keyframe arrives, so its own keyframe is
   * about one keyframe interval older than the fragment. Before the interval is known, from the
   * second fragment on, the keyframe is taken to be as old as the run.
   */
  newestKeyframe(): PrebufferKeyframe | undefined {
    const { ftyp, moov } = this
    if (!this.ready || !ftyp || !moov) {
      return undefined
    }
    const buffer = this.prebufferFmp4
    for (let index = buffer.length - 2; index >= 0; index--) {
      const moof = buffer[index]
      const mdat = buffer[index + 1]
      if (moof.atom.type === 'moof' && mdat.atom.type === 'mdat') {
        return {
          time: this.idrInterval > 0 ? moof.time - this.idrInterval : this.startTime,
          fragment: moof.atom,
          mp4: () => Buffer.concat([ftyp.header, ftyp.data, moov.header, moov.data, moof.atom.header, moof.atom.data, mdat.atom.header, mdat.atom.data]),
        }
      }
    }
    return undefined
  }

  /**
   * Sends the buffered video to a recording's FFmpeg, which reads it with "-f mp4 -i pipe:0":
   * the stream header, the buffered fragments from the first keyframe within `requestedPrebuffer`
   * milliseconds, then the live video until the recording or the prebuffer ends.
   */
  feed(recording: Writable, requestedPrebuffer: number): void {
    if (!this.ftyp || !this.moov) {
      // Ends the recording at once, instead of leaving FFmpeg waiting for video.
      recording.destroy()
      return
    }

    let cleaned = false
    const cleanup = (): void => {
      if (cleaned) {
        return
      }
      cleaned = true
      this.log.debug('prebuffer request ended', this.cameraName)
      // eslint-disable-next-line ts/no-use-before-define
      this.events.removeListener('atom', writeAtom)
      this.events.removeListener('killed', cleanup)
      recording.removeListener('close', cleanup)
      recording.removeListener('error', cleanup)
      recording.destroy()
    }

    const writeAtom = (atom: MP4Atom): void => {
      recording.write(Buffer.concat([atom.header, atom.data]))
      // A recording that encodes slower than the camera sends would buffer here without limit.
      if (recording.writableLength > MAX_PENDING_RECORDING_BYTES) {
        this.log.warn('The recording cannot keep up with the camera. Ending this recording.', this.cameraName)
        cleanup()
      }
    }

    this.events.once('killed', cleanup)
    recording.once('close', cleanup)
    recording.once('error', cleanup)

    writeAtom(this.ftyp)
    writeAtom(this.moov)
    // A fragment is stored when it is complete, so it holds the video up to that time. Start at the
    // first one completed within the requested prebuffer, or else at the newest one.
    const now = Date.now()
    let start = this.prebufferFmp4.findIndex(prebuffer => prebuffer.atom.type === 'moof' && prebuffer.time >= now - requestedPrebuffer)
    if (start < 0) {
      start = newestFragmentIndex(this.prebufferFmp4)
    }
    for (const prebuffer of start < 0 ? [] : this.prebufferFmp4.slice(start)) {
      if (cleaned) {
        return
      }
      writeAtom(prebuffer.atom)
    }

    if (!cleaned) {
      this.events.on('atom', writeAtom)
    }
  }
}
