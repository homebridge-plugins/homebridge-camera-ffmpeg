import type { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'

import type { OperatingModeChange, OperatingModeField } from '@homebridge/hap-nodejs'
import type { API, CameraController, CameraRecordingConfiguration, CameraRecordingDelegate, HAP, HDSProtocolSpecificErrorReason, RecordingPacket } from 'homebridge'

import type { Logger } from './logger.js'
import type { PrebufferKeyframe } from './prebuffer.js'
import type { MP4Atom, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'

import { APIEvent, AudioRecordingCodecType, H264Level, H264Profile } from 'homebridge'

import { saysBroken } from './cameraStatus.js'
import { knownCapabilities, maxFrameRateOption } from './ffmpeg/capabilities.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { PreBuffer } from './prebuffer.js'
import { copyFault, fragmentStart, MAX_KEYFRAME_INTERVAL, readVideoTrack } from './recordingCopy.js'
import { readInitSegment, silenceForTrack, silenceFragment } from './recordingSilence.js'
import { ffmpegPathString, PREBUFFER_LENGTH, softwareVideoFilters } from './settings.js'

// FFmpeg's fragments are far smaller; a larger size means the stream is corrupt.
export const MAX_MP4_BOX_SIZE = 50 * 1024 * 1024

// How long a recording waits for the FFmpeg of the one before it to leave the camera, as motion can
// start again within a second: some cameras refuse the new connection until the old one is gone.
export const PREVIOUS_RECORDING_WAIT = 1000
// How long after a recording that got nothing from the camera it asks once more.
export const RECORDING_RETRY_DELAY = 1000

/**
 * How one run of FFmpeg for a recording ended: `ended`, after it gave video or was stopped;
 * `nothing`, on its own before it gave any; `unsuited`, before anything was sent, as the camera's
 * own video does not fit the recording.
 */
type RunOutcome = 'ended' | 'nothing' | 'unsuited'

/** Waits, or until the signal aborts. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      // eslint-disable-next-line ts/no-use-before-define
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (signal?.aborted) {
      done()
    } else {
      signal?.addEventListener('abort', done, { once: true })
    }
  })
}

// The switches in the Home app that together allow a camera to record: recording itself, the
// camera being on, and the camera not being disabled by hand.
const RECORDING_SWITCHES: ReadonlySet<OperatingModeField> = new Set(['recordingActive', 'homeKitCameraActive', 'manuallyDisabled'])

/**
 * The camera controller of HAP-NodeJS 2.4 and later, which tells of each change of the camera's
 * switches in the Home app, and whether they allow it to record. Older versions have neither.
 */
type OperatingModeController = CameraController & EventEmitter & { readonly recordingAllowed: boolean }

export async function readLength(readable: Readable, length: number): Promise<Buffer> {
  if (!length) {
    return Buffer.alloc(0)
  }

  const ended = (): Error => new Error(`stream ended during read for minimum ${length} bytes`)

  {
    const ret: Buffer | null = readable.read(length)
    if (ret) {
      // At the end of a stream, read() returns whatever is left, even if it is short.
      if (ret.length < length) {
        throw ended()
      }
      return ret
    }
  }

  if (readable.readableEnded || readable.destroyed) {
    throw ended()
  }

  return new Promise((resolve, reject) => {
    const r = (): void => {
      const ret: Buffer | null = readable.read(length)
      if (ret) {
        // eslint-disable-next-line ts/no-use-before-define
        cleanup()
        if (ret.length < length) {
          reject(ended())
        } else {
          resolve(ret)
        }
      }
    }

    // A socket can close or fail without ever emitting 'end'.
    const e = (): void => {
      // eslint-disable-next-line ts/no-use-before-define
      cleanup()
      reject(ended())
    }

    const cleanup = (): void => {
      readable.removeListener('readable', r)
      readable.removeListener('end', e)
      readable.removeListener('close', e)
      readable.removeListener('error', e)
    }

    readable.on('readable', r)
    readable.on('end', e)
    readable.on('close', e)
    readable.on('error', e)
  })
}

export async function* parseFragmentedMP4(readable: Readable): AsyncGenerator<MP4Atom> {
  while (true) {
    const header = await readLength(readable, 8)
    const length = header.readInt32BE(0) - 8
    const type = header.subarray(4).toString()
    if (length < 0 || length > MAX_MP4_BOX_SIZE) {
      throw new Error(`Invalid MP4 box: ${length + 8} bytes for ${type}`)
    }
    const data = await readLength(readable, length)

    yield {
      header,
      length,
      type,
      data,
    }
  }
}

export class RecordingDelegate implements CameraRecordingDelegate {
  updateRecordingActive(active: boolean): Promise<void> {
    this.log.info(`Recording active status changed to: ${active}`, this.cameraName)
    // The prebuffer only serves recordings, so it runs only while recording is on. With HAP-NodeJS
    // 2.4, also only while the camera is on in the Home app. Recording turned on is reported here
    // before HAP-NodeJS stores it, so what the switches allow may not include it yet; then the
    // operating-mode change that follows starts the prebuffer.
    if (active && (!this.operatingMode || this.recordingAllowed())) {
      return this.startPreBuffer()
    }
    if (!active) {
      this.stopPreBuffer('Recording is off')
    }
    return Promise.resolve()
  }

  updateRecordingConfiguration(configuration: CameraRecordingConfiguration | undefined): Promise<void> {
    this.log.info('Recording configuration updated', this.cameraName)
    this.currentRecordingConfiguration = configuration
    return Promise.resolve()
  }

  async* handleRecordingStreamRequest(streamId: number): AsyncGenerator<RecordingPacket, any, any> {
    this.log.info(`Recording stream request received for stream ID: ${streamId}`, this.cameraName)

    if (!this.currentRecordingConfiguration) {
      this.log.error('No recording configuration available', this.cameraName)
      return
    }

    // Ensure prebuffer is started if prebuffering is enabled
    if (this.videoConfig?.prebuffer) {
      this.log.debug(`HKSV: Prebuffer enabled, ensuring prebuffer is started`, this.cameraName)
      try {
        await this.startPreBuffer()
        this.log.debug(`HKSV: Prebuffer initialization completed`, this.cameraName)
      } catch (error) {
        this.log.error(`HKSV: Failed to start prebuffer: ${error}`, this.cameraName)
        // Continue without prebuffer if it fails
      }
    }

    // Create abort controller for this stream
    const abortController = new AbortController()
    this.streamAbortControllers.set(streamId, abortController)

    try {
      // Use existing handleFragmentsRequests method but track the process
      const fragmentGenerator = this.handleFragmentsRequests(this.currentRecordingConfiguration, streamId, abortController.signal)

      let fragmentCount = 0
      let totalBytes = 0

      for await (const fragmentBuffer of fragmentGenerator) {
        // Check if stream was aborted
        if (abortController.signal.aborted) {
          this.log.debug(`Recording stream ${streamId} aborted, stopping generator`, this.cameraName)
          break
        }

        fragmentCount++
        totalBytes += fragmentBuffer.length

        // Enhanced logging for HKSV debugging
        this.log.debug(`HKSV: Yielding fragment #${fragmentCount}, size: ${fragmentBuffer.length}, total: ${totalBytes} bytes`, this.cameraName)

        yield {
          data: fragmentBuffer,
          isLast: false,
        }
      }

      this.log.info(`HKSV: Recording stream ${streamId} completed. Total fragments: ${fragmentCount}, total bytes: ${totalBytes}`, this.cameraName)

      // A closed stream needs no end marker. Otherwise, an empty last packet tells
      // HomeKit that the recording has ended. HAP-NodeJS 2 sends it as the end of the stream;
      // the 0.x versions in Homebridge 1.x send nothing for an empty packet.
      if (!abortController.signal.aborted) {
        yield {
          data: Buffer.alloc(0),
          isLast: true,
        }
      }
    } catch (error) {
      this.log.error(`Recording stream error: ${error}`, this.cameraName)
      // Send error indication
      yield {
        data: Buffer.alloc(0),
        isLast: true,
      }
    } finally {
      // Cleanup
      this.streamAbortControllers.delete(streamId)
      this.log.debug(`Recording stream ${streamId} generator finished`, this.cameraName)
    }
  }

  closeRecordingStream(streamId: number, reason: HDSProtocolSpecificErrorReason | undefined): void {
    // HAP's close reasons: NORMAL, NOT_ALLOWED, BUSY, CANCELLED, UNSUPPORTED, UNEXPECTED_FAILURE,
    // TIMEOUT, BAD_DATA, PROTOCOL_ERROR and INVALID_CONFIGURATION.
    const reasonName = reason === undefined
      ? 'no reason given'
      : this.hap.HDSProtocolSpecificErrorReason?.[reason] ?? 'unknown reason'
    const message = `HKSV: Recording stream ${streamId} closed: ${reasonName} (reason ${reason})`
    if (reason === undefined || reason === 0) { // 0 is NORMAL
      this.log.info(message, this.cameraName)
    } else {
      this.log.warn(message, this.cameraName)
    }

    // Abort the stream generator
    const abortController = this.streamAbortControllers.get(streamId)
    if (abortController) {
      abortController.abort()
      this.streamAbortControllers.delete(streamId)
    }

    // Kill any active FFmpeg processes for this stream
    const run = this.activeFFmpegProcesses.get(streamId)
    if (run?.running) {
      this.log.debug(`Terminating FFmpeg process for stream ${streamId}`, this.cameraName)
      run.stop()
      this.activeFFmpegProcesses.delete(streamId)
      this.onRecordingChange?.()
    }
  }

  private readonly hap: HAP
  private readonly log: Logger
  private readonly cameraName: string
  private readonly videoConfig: VideoConfig
  private process?: FfmpegRun

  private readonly videoProcessor: string
  private controller?: CameraController
  /** The controller, where it tells of the camera's switches: HAP-NodeJS 2.4 and later. */
  private operatingMode?: OperatingModeController
  /**
   * How often Record Audio was turned off in the Home app: a recording that started with the
   * camera's sound silences it once this differs from what it was at the start.
   */
  private recordAudioTurnedOff = 0
  private preBuffer?: PreBuffer
  private shuttingDown = false
  /** Set once the camera's own video turned out not to fit a recording: they are converted until Homebridge restarts. */
  private copyRefused = false
  /** How many recordings in a row got nothing from the camera's own video, and something converted. */
  private copyFailures = 0

  // Add fields for recording configuration and process management
  private currentRecordingConfiguration?: CameraRecordingConfiguration
  private activeFFmpegProcesses = new Map<number, FfmpegRun>()
  /** Called when a recording starts or ends. */
  onRecordingChange?: () => void
  /** Told of each recording: once it gives video, or when it stayed empty. */
  onRecording?: (outcome: 'recorded' | 'empty') => void
  /** Told once for each recording whose video arrives broken. */
  onBrokenVideo?: () => void

  /** Whether a recording is running. */
  get recording(): boolean {
    return this.activeFFmpegProcesses.size > 0
  }

  private streamAbortControllers = new Map<number, AbortController>()

  constructor(log: Logger, cameraName: string, videoConfig: VideoConfig, api: API, hap: HAP, videoProcessor?: string) {
    this.log = log
    this.hap = hap
    this.cameraName = cameraName
    this.videoConfig = videoConfig
    this.videoProcessor = videoProcessor || ffmpegPathString

    api.on(APIEvent.SHUTDOWN, () => {
      this.shuttingDown = true
      this.preBuffer?.stop()

      // Cleanup active streams on shutdown
      this.activeFFmpegProcesses.forEach((run, streamId) => {
        if (run.running) {
          this.log.debug(`Shutdown: Terminating FFmpeg process for stream ${streamId}`, this.cameraName)
          run.stop()
        }
      })
      this.activeFFmpegProcesses.clear()
      this.streamAbortControllers.clear()
    })
  }

  /**
   * The camera controller is created after this delegate, so it is passed in afterwards.
   */
  setController(controller: CameraController): void {
    this.controller = controller
    // Looked for, not assumed from a version number: Homebridge 1.x and 2.5 bring older HAP-NodeJS.
    const event = (this.hap.CameraControllerEvents as Record<string, string> | undefined)?.OPERATING_MODE_CHANGED
    if (event && 'recordingAllowed' in controller && typeof (controller as Partial<EventEmitter>).on === 'function') {
      this.operatingMode = controller as OperatingModeController
      this.operatingMode.on(event, (change: OperatingModeChange) => this.operatingModeChanged(change))
    }
  }

  /**
   * A switch of the camera in the Home app changed, or HAP-NodeJS restored it: HAP-NodeJS 2.4 and
   * later. The prebuffer follows whether the switches together allow recording, so it also stops
   * while the camera is switched off, where recording itself stays on.
   */
  private operatingModeChanged(change: OperatingModeChange): void {
    if (change.field === 'recordingAudioActive' && !change.value) {
      this.recordAudioTurnedOff++
    }
    if (!RECORDING_SWITCHES.has(change.field)) {
      return
    }
    if (this.recordingAllowed()) {
      void this.startPreBuffer()
    } else {
      this.stopPreBuffer(this.recordingActive() ? 'The camera is off in the Home app' : 'Recording is off')
    }
  }

  private stopPreBuffer(reason: string): void {
    if (this.preBuffer) {
      this.log.debug(`${reason}, so the prebuffer stops.`, this.cameraName)
      this.preBuffer.stop()
    }
  }

  /**
   * Whether recordings should carry the camera's audio. That needs both the camera's audio setting
   * and the "Record Audio" switch in the Home app; HomeKit forbids audio in clips while it is off.
   */
  recordAudio(): boolean {
    if (!this.videoConfig.audio) {
      return false
    }
    const characteristic = this.hap.Characteristic?.RecordingAudioActive
    const service = this.controller?.recordingManagement?.recordingManagementService
    if (!characteristic || !service) {
      return true
    }
    return !!service.getCharacteristic(characteristic).value
  }

  /**
   * Whether recording is on in the Home app, as HomeKit last set it.
   */
  recordingActive(): boolean {
    const characteristic = this.hap.Characteristic?.Active
    const service = this.controller?.recordingManagement?.recordingManagementService
    return !!characteristic && !!service && !!service.getCharacteristic(characteristic).value
  }

  /**
   * Whether the camera may record: recording is on in the Home app, and with HAP-NodeJS 2.4 and
   * later also the camera is on and not disabled by hand.
   */
  recordingAllowed(): boolean {
    return this.operatingMode ? this.operatingMode.recordingAllowed : this.recordingActive()
  }

  /**
   * Starts the prebuffer at startup if recording is allowed. HomeKit also reports the state through
   * updateRecordingActive() when it restores it, but HAP-NodeJS 2.4 does so only for a state that
   * differs from the stored one, and older versions may not at all.
   */
  async startPreBufferIfRecording(): Promise<void> {
    if (this.recordingAllowed()) {
      await this.startPreBuffer()
    }
  }

  /** The newest keyframe of the prebuffer, while it runs, for snapshots. */
  newestKeyframe(): PrebufferKeyframe | undefined {
    return this.preBuffer?.newestKeyframe()
  }

  /**
   * Starts the prebuffer if it is enabled. Never rejects: a recording can still use the camera directly.
   */
  async startPreBuffer(): Promise<void> {
    if (!this.videoConfig?.prebuffer || this.shuttingDown) {
      return
    }
    this.log.debug(`Starting the prebuffer.`, this.cameraName)
    // setupAccessory() can run more than once during startup, so keep a single prebuffer.
    if (!this.preBuffer) {
      this.preBuffer = new PreBuffer(this.log, this.videoConfig.source ?? '', this.cameraName, this.videoProcessor, !!this.videoConfig.audio)
    }
    try {
      await this.preBuffer.startPreBuffer()
    } catch (error) {
      this.log.error(`Could not start the prebuffer: ${(error as Error).message}`, this.cameraName)
    }
  }

  /**
   * Whether recordings take the camera's own video as it is: `recordingCopy`, unless `videoFilter`
   * changes the picture, as copying would leave out its crop or mask, or the video does not fit.
   */
  private copiesVideo(): boolean {
    return this.videoConfig.recordingCopy === true && !this.copyRefused && softwareVideoFilters(this.videoConfig.videoFilter).length === 0
  }

  private refuseCopy(why: string): void {
    if (!this.copyRefused) {
      this.copyRefused = true
      this.log.info(`HKSV: ${why}. Recordings are converted from now on, until Homebridge restarts, though recordingCopy is on.`, this.cameraName)
    }
  }

  /**
   * The recording's initialization segment and fragments. One that got nothing from the camera asks
   * once more, as a camera may refuse a connection made while it still closes the last one; and one
   * of the camera's own video that does not fit starts again, converted. Neither has sent anything.
   */
  async* handleFragmentsRequests(configuration: CameraRecordingConfiguration, streamId: number, signal?: AbortSignal): AsyncGenerator<Buffer, void, unknown> {
    const over = (): boolean => !!signal?.aborted || this.shuttingDown
    let copy = this.copiesVideo()
    let copyGaveNothing = false
    let outcome = yield* this.record(configuration, streamId, copy, signal)
    if (outcome === 'unsuited' && !over()) {
      copy = false
      outcome = yield* this.record(configuration, streamId, copy, signal)
    }
    if (outcome === 'nothing' && !over()) {
      this.log.info('HKSV: The recording got no video from the camera. Trying once more.', this.cameraName)
      await pause(RECORDING_RETRY_DELAY, signal)
      if (over()) {
        return
      }
      // FFmpeg may also be unable to copy what the camera sends.
      copyGaveNothing = copy
      copy = false
      outcome = yield* this.record(configuration, streamId, copy, signal)
      if (outcome === 'nothing' && !over()) {
        this.log.error('HKSV: The recording got no video from the camera a second time, so it is empty.', this.cameraName)
        this.onRecording?.('empty')
      }
    }
    if (copy) {
      this.copyFailures = 0
    } else if (copyGaveNothing && outcome === 'ended' && ++this.copyFailures >= 2) {
      this.refuseCopy('FFmpeg could not record the camera\'s own video twice in a row, and could convert it')
    }
  }

  /** One run of FFmpeg for a recording. */
  private async* record(configuration: CameraRecordingConfiguration, streamId: number, copy: boolean, signal?: AbortSignal): AsyncGenerator<Buffer, RunOutcome, unknown> {
    let moofBuffer: Buffer | null = null
    let fragmentCount = 0

    this.log.debug('HKSV: Starting recording request', this.cameraName)
    const audioArgs: Array<string> = [
      '-acodec',
      'aac',
      ...(configuration.audioCodec.type === AudioRecordingCodecType.AAC_LC
        ? ['-profile:a', 'aac_low']
        : ['-profile:a', 'aac_eld']),
      '-ar', '32000',
      // `${configuration.audioCodec.samplerate * 1000}`, // i see 3k here before, 3000 also will not work
      '-b:a',
      `${configuration.audioCodec.bitrate}k`,
      '-ac',
      `${configuration.audioCodec.audioChannels}`,
    ]

    const profile = configuration.videoCodec.parameters.profile === H264Profile.HIGH
      ? 'high'
      : configuration.videoCodec.parameters.profile === H264Profile.MAIN ? 'main' : 'baseline'

    const level = configuration.videoCodec.parameters.level === H264Level.LEVEL4_0
      ? '4.0'
      : configuration.videoCodec.parameters.level === H264Level.LEVEL3_2 ? '3.2' : '3.1'

    const [width, height, fps] = configuration.videoCodec.resolution
    // A keyframe, and so a fragment, at the interval HomeKit selected.
    const keyFrameSeconds = Math.max(1, Math.round((configuration.videoCodec.parameters.iFrameInterval || 4000) / 1000))

    // HKSV-compatible H.264 parameters for recording
    const converted: Array<string> = [
      '-vcodec', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-profile:v', profile, // Use configuration profile
      '-level:v', level, // Use configuration level
      // As for live view: the other presets cost far more CPU, which a Raspberry Pi does not have.
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      // The user's filters, such as a flip, then the size HomeKit asked for, never larger than the camera's picture.
      '-filter:v', [
        softwareVideoFilters(this.videoConfig.videoFilter),
        `scale='min(${width},iw)':'min(${height},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`,
      ].filter(filter => filter.length > 0).join(','),
      '-b:v', `${configuration.videoCodec.parameters.bitRate}k`, // Use configured bitrate
      '-maxrate', `${Math.floor(configuration.videoCodec.parameters.bitRate * 1.2)}k`, // 20% overhead
      '-bufsize', `${configuration.videoCodec.parameters.bitRate * 2}k`, // 2x bitrate for buffer
      '-g', `${fps * keyFrameSeconds}`,
      '-sc_threshold', '0', // Disable scene change detection
      '-force_key_frames', `expr:gte(t,n_forced*${keyFrameSeconds})`,
      // At most the frame rate HomeKit selected.
      maxFrameRateOption(knownCapabilities(this.videoProcessor)), `${fps}`,
    ]
    const videoArgs = ['-sn', '-dn', ...(copy ? ['-vcodec', 'copy'] : converted)]

    // Get input configuration
    const ffmpegInput: Array<string> = []
    const usePrebuffer = !!this.videoConfig?.prebuffer && !!this.preBuffer?.ready
    if (usePrebuffer) {
      this.log.debug(`HKSV: Using prebuffer for recording input`, this.cameraName)
      // The prebuffer writes the video to FFmpeg's stdin once FFmpeg runs.
      ffmpegInput.push('-f', 'mp4', '-i', 'pipe:0')
    } else {
      if (this.videoConfig?.prebuffer) {
        this.log.debug(`HKSV: The prebuffer is not running, so the recording reads from the camera`, this.cameraName)
      }
      if (!this.videoConfig?.source) {
        throw new Error('No video source configured')
      }
      this.log.debug(`HKSV: Using direct source for recording input`, this.cameraName)
      ffmpegInput.push(...this.videoConfig.source.trim().split(/\s+/).filter(arg => arg.length > 0))
    }

    if (ffmpegInput.length === 0) {
      throw new Error('No video source configured for recording')
    }

    // HomeKit selected an audio codec, so clips keep an audio track. Without audio, that track is
    // silence from an extra input, and the camera's audio must be left out on purpose: FFmpeg's
    // automatic stream selection would otherwise pick it.
    const recordAudio = this.recordAudio()
    // A source without -i is a keyword for a videoProcessor script, which adds one input itself.
    const silenceInput = recordAudio ? undefined : Math.max(1, ffmpegInput.filter(arg => arg === '-i').length)
    const mapArgs: Array<string> = []
    if (silenceInput !== undefined) {
      const video = (!usePrebuffer && this.videoConfig.mapvideo) || '0:v:0'
      mapArgs.push('-map', video, '-map', `${silenceInput}:a:0`)
      this.log.debug(`HKSV: Recording without the camera's audio`, this.cameraName)
    } else {
      this.log.debug(`HKSV: Recording with audio`, this.cameraName)
    }
    videoArgs.unshift(...mapArgs, ...audioArgs)
    // HAP-NodeJS 2.4 and later say when Record Audio is turned off during the recording; from then
    // on, the fragments carry no sound of the camera.
    const audioOffAtStart = this.recordAudioTurnedOff
    const mustSilence = (): boolean => !!this.operatingMode && silenceInput === undefined && this.recordAudioTurnedOff !== audioOffAtStart
    let initSegment: Buffer | undefined
    // The camera's own video: its track, and when the last fragment, or before it the recording, started.
    let track: ReturnType<typeof readVideoTrack>
    let fragmentStarted: number | undefined
    let sentInit: number | undefined
    let outcome: RunOutcome = 'ended'
    let silence: ((fragment: Buffer) => Buffer) | undefined

    const previous = this.process
    if (previous?.running && previous.stopping && !usePrebuffer) {
      await Promise.race([previous.exited, pause(PREVIOUS_RECORDING_WAIT, signal)])
    }
    if (signal?.aborted || this.shuttingDown) {
      return 'ended'
    }

    // Start FFmpeg session with enhanced error handling
    let session, run, generator
    try {
      session = await this.startFFMPegFragmetedMP4Session(this.videoProcessor, ffmpegInput, videoArgs, silenceInput !== undefined)
      run = session.run
      generator = session.generator

      // Track process for cleanup
      this.activeFFmpegProcesses.set(streamId, run)
      this.onRecordingChange?.()
      if (signal?.aborted) {
        // HomeKit closed the recording while FFmpeg started.
        run.stop()
      }
      this.log.debug(`HKSV: FFmpeg process started for stream ${streamId}, PID: ${run.process.pid}`, this.cameraName)
      if (usePrebuffer) {
        this.preBuffer!.feed(run.process.stdin!, configuration.mediaContainerConfiguration.fragmentLength ?? PREBUFFER_LENGTH)
      }
    } catch (error) {
      this.log.error(`HKSV: Failed to start FFmpeg session: ${error}`, this.cameraName)
      throw new Error(`FFmpeg session startup failed: ${error}`)
    }

    let pending: Array<Buffer> = []
    let isFirstFragment = true

    try {
      for await (const box of generator) {
        const { header, type, data } = box

        if (isFirstFragment) {
          pending.push(header, data) // It only accumulates up to the moov
          if (type === 'moov') {
            const fragment = Buffer.concat(pending)
            pending = []
            isFirstFragment = false
            if (copy) {
              track = readVideoTrack(fragment)
              const fault = copyFault(track, width, height)
              if (fault) {
                this.refuseCopy(`The camera sends ${fault}`)
                return 'unsuited'
              }
              sentInit = Date.now()
            }
            initSegment = fragment
            this.onRecording?.('recorded')
            this.log.debug(`HKSV: Sending initialization segment, size: ${fragment.length}`, this.cameraName)
            yield fragment
          }
        } else {
          if (type === 'moof') {
            moofBuffer = Buffer.concat([header, data])
          } else if (type === 'mdat' && moofBuffer) {
            let fragment: Buffer = Buffer.concat([moofBuffer, header, data])
            moofBuffer = null // Immediately releases the moofBuffer reference.
            fragmentCount++
            if (mustSilence()) {
              // A fragment that cannot be silenced ends the recording: it is never sent as it is.
              try {
                silence ??= this.silencer(initSegment)
                fragment = silence(fragment)
              } catch (error) {
                this.log.error(`HKSV: Record Audio was turned off in the Home app, and the recording ends here, as its sound cannot be left out: ${(error as Error).message}.`, this.cameraName)
                return outcome
              }
            }
            if (track) {
              const start = fragmentStart(fragment, track)
              if (start !== undefined && fragmentStarted !== undefined) {
                this.checkKeyframeInterval(start - fragmentStarted)
              }
              fragmentStarted = start
            }
            this.log.debug(`HKSV: Fragment ${fragmentCount}, size: ${fragment.length}`, this.cameraName)
            yield fragment
          }
        }
      }
    } catch (e) {
      this.log.debug(`Recording completed: ${e}`, this.cameraName)
    } finally {
      if (!initSegment && !run.stopping) {
        outcome = 'nothing'
      } else if (sentInit !== undefined && fragmentCount === 0 && !usePrebuffer) {
        // It ended before the camera's second keyframe.
        this.checkKeyframeInterval((Date.now() - sentInit) / 1000)
      }
      // Stop FFmpeg; the runner kills it if it is still running two seconds later.
      if (run) {
        run.process.stdin?.destroy()
        run.process.stdout?.destroy()
        run.process.stderr?.destroy()
        run.stop()
      }

      pending = []
      moofBuffer = null

      // The generator's own process only: a newer recording with the same stream ID keeps its entry.
      if (this.activeFFmpegProcesses.get(streamId) === run) {
        this.activeFFmpegProcesses.delete(streamId)
        this.onRecordingChange?.()
      }
    }
    return outcome
  }

  /** The time between two keyframes of the camera, or how long it has sent none after one. */
  private checkKeyframeInterval(seconds: number): void {
    if (seconds > MAX_KEYFRAME_INTERVAL) {
      this.refuseCopy(`The camera's keyframes are ${seconds.toFixed(0)} seconds or more apart, and HomeKit asks for one every 4: set a shorter keyframe interval (I-frame interval, GOP) in the camera`)
    }
  }

  /**
   * What replaces the camera's sound with silence in each fragment of a recording, once Record
   * Audio is turned off in the Home app while it runs. Throws when the recording's sound cannot be
   * replaced.
   */
  private silencer(initSegment: Buffer | undefined): (fragment: Buffer) => Buffer {
    if (!initSegment) {
      throw new Error('the recording has no initialization segment')
    }
    const init = readInitSegment(initSegment)
    if (!init.audio) {
      throw new Error('the recording has no sound track')
    }
    const frame = silenceForTrack(init.audio)
    if (typeof frame === 'string') {
      throw new TypeError(frame)
    }
    this.log.info('HKSV: Record Audio was turned off in the Home app, so the rest of this recording carries silence in place of the camera\'s sound.', this.cameraName)
    return fragment => silenceFragment(fragment, init, frame)
  }

  private startFFMPegFragmetedMP4Session(ffmpegPath: string, ffmpegInput: string[], videoOutputArgs: string[], silentAudio: boolean): Promise<{
    generator: AsyncIterable<MP4Atom>
    run: FfmpegRun
  }> {
    return new Promise((resolve, reject) => {
      // The input first, for a videoProcessor script that reads its first argument.
      const args: string[] = [...ffmpegInput, '-hide_banner']

      // Silence for the audio track when the camera's audio is not recorded
      if (silentAudio) {
        args.push(
          '-f', 'lavfi', '-i', 'anullsrc=cl=mono:r=32000',
        )
      }

      args.push(
        '-f', 'mp4',
        ...videoOutputArgs,
        // The silence never ends on its own: stop when the video does.
        ...(silentAudio ? ['-shortest'] : []),
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
        'pipe:1',
      )

      // Terminate any previous process quickly
      this.process?.kill()

      let broken = false
      const run = new FfmpegRun({
        path: ffmpegPath,
        args,
        quitOnStdin: false,
        // Minimal stderr handling, line by line so that credentials in a URL are never split
        onStderrLine: (line: string) => {
          if (line.includes('error') || line.includes('Error')) {
            this.log.error(`FFmpeg: ${line.trim()}`, this.cameraName)
          }
          if (!broken && saysBroken(line)) {
            broken = true
            this.onBrokenVideo?.()
          }
        },
      })
      this.process = run
      const cp = run.process

      // The boxes of FFmpeg's output. Once the recording is being stopped, a cut-off box is its end.
      async function* generator(): AsyncGenerator<MP4Atom> {
        try {
          yield* parseFragmentedMP4(cp.stdout!)
        } catch (error) {
          if (!run.stopping) {
            throw error
          }
        }
      }

      cp.on('spawn', () => {
        resolve({ generator: generator(), run })
      })

      cp.on('error', reject)

      cp.on('exit', (code, signal) => {
        this.log.debug(`HKSV: FFmpeg process ${cp.pid} exited with code ${code}, signal ${signal}`, this.cameraName)
        if (code !== 0 && !run.stopping && code !== 255) {
          this.log.warn(`FFmpeg exited with code ${code}`, this.cameraName)
        }
      })
    })
  }
}
