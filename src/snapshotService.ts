/**
 * A camera's snapshots for HomeKit: what each snapshot request is answered with, and where the
 * picture comes from. One per camera, held by its streaming delegate.
 *
 * An image posted with a motion or doorbell event answers every request while it lasts. Otherwise
 * a picture comes from video the plugin already has, when there is a recent enough one:
 *  1. the newest keyframe of the HomeKit Secure Video prebuffer, while it runs;
 *  2. the newest picture of the snapshot feed, while it runs;
 *  3. failing those, a fresh snapshot fetched from the camera, as before.
 *
 * The Homebridge UI's camera tiles ask for 640x360 and give no reason; the Home app gives a reason
 * (periodic or event) for a camera that records, and may give none for one that does not. So only
 * a request that gives no reason and asks for 640x360 is taken for the UI's. Every other request
 * gets a picture from running video only when it is no older than a fetched snapshot can be when
 * it is sent again: the Home app keeps the freshness it had. The UI's take a picture from running
 * video when it is at most 10 seconds old, as old as a snapshot the UI keeps for itself.
 *
 * The UI's requests, when they keep coming, as they do every 15 seconds for each tile on screen,
 * start the snapshot feed (see {@link SnapshotFeeder}), unless the prebuffer answers them; so does
 * one that takes long to fetch, after which the UI waits longer before it asks again. The feed
 * stops when they stop, and at shutdown. Should a Home app request look like the UI's, it still
 * gets a picture no older than the camera's keyframe interval, and never older than 10 seconds.
 */
import type { SnapshotRequest } from 'homebridge'

import type { Logger } from './logger.js'
import type { PrebufferKeyframe } from './prebuffer.js'
import type { ResolutionInfo, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'

import * as args from './ffmpeg/args.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { SnapshotFeeder } from './snapshotFeeder.js'
import { fetchFfmpegSnapshot, fetchHttpSnapshot } from './snapshotFetch.js'

const RESIZE_TIMEOUT = 10 * 1000
// Decoding one keyframe the plugin already has takes a fraction of a second.
export const KEYFRAME_SNAPSHOT_TIMEOUT = 5 * 1000
// How long a fetched snapshot answers the requests that follow it, such as HomeKit asking for
// several sizes at once. Also the oldest picture from running video that any request but the
// Homebridge UI's gets: a fetched snapshot can be that old when it is sent again.
export const FETCHED_SNAPSHOT_KEEP = 3 * 1000
// The oldest picture from running video that the Homebridge UI's requests get: as old as a
// snapshot the UI keeps for itself. A Home app request that looks like the UI's gets this too, so
// it is kept short.
export const RUNNING_VIDEO_MAX_AGE = 10 * 1000
// Two of the Homebridge UI's requests this close start the snapshot feed: the UI asks every
// 15 seconds while a camera's tile is on screen. Requests within FETCHED_SNAPSHOT_KEEP of each
// other count as one, as HomeKit asks for several sizes at once.
export const FEED_START_WINDOW = 30 * 1000
// One of the UI's requests that takes this long to fetch starts the feed at once: after an
// answer this slow, the UI waits 30 seconds, then up to 2 minutes, before it asks again.
export const SLOW_FETCH = 3 * 1000
// The feed stops after this long without a request from the Homebridge UI.
export const FEED_IDLE_TIMEOUT = 45 * 1000
// How often the log warns about slow snapshots. The Homebridge UI asks for one every 15 seconds
// while the camera's tile is on screen, which would repeat the warning all day.
export const SLOW_SNAPSHOT_WARNING_INTERVAL = 5 * 60 * 1000
// How long an image posted with a motion or doorbell event stays the camera's snapshot.
export const POSTED_SNAPSHOT_LIFETIME = 30 * 1000

/**
 * A keyframe a snapshot can be decoded from, such as the prebuffer's newest. `fragment` is the same
 * object for as long as the keyframe is the newest, so that it is decoded once for each size.
 */
export type SnapshotKeyframe = Pick<PrebufferKeyframe, 'time' | 'mp4'> & { fragment: object }

export interface SnapshotServiceOptions {
  log: Logger
  cameraName: string
  videoConfig: VideoConfig
  /** The FFmpeg to run. */
  videoProcessor: string
  /** The newest keyframe of the camera's video, while something keeps it coming, such as the prebuffer. */
  keyframe?: () => SnapshotKeyframe | undefined
  /** How old that keyframe may be for any request, in milliseconds; the Homebridge UI's alone take one up to RUNNING_VIDEO_MAX_AGE without it. */
  keyframeMaxAge?: number
  /** Where the keyframe comes from, for the log. */
  keyframeFrom?: string
}

/** A snapshot request's picture, and where it came from, for the log. */
interface Answer {
  image: Buffer
  from: string
}

/** The size the Homebridge UI's camera tiles ask for (Homebridge UI 5.31). */
export const UI_SNAPSHOT_WIDTH = 640
export const UI_SNAPSHOT_HEIGHT = 360

/** Whether a request comes with a reason, as the Home app's do for a camera that records. */
export function hasReason(request: SnapshotRequest): boolean {
  return request.reason !== undefined && request.reason !== null
}

/**
 * Whether a request looks like the Homebridge UI's: no reason, and 640x360. The Home app may also
 * give no reason, for a camera that does not record, so the size has to match as well.
 */
export function fromHomebridgeUi(request: SnapshotRequest): boolean {
  return !hasReason(request) && request.width === UI_SNAPSHOT_WIDTH && request.height === UI_SNAPSHOT_HEIGHT
}

export class SnapshotService {
  private readonly log: Logger
  private readonly cameraName: string
  private readonly videoConfig: VideoConfig
  private readonly videoProcessor: string
  private readonly keyframe?: () => SnapshotKeyframe | undefined
  private readonly keyframeMaxAge?: number
  private readonly keyframeFrom: string
  /** Where the snapshot feed reads the camera, if it can run for this camera. */
  private feedInput?: string
  private feeder?: SnapshotFeeder
  private feedIdle?: NodeJS.Timeout
  /**
   * When the last request from the Homebridge UI came that the prebuffer did not answer, by the filters
   * it asked for: the feed gives pictures of one size.
   */
  private readonly lastPolls = new Map<string, number>()
  private stopped = false
  private snapshotPromise?: Promise<Buffer>
  /** An image posted with a motion or doorbell event, while it is the camera's snapshot. */
  private posted?: { image: Buffer }
  /** The prebuffer's keyframes as JPEGs, by filter. They go away with their fragment. */
  private readonly keyframeSnapshots = new WeakMap<object, Map<string, Promise<Buffer>>>()
  /** When the log last warned about a slow snapshot. */
  private slowSnapshotWarned?: number
  // The resized copies of a snapshot, by filter. They go away with the snapshot they came from.
  private readonly resizedSnapshots = new WeakMap<Buffer, Map<string, Promise<Buffer>>>()

  constructor(options: SnapshotServiceOptions) {
    this.log = options.log
    this.cameraName = options.cameraName
    this.videoConfig = options.videoConfig
    this.videoProcessor = options.videoProcessor
    this.keyframe = options.keyframe
    this.keyframeMaxAge = options.keyframeMaxAge
    this.keyframeFrom = options.keyframeFrom ?? 'the prebuffer\'s newest keyframe'
    this.feedInput = args.snapshotFeedInput(this.videoConfig)
  }

  /** Stops the snapshot feed for good, when Homebridge shuts down. */
  stop(): void {
    this.stopped = true
    this.stopFeed()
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
    const ui = fromHomebridgeUi(request)

    this.log.debug(`Snapshot requested: ${request.width} x ${request.height}${hasReason(request) ? '' : ' (no reason given)'}${ui ? ', as the Homebridge UI asks' : ''}`, this.cameraName, this.videoConfig.debug)

    const answer = await this.answer(resolution, ui)

    this.log.debug(`Sending snapshot: ${resolution.width > 0 ? resolution.width : 'native'} x ${resolution.height > 0 ? resolution.height : 'native'
    }${answer.from}`, this.cameraName, this.videoConfig.debug)
    return answer.image
  }

  private async answer(resolution: ResolutionInfo, ui: boolean): Promise<Answer> {
    const resize = async (snapshot: Buffer): Promise<Buffer> => resolution.resizeFilter ? await this.cachedResize(snapshot, resolution.resizeFilter) : snapshot
    if (this.posted) {
      return { image: await resize(this.posted.image), from: ' (posted image)' }
    }

    const maxAge = ui ? RUNNING_VIDEO_MAX_AGE : FETCHED_SNAPSHOT_KEEP
    const fromPrebuffer = await this.fromPrebuffer(resolution, this.keyframeMaxAge ?? maxAge)
    if (fromPrebuffer) {
      return fromPrebuffer
    }

    const filter = args.snapshotFilters(resolution)
    if (ui) {
      this.poll(filter)
    }
    const fromFeed = this.fromFeed(filter, maxAge)
    if (fromFeed) {
      return fromFeed
    }

    const cachedSnapshot = !!this.snapshotPromise
    const started = Date.now()
    try {
      const snapshot = await (this.snapshotPromise || this.fetchSnapshot(resolution.snapFilter))
      return { image: await resize(snapshot), from: cachedSnapshot ? ' (cached)' : '' }
    } finally {
      if (ui) {
        if (Date.now() - started >= SLOW_FETCH) {
          this.startFeed(filter)
        }
        this.keepFeed(filter)
      }
    }
  }

  /**
   * Notes a request from the Homebridge UI that the prebuffer did not answer. It keeps the feed
   * running, and the second within FEED_START_WINDOW starts it.
   */
  private poll(filter?: string): void {
    this.keepFeed(filter)
    const now = Date.now()
    const previous = this.lastPolls.get(filter ?? '')
    if (previous !== undefined && now - previous <= FETCHED_SNAPSHOT_KEEP) {
      return
    }
    for (const [other, time] of this.lastPolls) {
      if (now - time > FEED_START_WINDOW) {
        this.lastPolls.delete(other)
      }
    }
    this.lastPolls.set(filter ?? '', now)
    if (previous !== undefined && now - previous <= FEED_START_WINDOW) {
      this.startFeed(filter)
    }
  }

  /** The feed's newest picture, when it is at the size and with the filters asked, and recent enough. */
  private fromFeed(filter: string | undefined, maxAge: number): Answer | undefined {
    const feeder = this.currentFeeder()
    const latest = feeder && feeder.filter === filter ? feeder.latest : undefined
    const age = latest ? Date.now() - latest.time : Number.POSITIVE_INFINITY
    if (!latest || age > maxAge) {
      return undefined
    }
    return { image: latest.image, from: ` (the snapshot feed, ${(age / 1000).toFixed(1)} seconds old)` }
  }

  /** The feed, unless its source turned out to be a still image: then each snapshot is fetched from now on. */
  private currentFeeder(): SnapshotFeeder | undefined {
    if (this.feeder?.notVideo) {
      this.feedInput = undefined
      this.stopFeed()
    }
    return this.feeder
  }

  private startFeed(filter?: string): void {
    if (this.stopped || this.currentFeeder() || !this.feedInput) {
      return
    }
    this.log.debug('Snapshot requests as the Homebridge UI sends them keep coming: starting the snapshot feed.', this.cameraName, this.videoConfig.debug)
    this.feeder = new SnapshotFeeder({
      log: this.log,
      cameraName: this.cameraName,
      videoProcessor: this.videoProcessor,
      input: this.feedInput,
      filter,
      debug: this.videoConfig.debug,
    })
    this.feeder.start()
    this.keepFeed(filter)
  }

  /** Keeps a running feed going for another FEED_IDLE_TIMEOUT, if it gives pictures with these filters. */
  private keepFeed(filter?: string): void {
    if (!this.feeder || this.feeder.filter !== filter) {
      return
    }
    clearTimeout(this.feedIdle)
    this.feedIdle = setTimeout(() => {
      this.log.debug('No more snapshot requests from the Homebridge UI: stopping the snapshot feed.', this.cameraName, this.videoConfig.debug)
      this.stopFeed()
    }, FEED_IDLE_TIMEOUT)
    this.feedIdle.unref()
  }

  private stopFeed(): void {
    clearTimeout(this.feedIdle)
    this.feedIdle = undefined
    this.feeder?.stop()
    this.feeder = undefined
  }

  /**
   * The prebuffer's newest keyframe at the size asked, decoded once per size, when the prebuffer
   * runs and the keyframe is no older than `maxAge`. Not for a camera with a stillImageSource: its
   * snapshots come from there. Anything that goes wrong leaves the request to a fetch.
   */
  private async fromPrebuffer(resolution: ResolutionInfo, maxAge: number): Promise<Answer | undefined> {
    const keyframe = this.videoConfig.stillImageSource ? undefined : this.keyframe?.()
    const age = keyframe ? Date.now() - keyframe.time : Number.POSITIVE_INFINITY
    if (!keyframe || age > maxAge) {
      return undefined
    }
    const filter = args.snapshotFilters(resolution) ?? ''
    let sizes = this.keyframeSnapshots.get(keyframe.fragment)
    if (!sizes) {
      sizes = new Map()
      this.keyframeSnapshots.set(keyframe.fragment, sizes)
    }
    let decoded = sizes.get(filter)
    if (!decoded) {
      decoded = this.decodeKeyframe(keyframe.mp4(), filter)
      sizes.set(filter, decoded)
    }
    try {
      return { image: await decoded, from: ` (${this.keyframeFrom}, ${(age / 1000).toFixed(1)} seconds old)` }
    } catch (error) {
      this.log.debug(`Could not take the snapshot from ${this.keyframeFrom} (${(error as Error).message}). Fetching one.`, this.cameraName, this.videoConfig.debug)
      return undefined
    }
  }

  private decodeKeyframe(mp4: Buffer, filter?: string): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const ffmpegArgs = args.keyframeSnapshot(filter || undefined)
      this.log.debug(`Keyframe snapshot command: ${this.videoProcessor} ${ffmpegArgs.join(' ')}`, this.cameraName, this.videoConfig.debug)
      let lastLine: string | undefined
      // The MP4 is on stdin, where a "q" to stop would land in the video.
      const run = new FfmpegRun({
        path: this.videoProcessor,
        args: ffmpegArgs,
        quitOnStdin: false,
        onStderrLine: (line: string) => {
          if (line.trim().length > 0) {
            lastLine = line.trim()
          }
        },
      })
      let failure: string | undefined
      const deadline = setTimeout(() => {
        failure = 'timed out'
        run.kill()
      }, KEYFRAME_SNAPSHOT_TIMEOUT)
      const chunks: Array<Buffer> = []
      run.process.stdout!.on('data', (data: Buffer) => {
        chunks.push(data)
      })
      run.exited.then(({ error }) => {
        clearTimeout(deadline)
        const image = Buffer.concat(chunks)
        if (!error && !failure && image.length > 0) {
          resolve(image)
        } else {
          reject(new Error(error ? `FFmpeg process creation failed: ${error.message}` : failure ?? lastLine ?? 'no output'))
        }
      })
      // FFmpeg exits after the first picture, before it reads the rest; the runner keeps that EPIPE from crashing Homebridge.
      run.process.stdin!.end(mp4)
    })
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
      setTimeout(forget, FETCHED_SNAPSHOT_KEEP)
    }, forget)
    return snapshotPromise
  }

  /**
   * Answers snapshot requests with an image sent to the plugin, such as the picture an AI detector
   * posts with its motion event, for a short while instead of a fresh one from the camera.
   */
  useSnapshot(image: Buffer, lifetime = POSTED_SNAPSHOT_LIFETIME): void {
    const posted = { image }
    this.posted = posted
    setTimeout(() => {
      if (this.posted === posted) {
        this.posted = undefined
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
