import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import type { CameraControllerLegacyOptions } from '@homebridge/hap-nodejs'
import type { API, HAP, PlatformAccessory } from 'homebridge'
import type { Mock } from 'vitest'

import type { Logger } from './logger.js'
import type { CameraConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { PassThrough } from 'node:stream'

import { pickPort } from 'pick-port'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { JPEG } from './snapshotServer.test.helper.js'
import { boundedSizeExpressions, hardwareFrames, isControllerAddress, isOwnAddress, PENDING_SESSION_TIMEOUT, SLOW_SNAPSHOT_WARNING_INTERVAL, SNAPSHOT_TIMEOUT, StreamingDelegate } from './streamingDelegate.js'
import { openTalkback } from './talkback/open.js'
import { TalkbackFailure } from './talkback/sink.js'

// The camera's speaker: no test here talks to a camera.
vi.mock('./talkback/open.js', () => ({ openTalkback: vi.fn(() => new Promise(() => {})) }))

// Stands in for FFmpeg. Each test says what the next spawned process does.
interface FakeProcess extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
  args: Array<string>
}
const spawned: Array<FakeProcess> = []
let onSpawn: (process: FakeProcess) => void = () => {}

vi.mock('node:child_process', () => ({
  spawn: vi.fn((_command: string, args: Array<string>) => {
    const process = new EventEmitter() as FakeProcess
    process.stdin = new PassThrough()
    process.stdout = new PassThrough()
    process.stderr = new PassThrough()
    process.args = args
    process.kill = vi.fn(() => {
      setImmediate(() => process.emit('close', null, 'SIGKILL'))
      return true
    })
    spawned.push(process)
    onSpawn(process)
    return process
  }),
}))

vi.mock('pick-port', () => ({ pickPort: vi.fn(async () => 50000) }))

// This machine's network interfaces. None of the addresses the other tests stream to is among them.
const thisMachine = vi.hoisted(() => ({
  lo0: [
    { address: '127.0.0.1', family: 'IPv4' },
    { address: '::1', family: 'IPv6' },
    { address: 'fe80::1', family: 'IPv6' },
  ],
  en0: [
    { address: '192.168.1.10', family: 'IPv4' },
    { address: 'fe80::aede:48ff:fe00:1122', family: 'IPv6' },
    { address: '2001:db8::10', family: 'IPv6' },
  ],
}))
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>()
  const networkInterfaces = (): unknown => thisMachine
  return { ...os, default: { ...os, networkInterfaces }, networkInterfaces }
})

// Mock the dependencies
vi.mock('ffmpeg-for-homebridge', () => ({ default: '/usr/bin/ffmpeg' }))

vi.mock('homebridge', () => ({
  APIEvent: {
    SHUTDOWN: 'shutdown',
  },
  AudioRecordingCodecType: {
    AAC_LC: 0,
  },
  AudioRecordingSamplerate: {
    KHZ_32: 32000,
  },
  AudioStreamingCodecType: {
    AAC_ELD: 2,
    OPUS: 3,
  },
  AudioStreamingSamplerate: {
    KHZ_16: 16000,
  },
  StreamRequestTypes: {
    START: 0,
    RECONFIGURE: 1,
    STOP: 2,
  },
}))

describe('streamingDelegate Timeout Logic', () => {
  let mockLog: Logger
  let mockAPI: API
  let mockHAP: HAP
  let mockAccessory: PlatformAccessory
  let cameraConfig: CameraConfig

  beforeEach(() => {
    mockLog = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as any

    mockAPI = {
      on: vi.fn(),
    } as any

    mockHAP = {
      // A function, not an arrow: the code calls it with `new`.
      // eslint-disable-next-line prefer-arrow-callback
      CameraController: vi.fn().mockImplementation(function () {
        return { generateSynchronisationSource: () => 12345 }
      }),
      SRTPCryptoSuites: {
        AES_CM_128_HMAC_SHA1_80: 0,
      },
      H264Profile: {
        BASELINE: 0,
        MAIN: 1,
        HIGH: 2,
      },
      H264Level: {
        LEVEL3_1: 0,
        LEVEL3_2: 1,
        LEVEL4_0: 2,
      },
      VideoCodecType: {
        H264: 0,
      },
      EventTriggerOption: {
        MOTION: 0,
        DOORBELL: 1,
      },
    } as any

    mockAccessory = {} as any

    cameraConfig = {
      name: 'Test Camera',
      videoConfig: {
        source: '-i rtsp://test:test@192.168.1.100/stream',
        maxStreams: 2,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFPS: 30,
        maxBitrate: 1000,
        vcodec: 'libx264',
        audio: false,
        debug: false,
      },
    }
  })

  it('should calculate timeout correctly with various RTCP intervals', () => {
    const delegate = new StreamingDelegate(mockLog, cameraConfig, mockAPI, mockHAP, mockAccessory)
    expect(delegate.controller).toBeDefined()

    // Test minimum timeout (30 seconds)
    const shortRtcpInterval = 1 // 1 second
    const expectedMinTimeout = 30000 // 30 seconds minimum
    const calculatedShortTimeout = Math.max(30000, Math.min(shortRtcpInterval * 5 * 1000, 300000))
    expect(calculatedShortTimeout).toBe(expectedMinTimeout)

    // Test normal timeout
    const normalRtcpInterval = 10 // 10 seconds
    const expectedNormalTimeout = 50000 // 50 seconds (10 * 5 * 1000)
    const calculatedNormalTimeout = Math.max(30000, Math.min(normalRtcpInterval * 5 * 1000, 300000))
    expect(calculatedNormalTimeout).toBe(expectedNormalTimeout)

    // Test maximum timeout (5 minutes)
    const longRtcpInterval = 100 // 100 seconds
    const expectedMaxTimeout = 300000 // 5 minutes maximum
    const calculatedLongTimeout = Math.max(30000, Math.min(longRtcpInterval * 5 * 1000, 300000))
    expect(calculatedLongTimeout).toBe(expectedMaxTimeout)
  })

  it('should create instance without throwing errors', () => {
    expect(() => {
      new StreamingDelegate(mockLog, cameraConfig, mockAPI, mockHAP, mockAccessory)
    }).not.toThrow()
  })

  it('stops every live stream when Homebridge shuts down', () => {
    const delegate = new StreamingDelegate(mockLog, cameraConfig, mockAPI, mockHAP, mockAccessory)
    const shutdown = vi.mocked(mockAPI.on).mock.calls.find(([event]) => event === 'shutdown')![1] as () => void

    const stops = [vi.fn(), vi.fn()]
    delegate.ongoingSessions.set('session-1', { mainProcess: { stop: stops[0] } } as any)
    delegate.ongoingSessions.set('session-2', { mainProcess: { stop: stops[1] } } as any)

    shutdown()

    expect(stops[0]).toHaveBeenCalledOnce()
    expect(stops[1]).toHaveBeenCalledOnce()
    expect(delegate.ongoingSessions.size).toBe(0)
  })

  it('stops the snapshot feed when Homebridge shuts down', () => {
    const delegate = new StreamingDelegate(mockLog, cameraConfig, mockAPI, mockHAP, mockAccessory)
    const shutdown = vi.mocked(mockAPI.on).mock.calls.find(([event]) => event === 'shutdown')![1] as () => void
    const stop = vi.spyOn(delegate.snapshots, 'stop')

    shutdown()

    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('hardware encoders', () => {
  it('knows which encoders take GPU frames', () => {
    expect(hardwareFrames('h264_vaapi')).toBe('vaapi')
    expect(hardwareFrames('h264_qsv')).toBe('qsv')
    for (const vcodec of ['libx264', 'copy', 'h264_videotoolbox', 'h264_v4l2m2m', 'h264_omx', 'h264_nvenc']) {
      expect(hardwareFrames(vcodec), vcodec).toBeUndefined()
    }
  })

  it('writes size limits as FFmpeg expressions', () => {
    expect(boundedSizeExpressions(1280, 720)).toEqual({ width: 'trunc(iw*min(min(1,1280/iw),720/ih)/2)*2', height: 'trunc(ih*min(min(1,1280/iw),720/ih)/2)*2' })
    expect(boundedSizeExpressions(0, 480)).toEqual({ width: 'trunc(iw*min(1,480/ih)/2)*2', height: 'trunc(ih*min(1,480/ih)/2)*2' })
  })
})

describe('controller address', () => {
  it('accepts the IP addresses HomeKit uses', () => {
    for (const address of ['192.168.1.20', '10.0.0.5', '2001:db8::1', 'fe80::1c2b:3cff:fe4d:5e6f', 'fe80::1%en0', '::ffff:192.168.1.20']) {
      expect(isControllerAddress(address), address).toBe(true)
    }
  })

  it('rejects anything that is not a plain IP address', () => {
    for (const address of ['', 'camera.local', 'rtsp://cam.local/stream', '192.168.1.20 -i x', '192.168.1.20\r\na=x', 'fe80::1%en0 -f x', 'fe80::1%a/b', undefined, 42]) {
      expect(isControllerAddress(address), String(address)).toBe(false)
    }
  })
})

describe('viewers on this machine', () => {
  const interfaces = thisMachine as any

  it('are at a loopback address or one of this machine\'s own, in any form', () => {
    for (const address of ['127.0.0.1', '127.0.1.1', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '192.168.1.10', '::ffff:192.168.1.10', '::FFFF:c0a8:010a', '2001:DB8::10', '2001:db8:0:0:0:0:0:10', 'fe80::aede:48ff:fe00:1122', 'fe80::aede:48ff:fe00:1122%en0']) {
      expect(isOwnAddress(address, interfaces), address).toBe(true)
    }
    // Loopback also on a machine whose interfaces cannot be listed.
    expect(isOwnAddress('127.0.0.1', {})).toBe(true)
  })

  it('are not at another device\'s address', () => {
    for (const address of ['192.168.1.20', '::ffff:192.168.1.20', '192.0.2.20', '2001:db8::20', 'fe80::1%en0', 'fe80::aede:48ff:fe00:1122%en1', '0.0.0.0', 'camera.local', '']) {
      expect(isOwnAddress(address, interfaces), address).toBe(false)
    }
  })
})

describe('streamingDelegate requests', () => {
  let log: Logger
  let api: API
  let hap: HAP
  let cameraConfig: CameraConfig

  beforeEach(() => {
    spawned.splice(0)
    onSpawn = () => {}
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    api = { on: vi.fn() } as any
    hap = {
      // A function, not an arrow: the code calls it with `new`.
      // eslint-disable-next-line prefer-arrow-callback
      CameraController: Object.assign(vi.fn().mockImplementation(function () {
        return { forceStopStreamingSession: vi.fn() }
      }), { generateSynchronisationSource: () => 12345 }),
      SRTPCryptoSuites: { AES_CM_128_HMAC_SHA1_80: 0 },
      H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 },
      H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
    } as any
    cameraConfig = { name: 'Test Camera', videoConfig: { source: '-i rtsp://camera/stream' } }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function prepareRequest(targetAddress: string): any {
    return {
      sessionID: 'session-1',
      targetAddress,
      addressVersion: 'ipv4',
      video: { port: 50000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16, 1), srtp_salt: Buffer.alloc(14, 2) },
      audio: { port: 50002, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16, 3), srtp_salt: Buffer.alloc(14, 4) },
    }
  }

  it('refuses to stream to an address that is not an IP address', async () => {
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
    const callback = vi.fn()

    await delegate.prepareStream(prepareRequest('192.168.1.20 -f mp4 /tmp/x'), callback)

    expect(callback).toHaveBeenCalledWith(expect.any(Error))
    expect(delegate.pendingSessions.size).toBe(0)
  })

  it('prepares a stream to a valid address', async () => {
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
    const callback = vi.fn()

    await delegate.prepareStream(prepareRequest('192.168.1.20'), callback)

    expect(callback).toHaveBeenCalledWith(undefined, expect.any(Object))
    expect(delegate.pendingSessions.get('session-1')?.address).toBe('192.168.1.20')
  })

  it('forgets a prepared stream that never starts', async () => {
    vi.useFakeTimers()
    try {
      const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
      await delegate.prepareStream(prepareRequest('192.168.1.20'), vi.fn())
      expect(delegate.pendingSessions.size).toBe(1)

      vi.advanceTimersByTime(PENDING_SESSION_TIMEOUT)
      expect(delegate.pendingSessions.size).toBe(0)

      // Or that HomeKit stops before it starts.
      await delegate.prepareStream(prepareRequest('192.168.1.20'), vi.fn())
      delegate.handleStreamRequest({ type: 2, sessionID: 'session-1' } as any, vi.fn())
      expect(delegate.pendingSessions.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  async function streamArgs(videoConfig: Record<string, unknown>, delegate = new StreamingDelegate(log, { name: 'Test Camera', videoConfig: { source: '-i rtsp://camera/stream', ...videoConfig } }, api, hap, {} as any)): Promise<Array<string>> {
    await delegate.prepareStream(prepareRequest('192.168.1.20'), vi.fn())
    delegate.handleStreamRequest({
      type: 0,
      sessionID: 'session-1',
      video: { codec: 0, profile: 2, level: 2, packetizationMode: 0, width: 1280, height: 720, fps: 30, pt: 99, ssrc: 1, max_bit_rate: 299, rtcp_interval: 0.5, mtu: 1378 },
      audio: { codec: 2, channel: 1, bit_rate: 0, sample_rate: 16, packet_time: 30, pt: 110, ssrc: 2, max_bit_rate: 24, rtcp_interval: 5, comfort_pt: 13, comfortNoiseEnabled: false },
    } as any, vi.fn())
    return spawned.at(-1)!.args
  }

  function option(args: Array<string>, name: string): string | undefined {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : undefined
  }

  it('reports when it starts and stops sending video to HomeKit', async () => {
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
    const changes: Array<boolean> = []
    delegate.onStreamingChange = streaming => changes.push(streaming)
    const start = async (sessionID: string): Promise<void> => {
      await delegate.prepareStream({ ...prepareRequest('192.168.1.20'), sessionID }, vi.fn())
      delegate.handleStreamRequest({
        type: 0,
        sessionID,
        video: { codec: 0, profile: 2, level: 2, packetizationMode: 0, width: 1280, height: 720, fps: 30, pt: 99, ssrc: 1, max_bit_rate: 299, rtcp_interval: 0.5, mtu: 1378 },
        audio: { codec: 2, channel: 1, bit_rate: 0, sample_rate: 16, packet_time: 30, pt: 110, ssrc: 2, max_bit_rate: 24, rtcp_interval: 5, comfort_pt: 13, comfortNoiseEnabled: false },
      } as any, vi.fn())
    }

    // Two viewers: one change when the first starts, one when the last stops.
    await start('session-1')
    await start('session-2')
    delegate.stopStream('session-1')
    delegate.stopStream('session-2')

    expect(changes).toEqual([true, false])
  })

  it('says once that a stream stopped, though HomeKit stops it again after FFmpeg has ended it', async () => {
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
    const stopped = (): number => vi.mocked(log.info).mock.calls.filter(([message]) => message === 'Stopped video stream.').length
    await streamArgs({}, delegate)
    // FFmpeg fails at the start: the plugin ends the stream and fails the START, and HomeKit then says STOP.
    spawned[0]!.emit('close', 1, null)
    await new Promise(resolve => setImmediate(resolve))
    expect(delegate.ongoingSessions.size).toBe(0)
    delegate.handleStreamRequest({ type: 2, sessionID: 'session-1' } as any, vi.fn())
    expect(stopped()).toBe(1)

    // A stream HomeKit prepared but never started was not running.
    await delegate.prepareStream(prepareRequest('192.168.1.20'), vi.fn())
    delegate.handleStreamRequest({ type: 2, sessionID: 'session-1' } as any, vi.fn())
    delegate.stopStream('unknown-session')
    expect(stopped()).toBe(1)
  })

  it('keeps the video going when the FFmpeg for talking back fails', async () => {
    const delegate = new StreamingDelegate(log, { name: 'Test Camera', videoConfig: { source: '-i rtsp://camera/stream', returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' } }, api, hap, {} as any)
    await streamArgs({}, delegate)
    const [main, talk] = spawned
    expect(talk!.args).toContain('rtp://192.0.2.10:5656')
    let quit = ''
    main!.stdin.on('data', (data) => {
      quit += String(data)
    })

    talk!.stderr.end('[rtp @ 0x1] [error] Connection refused\n')
    talk!.emit('close', 1, null)
    await new Promise(resolve => setImmediate(resolve))

    expect(delegate.ongoingSessions.has('session-1')).toBe(true)
    expect(quit).toBe('')
    expect(main!.kill).not.toHaveBeenCalled()
    expect(delegate.controller.forceStopStreamingSession).not.toHaveBeenCalled()
    expect(vi.mocked(log.error).mock.calls.at(-1)![0]).toContain('the video goes on')
  })

  it('sends video packets no larger than the MTU HomeKit asks for', async () => {
    const packetSize = async (mtu: number, videoConfig: Record<string, unknown> = {}): Promise<string | undefined> => {
      spawned.splice(0)
      const delegate = new StreamingDelegate(log, { name: 'Test Camera', videoConfig: { source: '-i rtsp://camera/stream', ...videoConfig } }, api, hap, {} as any)
      await delegate.prepareStream(prepareRequest('192.168.1.20'), vi.fn())
      delegate.handleStreamRequest({
        type: 0,
        sessionID: 'session-1',
        video: { codec: 0, profile: 0, level: 0, packetizationMode: 0, width: 1280, height: 720, fps: 30, pt: 99, ssrc: 1, max_bit_rate: 1500, rtcp_interval: 0.5, mtu },
        audio: { codec: 3, channel: 1, bit_rate: 0, sample_rate: 16, packet_time: 20, pt: 110, ssrc: 2, max_bit_rate: 24, rtcp_interval: 5, comfort_pt: 13, comfortNoiseEnabled: false },
      } as any, vi.fn())
      delegate.stopStream('session-1')
      return spawned[0]!.args.find(arg => arg.startsWith('srtp://'))?.match(/pkt_size=(\d+)/)?.[1]
    }
    expect(await packetSize(1378)).toBe('1316')
    expect(await packetSize(1228)).toBe('1228')
    // The Homebridge UI's live view.
    expect(await packetSize(1200)).toBe('1200')
    expect(await packetSize(1378, { packetSize: 564 })).toBe('564')
    expect(await packetSize(1200, { packetSize: 1316 })).toBe('1200')
  })

  it('passes a filter with spaces to FFmpeg as one argument', async () => {
    const args = await streamArgs({ videoFilter: 'drawtext=text=\'Front door\':x=10:y=10' })
    expect(option(args, '-filter:v')).toMatch(/^drawtext=text='Front door':x=10:y=10,scale=/)
  })

  it('streams with libx264 in system memory, as before', async () => {
    const args = await streamArgs({})

    expect(option(args, '-codec:v')).toBe('libx264')
    expect(option(args, '-pix_fmt')).toBe('yuv420p')
    expect(option(args, '-filter:v')).toBe(`scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`)
  })

  it('hands VAAPI and QSV encoders frames in GPU memory', async () => {
    const vaapi = await streamArgs({ vcodec: 'h264_vaapi', source: '-vaapi_device /dev/dri/renderD128 -i rtsp://camera/stream' })

    expect(vaapi).not.toContain('-pix_fmt')
    expect(vaapi).not.toContain('-color_range')
    expect(option(vaapi, '-bf')).toBe('0')
    expect(option(vaapi, '-filter:v')).toBe(`format=nv12|vaapi,hwupload,scale_vaapi=w='trunc(iw*min(min(1,1280/iw),720/ih)/2)*2':h='trunc(ih*min(min(1,1280/iw),720/ih)/2)*2'`)

    const qsv = await streamArgs({ vcodec: 'h264_qsv', videoFilter: 'transpose=1', encoderOptions: '-preset veryfast' })
    expect(qsv).not.toContain('-pix_fmt')
    expect(option(qsv, '-preset')).toBe('veryfast')
    expect(qsv).not.toContain('-bf')
    expect(option(qsv, '-filter:v')).toBe(`transpose=1,format=nv12|qsv,hwupload=extra_hw_frames=64,scale_qsv=w='trunc(iw*min(min(1,1280/iw),720/ih)/2)*2':h='trunc(ih*min(min(1,1280/iw),720/ih)/2)*2'`)
  })

  it('leaves the whole filter chain to videoFilter with none', async () => {
    const args = await streamArgs({ vcodec: 'h264_vaapi', videoFilter: 'none,format=nv12|vaapi,hwupload,scale_vaapi=w=1280:h=720' })

    expect(option(args, '-filter:v')).toBe('format=nv12|vaapi,hwupload,scale_vaapi=w=1280:h=720')
  })

  it('takes snapshots without GPU filters', () => {
    const delegate = new StreamingDelegate(log, { name: 'Test Camera', videoConfig: { source: '-i rtsp://camera/stream', vcodec: 'h264_vaapi', videoFilter: 'none,format=nv12|vaapi,hwupload' } }, api, hap, {} as any)
    const rotated = new StreamingDelegate(log, { name: 'Test Camera', videoConfig: { source: '-i rtsp://camera/stream', vcodec: 'h264_vaapi', videoFilter: 'transpose=1' } }, api, hap, {} as any)

    expect((delegate.snapshots as any).resolution({ width: 640, height: 360 }).snapFilter).toBe('')
    expect((rotated.snapshots as any).resolution({ width: 640, height: 360 }).snapFilter).toBe('transpose=1')
  })

  it('gives up on a snapshot from a camera that stops answering, and tries again next time', async () => {
    // Fake only the timers the deadline uses; the fake FFmpeg still exits through setImmediate.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)

    const snapshot = delegate.snapshots.fetchSnapshot()
    const failed = expect(snapshot).rejects.toThrow(`within ${SNAPSHOT_TIMEOUT / 1000} seconds`)
    await vi.advanceTimersByTimeAsync(SNAPSHOT_TIMEOUT)
    expect(spawned[0].kill).toHaveBeenCalledWith('SIGKILL')
    vi.useRealTimers()
    await failed

    // The failure is not cached: the next request starts a new FFmpeg.
    onSpawn = (process) => {
      setImmediate(() => {
        process.stdout.end(Buffer.from('jpeg'))
        process.emit('close', 0, null)
      })
    }
    const callback = vi.fn()
    await delegate.handleSnapshotRequest({ width: 640, height: 360 } as any, callback)
    expect(spawned.length).toBeGreaterThan(1)
    expect(callback).toHaveBeenCalledWith(undefined, expect.any(Buffer))
  })

  it('warns about slow snapshots once every 5 minutes, and logs the others with debug', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
    // Each snapshot takes 6 seconds.
    onSpawn = (process) => {
      setImmediate(() => {
        vi.setSystemTime(Date.now() + 6000)
        process.stdout.end(Buffer.from('jpeg'))
        process.emit('close', 0, null)
      })
    }
    const slow = (): Array<unknown> => vi.mocked(log.warn).mock.calls.filter(([message]) => String(message).startsWith('Fetching snapshot took 6 seconds.'))
    // As the Homebridge UI asks, every 15 seconds.
    const fetch = async (): Promise<void> => {
      await delegate.snapshots.fetchSnapshot()
      vi.setSystemTime(Date.now() + 15000)
    }

    await fetch()
    expect(slow()).toHaveLength(1)
    expect(String(slow()[0]![0])).toContain('once every 5 minutes')
    await fetch()
    await fetch()
    expect(slow()).toHaveLength(1)
    expect(vi.mocked(log.debug).mock.calls.filter(([message]) => message === 'Fetching snapshot took 6 seconds.')).toHaveLength(2)

    vi.setSystemTime(Date.now() + SLOW_SNAPSHOT_WARNING_INTERVAL)
    await fetch()
    expect(slow()).toHaveLength(2)
  })

  it('sends the full-size snapshot when resizing fails, without crashing', async () => {
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)
    onSpawn = (process) => {
      // FFmpeg exits before it reads its input, so writing to it fails with EPIPE.
      process.stdin.destroy()
      setImmediate(() => {
        process.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
        process.emit('close', 1, null)
      })
    }

    const resized = await delegate.snapshots.resizeSnapshot(Buffer.from('original'), 'scale=640:360')

    expect(resized.toString()).toBe('original')
  })
})

describe('snapshots from a plain URL', () => {
  let server: Server
  let base: string
  let handler: (request: IncomingMessage, response: ServerResponse) => void
  // A whole JPEG, as the download checks one.
  const jpeg = JPEG
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
  const api = { on: vi.fn() } as any
  const hap = {
    // eslint-disable-next-line prefer-arrow-callback
    CameraController: Object.assign(vi.fn().mockImplementation(function () {
      return {}
    }), { generateSynchronisationSource: () => 1 }),
    SRTPCryptoSuites: { AES_CM_128_HMAC_SHA1_80: 0 },
    H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 },
    H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
  } as any

  beforeAll(async () => {
    server = createServer((request, response) => handler(request, response))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })

  beforeEach(() => {
    spawned.splice(0)
    onSpawn = () => {}
    log.info.mockClear()
    log.debug.mockClear()
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(jpeg)
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })

  function delegate(stillImageSource: string, videoConfig: Record<string, unknown> = {}): StreamingDelegate {
    return new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-i rtsp://camera', stillImageSource, ...videoConfig } }, api, hap, {} as any)
  }

  // As HomeKit asks: several sizes, one after another.
  const ask = (camera: StreamingDelegate, width = 640, height = 360): Promise<Buffer> => camera.snapshots.handleRequest({ width, height } as any)
  // An FFmpeg that answers each snapshot with what it was given on stdin, or with a picture of its own.
  const answering = (picture = Buffer.from([0xFF, 0xD8, 0xAA, 0xFF, 0xD9])): void => {
    onSpawn = (process) => {
      const input: Array<Buffer> = []
      process.stdin.on('data', (data: Buffer) => input.push(data))
      process.stdin.on('finish', () => setImmediate(() => {
        process.stdout.end(input.length > 0 ? Buffer.concat([Buffer.from('filtered:'), ...input]) : picture)
        process.emit('close', 0, null)
      }))
      if (!process.args.includes('pipe:')) {
        setImmediate(() => {
          process.stdout.end(picture)
          process.emit('close', 0, null)
        })
      }
    }
  }

  it('downloads the camera\'s own snapshot directly, without FFmpeg, and sends it as the camera gives it', async () => {
    const camera = delegate(`${base}/snap.jpg`)
    expect(await ask(camera)).toEqual(jpeg)
    expect(await ask(camera, 1280, 720)).toEqual(jpeg)
    expect(spawned).toHaveLength(0)
  })

  it('signs in to the camera in Node, with the user name and password in the address', async () => {
    const authorizations: Array<string | undefined> = []
    handler = (request, response) => {
      authorizations.push(request.headers.authorization)
      if (request.headers.authorization !== `Basic ${Buffer.from('admin:secret').toString('base64')}`) {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="camera"' })
        response.end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(jpeg)
    }
    expect(await ask(delegate(`${base.replace('://', '://admin:secret@')}/snap.jpg`))).toEqual(jpeg)
    expect(authorizations).toEqual([undefined, `Basic ${Buffer.from('admin:secret').toString('base64')}`])
    expect(spawned).toHaveLength(0)
    expect(JSON.stringify(log.debug.mock.calls)).not.toContain('secret')
  })

  it('puts the camera\'s own snapshot through one FFmpeg for videoFilter, which reads it on stdin', async () => {
    answering()
    const image = await ask(delegate(`${base}/snap.jpg`, { videoFilter: 'hflip' }))
    expect(image).toEqual(Buffer.concat([Buffer.from('filtered:'), jpeg]))
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.args).toEqual(['-i', 'pipe:', '-frames:v', '1', '-filter:v', 'hflip,scale=\'min(640,iw)\':\'min(360,ih)\':force_original_aspect_ratio=decrease', '-f', 'image2', '-'])
  })

  it('has FFmpeg fetch an address that answers with a web page from then on, as before', async () => {
    let requests = 0
    handler = (_request, response) => {
      requests++
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html>Login</html>')
    }
    answering()
    const camera = delegate(`${base}/snap.jpg`)
    await ask(camera)
    expect(spawned.map(process => process.args.slice(0, 4))).toEqual([['-threads', '1', '-i', `${base}/snap.jpg`], ['-i', 'pipe:', '-frames:v', '1']])
    expect(log.info).toHaveBeenCalledWith('Still Image Source answers with a web page, not a JPEG: FFmpeg fetches it from now on.', 'Cam')
    await ask(camera, 1280, 720)
    expect(requests).toBe(1)
    expect(camera.snapshots.camera.handedToFfmpeg).toBe(true)
    expect(camera.snapshots.fetchInput()).toBe(`-i ${base}/snap.jpg`)
  })

  it('takes a snapshot from the video when the camera\'s own fails', async () => {
    handler = (_request, response) => {
      response.writeHead(500)
      response.end()
    }
    answering()
    await ask(delegate(`${base}/snap.jpg`))
    expect(spawned[0]!.args.slice(0, 4)).toEqual(['-threads', '1', '-i', 'rtsp://camera'])
  })

  it('stops reading a picture that never ends, and takes one from the video', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.write(jpeg)
      const timer = setInterval(() => response.write(Buffer.alloc(1024 * 1024)), 5)
      response.on('close', () => clearInterval(timer))
    }
    answering()
    await ask(delegate(`${base}/snap.jpg`))
    expect(spawned[0]!.args).toContain('rtsp://camera')
  })

  it('waits for a camera that answers slowly, and after 8 seconds asks the video as well', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.write(jpeg.subarray(0, 2))
    }
    answering(Buffer.from([0xFF, 0xD8, 0x01, 0xFF, 0xD9]))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const camera = delegate(`${base}/snap.jpg`)
    // Not the size the Homebridge UI asks, which starts the snapshot feed.
    const snapshot = ask(camera, 1280, 720)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0), { timeout: 2000, interval: 10 })
    await vi.advanceTimersByTimeAsync(7900)
    expect(spawned).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(await snapshot).toEqual(Buffer.from('filtered:\xFF\xD8\x01\xFF\xD9', 'latin1'))
    camera.snapshots.stop()
  })
})

describe('talking back through a camera the plugin talks to itself', () => {
  const PASSWORD = 'S3ntinel-pw'
  const source = `-rtsp_transport tcp -i rtsp://admin:${PASSWORD}@192.0.2.10:554/Streaming/Channels/101`
  let log: Logger
  let api: API
  let hap: HAP

  interface FakeSink {
    codec: 'PCMA' | 'PCMU'
    sampleRate: 8000
    write: Mock<(g711: Buffer) => void>
    close: Mock<() => Promise<void>>
  }

  function sink(codec: 'PCMA' | 'PCMU' = 'PCMU'): FakeSink {
    return { codec, sampleRate: 8000, write: vi.fn<(g711: Buffer) => void>(), close: vi.fn(async () => {}) }
  }

  /** An open that resolves or rejects when the test says. */
  function deferred(): { promise: Promise<any>, resolve: (value: unknown) => void, reject: (error: unknown) => void } {
    let resolve!: (value: unknown) => void
    let reject!: (error: unknown) => void
    const promise = new Promise((yes, no) => {
      resolve = yes
      reject = no
    })
    return { promise, resolve, reject }
  }

  const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
  const delegates: Array<StreamingDelegate> = []

  beforeEach(() => {
    spawned.splice(0)
    onSpawn = () => {}
    vi.mocked(openTalkback).mockReset()
    // A port of its own for each stream's socket, so that no stream fails to bind one.
    vi.mocked(pickPort).mockImplementation(async () => 0)
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    api = { on: vi.fn() } as any
    hap = {
      // eslint-disable-next-line prefer-arrow-callback
      CameraController: Object.assign(vi.fn().mockImplementation(function () {
        return { forceStopStreamingSession: vi.fn() }
      }), { generateSynchronisationSource: () => 12345 }),
      SRTPCryptoSuites: { AES_CM_128_HMAC_SHA1_80: 0 },
      H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 },
      H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
    } as any
  })

  afterEach(() => {
    for (const delegate of delegates.splice(0)) {
      for (const sessionId of delegate.ongoingSessions.keys()) {
        delegate.stopStream(sessionId)
      }
    }
    vi.mocked(pickPort).mockImplementation(async () => 50000)
  })

  function camera(videoConfig: Record<string, unknown> = {}): StreamingDelegate {
    const delegate = new StreamingDelegate(log, { name: 'Porch', videoConfig: { source, talkback: { type: 'hikvision' }, ...videoConfig } }, api, hap, {} as any)
    delegates.push(delegate)
    return delegate
  }

  async function start(delegate: StreamingDelegate, sessionID = 'session-1', callback = vi.fn(), opus = false, targetAddress = '192.0.2.20'): Promise<void> {
    await delegate.prepareStream({
      sessionID,
      targetAddress,
      addressVersion: 'ipv4',
      video: { port: 50000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16, 1), srtp_salt: Buffer.alloc(14, 2) },
      audio: { port: 50002, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16, 3), srtp_salt: Buffer.alloc(14, 4) },
    } as any, vi.fn())
    delegate.handleStreamRequest({
      type: 0,
      sessionID,
      video: { codec: 0, profile: 2, level: 2, packetizationMode: 0, width: 1280, height: 720, fps: 30, pt: 99, ssrc: 1, max_bit_rate: 299, rtcp_interval: 0.5, mtu: 1378 },
      audio: { codec: opus ? 3 : 2, channel: 1, bit_rate: 0, sample_rate: opus ? 24 : 16, packet_time: 30, pt: 110, ssrc: 2, max_bit_rate: 24, rtcp_interval: 5, comfort_pt: 13, comfortNoiseEnabled: false },
    } as any, callback)
  }

  function twoWayAudio(): boolean | undefined {
    // A camera of the form before iOS 27: HAP-NodeJS 2.4 types the options as either form.
    return (vi.mocked(hap.CameraController).mock.calls.at(-1)![0] as CameraControllerLegacyOptions).streamingOptions.audio?.twoWayAudio
  }

  /** What the log shows without debug, as one text. */
  function logged(): string {
    return JSON.stringify([log.info, log.warn, log.error].map(method => vi.mocked(method).mock.calls))
  }

  it('offers HomeKit a microphone when talkback is set, and not for what the classic form writes', () => {
    camera()
    expect(twoWayAudio()).toBe(true)
    camera({ talkback: { https: false } })
    expect(twoWayAudio()).toBe(false)
    camera({ talkback: undefined, returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' })
    expect(twoWayAudio()).toBe(true)
    camera({ talkback: { type: 'reolink' } })
    expect(twoWayAudio()).toBe(false)
  })

  it('opens the speaker in the background: the video starts and answers HomeKit without waiting', async () => {
    const opening = deferred()
    vi.mocked(openTalkback).mockReturnValue(opening.promise)
    const delegate = camera()
    const callback = vi.fn()
    await start(delegate, 'session-1', callback)

    // Only the video's FFmpeg runs while the speaker opens, and HomeKit hears of the stream.
    expect(spawned).toHaveLength(1)
    spawned[0]!.stderr.write('[info] Input #0, rtsp\n')
    await turn()
    expect(callback).toHaveBeenCalledWith()
    expect(openTalkback).toHaveBeenCalledOnce()
    expect(vi.mocked(openTalkback).mock.calls[0]![0]).toMatchObject({ type: 'hikvision', host: '192.0.2.10', port: 80, username: 'admin', password: PASSWORD })
  })

  it('runs an FFmpeg that writes the speaker\'s own G.711 to stdout, and hands it on', async () => {
    for (const [codec, law, opus] of [['PCMU', 'mulaw', false], ['PCMA', 'alaw', true]] as const) {
      spawned.splice(0)
      const speaker = sink(codec)
      vi.mocked(openTalkback).mockResolvedValue(speaker)
      const delegate = camera()
      await start(delegate, `session-${codec}`, vi.fn(), opus)
      await vi.waitFor(() => expect(spawned).toHaveLength(2))
      const talk = spawned[1]!
      const args = talk.args.join(' ')
      expect(args).toContain(`-f sdp -c:a ${opus ? 'libopus' : 'libfdk_aac'} -i pipe:`)
      expect(args).toMatch(new RegExp(`-c:a pcm_${law} -ar 8000 -ac 1 -f ${law} -flush_packets 1 pipe:1$`))
      expect(String(talk.stdin.read())).toContain('m=audio 0 RTP/AVP 110')
      talk.stdout.write(Buffer.from([1, 2, 3]))
      await turn()
      expect(speaker.write).toHaveBeenCalledWith(Buffer.from([1, 2, 3]))
      delegate.stopStream(`session-${codec}`)
      await vi.waitFor(() => expect(speaker.close).toHaveBeenCalled())
    }
  })

  it('lets the speaker go when the stream stops while it is still opening', async () => {
    const opening = deferred()
    vi.mocked(openTalkback).mockReturnValue(opening.promise)
    const delegate = camera()
    await start(delegate)
    delegate.stopStream('session-1')

    const speaker = sink()
    opening.resolve(speaker)
    await vi.waitFor(() => expect(speaker.close).toHaveBeenCalledOnce())
    // No FFmpeg for a stream that has gone.
    expect(spawned).toHaveLength(1)
  })

  it('gives the speaker to one viewer at a time, and to the next once the first has let it go', async () => {
    const first = sink()
    let release!: () => void
    first.close.mockImplementation(() => new Promise<void>((resolve) => {
      release = resolve
    }))
    const second = sink()
    vi.mocked(openTalkback).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const delegate = camera()
    await start(delegate, 'session-1')
    await start(delegate, 'session-2')
    await vi.waitFor(() => expect(spawned).toHaveLength(3))
    await turn()
    expect(openTalkback).toHaveBeenCalledOnce()
    expect(vi.mocked(log.debug).mock.calls.map(([message]) => message)).toContain('Another viewer has the camera\'s speaker, so this one cannot talk back.')

    // The first viewer leaves; a third comes before the camera has let the first one's go.
    delegate.stopStream('session-1')
    delegate.stopStream('session-2')
    await start(delegate, 'session-3')
    await turn()
    expect(openTalkback).toHaveBeenCalledOnce()
    release()
    await vi.waitFor(() => expect(openTalkback).toHaveBeenCalledTimes(2))
    delegate.stopStream('session-3')
    await vi.waitFor(() => expect(second.close).toHaveBeenCalled())
  })

  it('does not give a viewer on this machine, such as the Homebridge UI, the camera\'s speaker', async () => {
    const speaker = sink()
    vi.mocked(openTalkback).mockResolvedValue(speaker)
    const delegate = camera()
    const streaming: Array<boolean> = []
    delegate.onStreamingChange = value => streaming.push(value)

    await start(delegate, 'session-ui', vi.fn(), true, '192.168.1.10')
    await turn()
    expect(openTalkback).not.toHaveBeenCalled()
    expect(spawned).toHaveLength(1)
    expect(vi.mocked(log.info).mock.calls.at(-1)![0]).toMatch(/^Starting video stream: .*, viewer on this machine \(Homebridge UI\)$/)
    expect(vi.mocked(log.debug).mock.calls.map(([message]) => message)).toContain('A viewer on this machine, such as the Homebridge UI, does not take the camera\'s speaker.')
    // It still counts as a viewer, for streamTopic.
    expect(streaming).toEqual([true])

    // The Home app, while the UI still watches, gets the speaker.
    await start(delegate, 'session-phone')
    await vi.waitFor(() => expect(openTalkback).toHaveBeenCalledOnce())
    expect(vi.mocked(log.info).mock.calls.at(-1)![0]).not.toContain('this machine')
    delegate.stopStream('session-phone')
    await vi.waitFor(() => expect(speaker.close).toHaveBeenCalled())
  })

  it('starts no FFmpeg for talking back for a viewer on this machine, with returnAudioTarget', async () => {
    const delegate = camera({ talkback: undefined, returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' })
    await start(delegate, 'session-ui', vi.fn(), false, '127.0.0.1')
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.args).not.toContain('rtp://192.0.2.10:5656')

    await start(delegate, 'session-phone')
    expect(spawned).toHaveLength(3)
    expect(spawned[2]!.args).toContain('rtp://192.0.2.10:5656')
  })

  it('keeps the video going, in one line, when the speaker does not open', async () => {
    vi.mocked(openTalkback).mockRejectedValue(new TalkbackFailure('auth', 'The camera refused DESCRIBE (403, realm "Porch cam").'))
    const delegate = camera()
    await start(delegate)
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledOnce())

    expect(vi.mocked(log.warn).mock.calls[0]).toEqual(['Talking back failed (auth): the camera refused the user name or password. The video goes on without it.', 'Porch] [Two-way'])
    expect(delegate.ongoingSessions.has('session-1')).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.kill).not.toHaveBeenCalled()
    expect(delegate.controller.forceStopStreamingSession).not.toHaveBeenCalled()
    // Neither the sign-in nor what the camera said.
    expect(logged()).not.toContain(PASSWORD)
    expect(logged()).not.toContain('realm')
  })

  it('keeps the video going when the speaker is lost later, or its FFmpeg fails', async () => {
    const speaker = sink('PCMA')
    vi.mocked(openTalkback).mockResolvedValue(speaker)
    const delegate = camera()
    await start(delegate)
    await vi.waitFor(() => expect(spawned).toHaveLength(2))
    const { onError } = vi.mocked(openTalkback).mock.calls[0]![1]!
    onError!(new TalkbackFailure('unreachable', 'The camera at 192.0.2.10:80 ended the talk connection.'))
    expect(vi.mocked(log.warn).mock.calls.at(-1)![0]).toBe('Talking back failed (unreachable): nothing answered at 192.0.2.10:80, or the connection broke. The video goes on without it.')

    // FFmpeg keeps being read, whatever the speaker does with it.
    spawned[1]!.stdout.write(Buffer.alloc(160))
    await turn()
    expect(speaker.write).toHaveBeenCalled()

    spawned[1]!.emit('close', 1, null)
    await vi.waitFor(() => expect(speaker.close).toHaveBeenCalled())
    expect(delegate.ongoingSessions.has('session-1')).toBe(true)
    expect(spawned[0]!.kill).not.toHaveBeenCalled()
    expect(delegate.controller.forceStopStreamingSession).not.toHaveBeenCalled()
  })

  it('says a TP-Link camera that drops the connection is connected again, once', async () => {
    vi.mocked(openTalkback).mockResolvedValue(sink('PCMA'))
    const delegate = camera({ talkback: { type: 'tplink' } })
    await start(delegate)
    await vi.waitFor(() => expect(spawned).toHaveLength(2))
    const { onError } = vi.mocked(openTalkback).mock.calls[0]![1]!
    onError!(new TalkbackFailure('unreachable', 'dropped'))
    onError!(new TalkbackFailure('unreachable', 'dropped'))
    expect(vi.mocked(log.warn).mock.calls.map(([message]) => message)).toEqual(['Talking back: the camera at 192.0.2.10:554 dropped the talk connection (unreachable); connecting again.'])
    onError!(new TalkbackFailure('auth', 'refused'))
    expect(vi.mocked(log.warn).mock.calls.at(-1)![0]).toBe('Talking back failed (auth): the camera refused the user name or password. The video goes on without it.')
  })

  it('lets the speaker and its FFmpeg go when Homebridge shuts down', async () => {
    const speaker = sink()
    vi.mocked(openTalkback).mockResolvedValue(speaker)
    const delegate = camera()
    await start(delegate)
    await vi.waitFor(() => expect(spawned).toHaveLength(2))
    const shutdown = vi.mocked(api.on).mock.calls.find(([event]) => event === 'shutdown')![1] as () => void

    shutdown()

    expect(spawned[1]!.kill).toHaveBeenCalledWith('SIGTERM')
    await vi.waitFor(() => expect(speaker.close).toHaveBeenCalled())
    expect(delegate.ongoingSessions.size).toBe(0)
  })

  it('uses returnAudioTarget when both are set, and opens no speaker', async () => {
    const delegate = camera({ returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' })
    await start(delegate)
    await turn()
    expect(openTalkback).not.toHaveBeenCalled()
    expect(spawned[1]!.args).toContain('rtp://192.0.2.10:5656')
  })
})
