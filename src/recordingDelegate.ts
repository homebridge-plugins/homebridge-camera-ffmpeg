import type { ChildProcess } from 'node:child_process'
import type { Server } from 'node:net'
import type { Readable } from 'node:stream'

import type { API, CameraController, CameraRecordingConfiguration, CameraRecordingDelegate, HAP, HDSProtocolSpecificErrorReason, RecordingPacket } from 'homebridge'

import type { Logger } from './logger.js'
import type { MP4Atom, VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { env } from 'node:process'
import readline from 'node:readline'

import { APIEvent, AudioRecordingCodecType, H264Level, H264Profile } from 'homebridge'

import { PreBuffer } from './prebuffer.js'
import { ffmpegPathString, PREBUFFER_LENGTH } from './settings.js'

export async function listenServer(server: Server, log: Logger): Promise<number> {
  let isListening = false
  while (!isListening) {
    const port = 10000 + Math.round(Math.random() * 30000)
    // FFmpeg only ever connects through tcp://127.0.0.1, so keep these
    // servers off the network: anyone who connects first gets the video.
    server.listen(port, '127.0.0.1')
    try {
      await once(server, 'listening')
      isListening = true
      const address = server.address()
      if (address && typeof address === 'object' && 'port' in address) {
        return address.port
      }
      throw new Error('Failed to get server address')
    } catch (e: any) {
      log.error('Error while listening to the server:', e)
    }
  }
  // Add a return statement to ensure the function always returns a number
  return 0
}

// FFmpeg's fragments are far smaller; a larger size means the stream is corrupt.
export const MAX_MP4_BOX_SIZE = 50 * 1024 * 1024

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
      const fragmentGenerator = this.handleFragmentsRequests(this.currentRecordingConfiguration, streamId)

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
    const process = this.activeFFmpegProcesses.get(streamId)
    if (process && !process.killed) {
      this.log.debug(`Terminating FFmpeg process for stream ${streamId}`, this.cameraName)
      process.kill('SIGTERM')
      this.activeFFmpegProcesses.delete(streamId)
    }
  }

  private readonly hap: HAP
  private readonly log: Logger
  private readonly cameraName: string
  private readonly videoConfig: VideoConfig
  private process!: ChildProcess

  private readonly videoProcessor: string
  private controller?: CameraController
  private preBuffer?: PreBuffer
  private shuttingDown = false

  // Add fields for recording configuration and process management
  private currentRecordingConfiguration?: CameraRecordingConfiguration
  private activeFFmpegProcesses = new Map<number, ChildProcess>()
  private streamAbortControllers = new Map<number, AbortController>()

  constructor(log: Logger, cameraName: string, videoConfig: VideoConfig, api: API, hap: HAP, videoProcessor?: string) {
    this.log = log
    this.hap = hap
    this.cameraName = cameraName
    this.videoConfig = videoConfig
    this.videoProcessor = videoProcessor || ffmpegPathString || 'ffmpeg'

    api.on(APIEvent.SHUTDOWN, () => {
      this.shuttingDown = true
      this.preBuffer?.stop()

      // Cleanup active streams on shutdown
      this.activeFFmpegProcesses.forEach((process, streamId) => {
        if (!process.killed) {
          this.log.debug(`Shutdown: Terminating FFmpeg process for stream ${streamId}`, this.cameraName)
          process.kill('SIGTERM')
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
   * Starts the prebuffer if it is enabled. Never rejects: a recording can still use the camera directly.
   */
  async startPreBuffer(): Promise<void> {
    if (!this.videoConfig?.prebuffer || this.shuttingDown) {
      return
    }
    this.log.debug(`Starting the prebuffer.`, this.cameraName)
    // setupAccessory() can run more than once during startup, so keep a single prebuffer.
    if (!this.preBuffer) {
      this.preBuffer = new PreBuffer(this.log, this.videoConfig.source ?? '', this.cameraName, this.videoProcessor)
    }
    try {
      await this.preBuffer.startPreBuffer()
    } catch (error) {
      this.log.error(`Could not start the prebuffer: ${(error as Error).message}`, this.cameraName)
    }
  }

  async* handleFragmentsRequests(configuration: CameraRecordingConfiguration, streamId: number): AsyncGenerator<Buffer, void, unknown> {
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

    // HKSV-compatible H.264 parameters for recording
    const videoArgs: Array<string> = [
      '-sn', '-dn',
      '-vcodec', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-profile:v', profile, // Use configuration profile
      '-level:v', level, // Use configuration level
      '-preset', 'veryfast', // Faster than ultrafast for stability
      '-tune', 'zerolatency',
      '-b:v', `${configuration.videoCodec.parameters.bitRate}k`, // Use configured bitrate
      '-maxrate', `${Math.floor(configuration.videoCodec.parameters.bitRate * 1.2)}k`, // 20% overhead
      '-bufsize', `${configuration.videoCodec.parameters.bitRate * 2}k`, // 2x bitrate for buffer
      '-g', '30', // GOP size
      '-keyint_min', '15', // Minimum keyframe interval
      '-sc_threshold', '0', // Disable scene change detection
      '-force_key_frames', 'expr:gte(t,n_forced*1)', // Force keyframes every second
      '-r', configuration.videoCodec.resolution[2].toString(), // Use configured framerate
    ]

    // Get input configuration
    const ffmpegInput: Array<string> = []
    const usePrebuffer = !!this.videoConfig?.prebuffer && !!this.preBuffer?.ready
    if (usePrebuffer) {
      this.log.debug(`HKSV: Using prebuffer for recording input`, this.cameraName)
      const input: Array<string> = await this.preBuffer!.getVideo(configuration.mediaContainerConfiguration.fragmentLength ?? PREBUFFER_LENGTH)
      ffmpegInput.push(...input)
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
    const silenceInput = recordAudio ? undefined : ffmpegInput.filter(arg => arg === '-i').length
    const mapArgs: Array<string> = []
    if (silenceInput !== undefined) {
      const video = (!usePrebuffer && this.videoConfig.mapvideo) || '0:v:0'
      mapArgs.push('-map', video, '-map', `${silenceInput}:a:0`)
      this.log.debug(`HKSV: Recording without the camera's audio`, this.cameraName)
    } else {
      this.log.debug(`HKSV: Recording with audio`, this.cameraName)
    }
    videoArgs.unshift(...mapArgs, ...audioArgs)

    // Start FFmpeg session with enhanced error handling
    let session, cp, generator
    try {
      session = await this.startFFMPegFragmetedMP4Session(this.videoProcessor, ffmpegInput, videoArgs, silenceInput !== undefined)
      cp = session.cp
      generator = session.generator

      // Track process for cleanup
      this.activeFFmpegProcesses.set(streamId, cp)
      this.log.debug(`HKSV: FFmpeg process started for stream ${streamId}, PID: ${cp.pid}`, this.cameraName)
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
            this.log.debug(`HKSV: Sending initialization segment, size: ${fragment.length}`, this.cameraName)
            yield fragment
          }
        } else {
          if (type === 'moof') {
            moofBuffer = Buffer.concat([header, data])
          } else if (type === 'mdat' && moofBuffer) {
            const fragment = Buffer.concat([moofBuffer, header, data])
            moofBuffer = null // Immediately releases the moofBuffer reference.
            fragmentCount++
            this.log.debug(`HKSV: Fragment ${fragmentCount}, size: ${fragment.length}`, this.cameraName)
            yield fragment
          }
        }
      }
    } catch (e) {
      this.log.debug(`Recording completed: ${e}`, this.cameraName)
    } finally {
      // Fast cleanup. Keep the process in a const so the SIGKILL timer below
      // never sees a reassigned variable.
      const proc = cp
      if (proc) {
        proc.stdout?.destroy()
        proc.stderr?.destroy()
        if (!proc.killed) {
          proc.kill('SIGTERM')
          setTimeout(() => proc.killed || proc.kill('SIGKILL'), 2000)
        }
      }

      pending = []
      moofBuffer = null

      this.activeFFmpegProcesses.delete(streamId)
    }
  }

  private startFFMPegFragmetedMP4Session(ffmpegPath: string, ffmpegInput: string[], videoOutputArgs: string[], silentAudio: boolean): Promise<{
    generator: AsyncIterable<{ header: Buffer, length: number, type: string, data: Buffer }>
    cp: import('node:child_process').ChildProcess
  }> {
    return new Promise((resolve, reject) => {
      const args: string[] = ['-hide_banner', ...ffmpegInput]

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
      if (this.process && !this.process.killed) {
        this.process.kill('SIGKILL')
      }

      this.process = spawn(ffmpegPath, args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      const cp = this.process
      let processKilledIntentionally = false

      // Optimized MP4 generator
      async function* generator() {
        if (!cp.stdout) {
          throw new Error('FFmpeg stdout unavailable')
        }

        while (true) {
          try {
            const header = await readLength(cp.stdout, 8)
            const length = header.readInt32BE(0) - 8
            const type = header.subarray(4).toString()

            if (length < 0 || length > MAX_MP4_BOX_SIZE) {
              throw new Error(`Invalid MP4 box: ${length}B for ${type}`)
            }

            const data = await readLength(cp.stdout, length)
            yield { header, length, type, data }
          } catch (error) {
            if (!processKilledIntentionally) {
              throw error
            }
            break
          }
        }
      }

      // Minimal stderr handling, line by line so that credentials in a URL are never split
      if (cp.stderr) {
        readline.createInterface({ input: cp.stderr, terminal: false }).on('line', (line: string) => {
          if (line.includes('error') || line.includes('Error')) {
            this.log.error(`FFmpeg: ${line.trim()}`, this.cameraName)
          }
        })
      }

      cp.on('spawn', () => {
        resolve({ generator: generator(), cp })
      })

      cp.on('error', reject)

      cp.on('exit', (code, signal) => {
        this.log.debug(`HKSV: FFmpeg process ${cp.pid} exited with code ${code}, signal ${signal}`, this.cameraName)
        if (code !== 0 && !processKilledIntentionally && code !== 255) {
          this.log.warn(`FFmpeg exited with code ${code}`, this.cameraName)
        }
      })

      // Fast cleanup
      const cleanup = () => {
        processKilledIntentionally = true
        if (cp && !cp.killed) {
          cp.kill('SIGTERM')
          setTimeout(() => cp.killed || cp.kill('SIGKILL'), 2000)
        }
      }

      ;(cp as any).cleanup = cleanup
    })
  }
}
