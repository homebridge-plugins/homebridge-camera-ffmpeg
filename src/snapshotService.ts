/**
 * A camera's snapshots for HomeKit: what each snapshot request is answered with, and where the
 * picture comes from. One per camera, held by its streaming delegate.
 *
 * An image posted with a motion or doorbell event answers every request while it lasts. Otherwise:
 *  1. the camera's own snapshot, a JPEG at an address of its own, downloaded without FFmpeg (see
 *     {@link CameraSnapshot}), when the camera has one: `stillImageSource` as a plain address, or
 *     one the camera gives through ONVIF;
 *  2. the newest keyframe of the HomeKit Secure Video prebuffer, while it runs;
 *  3. the newest picture of the snapshot feed, while it runs;
 *  4. a snapshot fetched by FFmpeg, from the video or from `stillImageSource` in FFmpeg's form.
 * When the camera's own snapshot fails, the request goes on to the others. When it takes longer than
 * CAMERA_SNAPSHOT_WAIT, a picture from what runs already, the prebuffer or the feed, answers in its
 * place; without one the request goes on waiting for the camera, as a connection to its video costs
 * it more than the slow picture does, and only after CAMERA_SNAPSHOT_LIMIT the video is asked as
 * well. A request of the Homebridge UI, which gives up after 5 seconds, starts the feed before that,
 * for its next ones. Its picture is sent as the camera gives it, or through one FFmpeg with `videoFilter` and the
 * size asked.
 *
 * The Homebridge UI's camera tiles ask for 640x360 and give no reason; the Home app gives a reason
 * (periodic or event) for a camera that records, and may give none for one that does not. So only
 * a request that gives no reason and asks for 640x360 is taken for the UI's. The UI's, and the
 * Home app's periodic ones, which refresh a tile in the background, take a picture from running
 * video, the prebuffer's or HomeKit's newest keyframe or the feed's newest picture, when it is at
 * most RUNNING_VIDEO_MAX_AGE old, as old as a snapshot the UI keeps for itself: one or two of the
 * camera's keyframe intervals. An event's, which shows what just happened, and one without a reason
 * that is not the UI's get it only when it is no older than a fetched snapshot can be when it is
 * sent again, FETCHED_SNAPSHOT_KEEP: otherwise a fresh one is fetched.
 *
 * The UI's requests that the camera's own snapshot does not answer, when they keep coming, as they
 * do every 15 seconds for each tile on screen, start the snapshot feed (see {@link SnapshotFeeder}),
 * unless the prebuffer answers them; so does one that takes long to fetch, after which the UI waits
 * longer before it asks again. A camera whose own snapshot works never starts the feed. The feed
 * stops when they stop, and at shutdown. Should a Home app request look like the UI's, it still
 * gets a picture no older than the camera's keyframe interval, and never older than 10 seconds.
 */
import type { SnapshotRequest } from 'homebridge'

import type { CameraTake } from './cameraSnapshot.js'
import type { SnapshotKind } from './cameraStatus.js'
import type { Logger } from './logger.js'
import type { PrebufferKeyframe } from './prebuffer.js'
import type { ResolutionInfo, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'

import { CameraSnapshot, ffmpegAddress } from './cameraSnapshot.js'
import * as args from './ffmpeg/args.js'
import { stillAddress } from './ffmpeg/stillAddress.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { SnapshotFeeder } from './snapshotFeeder.js'
import { fetchFfmpegSnapshot, filterSnapshot } from './snapshotFetch.js'

const RESIZE_TIMEOUT = 10 * 1000
// Decoding one keyframe the plugin already has takes a fraction of a second.
export const KEYFRAME_SNAPSHOT_TIMEOUT = 5 * 1000
// How long a fetched snapshot answers the requests that follow it, such as HomeKit asking for
// several sizes at once. Also the oldest picture from running video that an event's request, and
// one without a reason that is not the Homebridge UI's, get: a fetched snapshot can be that old when
// it is sent again.
export const FETCHED_SNAPSHOT_KEEP = 3 * 1000
// The oldest picture from running video that the Homebridge UI's requests, and the Home app's
// periodic ones, get: as old as a snapshot the UI keeps for itself. A Home app request that looks
// like the UI's gets this too, so it is kept short.
export const RUNNING_VIDEO_MAX_AGE = 10 * 1000
// HAP's ResourceRequestReason.PERIODIC: the Home app refreshing a camera's tile in the background.
export const PERIODIC_REASON = 0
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
// How long a request waits for the camera's own snapshot before a picture from the prebuffer or the
// snapshot feed answers in its place, which counts as a failure of the camera's snapshot.
export const CAMERA_SNAPSHOT_WAIT = 3 * 1000
// How long it waits before the video is asked as well: some cameras take several seconds for each
// picture, and this one would open a connection for each request.
export const CAMERA_SNAPSHOT_LIMIT = 8 * 1000
// The Homebridge UI waits 5 seconds for a tile's picture, and shows none after that: a camera whose
// own snapshot takes about as long would never have one there without the feed.
export const UI_SNAPSHOT_PATIENCE = 4.5 * 1000
// How many FFmpegs that make a snapshot from a picture the plugin has, filtering, resizing or
// decoding it, run at once for a camera; the others wait their turn. A request names any size.
export const SNAPSHOT_FFMPEG_LIMIT = 2
// How many sizes one picture is made in. HomeKit asks for a few; a request for yet another takes
// the nearest of those, at least its size where there is one, as HomeKit scales a picture anyway.
export const SIZES_PER_PICTURE = 4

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
  /** Where the keyframe comes from, for the log. */
  keyframeFrom?: string
  /** The camera's `onvif` block: its sign-in, for the camera's own snapshot. */
  onvif?: unknown
  /** The camera's own snapshot; made from `stillImageSource` and `onvif` without it. */
  camera?: CameraSnapshot
  /** How long a request waits for the camera's own snapshot; CAMERA_SNAPSHOT_WAIT without it. */
  cameraWait?: number
  /** How long before the video is asked as well; CAMERA_SNAPSHOT_LIMIT without it. */
  cameraLimit?: number
  /**
   * What FFmpeg fetches a snapshot of a size from, in place of `source`, such as a smaller stream
   * known to be at least that size; `source` where it gives none.
   */
  fetchInputFor?: (width: number, height: number) => string | undefined
}

/** What a request hands the service besides its size. */
export interface SnapshotContext {
  /** The newest keyframe that came with the request, in place of the service's own `keyframe`. */
  keyframe?: () => SnapshotKeyframe | undefined
  /** Aborted when whoever asked no longer waits: the request fails at once, and work nobody else waits on stops. */
  signal?: AbortSignal
}

/** The failure of a request whose asker is gone, and of work nobody waits on any more. */
export class SnapshotAbandoned extends Error {
  constructor() {
    super('No one waits for this snapshot any more.')
    this.name = 'SnapshotAbandoned'
  }
}

/** A snapshot request's picture, and where it came from, for the log. */
interface Answer {
  image: Buffer
  from: string
  kind: SnapshotKind
}

/**
 * The requests that wait on one piece of work. Once every one of them is gone before the work is
 * done, its signal aborts: work that has not started does not start, and a fetch stops. A request
 * without a signal waits for good.
 */
class Demand {
  private waiting = 0
  private settled = false
  private readonly controller = new AbortController()
  readonly signal = this.controller.signal

  /** The work is done: nothing aborts from now on. */
  settle(): void {
    this.settled = true
  }

  /** Counts a request in until it leaves, by the function returned, or its signal aborts. */
  join(signal?: AbortSignal): () => void {
    this.waiting++
    let gone = false
    const leave = (): void => {
      if (gone) {
        return
      }
      gone = true
      signal?.removeEventListener('abort', leave)
      this.waiting--
      if (this.waiting === 0 && !this.settled) {
        this.controller.abort()
      }
    }
    if (signal?.aborted) {
      // It would never say so again.
      leave()
    } else {
      signal?.addEventListener('abort', leave, { once: true })
    }
    return leave
  }
}

/** The camera's snapshot FFmpegs that work on a picture the plugin has: SNAPSHOT_FFMPEG_LIMIT at once. */
class FfmpegQueue {
  private running = 0
  private readonly waiting: Array<() => void> = []

  /** Starts `start` once fewer than the limit run; never, failing with SnapshotAbandoned, when `signal` aborts first. */
  run<T>(start: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) {
        reject(new SnapshotAbandoned())
        return
      }
      let go: () => void = () => {}
      const drop = (): void => {
        const index = this.waiting.indexOf(go)
        if (index >= 0) {
          this.waiting.splice(index, 1)
          reject(new SnapshotAbandoned())
        }
      }
      go = (): void => {
        signal.removeEventListener('abort', drop)
        this.running++
        start().then(resolve, reject).finally(() => {
          this.running--
          this.waiting.shift()?.()
        })
      }
      if (this.running < SNAPSHOT_FFMPEG_LIMIT) {
        go()
        return
      }
      this.waiting.push(go)
      signal.addEventListener('abort', drop, { once: true })
    })
  }
}

/** One copy of a picture, at a size asked of it, and the requests that wait on it. */
interface Copy {
  width: number
  height: number
  image: Promise<Buffer>
  demand: Demand
}

/** A size as large as can be: 0, the picture's own size, is larger than any other. */
function extent(size: number): number {
  return size > 0 ? size : Number.POSITIVE_INFINITY
}

/**
 * The copies of one picture at the sizes asked of it, by key. At most SIZES_PER_PICTURE are made;
 * a request for yet another size takes the smallest copy at least that size, or else the largest.
 * Every copy has the same filters but for its size, so none is less filtered than asked.
 */
class Copies {
  private readonly made = new Map<string, Copy>()

  constructor(private readonly keepFailures: boolean) {}

  take(key: string, width: number, height: number, make: (signal: AbortSignal) => Promise<Buffer>): Copy {
    const found = this.made.get(key)
    if (found) {
      return found
    }
    if (this.made.size >= SIZES_PER_PICTURE) {
      const copies = [...this.made.values()]
      const area = (copy: Copy): number => extent(copy.width) * extent(copy.height)
      const covering = copies.filter(copy => extent(copy.width) >= extent(width) && extent(copy.height) >= extent(height))
      return (covering.length > 0 ? covering : copies).reduce((best, copy) => covering.length > 0
        ? (area(copy) < area(best) ? copy : best)
        : (area(copy) > area(best) ? copy : best))
    }
    const demand = new Demand()
    const copy: Copy = { width, height, image: make(demand.signal), demand }
    this.made.set(key, copy)
    copy.image.then(() => demand.settle(), (error: unknown) => {
      demand.settle()
      // Work nobody waited for is made again for the next request.
      if ((!this.keepFailures || error instanceof SnapshotAbandoned) && this.made.get(key) === copy) {
        this.made.delete(key)
      }
    })
    return copy
  }
}

/** A copy's picture for one request, which waits on it until it is done or the request's signal aborts. */
async function waitFor(copy: { image: Promise<Buffer>, demand: Demand }, signal?: AbortSignal): Promise<Buffer> {
  const leave = copy.demand.join(signal)
  try {
    return await copy.image
  } finally {
    leave()
  }
}

/** `work`'s outcome, or SnapshotAbandoned as soon as `signal` aborts. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(new SnapshotAbandoned())
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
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
  private readonly keyframeFrom: string
  /** Told where each snapshot came from that something other than the Homebridge UI asked for; without a kind, that it failed. */
  onAnswer?: (kind?: SnapshotKind) => void
  /** The camera's own snapshot. */
  readonly camera: CameraSnapshot
  private readonly cameraWait: number
  private readonly cameraLimit: number
  private readonly onvif: unknown
  private readonly fetchInputFor?: (width: number, height: number) => string | undefined
  /** That the snapshot feed's source turned out to be a still image: no feed runs from then on. */
  private feedGaveStill = false
  private feeder?: SnapshotFeeder
  private feedIdle?: NodeJS.Timeout
  /**
   * When the last request from the Homebridge UI came that the prebuffer did not answer, by the filters
   * it asked for: the feed gives pictures of one size.
   */
  private readonly lastPolls = new Map<string, number>()
  private stopped = false
  /** The snapshots FFmpeg fetches, by input, while each runs and for FETCHED_SNAPSHOT_KEEP after. */
  private readonly fetched = new Map<string, { image: Promise<Buffer>, demand: Demand }>()
  /** An image posted with a motion or doorbell event, while it is the camera's snapshot. */
  private posted?: { image: Buffer }
  /** The prebuffer's keyframes as JPEGs, by filter. They go away with their fragment. */
  private readonly keyframeSnapshots = new WeakMap<object, Copies>()
  /** When the log last warned about a slow snapshot. */
  private slowSnapshotWarned?: number
  // The resized copies of a snapshot, by filter. They go away with the snapshot they came from.
  private readonly resizedSnapshots = new WeakMap<Buffer, Copies>()
  // The camera's own snapshots through videoFilter, by filter.
  private readonly filteredSnapshots = new WeakMap<Buffer, Copies>()
  /** The FFmpegs that filter, resize or decode a picture, a few at a time. */
  private readonly queue = new FfmpegQueue()

  constructor(options: SnapshotServiceOptions) {
    this.log = options.log
    this.cameraName = options.cameraName
    this.videoConfig = options.videoConfig
    this.videoProcessor = options.videoProcessor
    this.keyframe = options.keyframe
    this.keyframeFrom = options.keyframeFrom ?? 'the prebuffer\'s newest keyframe'
    const still = stillAddress(this.videoConfig.stillImageSource)
    this.camera = options.camera ?? new CameraSnapshot({
      log: this.log,
      cameraName: this.cameraName,
      address: still?.address,
      form: still?.form,
      onvif: options.onvif,
      debug: this.videoConfig.debug,
    })
    this.cameraWait = options.cameraWait ?? CAMERA_SNAPSHOT_WAIT
    this.cameraLimit = options.cameraLimit ?? CAMERA_SNAPSHOT_LIMIT
    this.onvif = options.onvif
    this.fetchInputFor = options.fetchInputFor
  }

  /** Stops the snapshot feed and the camera's own snapshot for good, when Homebridge shuts down. */
  stop(): void {
    this.stopped = true
    this.stopFeed()
    this.camera.stop()
  }

  /**
   * Whether `stillImageSource` is fetched by FFmpeg, as before 4.5.0: in FFmpeg's form, or a plain
   * address that turned out not to be the camera's snapshot. Then it is where every snapshot comes
   * from, and the prebuffer and the feed of the video are not used.
   */
  private stillForFfmpeg(): boolean {
    return !!this.videoConfig.stillImageSource?.trim() && (!args.stillImageAddress(this.videoConfig) || this.camera.handedToFfmpeg)
  }

  /**
   * Where the snapshot feed reads the camera, if it can run for this camera: what FFmpeg fetches
   * snapshots from, when that is video, or else the camera's video.
   */
  private feedInput(): string | undefined {
    if (this.feedGaveStill) {
      return undefined
    }
    return args.snapshotFeedInput({ ...this.videoConfig, stillImageSource: this.stillForFfmpeg() ? this.fetchInput() : undefined })
  }

  private resolution(request: SnapshotRequest): ResolutionInfo {
    return args.resolution(this.videoConfig, request, true)
  }

  /**
   * What FFmpeg fetches a snapshot from: `stillImageSource` while FFmpeg fetches it, or else the
   * video: for a size, what `fetchInputFor` gives for it, or `source`.
   */
  fetchInput(size?: { width: number, height: number }): string {
    const still = this.videoConfig.stillImageSource?.trim()
    if (still && this.stillForFfmpeg()) {
      // A plain address as FFmpeg's input; FFmpeg's form as it is written.
      return stillAddress(still)?.form === 'plain' ? `-i ${ffmpegAddress(still, this.onvif)}` : still
    }
    return (size && this.fetchInputFor?.(size.width, size.height)) || this.videoConfig.source!.trim()
  }

  /** The picture for a snapshot request, at the size it asks for. */
  async handleRequest(request: SnapshotRequest, context: SnapshotContext = {}): Promise<Buffer> {
    const { signal } = context
    if (signal?.aborted) {
      throw new SnapshotAbandoned()
    }
    const resolution = this.resolution(request)
    const ui = fromHomebridgeUi(request)
    // How old a picture from running video may be for this request.
    const maxAge = ui || request.reason === PERIODIC_REASON ? RUNNING_VIDEO_MAX_AGE : FETCHED_SNAPSHOT_KEEP

    this.log.debug(`Snapshot requested: ${request.width} x ${request.height}${hasReason(request) ? '' : ' (no reason given)'}${ui ? ', as the Homebridge UI asks' : ''}`, this.cameraName, this.videoConfig.debug)

    const answering = this.answer(resolution, ui, maxAge, context)
    let answer: Answer
    try {
      answer = signal ? await untilAborted(answering, signal) : await answering
    } catch (error) {
      if (!ui && !(error instanceof SnapshotAbandoned)) {
        this.onAnswer?.()
      }
      throw error
    }
    if (!ui) {
      this.onAnswer?.(answer.kind)
    }

    this.log.debug(`Sending snapshot: ${resolution.width > 0 ? resolution.width : 'native'} x ${resolution.height > 0 ? resolution.height : 'native'
    }${answer.from}`, this.cameraName, this.videoConfig.debug)
    return answer.image
  }

  private async answer(resolution: ResolutionInfo, ui: boolean, maxAge: number, context: SnapshotContext): Promise<Answer> {
    if (this.posted) {
      const image = this.posted.image
      return { image: resolution.resizeFilter ? await this.cachedResize(image, resolution, context.signal) : image, from: ' (posted image)', kind: 'posted' }
    }
    if (!this.stopped && this.camera.available()) {
      const answer = await this.fromCameraFirst(resolution, ui, maxAge, context)
      if (answer) {
        return answer
      }
    }
    return await this.fromOthers(resolution, ui, maxAge, context)
  }

  /**
   * The camera's own snapshot, or, while that is slow, a picture that costs the camera nothing more.
   * Undefined when it failed, for the others to answer.
   */
  private async fromCameraFirst(resolution: ResolutionInfo, ui: boolean, maxAge: number, context: SnapshotContext): Promise<Answer | undefined> {
    const take = this.camera.take()
    const fromCamera = this.fromCamera(take, resolution, context.signal)
    const waited = async (ms: number): Promise<Answer | undefined | 'slow'> => {
      let timer: NodeJS.Timeout | undefined
      const slow = new Promise<'slow'>(resolve => (timer = setTimeout(resolve, ms, 'slow')))
      return await Promise.race([fromCamera, slow]).finally(() => clearTimeout(timer))
    }
    const inPlace = (answer: Answer): Answer => {
      take.replaced()
      return answer
    }

    let first = await waited(this.cameraWait)
    if (first !== 'slow') {
      return first
    }
    this.log.debug(`The camera's own snapshot is taking longer than ${this.cameraWait / 1000} seconds.`, this.cameraName, this.videoConfig.debug)
    const running = this.fromRunning(resolution, ui, maxAge, context)
    const quick = await Promise.race([fromCamera, running.then(answer => answer && inPlace(answer))]) ?? await running
    if (quick) {
      return quick
    }
    const patience = ui ? Math.max(0, Math.min(UI_SNAPSHOT_PATIENCE, this.cameraLimit) - this.cameraWait) : 0
    first = await waited(patience)
    if (first !== 'slow') {
      return first
    }
    if (ui) {
      this.startFeed(args.snapshotFilters(resolution))
    }
    first = await waited(Math.max(0, this.cameraLimit - this.cameraWait - patience))
    if (first !== 'slow') {
      return first
    }
    this.log.debug(`The camera's own snapshot is taking longer than ${this.cameraLimit / 1000} seconds: trying the video as well.`, this.cameraName, this.videoConfig.debug)
    return await firstAnswer(fromCamera, this.fromOthers(resolution, ui, maxAge, context).then(inPlace))
  }

  /**
   * The camera's own snapshot, as the camera gives it, or through one FFmpeg with `videoFilter` and
   * the size asked. Undefined when it failed, for the others to answer.
   */
  private async fromCamera({ image, fresh }: CameraTake, resolution: ResolutionInfo, signal?: AbortSignal): Promise<Answer | undefined> {
    const started = Date.now()
    if (fresh) {
      void image.then(() => this.reportFetchTime(started), () => {})
    }
    try {
      const snapshot = await image
      const filter = resolution.snapFilter ? args.snapshotFilters(resolution) : undefined
      return {
        image: filter ? await this.cachedFilter(snapshot, filter, resolution, signal) : snapshot,
        from: ` (the camera's own snapshot${fresh ? '' : ', cached'}${filter ? ', filtered' : ''})`,
        kind: 'address',
      }
    } catch (error) {
      this.log.debug(`No snapshot from the camera's own snapshot address (${(error as Error).message.replace(/\.$/, '')}).`, this.cameraName, this.videoConfig.debug)
      return undefined
    }
  }

  /**
   * The picture from the prebuffer or the feed, which run already, while it is at most `maxAge` old;
   * undefined without one.
   */
  private async fromRunning(resolution: ResolutionInfo, ui: boolean, maxAge: number, context: SnapshotContext): Promise<Answer | undefined> {
    const fromPrebuffer = await this.fromPrebuffer(resolution, maxAge, context)
    if (fromPrebuffer) {
      return fromPrebuffer
    }
    const filter = args.snapshotFilters(resolution)
    if (ui) {
      this.keepFeed(filter)
    }
    return this.fromFeed(filter, maxAge)
  }

  /** The picture from the prebuffer, the feed, or fetched by FFmpeg. */
  private async fromOthers(resolution: ResolutionInfo, ui: boolean, maxAge: number, context: SnapshotContext): Promise<Answer> {
    const resize = async (snapshot: Buffer): Promise<Buffer> => resolution.resizeFilter ? await this.cachedResize(snapshot, resolution, context.signal) : snapshot
    const running = await this.fromRunning(resolution, ui, maxAge, context)
    if (running) {
      return running
    }

    const filter = args.snapshotFilters(resolution)
    if (ui) {
      this.poll(filter)
    }
    if (context.signal?.aborted) {
      throw new SnapshotAbandoned()
    }
    const input = this.fetchInput(resolution)
    // One that everyone left is being stopped, and gives no picture.
    const fetching = this.fetched.get(input)
    const cachedSnapshot = fetching !== undefined && !fetching.demand.signal.aborted
    const started = Date.now()
    try {
      if (!cachedSnapshot) {
        this.fetchSnapshot(resolution.snapFilter, input)
      }
      const snapshot = await waitFor(this.fetched.get(input)!, context.signal)
      return { image: await resize(snapshot), from: cachedSnapshot ? ' (cached)' : '', kind: this.stillForFfmpeg() ? 'still' : 'video' }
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
    return { image: latest.image, from: ` (the snapshot feed, ${(age / 1000).toFixed(1)} seconds old)`, kind: 'feed' }
  }

  /**
   * The feed, unless its source turned out to be a still image, then each snapshot is fetched from
   * now on, or the feed's source is no longer the one to read.
   */
  private currentFeeder(): SnapshotFeeder | undefined {
    if (this.feeder?.notVideo) {
      this.feedGaveStill = true
      this.stopFeed()
    } else if (this.feeder && this.feeder.input !== this.feedInput()) {
      this.stopFeed()
    }
    return this.feeder
  }

  private startFeed(filter?: string): void {
    if (this.stopped || this.currentFeeder()) {
      return
    }
    const input = this.feedInput()
    if (!input) {
      return
    }
    this.log.debug('Snapshot requests as the Homebridge UI sends them keep coming: starting the snapshot feed.', this.cameraName, this.videoConfig.debug)
    this.feeder = new SnapshotFeeder({
      log: this.log,
      cameraName: this.cameraName,
      videoProcessor: this.videoProcessor,
      input,
      mayBeStill: this.stillForFfmpeg(),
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
   * runs and the keyframe is no older than `maxAge`. Not while FFmpeg fetches `stillImageSource`:
   * the snapshots come from there. Anything that goes wrong leaves the request to a fetch.
   */
  private async fromPrebuffer(resolution: ResolutionInfo, maxAge: number, context: SnapshotContext): Promise<Answer | undefined> {
    const keyframe = this.stillForFfmpeg() ? undefined : (context.keyframe ?? this.keyframe)?.()
    const age = keyframe ? Date.now() - keyframe.time : Number.POSITIVE_INFINITY
    if (!keyframe || age > maxAge) {
      return undefined
    }
    const filter = args.snapshotFilters(resolution) ?? ''
    let sizes = this.keyframeSnapshots.get(keyframe.fragment)
    if (!sizes) {
      // A keyframe that cannot be decoded at one size is not tried again at that size.
      sizes = new Copies(true)
      this.keyframeSnapshots.set(keyframe.fragment, sizes)
    }
    const decoded = sizes.take(filter, resolution.width, resolution.height, signal => this.queue.run(() => this.decodeKeyframe(keyframe.mp4(), filter), signal))
    try {
      return { image: await waitFor(decoded, context.signal), from: ` (${this.keyframeFrom}, ${(age / 1000).toFixed(1)} seconds old)`, kind: 'running' }
    } catch (error) {
      if (error instanceof SnapshotAbandoned) {
        throw error
      }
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

  /**
   * A snapshot fetched by FFmpeg, from `input`, {@link fetchInput} by default. The requests that come
   * for the same input while it runs, and for FETCHED_SNAPSHOT_KEEP after, take it; once every
   * request that waits on it is gone, FFmpeg is stopped.
   */
  fetchSnapshot(snapFilter?: string, input = this.fetchInput()): Promise<Buffer> {
    const startTime = Date.now()
    const demand = new Demand()
    const image = this.fetchFfmpegSnapshot(input, snapFilter, demand.signal).finally(() => {
      demand.settle()
      this.reportFetchTime(startTime)
    })
    const fetched = { image, demand }

    // Keep a successful snapshot for a few seconds, but never keep a failure:
    // the next request should try the camera again.
    this.fetched.set(input, fetched)
    const forget = (): void => {
      if (this.fetched.get(input) === fetched) {
        this.fetched.delete(input)
      }
    }
    image.then(() => {
      setTimeout(forget, FETCHED_SNAPSHOT_KEEP)
    }, forget)
    return image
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

  /** Logs how long fetching a snapshot took, warning about a slow one at most every few minutes. */
  private reportFetchTime(startTime: number): void {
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
  }

  /** The camera's own snapshot through videoFilter, once for each filter and size, of a few sizes. */
  private async cachedFilter(snapshot: Buffer, filter: string, resolution: ResolutionInfo, signal?: AbortSignal): Promise<Buffer> {
    let filters = this.filteredSnapshots.get(snapshot)
    if (!filters) {
      // A failure is not kept: the next request tries again.
      filters = new Copies(false)
      this.filteredSnapshots.set(snapshot, filters)
    }
    const filtered = filters.take(filter, resolution.width, resolution.height, abandoned => this.queue.run(() => {
      this.log.debug(`Filter command: ${this.videoProcessor} ${args.resizeSnapshot(filter).join(' ')}`, this.cameraName, this.videoConfig.debug)
      return filterSnapshot({ path: this.videoProcessor, image: snapshot, filter })
    }, abandoned))
    return await waitFor(filtered, signal)
  }

  private fetchFfmpegSnapshot(input: string, snapFilter: string | undefined, signal: AbortSignal): Promise<Buffer> {
    this.log.debug(`Snapshot command: ${this.videoProcessor} ${args.snapshot(input, snapFilter).join(' ')}`, this.cameraName, this.videoConfig.debug)
    return fetchFfmpegSnapshot({
      path: this.videoProcessor,
      input,
      snapFilter,
      signal,
      onStderrLine: (line: string) => {
        if (this.videoConfig.debug && line.length > 0) { // For now only write anything out when debug is set
          this.log.error(line, `${this.cameraName}] [Snapshot`)
        }
      },
    })
  }

  /**
   * Resizes a snapshot once per size: HomeKit often asks for the same size several times, and for
   * several sizes at once. Of a few sizes; a request for yet another takes the nearest of those.
   */
  private async cachedResize(snapshot: Buffer, resolution: ResolutionInfo, signal?: AbortSignal): Promise<Buffer> {
    let sizes = this.resizedSnapshots.get(snapshot)
    if (!sizes) {
      sizes = new Copies(true)
      this.resizedSnapshots.set(snapshot, sizes)
    }
    const resized = sizes.take(resolution.resizeFilter!, resolution.width, resolution.height, abandoned => this.queue.run(() => this.resizeSnapshot(snapshot, resolution.resizeFilter), abandoned))
    return await waitFor(resized, signal)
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

/**
 * The first picture of the camera's own snapshot, which gives undefined when it fails, and of the
 * others; their failure when neither gives one.
 */
function firstAnswer(camera: Promise<Answer | undefined>, others: Promise<Answer>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let failed = 0
    let othersError: unknown
    const fail = (): void => {
      if (++failed === 2) {
        reject(othersError)
      }
    }
    camera.then(answer => answer ? resolve(answer) : fail(), fail)
    others.then(resolve, (error: unknown) => {
      othersError = error
      fail()
    })
  })
}
