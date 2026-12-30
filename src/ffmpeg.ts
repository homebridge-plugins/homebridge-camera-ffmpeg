import type { Buffer } from 'node:buffer'
import type { Writable } from 'node:stream'

import type { StreamRequestCallback } from 'homebridge'

import type { Logger } from './logger.js'
import type { FfmpegProgress } from './settings.js'
import type { StreamingDelegate } from './streamingDelegate.js'

import { saysBroken } from './cameraStatus.js'
import { FfmpegRun } from './ffmpegRunner.js'

// Error lines from one live view FFmpeg that are logged without debug, when it fails.
export const MAX_ERROR_LINES = 5

/**
 * What an FFmpeg writes on stderr, for the log. With debug, every line goes to the log as it comes.
 * FFmpeg's error messages say what went wrong, but a working stream has some too, for example
 * while the decoder waits for the camera's first keyframe. Without debug, they are held and shown
 * only when FFmpeg stops on its own. A bad connection can cause one per frame, so the first few
 * are kept, and the exit message quotes the last one.
 */
export class StderrLog {
  private readonly held: Array<string> = []
  private count = 0
  private last?: string

  constructor(private readonly label: string, private readonly log: Logger, private readonly debug: boolean, private readonly debugName: string) {}

  /** FFmpeg's last error message, without its level. */
  get lastError(): string | undefined {
    return this.last
  }

  line(line: string): void {
    if (/\[(?:panic|fatal|error)\]/.test(line)) {
      this.last = line.replace(/^.*\[(?:panic|fatal|error)\]\s*/, '')
      if (this.debug) {
        this.log.error(line, this.label)
      } else {
        this.count++
        if (this.held.length < MAX_ERROR_LINES) {
          this.held.push(line)
        }
      }
    } else if (this.debug) {
      this.log.debug(line, this.label, true)
    }
  }

  /** Logs the errors held back, and how FFmpeg exited, with its last error. */
  exited(code: number | null, signal: NodeJS.Signals | null, after = ''): void {
    for (const line of this.held) {
      this.log.error(line, this.label)
    }
    if (this.count > this.held.length) {
      this.log.error(`FFmpeg reported ${this.count - this.held.length} more errors. Turn on ${this.debugName} to see them all.`, this.label)
    }
    this.log.error(`FFmpeg exited with code: ${code} and signal: ${signal} (${code == null || code === 255 ? 'Unexpected' : 'Error'})${this.last ? `. FFmpeg said: ${this.last}` : ''}${after}`, this.label)
  }
}

export class FfmpegProcess {
  private readonly run: FfmpegRun
  readonly stdin: Writable

  constructor(cameraName: string, sessionId: string, videoProcessor: string, ffmpegArgs: Array<string>, log: Logger, debug = false, delegate: StreamingDelegate, callback?: StreamRequestCallback) {
    log.debug(`Stream command: ${videoProcessor} ${ffmpegArgs.join(' ')}`, cameraName, debug)

    let started = false
    const startTime = Date.now()
    const stderr = new StderrLog(cameraName, log, debug, 'debug for this camera')
    let spawnFailed = false
    let broken = false
    this.run = new FfmpegRun({
      path: videoProcessor,
      args: ffmpegArgs,
      onStderrLine: (line: string) => {
        if (callback) {
          callback()
          callback = undefined
        }
        if (!broken && saysBroken(line)) {
          broken = true
          delegate.onBrokenVideo?.()
        }
        stderr.line(line)
      },
    })
    const process = this.run.process
    this.stdin = process.stdin!

    process.stdout!.on('data', (data) => {
      const progress = this.parseProgress(data)
      if (progress) {
        if (!started && progress.frame > 0) {
          started = true
          const runtime = (Date.now() - startTime) / 1000
          const message = `Getting the first frames took ${runtime} seconds.`
          if (runtime < 5) {
            log.debug(message, cameraName, debug)
          } else if (runtime < 22) {
            log.warn(message, cameraName)
          } else {
            log.error(message, cameraName)
          }
        }
      }
    })
    process.on('error', (error: Error) => {
      spawnFailed = true
      log.error(`FFmpeg process creation failed: ${error.message}`, cameraName)
      if (callback) {
        callback(new Error('FFmpeg process creation failed'))
        callback = undefined
      }
      delegate.stopStream(sessionId)
    })
    // After stderr is closed, so that its last lines have been read.
    process.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      const message = `FFmpeg exited with code: ${code} and signal: ${signal}`

      if (spawnFailed) {
        return
      }
      if (this.run.stopping) {
        log.debug(`${message} (${signal === 'SIGKILL' ? 'Forced' : 'Expected'})`, cameraName, debug)
        return
      }

      // FFmpeg stopped on its own, so the stream is over. Tell HomeKit instead of leaving a blank stream open.
      stderr.exited(code, signal)
      delegate.stopStream(sessionId)
      if (!started && callback) {
        callback(new Error(message))
        callback = undefined
      } else {
        delegate.controller.forceStopStreamingSession(sessionId)
      }
    })
  }

  parseProgress(data: Uint8Array): FfmpegProgress | undefined {
    const input = data.toString()

    if (input.indexOf('frame=') === 0) {
      try {
        const progress = new Map<string, string>()
        input.split(/\r?\n/).forEach((line) => {
          const split = line.split('=', 2)
          progress.set(split[0], split[1])
        })

        return {
          frame: Number.parseInt(progress.get('frame')!),
          fps: Number.parseFloat(progress.get('fps')!),
          stream_q: Number.parseFloat(progress.get('stream_0_0_q')!),
          bitrate: Number.parseFloat(progress.get('bitrate')!),
          total_size: Number.parseInt(progress.get('total_size')!),
          out_time_us: Number.parseInt(progress.get('out_time_us')!),
          out_time: progress.get('out_time')!.trim(),
          dup_frames: Number.parseInt(progress.get('dup_frames')!),
          drop_frames: Number.parseInt(progress.get('drop_frames')!),
          speed: Number.parseFloat(progress.get('speed')!),
          progress: progress.get('progress')!.trim(),
        }
      } catch {
        return undefined
      }
    } else {
      return undefined
    }
  }

  /**
   * Asks FFmpeg to quit, and kills it if it has not after two seconds. FFmpeg for two-way audio has
   * already read its whole input, so it gets SIGTERM instead.
   */
  public stop(): void {
    this.run.stop()
  }
}

export interface ReturnAudioOptions {
  /** How the log names it, such as `Front Door] [Two-way`. */
  label: string
  videoProcessor: string
  args: Array<string>
  /** HomeKit's audio from the Home app's microphone, described as an SDP; FFmpeg reads it on stdin. */
  sdp: string
  log: Logger
  /** Every line FFmpeg writes goes to the log: `debugReturn`. */
  debug?: boolean
  /** Takes what FFmpeg writes on stdout, for an output of `pipe:1`; without it, stdout is not read. */
  onStdout?: (chunk: Buffer) => void
  /** Hears once when FFmpeg ends without stop(): it failed, or could not start. */
  onExit?: () => void
}

/**
 * The FFmpeg that plays the Home app's microphone through the camera. Talking back comes on top of
 * the live view, so when this FFmpeg fails, the log says why and the video goes on.
 */
export class ReturnAudioProcess {
  private readonly run: FfmpegRun

  /** Settles once FFmpeg has exited. Never rejects. */
  get exited(): Promise<unknown> {
    return this.run.exited
  }

  constructor(options: ReturnAudioOptions) {
    const { label, log, debug = false } = options
    log.debug(`Stream command: ${options.videoProcessor} ${options.args.join(' ')}`, label, debug)
    const stderr = new StderrLog(label, log, debug, 'debugReturn for this camera')
    this.run = new FfmpegRun({
      path: options.videoProcessor,
      args: options.args,
      stdout: options.onStdout !== undefined,
      // stdin carries the SDP: stop() ends FFmpeg with SIGTERM.
      quitOnStdin: false,
      onStderrLine: line => stderr.line(line),
    })
    if (options.onStdout) {
      this.run.process.stdout!.on('data', options.onStdout)
    }
    this.run.process.stdin!.end(options.sdp)
    void this.run.exited.then(({ code, signal, error }) => {
      if (error) {
        log.error(`FFmpeg process creation failed: ${error.message}. Talking back is off for this stream; the video goes on.`, label)
      } else if (this.run.stopping) {
        log.debug(`FFmpeg exited with code: ${code} and signal: ${signal} (${signal === 'SIGKILL' ? 'Forced' : 'Expected'})`, label, debug)
        return
      } else {
        stderr.exited(code, signal, '. Talking back stopped for this stream; the video goes on.')
      }
      options.onExit?.()
    })
  }

  /** Ends FFmpeg with SIGTERM, and kills it if it is still running two seconds later. */
  stop(): void {
    this.run.stop()
  }
}
