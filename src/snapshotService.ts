/**
 * A camera's snapshots for HomeKit: what each snapshot request is answered with, and where the
 * picture comes from. One per camera, held by its streaming delegate.
 */
import type { SnapshotRequest } from 'homebridge'

import type { Logger } from './logger.js'
import type { ResolutionInfo, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'

import * as args from './ffmpeg/args.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { fetchFfmpegSnapshot, fetchHttpSnapshot } from './snapshotFetch.js'

const RESIZE_TIMEOUT = 10 * 1000
// How often the log warns about slow snapshots. The Homebridge UI asks for one every 15 seconds
// while the camera's tile is on screen, which would repeat the warning all day.
export const SLOW_SNAPSHOT_WARNING_INTERVAL = 5 * 60 * 1000
// How long an image posted with a motion or doorbell event stays the camera's snapshot.
export const POSTED_SNAPSHOT_LIFETIME = 30 * 1000

export interface SnapshotServiceOptions {
  log: Logger
  cameraName: string
  videoConfig: VideoConfig
  /** The FFmpeg to run. */
  videoProcessor: string
}

export class SnapshotService {
  private readonly log: Logger
  private readonly cameraName: string
  private readonly videoConfig: VideoConfig
  private readonly videoProcessor: string
  private snapshotPromise?: Promise<Buffer>
  /** When the log last warned about a slow snapshot. */
  private slowSnapshotWarned?: number
  // The resized copies of a snapshot, by filter. They go away with the snapshot they came from.
  private readonly resizedSnapshots = new WeakMap<Buffer, Map<string, Promise<Buffer>>>()

  constructor(options: SnapshotServiceOptions) {
    this.log = options.log
    this.cameraName = options.cameraName
    this.videoConfig = options.videoConfig
    this.videoProcessor = options.videoProcessor
  }

  private resolution(request: SnapshotRequest): ResolutionInfo {
    return args.resolution(this.videoConfig, request, true)
  }

  /** How to fetch the snapshot: see {@link args.snapshotSource}. */
  snapshotSource(snapFilter?: string): { url: string } | { ffmpegInput: string } {
    return args.snapshotSource(this.videoConfig, snapFilter)
  }

  /** The picture for a snapshot request, at the size it asks for. */
  async handleRequest(request: SnapshotRequest): Promise<Buffer> {
    const resolution = this.resolution(request)
    const cachedSnapshot = !!this.snapshotPromise

    this.log.debug(`Snapshot requested: ${request.width} x ${request.height}`, this.cameraName, this.videoConfig.debug)

    const snapshot = await (this.snapshotPromise || this.fetchSnapshot(resolution.snapFilter))

    this.log.debug(`Sending snapshot: ${resolution.width > 0 ? resolution.width : 'native'} x ${resolution.height > 0 ? resolution.height : 'native'
    }${cachedSnapshot ? ' (cached)' : ''}`, this.cameraName, this.videoConfig.debug)

    return resolution.resizeFilter ? await this.cachedResize(snapshot, resolution.resizeFilter) : snapshot
  }

  fetchSnapshot(snapFilter?: string): Promise<Buffer> {
    const startTime = Date.now()
    const source = this.snapshotSource(snapFilter)
    const snapshotPromise = ('url' in source
      ? this.fetchHttpSnapshot(source.url)
      : this.fetchFfmpegSnapshot(source.ffmpegInput, snapFilter)
    ).finally(() => {
      const runtime = (Date.now() - startTime) / 1000
      let message = `Fetching snapshot took ${runtime} seconds.`
      if (runtime < 5) {
        this.log.debug(message, this.cameraName, this.videoConfig.debug)
      } else if (runtime < 22) {
        const now = Date.now()
        if (this.slowSnapshotWarned === undefined || now - this.slowSnapshotWarned >= SLOW_SNAPSHOT_WARNING_INTERVAL) {
          this.slowSnapshotWarned = now
          this.log.warn(`${message} Slow snapshots get this warning once every ${SLOW_SNAPSHOT_WARNING_INTERVAL / 60000} minutes; debug logs each.`, this.cameraName)
        } else {
          this.log.debug(message, this.cameraName, this.videoConfig.debug)
        }
      } else {
        message += ' The request has timed out and the snapshot has not been refreshed in HomeKit.'
        this.log.error(message, this.cameraName)
      }
    })

    // Keep a successful snapshot for a few seconds, but never keep a failure:
    // the next request should try the camera again.
    this.snapshotPromise = snapshotPromise
    const forget = (): void => {
      if (this.snapshotPromise === snapshotPromise) {
        this.snapshotPromise = undefined
      }
    }
    snapshotPromise.then(() => {
      setTimeout(forget, 3 * 1000) // Expire cached snapshot after 3 seconds
    }, forget)
    return snapshotPromise
  }

  /**
   * Answers snapshot requests with an image sent to the plugin, such as the picture an AI detector
   * posts with its motion event, for a short while instead of a fresh one from the camera.
   */
  useSnapshot(image: Buffer, lifetime = POSTED_SNAPSHOT_LIFETIME): void {
    const snapshotPromise = Promise.resolve(image)
    this.snapshotPromise = snapshotPromise
    setTimeout(() => {
      if (this.snapshotPromise === snapshotPromise) {
        this.snapshotPromise = undefined
      }
    }, lifetime).unref()
  }

  private fetchHttpSnapshot(url: string): Promise<Buffer> {
    this.log.debug(`Fetching snapshot via HTTP: ${url}`, this.cameraName, this.videoConfig.debug)
    return fetchHttpSnapshot(url)
  }

  private fetchFfmpegSnapshot(input: string, snapFilter?: string): Promise<Buffer> {
    this.log.debug(`Snapshot command: ${this.videoProcessor} ${args.snapshot(input, snapFilter).join(' ')}`, this.cameraName, this.videoConfig.debug)
    return fetchFfmpegSnapshot({
      path: this.videoProcessor,
      input,
      snapFilter,
      onStderrLine: (line: string) => {
        if (this.videoConfig.debug && line.length > 0) { // For now only write anything out when debug is set
          this.log.error(line, `${this.cameraName}] [Snapshot`)
        }
      },
    })
  }

  /**
   * Resizes a snapshot once per size: HomeKit often asks for the same size several times, and for
   * several sizes at once.
   */
  private cachedResize(snapshot: Buffer, resizeFilter: string): Promise<Buffer> {
    let sizes = this.resizedSnapshots.get(snapshot)
    if (!sizes) {
      sizes = new Map()
      this.resizedSnapshots.set(snapshot, sizes)
    }
    let resized = sizes.get(resizeFilter)
    if (!resized) {
      resized = this.resizeSnapshot(snapshot, resizeFilter)
      sizes.set(resizeFilter, resized)
    }
    return resized
  }

  resizeSnapshot(snapshot: Buffer, resizeFilter?: string): Promise<Buffer> {
    return new Promise<Buffer>((resolve) => {
      const ffmpegArgs = args.resizeSnapshot(resizeFilter)

      this.log.debug(`Resize command: ${this.videoProcessor} ${ffmpegArgs.join(' ')}`, this.cameraName, this.videoConfig.debug)
      const run = new FfmpegRun({ path: this.videoProcessor, args: ffmpegArgs })
      const ffmpeg = run.process

      let done = false
      let deadline: NodeJS.Timeout | undefined
      // If resizing fails, HomeKit still gets the full-size snapshot.
      const finish = (resized?: Buffer, problem?: string): void => {
        if (done) {
          return
        }
        done = true
        clearTimeout(deadline)
        if (resized && resized.length > 0) {
          resolve(resized)
        } else {
          this.log.debug(`Could not resize the snapshot (${problem ?? 'no output'}). Sending it at full size.`, this.cameraName, this.videoConfig.debug)
          resolve(snapshot)
        }
      }
      deadline = setTimeout(() => {
        run.kill()
        finish(undefined, 'timed out')
      }, RESIZE_TIMEOUT)

      const resizeChunks: Array<Buffer> = []
      ffmpeg.stdout!.on('data', (data: Buffer) => {
        resizeChunks.push(data)
      })
      run.exited.then(({ error }) => {
        finish(error ? undefined : Buffer.concat(resizeChunks), error && `FFmpeg process creation failed: ${error.message}`)
      })
      // FFmpeg can exit before it reads all of stdin; the runner keeps that EPIPE from crashing Homebridge.
      ffmpeg.stdin!.end(snapshot)
    })
  }
}
