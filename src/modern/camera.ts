import type { Buffer } from 'node:buffer'

import type { CameraController, CameraControllerCapabilitiesOptions, CameraKeyframe, CameraProblem, CameraSnapshotRequest, CameraVideoTier, Service as Hap24Service, MultiTierStreamingDelegate, TierStream } from '@homebridge/hap-nodejs'
import type { PlatformAccessory, Service } from 'homebridge'

import type { PlannedTier, TierQuality } from '../config/modernForm.js'
import type { TalkbackRoute } from '../config/talkback.js'
import type { FfmpegCapabilities } from '../ffmpeg/capabilities.js'
import type { Logger } from '../logger.js'
import type { CameraConfig, VideoConfig } from '../settings.js'
import type { SnapshotKeyframe } from '../snapshotService.js'
import type { ModernHap } from './gate.js'
import type { OpenVoiceRoute, VoiceRoute } from './speaker.js'
import type { TierSource } from './tierSource.js'

import { talkbackRoute } from '../config/talkback.js'
import { softwareVideoFilters, TIER_SOUND_KBPS } from '../ffmpeg/args.js'
import { knownCapabilities } from '../ffmpeg/capabilities.js'
import { SnapshotService } from '../snapshotService.js'
import { FfmpegVoiceRoute, ModernSpeaker } from './speaker.js'
import { copyTierCommand, FfmpegTierSource } from './tierSource.js'

export interface ModernCameraOptions {
  log: Logger
  cameraConfig: CameraConfig
  /** The running HAP-NodeJS, as the gate gave it. */
  hap: ModernHap
  accessory: PlatformAccessory
  videoProcessor: string
  /** The tiers the camera offers, as config/modernForm.ts planned them. */
  tiers: Array<PlannedTier>
  /** The camera's motion sensor, already on the accessory. */
  motionSensor?: Service
  /** The camera's doorbell, already on the accessory: the camera is then a doorbell. */
  doorbell?: Service
  /** What makes each tier; FFmpeg passing the camera's H.265 through without it. */
  tierSource?: (tier: PlannedTier) => TierSource
  /** What plays a viewer's voice; FFmpeg by the camera's talk-back route without it. */
  voiceRoute?: OpenVoiceRoute
  /** What the FFmpeg in use can do, for a camera that talks back; asked of `videoProcessor` without it. */
  ffmpeg?: FfmpegCapabilities
}

/** How long a hub's snapshot waits for a picture from the camera before the last one sent answers it. */
export const SNAPSHOT_DEADLINE = 4.5 * 1000

/** How old the last picture sent may be, to answer a snapshot that comes too late. */
export const LAST_SNAPSHOT_MAX_AGE = 30 * 1000

/** How many sizes the last picture sent is kept for: those asked most recently. */
export const LAST_SNAPSHOT_SIZES = 4

/**
 * `subSource`, when a tier passes it through at a size at least `width` x `height`: the stream is
 * then known to be that size. Undefined otherwise, for `source`, and always for a camera whose
 * snapshots have video filters: those are written for `source`'s picture, where a crop or a mask
 * would miss on a smaller one.
 */
export function smallStreamFor(videoConfig: VideoConfig, tiers: ReadonlyArray<PlannedTier>, width: number, height: number): string | undefined {
  const small = videoConfig.subSource?.trim()
  if (softwareVideoFilters(videoConfig.videoFilter)) {
    return undefined
  }
  return small && tiers.some(tier => tier.stream === 'subSource' && tier.width >= width && tier.height >= height) ? small : undefined
}

/**
 * Whether a snapshot can come from a keyframe of `width` x `height`, as HAP-NodeJS names its size
 * and not its tier. Always for a camera whose snapshots have no video filters. Those are written for
 * `source`'s picture, as for {@link smallStreamFor}: with them, only a keyframe the size of a tier of
 * `source` will do, where a tier of `subSource` could have sent it.
 */
export function keyframeFits(videoConfig: VideoConfig, tiers: ReadonlyArray<PlannedTier>, width: number, height: number): boolean {
  return !softwareVideoFilters(videoConfig.videoFilter)
    || tiers.every(tier => tier.stream === 'source')
    || tiers.some(tier => tier.stream === 'source' && tier.width === width && tier.height === height)
}

/** The video sensor's UUID: from the accessory's, so it stays the same across restarts. */
export function sensorUUID(hap: ModernHap, accessoryUUID: string): string {
  return hap.uuid.generate(`${accessoryUUID}:main`)
}

/**
 * A camera in HomeKit's newer form, for iOS 27: HAP-NodeJS's camera controller with the camera
 * capabilities block, one video sensor with the camera's tiers, and HomeKit Secure Video recorded by
 * HAP-NodeJS from those tiers.
 *
 * A camera with a talk-back route, `returnAudioTarget` or `talkback`, has a Speaker in HomeKit:
 * its streaming delegate takes each viewer who talks ({@link ModernSpeaker}). Without one, the
 * delegate has no `talkbackStarted`, whose presence alone would publish a Speaker. Nor has it one
 * with an FFmpeg older than 5.0, which would take the voice from every network of the computer.
 */
export class ModernCamera {
  readonly controller: CameraController
  /** The camera's snapshots: a posted image, the camera's own, the newest keyframe of a running tier, or one from the camera's video. */
  readonly snapshots: SnapshotService
  /** How the camera talks back, if it does: the Speaker is published for `ffmpeg` and `built-in`. */
  readonly talkback: TalkbackRoute
  /**
   * That the camera has a talk-back route but no Speaker, as the FFmpeg in use has no `-localaddr`
   * for an SDP input (FFmpeg 5.0 and later) and would take a viewer's voice from anyone on the network.
   */
  readonly talkbackNeedsNewerFfmpeg: boolean
  /** Called when HomeKit starts or stops watching or recording the camera. */
  onStreamingChange?: (streaming: boolean) => void

  private readonly log: Logger
  private readonly cameraName: string
  private readonly videoConfig: VideoConfig
  private readonly hap: ModernHap
  private readonly accessoryUUID: string
  private readonly sources = new Map<number, TierSource>()
  private readonly speaker?: ModernSpeaker
  private readonly views = new Set<string>()
  private recordings = 0
  private streaming = false
  private problems?: Disposable
  private keyframeHolder?: { movie: Buffer, key: object }
  /** The tiers whose stream HAP-NodeJS refused, told of once until the tier gives a picture again. */
  private readonly refusedTiers = new Set<number>()
  /** The last picture sent at each of the sizes asked most recently, as `widthxheight`, for a snapshot that comes too late. */
  private readonly lastSnapshots = new Map<string, { image: Buffer, time: number }>()

  /**
   * Builds the camera's controller. It throws as HAP-NodeJS's constructor does, for a camera it
   * refuses; nothing is left behind then.
   */
  constructor(private readonly options: ModernCameraOptions) {
    const { log, cameraConfig, hap, accessory, videoProcessor, tiers, motionSensor, doorbell } = options
    this.log = log
    this.hap = hap
    this.cameraName = cameraConfig.name!
    this.videoConfig = cameraConfig.videoConfig ?? {}
    this.accessoryUUID = accessory.UUID
    const debug = this.videoConfig.debug

    const tierSource = options.tierSource ?? ((tier: PlannedTier): TierSource => new FfmpegTierSource({
      cameraName: this.cameraName,
      log,
      videoProcessor,
      tier,
      command: copyTierCommand(this.videoConfig, tier),
      debug,
    }))
    for (const tier of tiers) {
      this.sources.set(tier.id, tierSource(tier))
    }

    this.snapshots = new SnapshotService({
      log,
      cameraName: this.cameraName,
      videoConfig: this.videoConfig,
      videoProcessor,
      // A running tier's keyframe costs the camera nothing, where a fetch opens a connection to it and
      // takes seconds of the hub's five: as old as for any camera, by the request's reason.
      keyframe: () => this.keyframe(),
      keyframeFrom: 'the newest keyframe HomeKit holds',
      onvif: cameraConfig.onvif,
      // The small stream, where one of its tiers says it is at least the size asked: a fetch from it
      // costs the camera and FFmpeg a fraction of one from the main stream.
      fetchInputFor: (width, height) => smallStreamFor(this.videoConfig, tiers, width, height),
    })

    const recording = this.videoConfig.recording === true
    const delegate: MultiTierStreamingDelegate = {
      tierDemandStarted: (stream, signal) => this.tierDemandStarted(stream, signal),
    }
    this.talkback = talkbackRoute(cameraConfig)
    const route = this.talkback
    // FFmpeg takes the voice HAP-NodeJS sends to 127.0.0.1 with -localaddr only; FFmpeg 4.4 would
    // listen on every address, where anyone on the network could speak through the camera. An
    // FFmpeg that does not say, or has not answered when the platform stopped waiting for it, is
    // taken to have it, as the one that comes with the plugin does: one that has not refuses the
    // option and takes no voice at all.
    this.talkbackNeedsNewerFfmpeg = (route.way === 'ffmpeg' || route.way === 'built-in')
      && (options.ffmpeg ?? knownCapabilities(videoProcessor) ?? {}).sdpLocalAddress === false
    if ((route.way === 'ffmpeg' || route.way === 'built-in') && !this.talkbackNeedsNewerFfmpeg) {
      const open = options.voiceRoute ?? ((after: Promise<void>): VoiceRoute => new FfmpegVoiceRoute({ cameraName: this.cameraName, log, videoProcessor, videoConfig: this.videoConfig, route, after }))
      const speaker = new ModernSpeaker({ cameraName: this.cameraName, log, debug: this.videoConfig.debugReturn, open })
      this.speaker = speaker
      delegate.talkbackStarted = talker => speaker.talkerStarted(talker)
    }
    const best = tiers.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
    const capabilities: CameraControllerCapabilitiesOptions = {
      cameraCapabilities: {
        snapshot: async (request, signal) => await this.snapshot(request, signal),
        streaming: { delegate },
        videoSensors: [{
          uuid: sensorUUID(hap, accessory.UUID),
          dimensions: { width: best.width, height: best.height },
          intent: hap.CameraSensorIntent.MAIN,
          tiers: tiers.map(tier => this.tierOptions(tier)),
          audio: { bitrate: TIER_SOUND_KBPS },
        }],
        // HomeKit offers a camera in this form no view from away without its recording services, so
        // the camera always has them, and declines each recording while recording is off.
        recording: {
          prebuffer: recording && this.videoConfig.prebuffer === true,
          shouldRecord: () => this.videoConfig.recording === true,
        },
      },
      // Homebridge's types are those of the HAP-NodeJS it brings; the services are the running one's.
      sensors: motionSensor ? { motion: motionSensor as unknown as Hap24Service } : undefined,
    }
    this.controller = doorbell
      ? new hap.DoorbellController({ ...capabilities, externalDoorbellService: doorbell as unknown as Hap24Service })
      : new hap.CameraController(capabilities)

    this.controller.on('live-view-started', (view) => {
      this.log.info(`Live view started, ${view.where === 'home' ? `at home, of tier ${view.tierId}` : 'from away'}.`, this.cameraName)
      this.views.add(view.sessionIdentifier)
      this.updateStreaming()
    })
    this.controller.on('live-view-ended', (view) => {
      this.log.info('Live view ended.', this.cameraName)
      this.views.delete(view.sessionIdentifier)
      this.updateStreaming()
    })
    this.controller.on('recording-started', (start) => {
      this.log.info(`HomeKit Secure Video recording ${start.streamId} started.`, this.cameraName)
      this.recordings++
      this.updateStreaming()
    })
    this.controller.on('recording-ended', (end) => {
      const outcome = end.outcome === 'ended' ? '' : ` (${end.outcome}${end.reason !== undefined ? `, reason ${end.reason}` : ''})`
      this.log.info(`HomeKit Secure Video recording ${end.streamId} ended${outcome}: ${end.segments} segments.`, this.cameraName)
      this.recordings = Math.max(0, this.recordings - 1)
      this.updateStreaming()
    })
    this.controller.on('snapshot-refused', (refusal) => {
      this.log.debug(`HomeKit refused a snapshot before asking the plugin: ${refusal.cause}.`, this.cameraName, debug)
    })
  }

  /**
   * Listens to the camera's problems that HAP-NodeJS reports, for the log; until something listens,
   * HAP-NodeJS prints them itself. Call it before configuring the accessory with the controller, and
   * once the controller is built: a camera HAP-NodeJS refuses leaves no listener behind.
   */
  start(): void {
    this.problems = this.hap.onCameraProblem(this.accessoryUUID, problem => this.problem(problem))
  }

  /**
   * Stops listening, the snapshot feed and the speaker, when Homebridge shuts down or the camera is
   * not used after all. The tiers' FFmpeg end with their demands, or with Homebridge.
   */
  stop(): void {
    this.problems?.[Symbol.dispose]()
    this.problems = undefined
    this.snapshots.stop()
    this.speaker?.stop()
  }

  /**
   * Answers snapshot requests with an image sent to the plugin, such as the picture an AI detector
   * posts with its motion event, for a short while instead of a fresh one from the camera.
   */
  useSnapshot(image: Buffer, lifetime?: number): void {
    this.snapshots.useSnapshot(image, lifetime)
  }

  private tierOptions(tier: PlannedTier): CameraVideoTier {
    const qualities: Record<TierQuality, CameraVideoTier['quality']> = {
      high: this.hap.CameraVideoQuality.HIGH,
      medium: this.hap.CameraVideoQuality.MEDIUM,
      low: this.hap.CameraVideoQuality.LOW,
    }
    const options = {
      id: tier.id,
      width: tier.width,
      height: tier.height,
      frameRate: tier.fps,
      bitrate: tier.bitrate,
      ...(tier.peakBitrate !== undefined ? { peakBitrate: tier.peakBitrate } : {}),
      quality: qualities[tier.quality],
    }
    // A tier only recorded takes no keepRunning: the prebuffer keeps it running.
    return tier.use === 'record' ? { ...options, use: 'record' } : { ...options, use: tier.use, keepRunning: tier.keepRunning }
  }

  private async tierDemandStarted(stream: TierStream, signal: AbortSignal): Promise<void> {
    const source = this.sources.get(stream.tier.id)
    if (!source) {
      stream.fail(`The plugin has no tier ${stream.tier.id}.`)
      return
    }
    await source.start(stream, signal)
  }

  /**
   * The picture for a hub's snapshot. A hub waits about five seconds: when a picture from the
   * camera takes longer than SNAPSHOT_DEADLINE, the last one sent at that size answers instead,
   * while it is at most LAST_SNAPSHOT_MAX_AGE old, and the slow one answers the next request.
   * Without one, the request waits for the camera.
   */
  private async snapshot(request: CameraSnapshotRequest, signal?: AbortSignal): Promise<Buffer> {
    const size = `${request.width}x${request.height}`
    // HAP-NodeJS hands the newest keyframe with the request, as latestKeyframe() answers it then.
    const fresh = this.snapshots.handleRequest(request, { keyframe: () => this.asSnapshotKeyframe(request.keyframe), signal }).then((image) => {
      this.remember(size, image)
      return image
    })
    const last = this.lastSnapshots.get(size)
    if (!last || Date.now() - last.time > LAST_SNAPSHOT_MAX_AGE) {
      return await fresh
    }
    // A failure after the deadline is the next request's to see.
    fresh.catch(() => {})
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, SNAPSHOT_DEADLINE, undefined)
    })
    try {
      const image = await Promise.race([fresh, late])
      if (image) {
        return image
      }
    } finally {
      clearTimeout(timer)
    }
    this.log.debug(`The snapshot is taking longer than ${SNAPSHOT_DEADLINE / 1000} seconds: sending the last one, ${((Date.now() - last.time) / 1000).toFixed(1)} seconds old.`, this.cameraName, this.videoConfig.debug)
    return last.image
  }

  /** Keeps the picture sent at a size, for the sizes asked most recently, while it is young enough to answer a late one. */
  private remember(size: string, image: Buffer): void {
    const now = Date.now()
    this.lastSnapshots.delete(size)
    this.lastSnapshots.set(size, { image, time: now })
    // Oldest first: the one just kept is the last, and stays.
    for (const [other, last] of this.lastSnapshots) {
      if (this.lastSnapshots.size > LAST_SNAPSHOT_SIZES || now - last.time > LAST_SNAPSHOT_MAX_AGE) {
        this.lastSnapshots.delete(other)
      }
    }
  }

  /** HomeKit's newest keyframe of the camera, as the snapshot service reads one. */
  private keyframe(): SnapshotKeyframe | undefined {
    return this.asSnapshotKeyframe(this.controller.latestKeyframe())
  }

  private asSnapshotKeyframe(keyframe: CameraKeyframe | undefined): SnapshotKeyframe | undefined {
    if (!keyframe || !keyframeFits(this.videoConfig, this.options.tiers, keyframe.width, keyframe.height)) {
      return undefined
    }
    // HAP-NodeJS hands the same movie while the keyframe is the newest: one key for each.
    if (this.keyframeHolder?.movie !== keyframe.movie) {
      this.keyframeHolder = { movie: keyframe.movie, key: {} }
    }
    return { time: Date.now() - keyframe.age, fragment: this.keyframeHolder.key, mp4: () => keyframe.movie }
  }

  private problem(problem: CameraProblem): void {
    // HAP-NodeJS names the camera only in what it prints itself.
    const { sentence } = problem
    if (problem.kind === 'stream-failed' && problem.cause === 'refused') {
      // FFmpeg runs on and the tier source sees no failure: HAP-NodeJS could not read what it passed
      // through, such as H.264 from a stream the config says is H.265. HAP-NodeJS asks for the tier
      // again at growing waits, each refused again: told once, until the tier gives a picture.
      if (this.refusedTiers.has(problem.tierId)) {
        this.log.debug(sentence, this.cameraName, this.videoConfig.debug)
      } else {
        this.refusedTiers.add(problem.tierId)
        this.log.warn(`${sentence} A tier passes the camera's stream through, which must be H.265: check the stream's codec in the camera's settings.`, this.cameraName)
      }
      return
    }
    if (problem.kind === 'tier-resumed') {
      this.refusedTiers.delete(problem.tierId)
    }
    // The tier source logs its own failures, and a declined recording is the plugin's own answer.
    if (problem.kind === 'stream-failed' || problem.kind === 'recording-declined') {
      this.log.debug(sentence, this.cameraName, this.videoConfig.debug)
    } else if (problem.level === 'error') {
      this.log.error(sentence, this.cameraName)
    } else {
      this.log.warn(sentence, this.cameraName)
    }
  }

  private updateStreaming(): void {
    const streaming = this.views.size > 0 || this.recordings > 0
    if (streaming !== this.streaming) {
      this.streaming = streaming
      this.onStreamingChange?.(streaming)
    }
  }
}
