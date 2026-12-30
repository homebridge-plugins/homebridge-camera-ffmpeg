import type { Socket } from 'node:dgram'
import type { NetworkInterfaceInfo } from 'node:os'

import type { API, AudioRecordingCodec, CameraController, CameraControllerOptions, CameraStreamingDelegate, HAP, PlatformAccessory, PrepareStreamCallback, PrepareStreamRequest, PrepareStreamResponse, Service, SnapshotRequest, SnapshotRequestCallback, StartStreamRequest, StreamingRequest, StreamRequestCallback } from 'homebridge'

import type { TalkbackRoute } from './config/talkback.js'
import type { Logger } from './logger.js'
import type { CameraConfig, PickPortOptions, SessionInfo, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { createSocket } from 'node:dgram'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'

import { APIEvent, AudioRecordingCodecType, AudioRecordingSamplerate, AudioStreamingCodecType, AudioStreamingSamplerate, StreamRequestTypes } from 'homebridge'
import { pickPort } from 'pick-port'

import { talkbackRoute } from './config/talkback.js'
import { FfmpegProcess, ReturnAudioProcess } from './ffmpeg.js'
import * as args from './ffmpeg/args.js'
import { RecordingDelegate } from './recordingDelegate.js'
import { ffmpegPathString, FRAGMENTS_LENGTH, PREBUFFER_LENGTH } from './settings.js'
import { SnapshotService } from './snapshotService.js'
import { LiveTalkback } from './talkback/live.js'

export type { HardwareFrames } from './ffmpeg/args.js'

// How long a stream HomeKit prepared may wait for its start.
export const PENDING_SESSION_TIMEOUT = 60 * 1000

export { boundedSizeExpressions, hardwareFrames, splitArgs, useOpus } from './ffmpeg/args.js'
export { MAX_SNAPSHOT_BYTES, SNAPSHOT_TIMEOUT } from './snapshotFetch.js'
export { POSTED_SNAPSHOT_LIFETIME, SLOW_SNAPSHOT_WARNING_INTERVAL } from './snapshotService.js'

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

/**
 * Whether HomeKit asks for a live view to this machine itself: the Homebridge UI's live view, which
 * the UI's own server receives here, or any other HAP client on this machine, such as the Home app
 * on the Mac that runs Homebridge. A home hub, iPhone or iPad elsewhere never is. Loopback
 * addresses count, and an IPv4 address also in its IPv4-mapped IPv6 form.
 */
export function isOwnAddress(address: string, interfaces: NodeJS.Dict<Array<NetworkInterfaceInfo>> = networkInterfaces()): boolean {
  const [plain, zone] = address.split('%')
  const family = isIP(plain)
  if (family === 0) {
    return false
  }
  const own = new BlockList()
  own.addSubnet('127.0.0.0', 8, 'ipv4')
  own.addAddress('::1', 'ipv6')
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      const [ownAddress] = info.address.split('%')
      const ownFamily = isIP(ownAddress)
      // A link-local address with a zone is this machine's only on that interface.
      if (ownFamily === 0 || (zone && ownFamily === 6 && /^fe[89ab]/i.test(ownAddress) && name !== zone)) {
        continue
      }
      own.addAddress(ownAddress, ownFamily === 6 ? 'ipv6' : 'ipv4')
    }
  }
  return own.check(plain, family === 6 ? 'ipv6' : 'ipv4')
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
  /** The camera's snapshots. */
  readonly snapshots: SnapshotService
  private readonly api: API
  private recording: boolean
  private prebuffer: boolean
  recordingDelegate: RecordingDelegate | null = null

  // keep track of sessions
  pendingSessions: Map<string, SessionInfo> = new Map()
  ongoingSessions: Map<string, ActiveSession> = new Map()
  /** Called when the camera starts or stops sending video to HomeKit, for live view or a recording. */
  onStreamingChange?: (streaming: boolean) => void
  /** Told once for each live view whose video arrives broken. */
  onBrokenVideo?: () => void
  private streaming = false
  /** How the camera talks back, if it does: see talkbackRoute(). */
  private readonly talkbackRoute: TalkbackRoute
  /** The stream whose viewer has the camera's speaker: one at a time, so none takes another's. */
  private speakerSession?: string
  /** The last talk-back, until it has let the speaker go. */
  private lastTalkback: Promise<void> = Promise.resolve()

  /**
   * The camera's controller is built here. `motionSensor`, the camera's motion sensor, goes to it:
   * the controller links it to recording, so that HomeKit Secure Video records at its motion.
   */
  constructor(log: Logger, cameraConfig: CameraConfig, api: API, hap: HAP, accessory: PlatformAccessory, videoProcessor?: string, motionSensor?: Service) {
    this.log = log
    this.hap = hap
    this.api = api

    this.cameraName = cameraConfig.name!
    this.videoConfig = cameraConfig.videoConfig ?? {}
    this.videoProcessor = videoProcessor || ffmpegPathString
    this.recording = cameraConfig.videoConfig?.recording ?? false
    this.talkbackRoute = talkbackRoute(cameraConfig)
    this.prebuffer = this.recording && (cameraConfig.videoConfig?.prebuffer ?? false)
    this.snapshots = new SnapshotService({
      log,
      cameraName: this.cameraName,
      videoConfig: this.videoConfig,
      videoProcessor: this.videoProcessor,
      keyframe: () => this.recordingDelegate?.newestKeyframe(),
      onvif: cameraConfig.onvif,
    })

    this.log.debug(this.recording ? 'Recording on' : 'recording off')
    this.log.debug(this.prebuffer ? 'Prebuffering on' : 'prebuffering off')

    api.on(APIEvent.SHUTDOWN, () => {
      // stopStream() deletes the current entry, which is safe while iterating a Map.
      for (const sessionId of this.ongoingSessions.keys()) {
        this.stopStream(sessionId)
      }
      this.snapshots.stop()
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
      sensors: motionSensor ? { motion: motionSensor } : undefined,
    }
    this.controller = new hap.CameraController(options)
    this.recordingDelegate?.setController(this.controller)
  }

  /**
   * Answers snapshot requests with an image sent to the plugin, such as the picture an AI detector
   * posts with its motion event, for a short while instead of a fresh one from the camera.
   */
  useSnapshot(image: Buffer, lifetime?: number): void {
    this.snapshots.useSnapshot(image, lifetime)
  }

  async handleSnapshotRequest(request: SnapshotRequest, callback: SnapshotRequestCallback): Promise<void> {
    try {
      callback(undefined, await this.snapshots.handleRequest(request))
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
      // Such a viewer, the Homebridge UI's live view in the first place, sends no sound to the
      // camera. It does not take the camera's speaker from a Home app that may want it later.
      const ownMachine = isOwnAddress(sessionInfo.address)
      const video = args.liveVideo(this.videoConfig, {
        width: request.video.width,
        height: request.video.height,
        fps: request.video.fps,
        maxBitrate: request.video.max_bit_rate,
      })

      this.log.debug(`Video stream requested: ${request.video.width} x ${request.video.height}, ${request.video.fps} fps, ${request.video.max_bit_rate} kbps, MTU ${request.video.mtu}`, this.cameraName, this.videoConfig.debug)
      this.log.info(`Starting video stream: ${video.width > 0 ? video.width : 'native'} x ${video.height > 0 ? video.height : 'native'}, ${video.fps > 0 ? video.fps : 'native'
      } fps, ${video.bitrate > 0 ? video.bitrate : '???'} kbps${this.videoConfig.audio ? (` (${request.audio.codec})`) : ''}${ownMachine ? ', viewer on this machine (Homebridge UI)' : ''}`, this.cameraName)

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

      const talksBack = this.talkbackRoute.way === 'ffmpeg' || this.talkbackRoute.way === 'built-in'
      if (talksBack && ownMachine) {
        this.log.debug('A viewer on this machine, such as the Homebridge UI, does not take the camera\'s speaker.', this.cameraName, this.videoConfig.debugReturn)
      } else if (talksBack) {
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
