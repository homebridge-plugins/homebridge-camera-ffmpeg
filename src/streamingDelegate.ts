import type { Socket } from 'node:dgram'

import type { API, AudioRecordingCodec, CameraController, CameraControllerOptions, CameraStreamingDelegate, HAP, PlatformAccessory, PrepareStreamCallback, PrepareStreamRequest, PrepareStreamResponse, SnapshotRequest, SnapshotRequestCallback, StartStreamRequest, StreamingRequest, StreamRequestCallback, VideoInfo } from 'homebridge'

import type { Logger } from './logger.js'
import type { CameraConfig, PickPortOptions, ResolutionInfo, SessionInfo, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { createSocket } from 'node:dgram'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'

import { APIEvent, AudioRecordingCodecType, AudioRecordingSamplerate, AudioStreamingCodecType, AudioStreamingSamplerate, StreamRequestTypes } from 'homebridge'
import { pickPort } from 'pick-port'

import { FfmpegProcess } from './ffmpeg.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { RecordingDelegate } from './recordingDelegate.js'
import { ffmpegPathString, FRAGMENTS_LENGTH, PREBUFFER_LENGTH, softwareVideoFilters, withInputOptions } from './settings.js'

// Give up on a snapshot after this long. HomeKit stops waiting at about the same time.
export const SNAPSHOT_TIMEOUT = 20 * 1000
const RESIZE_TIMEOUT = 10 * 1000
// No camera snapshot comes close to this. More means the source is a video stream, not an image.
export const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024
// How long an image posted with a motion or doorbell event stays the camera's snapshot.
export const POSTED_SNAPSHOT_LIFETIME = 30 * 1000
// How long a stream HomeKit prepared may wait for its start.
export const PENDING_SESSION_TIMEOUT = 60 * 1000

export type HardwareFrames = 'vaapi' | 'qsv'

/**
 * Whether live audio uses Opus instead of AAC-ELD. FFmpeg builds without libfdk_aac, such as most
 * Linux distributions' own, cannot encode AAC-ELD, but they have libopus.
 */
export function useOpus(acodec?: string): boolean {
  return acodec === 'libopus' || acodec === 'opus'
}

/** Splits a command line the user wrote, such as `source`, into FFmpeg arguments. */
export function splitArgs(commandLine?: string): Array<string> {
  return (commandLine ?? '').split(/\s+/).filter(arg => arg.length > 0)
}

/**
 * The kind of GPU frames a hardware encoder takes, such as vaapi for h264_vaapi, or undefined for an
 * encoder that takes frames in system memory.
 */
export function hardwareFrames(vcodec: string): HardwareFrames | undefined {
  const match = /_(vaapi|qsv)$/.exec(vcodec)
  return match ? match[1] as HardwareFrames : undefined
}

/**
 * FFmpeg expressions for a size within width x height (0 for no limit) that keeps the aspect ratio,
 * never enlarges, and is even, as H.264 needs.
 */
export function boundedSizeExpressions(width: number, height: number): { width: string, height: string } {
  let factor = '1'
  if (width > 0) {
    factor = `min(${factor},${width}/iw)`
  }
  if (height > 0) {
    factor = `min(${factor},${height}/ih)`
  }
  return { width: `trunc(iw*${factor}/2)*2`, height: `trunc(ih*${factor}/2)*2` }
}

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
  returnProcess?: FfmpegProcess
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

  constructor(log: Logger, cameraConfig: CameraConfig, api: API, hap: HAP, accessory: PlatformAccessory, videoProcessor?: string) {
    this.log = log
    this.hap = hap
    this.api = api

    this.cameraName = cameraConfig.name!
    this.videoConfig = cameraConfig.videoConfig ?? {}
    this.videoProcessor = videoProcessor || ffmpegPathString
    this.recording = cameraConfig.videoConfig?.recording ?? false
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
          twoWayAudio: !!this.videoConfig.returnAudioTarget,
          // HomeKit takes AAC-ELD or Opus. Only one is offered, so that it uses the encoder the user chose.
          codecs: [
            useOpus(this.videoConfig.acodec)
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
    const resInfo: ResolutionInfo = {
      width: request.width,
      height: request.height,
    }
    if (!isSnapshot) {
      if (this.videoConfig.maxWidth !== undefined
        && (this.videoConfig.forceMax || request.width > this.videoConfig.maxWidth)) {
        resInfo.width = this.videoConfig.maxWidth
      }
      if (this.videoConfig.maxHeight !== undefined
        && (this.videoConfig.forceMax || request.height > this.videoConfig.maxHeight)) {
        resInfo.height = this.videoConfig.maxHeight
      }
    }

    const filters: Array<string> = this.videoConfig.videoFilter?.split(',') || []
    const noneFilter = filters.indexOf('none')
    if (noneFilter >= 0) {
      filters.splice(noneFilter, 1)
    }
    // Snapshots are decoded and encoded in software.
    resInfo.snapFilter = softwareVideoFilters(this.videoConfig.videoFilter)
    if (noneFilter < 0 && hardware) {
      // Hardware encoders take frames in GPU memory: upload them, which passes through frames that a
      // hardware decoder left there, then scale on the GPU. The aspect ratio is kept in the size
      // expressions, since not every FFmpeg version has force_original_aspect_ratio for these filters.
      filters.push(`format=nv12|${hardware}`, hardware === 'qsv' ? 'hwupload=extra_hw_frames=64' : 'hwupload')
      if (resInfo.width > 0 || resInfo.height > 0) {
        const size = boundedSizeExpressions(resInfo.width, resInfo.height)
        filters.push(`scale_${hardware}=w='${size.width}':h='${size.height}'`)
      }
    } else if ((noneFilter < 0) && (resInfo.width > 0 || resInfo.height > 0)) {
      resInfo.resizeFilter = `scale=${resInfo.width > 0 ? `'min(${resInfo.width},iw)'` : 'iw'}:${resInfo.height > 0 ? `'min(${resInfo.height},ih)'` : 'ih'
      }:force_original_aspect_ratio=decrease`
      filters.push(resInfo.resizeFilter)
      filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2') // Force to fit encoder restrictions
    }

    if (filters.length > 0) {
      resInfo.videoFilter = filters.join(',')
    }

    return resInfo
  }

  /**
   * Decides how to fetch the snapshot. A plain http(s) URL is downloaded directly, which is faster
   * and lighter than FFmpeg. FFmpeg still fetches it when it carries a user name and password,
   * since Node would send them in clear Basic authentication where FFmpeg answers Digest, and
   * when a filter must be applied to the snapshot.
   */
  snapshotSource(snapFilter?: string): { url: string } | { ffmpegInput: string } {
    const source = (this.videoConfig.stillImageSource || this.videoConfig.source!).trim()
    if (!/^https?:\/\/\S+$/.test(source)) {
      return { ffmpegInput: source }
    }
    let url: URL
    try {
      url = new URL(source)
    } catch {
      return { ffmpegInput: `-i ${source}` }
    }
    if (url.username || url.password || snapFilter) {
      return { ffmpegInput: `-i ${source}` }
    }
    return { url: source }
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
        this.log.warn(message, this.cameraName)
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
    return new Promise((resolve, reject) => {
      this.log.debug(`Fetching snapshot via HTTP: ${url}`, this.cameraName, this.videoConfig.debug)
      const client = url.startsWith('https:') ? https : http

      let settled = false
      let deadline: NodeJS.Timeout | undefined
      let request: http.ClientRequest | undefined
      const finish = (error?: Error, snapshot?: Buffer): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(deadline)
        if (error) {
          request?.destroy()
          reject(error)
        } else {
          resolve(snapshot!)
        }
      }
      // A total time limit: a camera that sends slowly, or a video stream instead of an image,
      // would never trip a timeout that only watches for a silent connection.
      deadline = setTimeout(() => {
        finish(new Error(`Fetching the snapshot did not finish within ${SNAPSHOT_TIMEOUT / 1000} seconds.`))
      }, SNAPSHOT_TIMEOUT)

      request = client.get(url, { headers: { Accept: 'image/*' } }, (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          finish(new Error(`Failed to fetch snapshot, HTTP status: ${response.statusCode}`))
          return
        }

        const chunks: Array<Buffer> = []
        let length = 0
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          length += chunk.length
          if (length > MAX_SNAPSHOT_BYTES) {
            finish(new Error(`The snapshot is larger than ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MB. Check stillImageSource.`))
          }
        })
        response.on('error', (error: Error) => finish(new Error(`HTTP snapshot error: ${error.message}`)))
        response.on('end', () => {
          const snapshot = Buffer.concat(chunks)
          const type = response.headers['content-type'] ?? ''
          // Some cameras label their JPEG wrongly, so a JPEG signature also counts.
          const isJpeg = snapshot.length > 2 && snapshot[0] === 0xFF && snapshot[1] === 0xD8
          if (snapshot.length === 0) {
            finish(new Error('Failed to fetch snapshot: empty response'))
          } else if (!type.startsWith('image/') && !isJpeg) {
            finish(new Error(`The snapshot URL did not return an image (Content-Type: ${type || 'none'}).`))
          } else {
            finish(undefined, snapshot)
          }
        })
      })

      request.on('error', (error: NodeJS.ErrnoException) => {
        const certificate = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(error.code ?? '')
        finish(new Error(`HTTP snapshot error: ${error.message}${certificate
          ? '. The camera\'s certificate could not be verified. FFmpeg does not check it: write stillImageSource as "-i <URL>" to fetch it with FFmpeg.'
          : ''}`))
      })
    })
  }

  private fetchFfmpegSnapshot(input: string, snapFilter?: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      // One decoder thread: FFmpeg would otherwise decode several frames to deliver one.
      const ffmpegArgs = [
        ...withInputOptions(splitArgs(input), ['-threads', '1']),
        '-frames:v',
        '1',
        ...(snapFilter ? ['-filter:v', snapFilter] : []),
        '-f',
        'image2',
        '-',
        '-hide_banner',
        '-loglevel',
        'error',
      ]

      this.log.debug(`Snapshot command: ${this.videoProcessor} ${ffmpegArgs.join(' ')}`, this.cameraName, this.videoConfig.debug)
      const run = new FfmpegRun({
        path: this.videoProcessor,
        args: ffmpegArgs,
        onStderrLine: (line: string) => {
          if (this.videoConfig.debug && line.length > 0) { // For now only write anything out when debug is set
            this.log.error(line, `${this.cameraName}] [Snapshot`)
          }
        },
      })
      const ffmpeg = run.process

      let failure: string | undefined
      const fail = (message: string): void => {
        failure ??= message
        run.kill()
      }
      // A camera that stops answering would otherwise hold every later snapshot.
      const deadline = setTimeout(fail, SNAPSHOT_TIMEOUT, `Fetching the snapshot did not finish within ${SNAPSHOT_TIMEOUT / 1000} seconds.`)

      const snapshotChunks: Array<Buffer> = []
      let snapshotLength = 0
      ffmpeg.stdout!.on('data', (data: Buffer) => {
        snapshotChunks.push(data)
        snapshotLength += data.length
        if (snapshotLength > MAX_SNAPSHOT_BYTES) {
          fail(`The snapshot is larger than ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MB. Check stillImageSource.`)
        }
      })
      run.exited.then(({ error }) => {
        clearTimeout(deadline)
        if (error) {
          reject(new Error(`FFmpeg process creation failed: ${error.message}`))
        } else if (!failure && snapshotLength > 0) {
          resolve(Buffer.concat(snapshotChunks))
        } else {
          reject(new Error(failure ?? 'Failed to fetch snapshot.'))
        }
      })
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
      const ffmpegArgs = ['-i', 'pipe:', '-frames:v', '1', ...(resizeFilter ? ['-filter:v', resizeFilter] : []), '-f', 'image2', '-']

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
      const vcodec = this.videoConfig.vcodec || 'libx264'
      const hardware = hardwareFrames(vcodec)
      const mtu = this.videoConfig.packetSize || 1316 // request.video.mtu is not used
      let encoderOptions = this.videoConfig.encoderOptions
      if (!encoderOptions && vcodec === 'libx264') {
        encoderOptions = '-preset ultrafast -tune zerolatency'
      } else if (!encoderOptions && hardware) {
        // No B-frames, like libx264 with the options above: they only add delay to a live view.
        encoderOptions = '-bf 0'
      }

      const resolution = this.determineResolution(request.video, false, hardware)

      let fps = (this.videoConfig.maxFPS !== undefined
        && (this.videoConfig.forceMax || request.video.fps > this.videoConfig.maxFPS))
        ? this.videoConfig.maxFPS
        : request.video.fps
      let videoBitrate = (this.videoConfig.maxBitrate !== undefined
        && (this.videoConfig.forceMax || request.video.max_bit_rate > this.videoConfig.maxBitrate))
        ? this.videoConfig.maxBitrate
        : request.video.max_bit_rate

      if (vcodec === 'copy') {
        resolution.width = 0
        resolution.height = 0
        resolution.videoFilter = undefined
        fps = 0
        videoBitrate = 0
      }

      this.log.debug(`Video stream requested: ${request.video.width} x ${request.video.height}, ${request.video.fps} fps, ${request.video.max_bit_rate} kbps`, this.cameraName, this.videoConfig.debug)
      this.log.info(`Starting video stream: ${resolution.width > 0 ? resolution.width : 'native'} x ${resolution.height > 0 ? resolution.height : 'native'}, ${fps > 0 ? fps : 'native'
      } fps, ${videoBitrate > 0 ? videoBitrate : '???'} kbps${this.videoConfig.audio ? (` (${request.audio.codec})`) : ''}`, this.cameraName)

      // Each argument is one array element. Only the strings users write as command lines are split.
      const ffmpegArgs: Array<string> = [...splitArgs(this.videoConfig.source)]

      // Video
      ffmpegArgs.push(...(this.videoConfig.mapvideo ? ['-map', this.videoConfig.mapvideo] : ['-an', '-sn', '-dn']), '-codec:v', vcodec)
      if (hardware) {
        // The filters hand the encoder frames in GPU memory; a software pixel format would undo that.
        ffmpegArgs.push(...(fps > 0 ? ['-r', `${fps}`] : []))
      } else {
        ffmpegArgs.push('-pix_fmt', 'yuv420p', '-color_range', 'mpeg', ...(fps > 0 ? ['-r', `${fps}`] : []), '-f', 'rawvideo')
      }
      ffmpegArgs.push(...splitArgs(encoderOptions))
      if (resolution.videoFilter) {
        ffmpegArgs.push('-filter:v', resolution.videoFilter)
      }
      if (videoBitrate > 0) {
        ffmpegArgs.push('-b:v', `${videoBitrate}k`)
      }
      ffmpegArgs.push('-payload_type', `${request.video.pt}`)

      // Video Stream
      ffmpegArgs.push(
        '-ssrc',
        `${sessionInfo.videoSSRC}`,
        '-f',
        'rtp',
        '-srtp_out_suite',
        'AES_CM_128_HMAC_SHA1_80',
        '-srtp_out_params',
        sessionInfo.videoSRTP.toString('base64'),
        `srtp://${sessionInfo.address}:${sessionInfo.videoPort}?rtcpport=${sessionInfo.videoPort}&pkt_size=${mtu}`,
      )

      if (this.videoConfig.audio) {
        if (request.audio.codec === AudioStreamingCodecType.OPUS || request.audio.codec === AudioStreamingCodecType.AAC_ELD) {
          // Audio
          ffmpegArgs.push(
            ...(this.videoConfig.mapaudio ? ['-map', this.videoConfig.mapaudio] : ['-vn', '-sn', '-dn']),
            ...(request.audio.codec === AudioStreamingCodecType.OPUS
              ? ['-codec:a', 'libopus', '-application', 'lowdelay']
              : ['-codec:a', 'libfdk_aac', '-profile:a', 'aac_eld']),
            '-flags',
            '+global_header',
            '-f',
            'null',
            '-ar',
            `${request.audio.sample_rate}k`,
            '-b:a',
            `${request.audio.max_bit_rate}k`,
            '-ac',
            `${request.audio.channel}`,
            '-payload_type',
            `${request.audio.pt}`,
          )

          // Audio Stream
          ffmpegArgs.push(
            '-ssrc',
            `${sessionInfo.audioSSRC}`,
            '-f',
            'rtp',
            '-srtp_out_suite',
            'AES_CM_128_HMAC_SHA1_80',
            '-srtp_out_params',
            sessionInfo.audioSRTP.toString('base64'),
            `srtp://${sessionInfo.address}:${sessionInfo.audioPort}?rtcpport=${sessionInfo.audioPort}&pkt_size=188`,
          )
        } else {
          this.log.error(`Unsupported audio codec requested: ${request.audio.codec}`, this.cameraName)
        }
      }

      ffmpegArgs.push('-loglevel', `level${this.videoConfig.debug ? '+verbose' : ''}`, '-progress', 'pipe:1')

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

      if (this.videoConfig.returnAudioTarget) {
        const opus = request.audio.codec === AudioStreamingCodecType.OPUS
        const ffmpegReturnArgs = [
          '-hide_banner',
          '-protocol_whitelist',
          'pipe,udp,rtp,file,crypto',
          '-f',
          'sdp',
          '-c:a',
          opus ? 'libopus' : 'libfdk_aac',
          '-i',
          'pipe:',
          ...splitArgs(this.videoConfig.returnAudioTarget),
          '-loglevel',
          `level${this.videoConfig.debugReturn ? '+verbose' : ''}`,
        ]

        const ipVer = sessionInfo.ipv6 ? 'IP6' : 'IP4'

        const sdpReturnAudio
          = `v=0\r\n`
            + `o=- 0 0 IN ${ipVer} ${sessionInfo.address}\r\n`
            + `s=Talk\r\n`
            + `c=IN ${ipVer} ${sessionInfo.address}\r\n`
            + `t=0 0\r\n`
            + `m=audio ${sessionInfo.audioReturnPort} RTP/AVP 110\r\n`
            + `b=AS:24\r\n${
              opus
                ? `a=rtpmap:110 opus/${request.audio.sample_rate * 1000}/${request.audio.channel}\r\n`
                + `a=rtcp-mux\r\n`
                : `a=rtpmap:110 MPEG4-GENERIC/16000/1\r\n`
                  + `a=rtcp-mux\r\n` // FFmpeg ignores this, but might as well
                  + `a=fmtp:110 `
                  + `profile-level-id=1;mode=AAC-hbr;sizelength=13;indexlength=3;indexdeltalength=3; `
                  + `config=F8F0212C00BC00\r\n`
            }a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${sessionInfo.audioSRTP.toString('base64')}\r\n`
        activeSession.returnProcess = new FfmpegProcess(`${this.cameraName}] [Two-way`, request.sessionID, this.videoProcessor, ffmpegReturnArgs, this.log, this.videoConfig.debugReturn, this)
        activeSession.returnProcess.stdin.end(sdpReturnAudio)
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
    }
    this.ongoingSessions.delete(sessionId)
    this.pendingSessions.delete(sessionId)
    this.log.info('Stopped video stream.', this.cameraName)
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
