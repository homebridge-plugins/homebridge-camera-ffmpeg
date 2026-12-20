import type { Socket } from 'node:dgram'

import type { API, AudioRecordingCodec, CameraController, CameraControllerOptions, CameraStreamingDelegate, HAP, PlatformAccessory, PrepareStreamCallback, PrepareStreamRequest, PrepareStreamResponse, SnapshotRequest, SnapshotRequestCallback, StartStreamRequest, StreamingRequest, StreamRequestCallback, VideoInfo } from 'homebridge'

import type { TalkbackRoute } from './config/talkback.js'
import type { HardwareFrames } from './ffmpeg/args.js'
import type { Logger } from './logger.js'
import type { CameraConfig, PickPortOptions, ResolutionInfo, SessionInfo, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { createSocket } from 'node:dgram'
import { isIP } from 'node:net'

import { APIEvent, AudioRecordingCodecType, AudioRecordingSamplerate, AudioStreamingCodecType, AudioStreamingSamplerate, StreamRequestTypes } from 'homebridge'
import { pickPort } from 'pick-port'

import { talkbackRoute } from './config/talkback.js'
import { FfmpegProcess, ReturnAudioProcess } from './ffmpeg.js'
import * as args from './ffmpeg/args.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { RecordingDelegate } from './recordingDelegate.js'
import { ffmpegPathString, FRAGMENTS_LENGTH, PREBUFFER_LENGTH } from './settings.js'
import { fetchFfmpegSnapshot, fetchHttpSnapshot } from './snapshotFetch.js'
import { LiveTalkback } from './talkback/live.js'

export type { HardwareFrames } from './ffmpeg/args.js'

const RESIZE_TIMEOUT = 10 * 1000
// How often the log warns about slow snapshots. The Homebridge UI asks for one every 15 seconds
// while the camera's tile is on screen, which would repeat the warning all day.
export const SLOW_SNAPSHOT_WARNING_INTERVAL = 5 * 60 * 1000
// How long an image posted with a motion or doorbell event stays the camera's snapshot.
export const POSTED_SNAPSHOT_LIFETIME = 30 * 1000
// How long a stream HomeKit prepared may wait for its start.
export const PENDING_SESSION_TIMEOUT = 60 * 1000

export { boundedSizeExpressions, hardwareFrames, splitArgs, useOpus } from './ffmpeg/args.js'
export { MAX_SNAPSHOT_BYTES, SNAPSHOT_TIMEOUT } from './snapshotFetch.js'

/**
 * Checks the address HomeKit asks us to stream to. It goes into the FFmpeg command line and into
 * an SDP file, so only a plain IP address is accepted.
 */
export function isControllerAddress(address: unknown): address is string {
  return typeof address === 'string'
    // eslint-disable-next-line no-control-regex
    && !/[\s\x00-\x1F\x7F]/.test(address)
    && isIP(address) !== 0
}

export interface ActiveSession {
  mainProcess?: FfmpegProcess
  returnProcess?: ReturnAudioProcess
  /** Talking back through a camera the plugin talks to itself. */
  talkback?: LiveTalkback
  timeout?: NodeJS.Timeout
  socket?: Socket
}

export class StreamingDelegate implements CameraStreamingDelegate {
  private readonly hap: HAP
  private readonly log: Logger
  private readonly cameraName: string
  private readonly videoConfig!: VideoConfig
  private readonly videoProcessor: string
  readonly controller: CameraController
  private snapshotPromise?: Promise<Buffer>
  /** When the log last warned about a slow snapshot. */
  private slowSnapshotWarned?: number
  // The resized copies of a snapshot, by filter. They go away with the snapshot they came from.
  private readonly resizedSnapshots = new WeakMap<Buffer, Map<string, Promise<Buffer>>>()
  private readonly api: API
  private recording: boolean
  private prebuffer: boolean
  recordingDelegate: RecordingDelegate | null = null

  // keep track of sessions
  pendingSessions: Map<string, SessionInfo> = new Map()
  ongoingSessions: Map<string, ActiveSession> = new Map()
  /** Called when the camera starts or stops sending video to HomeKit, for live view or a recording. */
  onStreamingChange?: (streaming: boolean) => void
  private streaming = false
  /** How the camera talks back, if it does: see talkbackRoute(). */
  private readonly talkbackRoute: TalkbackRoute
  /** The stream whose viewer has the camera's speaker: one at a time, so none takes another's. */
  private speakerSession?: string
  /** The last talk-back, until it has let the speaker go. */
  private lastTalkback: Promise<void> = Promise.resolve()

  constructor(log: Logger, cameraConfig: CameraConfig, api: API, hap: HAP, accessory: PlatformAccessory, videoProcessor?: string) {
    this.log = log
    this.hap = hap
    this.api = api

    this.cameraName = cameraConfig.name!
    this.videoConfig = cameraConfig.videoConfig ?? {}
    this.videoProcessor = videoProcessor || ffmpegPathString
    this.recording = cameraConfig.videoConfig?.recording ?? false
    this.talkbackRoute = talkbackRoute(cameraConfig)
    this.prebuffer = this.recording && (cameraConfig.videoConfig?.prebuffer ?? false)

    this.log.debug(this.recording ? 'Recording on' : 'recording off')
    this.log.debug(this.prebuffer ? 'Prebuffering on' : 'prebuffering off')

    api.on(APIEvent.SHUTDOWN, () => {
      // stopStream() deletes the current entry, which is safe while iterating a Map.
      for (const sessionId of this.ongoingSessions.keys()) {
        this.stopStream(sessionId)
      }
    })

    const recordingCodecs: AudioRecordingCodec[] = []

    const samplerate: AudioRecordingSamplerate[] = []
    for (const sr of [AudioRecordingSamplerate.KHZ_32]) {
      samplerate.push(sr)
    }

    for (const type of [AudioRecordingCodecType.AAC_LC]) {
      const entry: AudioRecordingCodec = {
        type,
        bitrateMode: 0,
        samplerate,
        audioChannels: 1,
      }
      recordingCodecs.push(entry)
    }
    this.recordingDelegate = this.recording ? new RecordingDelegate(this.log, this.cameraName, this.videoConfig, this.api, this.hap, this.videoProcessor) : null
    if (this.recordingDelegate) {
      this.recordingDelegate.onRecordingChange = () => this.updateStreaming()
    }

    const twoWayAudio = this.talkbackRoute.way === 'ffmpeg' || this.talkbackRoute.way === 'built-in'
    // HomeKit takes AAC-ELD or Opus. Only one is offered, so that it uses the encoder the user chose.
    // A camera that sends no sound and takes none offers Opus: nothing is encoded either way, and a
    // viewer that would convert AAC-ELD to play it, as the Homebridge UI's live view does, need not.
    const offerOpus = args.useOpus(this.videoConfig.acodec) || (!this.videoConfig.audio && !twoWayAudio)

    const options: CameraControllerOptions = {
      cameraStreamCount: this.videoConfig.maxStreams ?? 2, // HomeKit requires at least 2 streams, but 1 is also just fine
      delegate: this,
      streamingOptions: {
        supportedCryptoSuites: [hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: [
            [320, 180, 30],
            [320, 240, 15], // Apple Watch requires this configuration
            [320, 240, 30],
            [480, 270, 30],
            [480, 360, 30],
            [640, 360, 30],
            [640, 480, 30],
            [1280, 720, 30],
            [1280, 960, 30],
            [1920, 1080, 30],
            [1600, 1200, 30],
          ],
          codec: {
            profiles: [hap.H264Profile.BASELINE, hap.H264Profile.MAIN, hap.H264Profile.HIGH],
            levels: [hap.H264Level.LEVEL3_1, hap.H264Level.LEVEL3_2, hap.H264Level.LEVEL4_0],
          },
        },
        audio: {
          twoWayAudio,
          codecs: [
            offerOpus
              ? { type: AudioStreamingCodecType.OPUS, samplerate: [AudioStreamingSamplerate.KHZ_16, AudioStreamingSamplerate.KHZ_24] }
              : { type: AudioStreamingCodecType.AAC_ELD, samplerate: AudioStreamingSamplerate.KHZ_16 },
          ],
        },
      },
      recording: !this.recording
        ? undefined
        : {
            options: {
              prebufferLength: PREBUFFER_LENGTH,
              overrideEventTriggerOptions: [hap.EventTriggerOption.MOTION, hap.EventTriggerOption.DOORBELL],
              mediaContainerConfiguration: [{
                type: 0,
                fragmentLength: FRAGMENTS_LENGTH,
              }],
              video: {
                type: hap.VideoCodecType.H264,
                parameters: {
                  levels: [hap.H264Level.LEVEL3_1, hap.H264Level.LEVEL3_2, hap.H264Level.LEVEL4_0],
                  profiles: [hap.H264Profile.BASELINE, hap.H264Profile.MAIN, hap.H264Profile.HIGH],
                },
                resolutions: [
                  [320, 180, 30],
                  [320, 240, 15], // Apple Watch requires this configuration
                  [320, 240, 30],
                  [480, 270, 30],
                  [480, 360, 30],
                  [640, 360, 30],
                  [640, 480, 30],
                  [1280, 720, 30],
                  [1280, 960, 30],
                  [1920, 1080, 30],
                  [1600, 1200, 30],
                ],
              },
              audio: {
                codecs: recordingCodecs,

              },
            },
            delegate: this.recordingDelegate!,
          },
    }
    this.controller = new hap.CameraController(options)
    this.recordingDelegate?.setController(this.controller)
  }

  private determineResolution(request: SnapshotRequest | VideoInfo, isSnapshot: boolean, hardware?: HardwareFrames): ResolutionInfo {
    return args.resolution(this.videoConfig, request, isSnapshot, hardware)
  }

  /** How to fetch the snapshot: see {@link args.snapshotSource}. */
  snapshotSource(snapFilter?: string): { url: string } | { ffmpegInput: string } {
    return args.snapshotSource(this.videoConfig, snapFilter)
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

  async handleSnapshotRequest(request: SnapshotRequest, callback: SnapshotRequestCallback): Promise<void> {
    const resolution = this.determineResolution(request, true)

    try {
      const cachedSnapshot = !!this.snapshotPromise

      this.log.debug(`Snapshot requested: ${request.width} x ${request.height}`, this.cameraName, this.videoConfig.debug)

      const snapshot = await (this.snapshotPromise || this.fetchSnapshot(resolution.snapFilter))

      this.log.debug(`Sending snapshot: ${resolution.width > 0 ? resolution.width : 'native'} x ${resolution.height > 0 ? resolution.height : 'native'
      }${cachedSnapshot ? ' (cached)' : ''}`, this.cameraName, this.videoConfig.debug)

      callback(undefined, resolution.resizeFilter ? await this.cachedResize(snapshot, resolution.resizeFilter) : snapshot)
    } catch (err) {
      this.log.error(err as string, this.cameraName)
      callback(err as Error)
    }
  }

  async prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): Promise<void> {
    if (!isControllerAddress(request.targetAddress)) {
      this.log.error('HomeKit asked for a stream to an invalid address. The stream was not started.', this.cameraName)
      callback(new Error('Invalid stream address'))
      return
    }
    const ipv6 = request.addressVersion === 'ipv6'

    const options: PickPortOptions = {
      type: 'udp',
      ip: ipv6 ? '::' : '0.0.0.0',
      reserveTimeout: 15,
    }
    const videoReturnPort = await pickPort(options)
    const videoSSRC = this.hap.CameraController.generateSynchronisationSource()
    const audioReturnPort = await pickPort(options)
    const audioSSRC = this.hap.CameraController.generateSynchronisationSource()

    const sessionInfo: SessionInfo = {
      address: request.targetAddress,
      ipv6,

      videoPort: request.video.port,
      videoReturnPort,
      videoCryptoSuite: request.video.srtpCryptoSuite,
      videoSRTP: Buffer.concat([request.video.srtp_key, request.video.srtp_salt]),
      videoSSRC,

      audioPort: request.audio.port,
      audioReturnPort,
      audioCryptoSuite: request.audio.srtpCryptoSuite,
      audioSRTP: Buffer.concat([request.audio.srtp_key, request.audio.srtp_salt]),
      audioSSRC,
    }

    const response: PrepareStreamResponse = {
      video: {
        port: videoReturnPort,
        ssrc: videoSSRC,

        srtp_key: request.video.srtp_key,
        srtp_salt: request.video.srtp_salt,
      },
      audio: {
        port: audioReturnPort,
        ssrc: audioSSRC,

        srtp_key: request.audio.srtp_key,
        srtp_salt: request.audio.srtp_salt,
      },
    }

    this.pendingSessions.set(request.sessionID, sessionInfo)
    // HomeKit does not always start or stop a stream it prepared; forget such a session.
    setTimeout(() => this.pendingSessions.delete(request.sessionID), PENDING_SESSION_TIMEOUT).unref()
    callback(undefined, response)
  }

  private startStream(request: StartStreamRequest, callback: StreamRequestCallback): void {
    const sessionInfo = this.pendingSessions.get(request.sessionID)
    if (sessionInfo) {
      const video = args.liveVideo(this.videoConfig, {
        width: request.video.width,
        height: request.video.height,
        fps: request.video.fps,
        maxBitrate: request.video.max_bit_rate,
      })

      this.log.debug(`Video stream requested: ${request.video.width} x ${request.video.height}, ${request.video.fps} fps, ${request.video.max_bit_rate} kbps, MTU ${request.video.mtu}`, this.cameraName, this.videoConfig.debug)
      this.log.info(`Starting video stream: ${video.width > 0 ? video.width : 'native'} x ${video.height > 0 ? video.height : 'native'}, ${video.fps > 0 ? video.fps : 'native'
      } fps, ${video.bitrate > 0 ? video.bitrate : '???'} kbps${this.videoConfig.audio ? (` (${request.audio.codec})`) : ''}`, this.cameraName)

      const ffmpegArgs: Array<string> = [
        ...video.args,
        ...args.srtpOutput({
          payloadType: request.video.pt,
          ssrc: sessionInfo.videoSSRC,
          srtpParams: sessionInfo.videoSRTP.toString('base64'),
          address: sessionInfo.address,
          port: sessionInfo.videoPort,
          packetSize: args.videoPacketSize(this.videoConfig.packetSize, request.video.mtu),
        }),
      ]

      if (this.videoConfig.audio) {
        if (request.audio.codec === AudioStreamingCodecType.OPUS || request.audio.codec === AudioStreamingCodecType.AAC_ELD) {
          ffmpegArgs.push(
            ...args.liveAudio(this.videoConfig, {
              codec: request.audio.codec === AudioStreamingCodecType.OPUS ? 'opus' : 'aac-eld',
              sampleRate: request.audio.sample_rate,
              bitrate: request.audio.max_bit_rate,
              channels: request.audio.channel,
            }),
            ...args.srtpOutput({
              payloadType: request.audio.pt,
              ssrc: sessionInfo.audioSSRC,
              srtpParams: sessionInfo.audioSRTP.toString('base64'),
              address: sessionInfo.address,
              port: sessionInfo.audioPort,
              packetSize: 188,
            }),
          )
        } else {
          this.log.error(`Unsupported audio codec requested: ${request.audio.codec}`, this.cameraName)
        }
      }

      ffmpegArgs.push(...args.liveProgress(this.videoConfig.debug))

      const activeSession: ActiveSession = {}

      activeSession.socket = createSocket(sessionInfo.ipv6 ? 'udp6' : 'udp4')
      activeSession.socket.on('error', (err: Error) => {
        this.log.error(`Socket error: ${err.message}`, this.cameraName)
        this.stopStream(request.sessionID)
      })
      activeSession.socket.on('message', () => {
        if (activeSession.timeout) {
          clearTimeout(activeSession.timeout)
        }
        // Use a more conservative timeout to prevent premature stream termination
        // Set minimum timeout to 30 seconds and maximum to 5 minutes
        const baseTimeout = request.video.rtcp_interval * 5 * 1000
        const timeout = Math.max(30000, Math.min(baseTimeout, 300000))
        activeSession.timeout = setTimeout(() => {
          this.log.info('Device appears to be inactive. Stopping stream.', this.cameraName)
          this.controller.forceStopStreamingSession(request.sessionID)
          this.stopStream(request.sessionID)
        }, timeout)
      })
      activeSession.socket.bind(sessionInfo.videoReturnPort)

      // Set initial timeout in case RTCP messages are delayed
      const baseTimeout = request.video.rtcp_interval * 5 * 1000
      const timeout = Math.max(30000, Math.min(baseTimeout, 300000))
      this.log.debug(`Setting stream timeout to ${timeout}ms (base: ${baseTimeout}ms, rtcp_interval: ${request.video.rtcp_interval}s)`, this.cameraName, this.videoConfig.debug)
      activeSession.timeout = setTimeout(() => {
        this.log.info('Device appears to be inactive. Stopping stream.', this.cameraName)
        this.controller.forceStopStreamingSession(request.sessionID)
        this.stopStream(request.sessionID)
      }, timeout)

      activeSession.mainProcess = new FfmpegProcess(this.cameraName, request.sessionID, this.videoProcessor, ffmpegArgs, this.log, this.videoConfig.debug, this, callback)

      if (this.talkbackRoute.way === 'ffmpeg' || this.talkbackRoute.way === 'built-in') {
        const opus = request.audio.codec === AudioStreamingCodecType.OPUS
        const sdpReturnAudio = args.returnAudioSdp({
          opus,
          ipv6: sessionInfo.ipv6,
          address: sessionInfo.address,
          port: sessionInfo.audioReturnPort,
          srtpParams: sessionInfo.audioSRTP.toString('base64'),
          sampleRate: request.audio.sample_rate,
          channels: request.audio.channel,
        })
        if (this.talkbackRoute.way === 'ffmpeg') {
          activeSession.returnProcess = new ReturnAudioProcess({
            label: `${this.cameraName}] [Two-way`,
            videoProcessor: this.videoProcessor,
            args: args.returnAudio(this.videoConfig, opus),
            sdp: sdpReturnAudio,
            log: this.log,
            debug: this.videoConfig.debugReturn,
          })
        } else if (this.speakerSession === undefined) {
          // Opened in the background: the video does not wait for the camera's speaker.
          this.speakerSession = request.sessionID
          activeSession.talkback = new LiveTalkback({
            cameraName: this.cameraName,
            log: this.log,
            videoProcessor: this.videoProcessor,
            target: this.talkbackRoute.target,
            opus,
            sdp: sdpReturnAudio,
            debug: this.videoConfig.debugReturn,
            after: this.lastTalkback,
          })
        } else {
          this.log.debug('Another viewer has the camera\'s speaker, so this one cannot talk back.', this.cameraName, this.videoConfig.debugReturn)
        }
      }

      this.ongoingSessions.set(request.sessionID, activeSession)
      this.pendingSessions.delete(request.sessionID)
      this.updateStreaming()
    } else {
      this.log.error('Error finding session information.', this.cameraName)
      callback(new Error('Error finding session information'))
    }
  }

  handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void {
    switch (request.type) {
      case StreamRequestTypes.START:
        this.startStream(request, callback)
        break
      case StreamRequestTypes.RECONFIGURE:
        this.log.debug(`Received request to reconfigure: ${request.video.width} x ${request.video.height}, ${request.video.fps} fps, ${request.video.max_bit_rate} kbps (Ignored)`, this.cameraName, this.videoConfig.debug)
        callback()
        break
      case StreamRequestTypes.STOP:
        this.stopStream(request.sessionID)
        callback()
        break
    }
  }

  public stopStream(sessionId: string): void {
    const session = this.ongoingSessions.get(sessionId)
    if (session) {
      if (session.timeout) {
        clearTimeout(session.timeout)
      }
      try {
        session.socket?.close()
      } catch (err) {
        this.log.error(`Error occurred closing socket: ${err}`, this.cameraName)
      }
      try {
        session.mainProcess?.stop()
      } catch (err) {
        this.log.error(`Error occurred terminating main FFmpeg process: ${err}`, this.cameraName)
      }
      try {
        session.returnProcess?.stop()
      } catch (err) {
        this.log.error(`Error occurred terminating two-way FFmpeg process: ${err}`, this.cameraName)
      }
      if (session.talkback) {
        session.talkback.stop()
        this.lastTalkback = session.talkback.closed
      }
    }
    if (this.speakerSession === sessionId) {
      this.speakerSession = undefined
    }
    this.ongoingSessions.delete(sessionId)
    this.pendingSessions.delete(sessionId)
    // HomeKit also says STOP for a stream that has already ended, such as after FFmpeg exited.
    if (session) {
      this.log.info('Stopped video stream.', this.cameraName)
    }
    this.updateStreaming()
  }

  /**
   * Reports a change between sending video to HomeKit and not, for live view or a recording.
   */
  updateStreaming(): void {
    const streaming = this.ongoingSessions.size > 0 || !!this.recordingDelegate?.recording
    if (streaming !== this.streaming) {
      this.streaming = streaming
      this.onStreamingChange?.(streaming)
    }
  }
}
