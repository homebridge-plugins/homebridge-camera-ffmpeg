import type { API, AudioRecordingCodecType, CameraRecordingConfiguration, H264Level, H264Profile, HAP } from 'homebridge'

import type { Logger } from './logger.js'
import type { VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { parseFragmentedMP4, RecordingDelegate } from './recordingDelegate.js'
import { readInitSegment, silenceFragment, silentAacFrame } from './recordingSilence.js'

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

describe('record audio turned off during a recording', () => {
  // A recording the bundled FFmpeg wrote, with the camera's sound: see recordingSilence.test.ts.
  const recording = readFileSync(new URL('./ffmpeg/fixtures/recording.mp4', import.meta.url))
  const recordingConfiguration = {
    audioCodec: { type: 0, samplerate: 32, bitrate: 24, audioChannels: 1 },
    videoCodec: { parameters: { profile: 0, level: 0, bitRate: 16 }, resolution: [96, 64, 10] },
    mediaContainerConfiguration: { fragmentLength: 4000 },
  } as unknown as CameraRecordingConfiguration
  const RecordingAudioActive = 'RecordingAudioActive'
  const event = 'operating-mode-change'

  /** A camera controller of HAP-NodeJS 2.4, or with `events` false, of an older one. */
  function create(options: { events?: boolean, audio?: boolean, data?: Buffer } = {}) {
    let recordAudio = true
    const controller = Object.assign(new EventEmitter(), {
      recordingAllowed: true,
      recordingManagement: {
        recordingManagementService: { getCharacteristic: (name: string) => ({ value: name === RecordingAudioActive ? recordAudio : undefined }) },
      },
    })
    const hap = {
      Characteristic: { RecordingAudioActive },
      CameraControllerEvents: options.events === false ? { MICROPHONE_PROPERTIES_CHANGED: 'microphone-change' } : { OPERATING_MODE_CHANGED: event },
    } as unknown as HAP
    const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger
    const delegate = new RecordingDelegate(log, 'TestCamera', { source: '-i rtsp://camera', audio: options.audio ?? true }, mockAPI, hap, 'ffmpeg')
    delegate.setController(controller as any)
    const stop = vi.fn()
    vi.spyOn(delegate as any, 'startFFMPegFragmetedMP4Session').mockImplementation(async () => ({
      run: { process: { pid: 1 }, running: true, stop, kill: vi.fn() },
      generator: parseFragmentedMP4(Readable.from([options.data ?? recording], { objectMode: false })),
    }))
    const turnOff = () => {
      recordAudio = false
      controller.emit(event, { field: 'recordingAudioActive', value: false, reason: 'write' })
    }
    return { delegate, log, stop, turnOff, controller }
  }

  /** What the recording yields: the init segment, the first fragment, then Record Audio turned off, then the rest. */
  async function record(delegate: RecordingDelegate, turnOff: () => void): Promise<Array<Buffer>> {
    const yielded: Array<Buffer> = []
    for await (const fragment of delegate.handleFragmentsRequests(recordingConfiguration, 1)) {
      yielded.push(fragment)
      if (yielded.length === 2) {
        turnOff()
      }
    }
    return yielded
  }

  const init = readInitSegment(recording.subarray(0, recording.indexOf('moof', 0, 'latin1') - 4))
  const frame = silentAacFrame(1)!
  /** The recording's init segment and fragments, as FFmpeg wrote them. */
  async function original(): Promise<Array<Buffer>> {
    const { delegate } = create({ events: false })
    return record(delegate, () => {})
  }

  it('yields no sound of the camera from then on, with HAP-NodeJS 2.4', async () => {
    const before = await original()
    expect(before).toHaveLength(4)
    const { delegate, log, turnOff } = create()
    const yielded = await record(delegate, turnOff)

    expect(yielded.slice(0, 2)).toEqual(before.slice(0, 2))
    expect(yielded.slice(2)).toEqual(before.slice(2).map(fragment => silenceFragment(fragment, init, frame)))
    expect(yielded[2]).not.toEqual(before[2])
    expect(vi.mocked(log.info).mock.calls.filter(([message]) => String(message).includes('Record Audio was turned off'))).toHaveLength(1)

    // The next recording starts with silence from FFmpeg, and leaves it as it is.
    const next = create()
    next.turnOff()
    const args: Array<boolean> = []
    vi.mocked((next.delegate as any).startFFMPegFragmetedMP4Session).mockImplementationOnce(async (...call: Array<unknown>) => {
      args.push(call[3] as boolean)
      return { run: { process: { pid: 1 }, running: true, stop: vi.fn(), kill: vi.fn() }, generator: parseFragmentedMP4(Readable.from([recording], { objectMode: false })) }
    })
    expect(await record(next.delegate, next.turnOff)).toEqual(before)
    expect(args).toEqual([true])
  })

  it('changes nothing with older HAP-NodeJS, or for a recording without the camera\'s sound', async () => {
    const before = await original()
    const older = create({ events: false })
    expect(await record(older.delegate, older.turnOff)).toEqual(before)

    const silent = create({ audio: false })
    expect(await record(silent.delegate, silent.turnOff)).toEqual(before)
  })

  it('ends the recording rather than yield a fragment whose sound it cannot leave out', async () => {
    // The second fragment's first track fragment gets a box it does not know.
    const data = Buffer.from(recording)
    const second = data.indexOf('moof', data.indexOf('moof', 0, 'latin1') + 4, 'latin1')
    data.write('saiz', data.indexOf('tfdt', second, 'latin1'), 'latin1')
    const { delegate, log, stop, turnOff } = create({ data })
    const yielded = await record(delegate, turnOff)

    expect(yielded).toHaveLength(2)
    expect(stop).toHaveBeenCalled()
    expect(vi.mocked(log.error).mock.calls[0]![0]).toContain('the recording ends here')
  })
})
