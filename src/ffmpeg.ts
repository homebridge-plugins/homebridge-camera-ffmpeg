import type { Writable } from 'node:stream'

import type { StreamRequestCallback } from 'homebridge'

import type { Logger } from './logger.js'
import type { FfmpegProgress } from './settings.js'
import type { StreamingDelegate } from './streamingDelegate.js'

import { FfmpegRun } from './ffmpegRunner.js'

// Error lines from one live view FFmpeg that are logged without debug, when it fails.
export const MAX_ERROR_LINES = 5

export class FfmpegProcess {
  private readonly run: FfmpegRun
  readonly stdin: Writable

  constructor(cameraName: string, sessionId: string, videoProcessor: string, ffmpegArgs: Array<string>, log: Logger, debug = false, delegate: StreamingDelegate, callback?: StreamRequestCallback) {
    log.debug(`Stream command: ${videoProcessor} ${ffmpegArgs.join(' ')}`, cameraName, debug)

    let started = false
    const startTime = Date.now()
    // FFmpeg's error messages say what went wrong, but a working stream has some too, for example
    // while the decoder waits for the camera's first keyframe. Without debug, they are held and
    // shown only when FFmpeg stops on its own. A bad connection can cause one per frame, so the
    // first few are kept, and the exit message quotes the last one.
    const heldErrors: Array<string> = []
    let errorCount = 0
    let lastError: string | undefined
    let spawnFailed = false
    this.run = new FfmpegRun({
      path: videoProcessor,
      args: ffmpegArgs,
      onStderrLine: (line: string) => {
        if (callback) {
          callback()
          callback = undefined
        }
        if (/\[(?:panic|fatal|error)\]/.test(line)) {
          lastError = line.replace(/^.*\[(?:panic|fatal|error)\]\s*/, '')
          if (debug) {
            log.error(line, cameraName)
          } else {
            errorCount++
            if (heldErrors.length < MAX_ERROR_LINES) {
              heldErrors.push(line)
            }
          }
        } else if (debug) {
          log.debug(line, cameraName, true)
        }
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
      for (const line of heldErrors) {
        log.error(line, cameraName)
      }
      if (errorCount > heldErrors.length) {
        log.error(`FFmpeg reported ${errorCount - heldErrors.length} more errors. Turn on debug for this camera to see them all.`, cameraName)
      }
      log.error(`${message} (${code == null || code === 255 ? 'Unexpected' : 'Error'})${lastError ? `. FFmpeg said: ${lastError}` : ''}`, cameraName)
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
