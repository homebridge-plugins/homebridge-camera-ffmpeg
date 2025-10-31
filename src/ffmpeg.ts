import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Writable } from 'node:stream'

import type { StreamRequestCallback } from 'homebridge'

import type { Logger } from './logger.js'
import type { FfmpegProgress } from './settings.js'
import type { StreamingDelegate } from './streamingDelegate.js'
import type { CameraConfig } from './settings.js'

import { spawn } from 'node:child_process'
import os from 'node:os'
import { env } from 'node:process'
import readline from 'node:readline'

export class FfmpegProcess {
  private readonly process: ChildProcessWithoutNullStreams
  private killTimeout?: NodeJS.Timeout
  private stopping = false
  readonly stdin: Writable
  private motionProcess?: ChildProcessWithoutNullStreams
  private lastMotionTime?: number
  private motionRestartTimeout?: NodeJS.Timeout

  constructor(cameraName: string, sessionId: string, videoProcessor: string, ffmpegArgs: string, log: Logger, debug = false, delegate: StreamingDelegate, callback?: StreamRequestCallback) {
    log.debug(`Stream command: ${videoProcessor} ${ffmpegArgs}`, cameraName, debug)

    let started = false
    const startTime = Date.now()
    this.process = spawn(videoProcessor, ffmpegArgs.split(/\s+/), { env })
    this.stdin = this.process.stdin
    // Writing to FFmpeg after it exits fails with EPIPE. Without this listener, that would crash Homebridge.
    this.stdin.on('error', (error: Error) => {
      log.debug(`FFmpeg input error: ${error.message}`, cameraName, debug)
    })

    this.process.stdout.on('data', (data) => {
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
    const stderr = readline.createInterface({
      input: this.process.stderr,
      terminal: false,
    })
    stderr.on('line', (line: string) => {
      if (callback) {
        callback()
        callback = undefined
      }
      if (debug && /\[(?:panic|fatal|error)\]/.test(line)) { // For now only write anything out when debug is set
        log.error(line, cameraName)
      } else if (debug) {
        log.debug(line, cameraName, true)
      }
    })
    this.process.on('error', (error: Error) => {
      log.error(`FFmpeg process creation failed: ${error.message}`, cameraName)
      if (callback) {
        callback(new Error('FFmpeg process creation failed'))
        callback = undefined
      }
      delegate.stopStream(sessionId)
    })
    this.process.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.killTimeout) {
        clearTimeout(this.killTimeout)
      }

      const message = `FFmpeg exited with code: ${code} and signal: ${signal}`

      if (this.stopping) {
        log.debug(`${message} (${this.process.killed ? 'Forced' : 'Expected'})`, cameraName, debug)
        return
      }

      // FFmpeg stopped on its own, so the stream is over. Tell HomeKit instead of leaving a blank stream open.
      log.error(`${message} (${code == null || code === 255 ? 'Unexpected' : 'Error'})`, cameraName)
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

  public stop(): void {
    if (this.stopping) {
      return
    }
    this.stopping = true
    if (this.process.exitCode !== null || this.process.signalCode !== null) {
      return
    }
    if (this.stdin.writable) {
      this.stdin.write(`q${os.EOL}`)
    }
    this.killTimeout = setTimeout(() => {
      this.process.kill('SIGKILL')
    }, 2 * 1000)
  }

  public startMotionDetection(
    cameraName: string,
    cameraConfig: CameraConfig,
    videoProcessor: string,
    log: Logger,
    motionDetectedCallback: () => void
  ): void {
    if (!cameraConfig.videoConfig?.subSource) {
      log.error('FFmpeg motion detection requires subSource to be configured', cameraName)
      return
    }

    const subSource = cameraConfig.videoConfig.subSource
    const cooldownSeconds = cameraConfig.motionTimeout ?? 15
    const sensitivityThreshold = cameraConfig.ffmpegMotionSensitivity ?? 0.03

    log.info(
      `Starting FFmpeg motion detection (sensitivity: ${sensitivityThreshold}, cooldown: ${cooldownSeconds}s)`,
      cameraName
    )

    const motionArgs = [
      '-hide_banner',
      '-loglevel',
      'info',
      '-rtsp_transport',
      'tcp',
      '-i',
      subSource,
      '-vf',
      `select='gt(scene,${sensitivityThreshold})',metadata=print`,
      '-an',
      '-f',
      'null',
      '-',
    ]

    this.motionProcess = spawn(videoProcessor, motionArgs, { env })

    const stderr = readline.createInterface({
      input: this.motionProcess.stderr,
      terminal: false,
    })

    stderr.on('line', (line: string) => {
      const match = line.match(/scene_score=([0-9.]+)/)
      if (match) {
        const score = Number.parseFloat(match[1])
        if (score > sensitivityThreshold) {
          const now = Date.now()
          if (!this.lastMotionTime || now - this.lastMotionTime > cooldownSeconds * 1000) {
            this.lastMotionTime = now
            log.info(`Motion detected (score: ${score.toFixed(4)})`, cameraName)
            motionDetectedCallback()
          }
        }
      }
    })

    this.motionProcess.on('error', (error: Error) => {
      log.error(`FFmpeg motion detection process error: ${error.message}`, cameraName)
    })

    this.motionProcess.on('close', (code: number) => {
      log.warn(`FFmpeg motion detection exited with code ${code}, restarting in 10 seconds...`, cameraName)

      if (this.motionRestartTimeout) {
        clearTimeout(this.motionRestartTimeout)
      }

      this.motionRestartTimeout = setTimeout(() => {
        this.startMotionDetection(cameraName, cameraConfig, videoProcessor, log, motionDetectedCallback)
      }, 10000)
    })
  }

  public stopMotionDetection(): void {
    if (this.motionRestartTimeout) {
      clearTimeout(this.motionRestartTimeout)
      this.motionRestartTimeout = undefined
    }

    if (this.motionProcess) {
      this.motionProcess.kill('SIGTERM')
      this.motionProcess = undefined
    }
  }
}
