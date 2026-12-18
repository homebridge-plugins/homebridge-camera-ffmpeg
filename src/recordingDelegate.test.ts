import type { API, AudioRecordingCodecType, CameraRecordingConfiguration, H264Level, H264Profile, HAP } from 'homebridge'

import type { Logger } from './logger.js'
import type { VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { RecordingDelegate } from './recordingDelegate.js'

// Mock dependencies
const mockLogger: Logger = {
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  success: vi.fn(),
  log: {} as any,
  debugMode: false,
  formatMessage: vi.fn(),
} as any

const mockAPI: API = {
  on: vi.fn(),
} as any

const mockHAP: HAP = {} as any

describe('recordingDelegate HKSV Integration', () => {
  let recordingDelegate: RecordingDelegate
  let videoConfig: VideoConfig

  beforeEach(() => {
    vi.clearAllMocks()

    videoConfig = {
      source: '-f lavfi -i testsrc2=size=320x240:rate=1',
      recording: true,
      prebuffer: true,
      audio: false,
    }

    recordingDelegate = new RecordingDelegate(
      mockLogger,
      'TestCamera',
      videoConfig,
      mockAPI,
      mockHAP,
      'ffmpeg',
    )
  })

  it('should handle recording stream request with prebuffer enabled', async () => {
    // Mock configuration
    const mockConfig: CameraRecordingConfiguration = {
      audioCodec: {
        type: 0 as AudioRecordingCodecType,
        samplerate: 32,
        bitrate: 64,
        audioChannels: 1,
      },
      videoCodec: {
        parameters: {
          profile: 0 as H264Profile, // BASELINE
          level: 0 as H264Level, // LEVEL3_1
          bitRate: 1000,
        },
        resolution: [1280, 720, 15],
      },
      mediaContainerConfiguration: {
        fragmentLength: 4000,
      },
    } as any

    // Update configuration
    await recordingDelegate.updateRecordingConfiguration(mockConfig)

    // Mock startPreBuffer to avoid actual FFmpeg calls
    vi.spyOn(recordingDelegate, 'startPreBuffer').mockResolvedValue()

    // Test the recording stream request
    const streamGenerator = recordingDelegate.handleRecordingStreamRequest(1)

    // Get the first value to trigger the function execution
    try {
      await streamGenerator.next()
      // We expect this to throw because we don't have actual FFmpeg
    } catch (error) {
      // Expected to fail due to missing FFmpeg setup
    }

    // Should not throw error during initialization
    expect(streamGenerator).toBeDefined()

    // Verify logging occurred
    expect(mockLogger.info).toHaveBeenCalledWith(
      'Recording stream request received for stream ID: 1',
      'TestCamera',
    )
  })

  it('should handle recording stream request without prebuffer', async () => {
    // Disable prebuffer
    videoConfig.prebuffer = false

    recordingDelegate = new RecordingDelegate(
      mockLogger,
      'TestCamera',
      videoConfig,
      mockAPI,
      mockHAP,
      'ffmpeg',
    )

    const mockConfig: CameraRecordingConfiguration = {
      audioCodec: {
        type: 0 as AudioRecordingCodecType,
        samplerate: 32,
        bitrate: 64,
        audioChannels: 1,
      },
      videoCodec: {
        parameters: {
          profile: 0 as H264Profile,
          level: 0 as H264Level,
          bitRate: 1000,
        },
        resolution: [1280, 720, 15],
      },
      mediaContainerConfiguration: {
        fragmentLength: 4000,
      },
    } as any

    await recordingDelegate.updateRecordingConfiguration(mockConfig)

    const streamGenerator = recordingDelegate.handleRecordingStreamRequest(1)

    // Try to get the first value to trigger execution
    try {
      await streamGenerator.next()
      // We expect this to throw because we don't have actual FFmpeg
    } catch (error) {
      // Expected to fail due to missing FFmpeg setup
    }

    // Should not throw error during initialization
    expect(streamGenerator).toBeDefined()

    // Should log recording stream request
    expect(mockLogger.info).toHaveBeenCalledWith(
      'Recording stream request received for stream ID: 1',
      'TestCamera',
    )
  })

  it('names the close reason as HAP defines it', () => {
    const hap = { HDSProtocolSpecificErrorReason: { 0: 'NORMAL', 6: 'TIMEOUT', NORMAL: 0, TIMEOUT: 6 } } as unknown as HAP
    const delegate = new RecordingDelegate(mockLogger, 'TestCamera', videoConfig, mockAPI, hap, 'ffmpeg')

    delegate.closeRecordingStream(1, 6)
    expect(mockLogger.warn).toHaveBeenCalledWith('HKSV: Recording stream 1 closed: TIMEOUT (reason 6)', 'TestCamera')

    delegate.closeRecordingStream(2, 0)
    expect(mockLogger.info).toHaveBeenCalledWith('HKSV: Recording stream 2 closed: NORMAL (reason 0)', 'TestCamera')
  })
})

describe('recording stream end', () => {
  let recordingDelegate: RecordingDelegate

  beforeEach(async () => {
    vi.clearAllMocks()
    recordingDelegate = new RecordingDelegate(mockLogger, 'TestCamera', { source: '-i rtsp://camera', recording: true }, mockAPI, mockHAP, 'ffmpeg')
    await recordingDelegate.updateRecordingConfiguration({} as CameraRecordingConfiguration)
  })

  // Stands in for FFmpeg's fragments; an Error entry makes the stream fail at that point.
  function fakeFragments(...chunks: Array<Buffer | Error>) {
    vi.spyOn(recordingDelegate, 'handleFragmentsRequests').mockImplementation(async function* () {
      for (const chunk of chunks) {
        if (chunk instanceof Error) {
          throw chunk
        }
        yield chunk
      }
    })
  }

  async function collect(onPacket?: () => void) {
    const packets: Array<{ data: Buffer, isLast: boolean }> = []
    for await (const packet of recordingDelegate.handleRecordingStreamRequest(1)) {
      packets.push(packet)
      onPacket?.()
    }
    return packets
  }

  it('ends a recording that finished on its own with an empty last packet', async () => {
    fakeFragments(Buffer.from('moov'), Buffer.from('moof'))

    const packets = await collect()

    expect(packets.map(packet => packet.isLast)).toEqual([false, false, true])
    expect(packets.at(-1)!.data.length).toBe(0)
  })

  it('sends no last packet once HomeKit has closed the stream', async () => {
    fakeFragments(Buffer.from('moov'), Buffer.from('moof'))

    const packets = await collect(() => recordingDelegate.closeRecordingStream(1, 0 as any))

    expect(packets.map(packet => packet.isLast)).toEqual([false])
  })

  it('sends exactly one last packet when FFmpeg fails', async () => {
    fakeFragments(Buffer.from('moov'), new Error('FFmpeg exited'))

    const packets = await collect()

    expect(packets.map(packet => packet.isLast)).toEqual([false, true])
  })
})

describe('recording audio', () => {
  const recordingConfiguration = {
    audioCodec: { type: 0, samplerate: 32, bitrate: 64, audioChannels: 1 },
    videoCodec: { parameters: { profile: 0, level: 0, bitRate: 1000 }, resolution: [1280, 720, 15] },
    mediaContainerConfiguration: { fragmentLength: 4000 },
  } as unknown as CameraRecordingConfiguration

  // The Home app's "Record Audio" switch
  function hapWithRecordAudio(): { hap: HAP, controller: any, setRecordAudio: (on: boolean) => void } {
    const RecordingAudioActive = 'RecordingAudioActive'
    let recordAudio = true
    const controller = {
      recordingManagement: {
        recordingManagementService: {
          getCharacteristic: (characteristic: string) => ({ value: characteristic === RecordingAudioActive ? recordAudio : undefined }),
        },
      },
    }
    return {
      hap: { Characteristic: { RecordingAudioActive } } as unknown as HAP,
      controller,
      setRecordAudio: (on: boolean) => {
        recordAudio = on
      },
    }
  }

  // Returns the FFmpeg arguments a recording would use, without starting FFmpeg.
  async function recordingArgs(delegate: RecordingDelegate): Promise<Array<string>> {
    let captured: Array<string> = []
    vi.spyOn(delegate as any, 'startFFMPegFragmetedMP4Session').mockImplementation(async (...args: any[]) => {
      const [, input, output, silentAudio] = args
      captured = [...input, ...(silentAudio ? ['-f', 'lavfi', '-i', 'anullsrc=cl=mono:r=32000'] : []), ...output]
      return { run: { process: { pid: 1 }, running: false, stop: vi.fn(), kill: vi.fn() }, generator: (async function* () {})() }
    })
    const fragments = delegate.handleFragmentsRequests(recordingConfiguration, 1)
    while (!(await fragments.next()).done) {
      // No fragments
    }
    return captured
  }

  function create(videoConfig: VideoConfig, hap: HAP = {} as HAP): RecordingDelegate {
    return new RecordingDelegate(mockLogger, 'TestCamera', videoConfig, mockAPI, hap, 'ffmpeg')
  }

  it('records silence instead of the camera audio when audio is off', async () => {
    for (const audio of [false, undefined]) {
      const args = await recordingArgs(create({ source: '-i rtsp://camera', audio }))

      expect(args).toContain('anullsrc=cl=mono:r=32000')
      expect(args.join(' ')).toContain('-map 0:v:0 -map 1:a:0')
    }
  })

  it('respects the Home app switch that turns off audio in recordings', async () => {
    const { hap, controller, setRecordAudio } = hapWithRecordAudio()
    const delegate = create({ source: '-i rtsp://camera', audio: true }, hap)
    delegate.setController(controller)

    setRecordAudio(false)
    expect(delegate.recordAudio()).toBe(false)
    expect((await recordingArgs(delegate)).join(' ')).toContain('-map 0:v:0 -map 1:a:0')

    setRecordAudio(true)
    expect(delegate.recordAudio()).toBe(true)
    const args = await recordingArgs(delegate)
    expect(args).not.toContain('anullsrc=cl=mono:r=32000')
    expect(args).not.toContain('-map')
  })

  it('maps the silence after every input of the source', async () => {
    const args = await recordingArgs(create({ source: '-i rtsp://camera/video -i rtsp://camera/audio', mapvideo: '0:0' }))

    expect(args.join(' ')).toContain('-map 0:0 -map 2:a:0')
  })
})

describe('prebuffer and the recording state', () => {
  function create(active: boolean): { delegate: RecordingDelegate, start: ReturnType<typeof vi.fn>, stop: ReturnType<typeof vi.fn> } {
    const Active = 'Active'
    const hap = { Characteristic: { Active } } as unknown as HAP
    const delegate = new RecordingDelegate(mockLogger, 'TestCamera', { source: '-i rtsp://camera', prebuffer: true }, mockAPI, hap, 'ffmpeg')
    delegate.setController({
      recordingManagement: { recordingManagementService: { getCharacteristic: (name: string) => ({ value: name === Active ? active : undefined }) } },
    } as any)
    const start = vi.fn(async () => ({}))
    const stop = vi.fn()
    ;(delegate as any).preBuffer = { startPreBuffer: start, stop }
    return { delegate, start, stop }
  }

  it('starts with Homebridge only if recording is on', async () => {
    const off = create(false)
    await off.delegate.startPreBufferIfRecording()
    expect(off.start).not.toHaveBeenCalled()

    const on = create(true)
    await on.delegate.startPreBufferIfRecording()
    expect(on.start).toHaveBeenCalledOnce()
  })

  it('follows the recording switch in the Home app', async () => {
    const { delegate, start, stop } = create(false)

    await delegate.updateRecordingActive(true)
    expect(start).toHaveBeenCalledOnce()

    await delegate.updateRecordingActive(false)
    expect(stop).toHaveBeenCalledOnce()
  })
})
