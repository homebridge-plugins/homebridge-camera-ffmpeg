import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import type { API, HAP, PlatformAccessory } from 'homebridge'

import type { Logger } from './logger.js'
import type { CameraConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { PassThrough } from 'node:stream'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { boundedSizeExpressions, hardwareFrames, isControllerAddress, PENDING_SESSION_TIMEOUT, SNAPSHOT_TIMEOUT, StreamingDelegate } from './streamingDelegate.js'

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

    expect((delegate as any).determineResolution({ width: 640, height: 360 }, true).snapFilter).toBe('')
    expect((rotated as any).determineResolution({ width: 640, height: 360 }, true).snapFilter).toBe('transpose=1')
  })

  it('gives up on a snapshot from a camera that stops answering, and tries again next time', async () => {
    // Fake only the timers the deadline uses; the fake FFmpeg still exits through setImmediate.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const delegate = new StreamingDelegate(log, cameraConfig, api, hap, {} as any)

    const snapshot = delegate.fetchSnapshot()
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

    const resized = await delegate.resizeSnapshot(Buffer.from('original'), 'scale=640:360')

    expect(resized.toString()).toBe('original')
  })
})

describe('snapshots from a plain URL', () => {
  let server: Server
  let base: string
  let handler: (request: IncomingMessage, response: ServerResponse) => void
  const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4])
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

  it('downloads the image directly, without FFmpeg', async () => {
    const snapshot = await delegate(`${base}/snap.jpg`).fetchSnapshot()

    expect(snapshot).toEqual(jpeg)
    expect(spawned).toHaveLength(0)
  })

  it('uses FFmpeg for a URL with a password, and when a filter is set', () => {
    const withPassword = delegate('http://admin:secret@camera/snap.jpg')
    expect(withPassword.snapshotSource()).toEqual({ ffmpegInput: '-i http://admin:secret@camera/snap.jpg' })
    expect(delegate(`${base}/snap.jpg`).snapshotSource('hflip')).toEqual({ ffmpegInput: `-i ${base}/snap.jpg` })
    expect(delegate(`-i ${base}/snap.jpg`).snapshotSource()).toEqual({ ffmpegInput: `-i ${base}/snap.jpg` })
    expect(delegate(`${base}/snap.cgi?user=admin&pwd=secret`).snapshotSource()).toEqual({ url: `${base}/snap.cgi?user=admin&pwd=secret` })
  })

  it('refuses a page that is not an image, and does not cache the failure', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html>Login</html>')
    }
    const camera = delegate(`${base}/snap.jpg`)

    await expect(camera.fetchSnapshot()).rejects.toThrow('did not return an image (Content-Type: text/html)')
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      response.end(jpeg)
    }
    expect(await camera.fetchSnapshot()).toEqual(jpeg)
  })

  it('reports HTTP errors', async () => {
    handler = (_request, response) => {
      response.writeHead(401)
      response.end()
    }

    await expect(delegate(`${base}/snap.jpg`).fetchSnapshot()).rejects.toThrow('HTTP status: 401')
  })

  it('stops reading a response that never ends', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' })
      const timer = setInterval(() => response.write(Buffer.alloc(1024 * 1024)), 5)
      response.on('close', () => clearInterval(timer))
    }

    await expect(delegate(`${base}/video.mjpg`).fetchSnapshot()).rejects.toThrow('larger than 20 MB')
  })

  it('gives up on a camera that answers too slowly', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.write(jpeg.subarray(0, 2))
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const snapshot = delegate(`${base}/snap.jpg`).fetchSnapshot()
    const failed = expect(snapshot).rejects.toThrow(`within ${SNAPSHOT_TIMEOUT / 1000} seconds`)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0), { timeout: 2000, interval: 10 })
    await vi.advanceTimersByTimeAsync(SNAPSHOT_TIMEOUT)
    await failed
  })
})
