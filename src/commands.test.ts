import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { AudioRecordingCodecType, AudioStreamingCodecType, H264Level, H264Profile } from 'homebridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { plannedTiers } from './config/modernForm.js'
import { talkbackRoute } from './config/talkback.js'
import { testTone, testToneG711 } from './ffmpeg/args.js'
import { knownCapabilities } from './ffmpeg/capabilities.js'
import { previewCommand, previewVideoOutput } from './ffmpeg/preview.js'
import { FfmpegVoiceRoute } from './modern/speaker.js'
import { copyTierCommand, FfmpegTierSource } from './modern/tierSource.js'
import { FfmpegPlatform } from './platform.js'
import { PreBuffer } from './prebuffer.js'
import { RecordingDelegate } from './recordingDelegate.js'
import { SnapshotDownloadError } from './snapshotDownload.js'
import { JPEG, startSnapshotCamera } from './snapshotServer.test.helper.js'
import { StreamingDelegate } from './streamingDelegate.js'
import { openTalkback } from './talkback/open.js'

// The FFmpeg command lines of every place that starts FFmpeg, recorded as snapshots. A change to
// a command shows up as a snapshot difference, so a refactor can prove it changed none.

interface Spawned {
  command: string
  args: Array<string>
  stdin: string
}

const spawned: Array<Spawned> = []
const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0xFF, 0xD9])

vi.mock('node:child_process', () => ({
  spawn: vi.fn((command: string, args: Array<string>) => {
    const record: Spawned = { command, args, stdin: '' }
    spawned.push(record)
    const process = new EventEmitter() as any
    process.stdin = new PassThrough()
    process.stdin.on('data', (data: Buffer) => {
      record.stdin += data.toString()
    })
    process.stdout = new PassThrough()
    process.stderr = new PassThrough()
    process.pid = 1000 + spawned.length
    process.exitCode = null
    process.signalCode = null
    process.killed = false
    process.kill = vi.fn(() => {
      process.killed = true
      return true
    })
    setImmediate(() => {
      process.emit('spawn')
      if (args.includes('image2')) {
        process.stdout.end(jpeg)
        process.stderr.end()
        setImmediate(() => process.emit('close', 0, null))
      }
    })
    return process
  }),
}))
// What the FFmpeg can do is unknown unless a test says, as when it has not answered yet.
vi.mock('./ffmpeg/capabilities.js', async importOriginal => ({ ...(await importOriginal<object>()), knownCapabilities: vi.fn(() => undefined) }))
vi.mock('pick-port', () => ({ pickPort: vi.fn(async () => 40000) }))
// This machine's network interfaces: never the address the streams go to, whatever machine runs the tests.
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>()
  const networkInterfaces = (): unknown => ({ lo0: [{ address: '127.0.0.1', family: 'IPv4' }, { address: '::1', family: 'IPv6' }] })
  return { ...os, default: { ...os, networkInterfaces }, networkInterfaces }
})
vi.mock('ffmpeg-for-homebridge', () => ({ default: '/usr/bin/ffmpeg' }))
// The camera's speaker, for talking back without FFmpeg output options: no test here talks to a camera.
vi.mock('./talkback/open.js', () => ({ openTalkback: vi.fn(async () => ({ codec: 'PCMA', sampleRate: 8000, write: () => {}, close: async () => {} })) }))

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() } as any
const api = { on: vi.fn() } as any
let ssrc = 0
const hap = {
  // A function, not an arrow: the code calls it with `new`.
  // eslint-disable-next-line prefer-arrow-callback
  CameraController: Object.assign(vi.fn().mockImplementation(function () {
    return { forceStopStreamingSession: vi.fn() }
  }), { generateSynchronisationSource: () => ++ssrc }),
  SRTPCryptoSuites: { AES_CM_128_HMAC_SHA1_80: 0 },
  H264Profile,
  H264Level,
} as any

// Random TCP ports would make every snapshot different.
function stable(args: Array<string>): Array<string> {
  return args.map(arg => arg.replace(/(tcp:\/\/127\.0\.0\.1:)\d+/, '$1PORT'))
}

beforeEach(() => {
  spawned.splice(0)
  ssrc = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the sound HomeKit is offered', () => {
  function offered(videoConfig: Record<string, unknown>): unknown {
    void new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-i rtsp://user:pass@192.0.2.10/stream', ...videoConfig } }, api, hap, {} as any, '/usr/bin/ffmpeg')
    return vi.mocked(hap.CameraController).mock.calls.at(-1)![0].streamingOptions.audio.codecs
  }
  const opus = [{ type: AudioStreamingCodecType.OPUS, samplerate: [16, 24] }]
  const aacEld = [{ type: AudioStreamingCodecType.AAC_ELD, samplerate: 16 }]

  it('is Opus for a camera that sends no sound and takes none, as nothing is encoded either way', () => {
    expect(offered({})).toEqual(opus)
    expect(offered({ audio: false })).toEqual(opus)
    // A talkback block the plugin cannot use talks back to nothing.
    expect(offered({ talkback: { type: 'reolink' } })).toEqual(opus)
  })

  it('is the encoder the user chose for sound, or for talking back', () => {
    expect(offered({ audio: true })).toEqual(aacEld)
    expect(offered({ audio: true, acodec: 'libopus' })).toEqual(opus)
    expect(offered({ returnAudioTarget: '-f alsa default' })).toEqual(aacEld)
    expect(offered({ talkback: { type: 'tplink' } })).toEqual(aacEld)
    expect(offered({ acodec: 'libopus', returnAudioTarget: '-f alsa default' })).toEqual(opus)
  })
})

describe('live view', () => {
  async function stream(videoConfig: Record<string, unknown>, audioCodec = AudioStreamingCodecType.AAC_ELD, processes = 1): Promise<Array<Spawned>> {
    const delegate = new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-rtsp_transport tcp -i rtsp://user:pass@camera/stream', ...videoConfig } }, api, hap, {} as any, '/usr/bin/ffmpeg')
    await delegate.prepareStream({
      sessionID: 'session',
      targetAddress: '192.168.1.20',
      addressVersion: 'ipv4',
      video: { port: 50000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16, 1), srtp_salt: Buffer.alloc(14, 2) },
      audio: { port: 50002, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16, 3), srtp_salt: Buffer.alloc(14, 4) },
    } as any, vi.fn())
    delegate.handleStreamRequest({
      type: 'start',
      sessionID: 'session',
      video: { codec: 0, profile: 2, level: 2, packetizationMode: 0, width: 1280, height: 720, fps: 30, pt: 99, ssrc: 1, max_bit_rate: 299, rtcp_interval: 0.5, mtu: 1378 },
      audio: { codec: audioCodec, channel: 1, bit_rate: 0, sample_rate: audioCodec === AudioStreamingCodecType.OPUS ? 24 : 16, packet_time: 30, pt: 110, ssrc: 2, max_bit_rate: 24, rtcp_interval: 5, comfort_pt: 13, comfortNoiseEnabled: false },
    } as any, vi.fn())
    // Talking back through a camera the plugin talks to itself starts its FFmpeg once the speaker is open.
    await vi.waitFor(() => expect(spawned.length).toBeGreaterThanOrEqual(processes))
    delegate.handleStreamRequest({ type: 'stop', sessionID: 'session' } as any, vi.fn())
    return spawned.map(process => ({ ...process, args: stable(process.args) }))
  }

  it('libx264', async () => {
    expect(await stream({})).toMatchSnapshot()
  })

  it('copy', async () => {
    expect(await stream({ vcodec: 'copy' })).toMatchSnapshot()
  })

  it('limits, filter, maps and encoder options', async () => {
    expect(await stream({ maxWidth: 640, maxHeight: 480, maxFPS: 15, maxBitrate: 200, forceMax: true, videoFilter: 'hflip', mapvideo: '0:1', encoderOptions: '-preset veryfast', packetSize: 188 })).toMatchSnapshot()
  })

  it('limits that only apply above them', async () => {
    expect(await stream({ maxWidth: 640, maxHeight: 1080, maxFPS: 60, maxBitrate: 200 })).toMatchSnapshot()
  })

  it('with the default filters turned off, and debug', async () => {
    expect(await stream({ videoFilter: 'none', maxWidth: 640, debug: true })).toMatchSnapshot()
  })

  it('h264_vaapi', async () => {
    expect(await stream({ vcodec: 'h264_vaapi' })).toMatchSnapshot()
  })

  it('h264_qsv with a limit and a filter', async () => {
    expect(await stream({ vcodec: 'h264_qsv', maxHeight: 480, videoFilter: 'transpose=1' })).toMatchSnapshot()
  })

  it('hardware encoder with its own options', async () => {
    expect(await stream({ vcodec: 'h264_vaapi', encoderOptions: '-qp 24', videoFilter: 'none' })).toMatchSnapshot()
  })

  it('aac-eld audio', async () => {
    expect(await stream({ audio: true, mapaudio: '0:2' })).toMatchSnapshot()
  })

  it('opus audio', async () => {
    expect(await stream({ audio: true }, AudioStreamingCodecType.OPUS)).toMatchSnapshot()
  })

  it('two-way audio with Opus', async () => {
    const processes = await stream({ audio: true, acodec: 'libopus', returnAudioTarget: '-f alsa default' }, AudioStreamingCodecType.OPUS)
    const options = vi.mocked(hap.CameraController).mock.calls.at(-1)![0]
    expect(options.streamingOptions.audio.codecs).toEqual([{ type: AudioStreamingCodecType.OPUS, samplerate: [16, 24] }])
    expect(processes[1].args).toContain('libopus')
    expect(processes[1].stdin).toContain('a=rtpmap:110 opus/24000/1')
    expect(processes[1].stdin).not.toContain('MPEG4-GENERIC')
  })

  it('two-way audio', async () => {
    expect(await stream({ audio: true, returnAudioTarget: '-f alsa default', debugReturn: true })).toMatchSnapshot()
  })

  it('two-way audio through a camera the plugin talks to itself', async () => {
    const processes = await stream({ audio: true, talkback: { type: 'tplink' }, debugReturn: true }, AudioStreamingCodecType.AAC_ELD, 2)
    expect(vi.mocked(openTalkback).mock.calls.at(-1)![0]).toMatchObject({ type: 'tplink', host: 'camera', port: 554, username: 'user', password: 'pass' })
    expect(processes).toMatchSnapshot()
  })

  it('two-way audio with Opus through a camera the plugin talks to itself, in µ-law', async () => {
    vi.mocked(openTalkback).mockResolvedValueOnce({ codec: 'PCMU', sampleRate: 8000, write: () => {}, close: async () => {} })
    const processes = await stream({ audio: true, acodec: 'libopus', talkback: { type: 'hikvision' } }, AudioStreamingCodecType.OPUS, 2)
    expect(processes[1]!.args.join(' ')).toBe('-hide_banner -nostats -loglevel level -protocol_whitelist pipe,udp,rtp,file,crypto -f sdp -c:a libopus -i pipe: -c:a pcm_mulaw -ar 8000 -ac 1 -f mulaw -flush_packets 1 pipe:1')
    expect(processes[1]!.stdin).toContain('a=rtpmap:110 opus/24000/1')
  })

  // The preview of What HomeKit gets is this command with pipes in place of the SRTP outputs.
  function asPreview(args: Array<string>, sound: 'opus' | 'aac-eld' | undefined, mapaudio?: string): Array<string> {
    const result: Array<string> = []
    let outputs = 0
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-payload_type') {
        i = args.findIndex((arg, index) => index > i && arg.startsWith('srtp://'))
        outputs += 1
        if (outputs === 1) {
          result.push(...previewVideoOutput('h264'))
        } else if (sound === 'opus') {
          result.push('-cluster_time_limit', '100', '-f', 'matroska', 'pipe:4')
        } else {
          result.push('-', ...(mapaudio ? ['-map', mapaudio] : ['-vn', '-sn', '-dn']), '-codec:a', 'pcm_s16le', '-ar', '16000', '-ac', '1', '-f', 's16le', 'pipe:5')
        }
      } else if (args[i] === '-loglevel' && args[i + 2] === '-progress') {
        result.push('-hide_banner', '-loglevel', 'level+info', '-nostats', '-progress', 'pipe:3')
        i += 3
      } else {
        result.push(args[i]!)
      }
    }
    return result
  }

  it.each([
    [{}, undefined],
    [{ vcodec: 'copy' }, undefined],
    [{ maxWidth: 640, maxHeight: 480, maxFPS: 15, maxBitrate: 200, forceMax: true, videoFilter: 'hflip', mapvideo: '0:1', encoderOptions: '-preset veryfast' }, undefined],
    [{ vcodec: 'h264_qsv', maxHeight: 480, videoFilter: 'transpose=1' }, undefined],
    [{ audio: true, mapaudio: '0:2' }, 'aac-eld'],
    [{ audio: true, acodec: 'libopus' }, 'opus'],
  ] as Array<[Record<string, unknown>, 'opus' | 'aac-eld' | undefined]>)('is what the preview runs: %o', async (videoConfig, sound) => {
    const live = await stream(videoConfig, sound === 'opus' ? AudioStreamingCodecType.OPUS : AudioStreamingCodecType.AAC_ELD)
    const preview = previewCommand({ source: '-rtsp_transport tcp -i rtsp://user:pass@camera/stream', ...videoConfig }, { mode: 'homekit', simulate: 'away', format: 'h264' })
    expect(preview.args).toEqual(asPreview(live[0]!.args, sound, videoConfig.mapaudio as string | undefined))
  })
})

describe('snapshots', () => {
  async function snapshot(videoConfig: Record<string, unknown>, prepare?: (delegate: StreamingDelegate) => void): Promise<Array<Spawned>> {
    const delegate = new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-i rtsp://camera/stream', ...videoConfig } }, api, hap, {} as any, '/usr/bin/ffmpeg')
    prepare?.(delegate)
    const done = new Promise(resolve => delegate.handleSnapshotRequest({ width: 640, height: 360 } as any, resolve))
    await done
    return spawned.map(process => ({ ...process, stdin: `${process.stdin.length} bytes` }))
  }

  it('from the video source', async () => {
    expect(await snapshot({})).toMatchSnapshot()
  })

  it('from a still image source, with a filter', async () => {
    // The plugin's own download finds an MJPEG stream there, so FFmpeg fetches it as written, as before 4.5.0.
    const stream = (delegate: StreamingDelegate): void => {
      ;(delegate.snapshots.camera as any).download = async () => {
        throw new SnapshotDownloadError('not-jpeg', 'The snapshot address answers with an MJPEG video stream, not a JPEG.', { notJpeg: 'mjpeg' })
      }
    }
    expect(await snapshot({ stillImageSource: '-i http://camera/snap.jpg', videoFilter: 'transpose=1' }, stream)).toMatchSnapshot()
  })

  it('resizes the cached snapshot once per size', async () => {
    const delegate = new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-i rtsp://camera/stream' } }, api, hap, {} as any, '/usr/bin/ffmpeg')
    const request = (width: number, height: number) => new Promise(resolve => delegate.handleSnapshotRequest({ width, height } as any, resolve))
    await request(640, 360)
    await request(640, 360)
    await request(1280, 720)

    // One fetch, then one resize for each of the two sizes.
    expect(spawned.map(process => process.args.includes('pipe:') ? 'resize' : 'fetch')).toEqual(['fetch', 'resize', 'resize'])
  })

  it('with the default filters turned off', async () => {
    expect(await snapshot({ videoFilter: 'none' })).toMatchSnapshot()
  })

  it('from the prebuffer\'s newest keyframe, with a filter', async () => {
    const delegate = new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-i rtsp://camera/stream', videoFilter: 'transpose=1' } }, api, hap, {} as any, '/usr/bin/ffmpeg')
    ;(delegate.snapshots as any).keyframe = () => ({ time: Date.now(), fragment: {}, mp4: () => Buffer.from('fragmented mp4') })
    await new Promise(resolve => delegate.handleSnapshotRequest({ width: 640, height: 360 } as any, resolve))
    expect(spawned.map(process => ({ ...process, stdin: `${process.stdin.length} bytes` }))).toMatchSnapshot()
  })

  it('the feed, from the small stream, with a filter', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const delegate = new StreamingDelegate(log, { name: 'Cam', videoConfig: { source: '-i rtsp://camera/stream', subSource: '-rtsp_transport tcp -i rtsp://camera/small', videoFilter: 'transpose=1' } }, api, hap, {} as any, '/usr/bin/ffmpeg')
    const request = (): Promise<unknown> => new Promise(resolve => delegate.handleSnapshotRequest({ width: 640, height: 360 } as any, resolve))
    // As the Homebridge UI asks, with no reason, every 15 seconds.
    await request()
    vi.setSystemTime(Date.now() + 15000)
    await request()
    delegate.snapshots.stop()
    expect(spawned.filter(process => process.args.includes('image2pipe')).map(({ command, args }) => ({ command, args }))).toMatchSnapshot()
  })

  it('from the camera\'s own snapshot address, through a filter: one FFmpeg that reads the picture, with no network', async () => {
    const camera = await startSnapshotCamera({ auth: { scheme: 'digest' } })
    try {
      const processes = await snapshot({ stillImageSource: `http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, videoFilter: 'transpose=1' })
      expect(processes).toMatchSnapshot()
      expect(processes[0]!.stdin).toBe(`${JPEG.length} bytes`)
    } finally {
      await camera.close()
    }
  })

  it('from the camera\'s own snapshot address, without a filter: no FFmpeg', async () => {
    const camera = await startSnapshotCamera()
    try {
      expect(await snapshot({ stillImageSource: `${camera.base}/snap.jpg` })).toEqual([])
    } finally {
      await camera.close()
    }
  })

  it('from the camera\'s own snapshot address in FFmpeg\'s form: no FFmpeg while the plugin gets a JPEG there', async () => {
    const camera = await startSnapshotCamera({ auth: { scheme: 'digest' } })
    try {
      expect(await snapshot({ stillImageSource: `-f mjpeg -i http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg -vframes 1 -r 1` })).toEqual([])
      expect(camera.requests.at(-1)!.authorization).toMatch(/^Digest username="admin"/)
    } finally {
      await camera.close()
    }
  })

  // A videoProcessor script, as in the Raspberry Pi libcamera example, picks its source by its first argument.
  it('keeps the source first, for a videoProcessor script', async () => {
    expect((await snapshot({ stillImageSource: 'still' }))[0].args.slice(0, 2)).toEqual(['still', '-frames:v'])
    spawned.length = 0
    expect((await snapshot({ stillImageSource: '-rtsp_transport tcp -i rtsp://camera/stream' }))[0].args.slice(0, 6))
      .toEqual(['-rtsp_transport', 'tcp', '-threads', '1', '-i', 'rtsp://camera/stream'])
  })
})

describe('recording', () => {
  const configuration = {
    prebufferLength: 4000,
    eventTriggerOptions: 0,
    audioCodec: { type: AudioRecordingCodecType.AAC_LC, bitrate: 64, audioChannels: 1, samplerate: 3 },
    videoCodec: { type: 0, parameters: { profile: H264Profile.HIGH, level: H264Level.LEVEL4_0, bitRate: 800, iFrameInterval: 4000 }, resolution: [1920, 1080, 30] },
    mediaContainerConfiguration: { type: 0, fragmentLength: 4000 },
  } as any

  async function record(videoConfig: Record<string, unknown>, prebuffer = false): Promise<Array<string>> {
    spawned.splice(0)
    const delegate = new RecordingDelegate(log, 'Cam', { source: '-rtsp_transport tcp -i rtsp://camera/stream', ...videoConfig }, api, hap, '/usr/bin/ffmpeg')
    if (prebuffer) {
      ;(delegate as any).preBuffer = { ready: true, feed: vi.fn(), stop: vi.fn() }
    }
    const fragments = delegate.handleFragmentsRequests(configuration, 1)
    const next = fragments.next()
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    // Stopped, as when HomeKit closes the recording.
    ;(delegate as any).process.stop()
    ;(delegate as any).process.process.stdout.end()
    await next.catch(() => {})
    return stable(spawned[0].args)
  }

  it('from the camera, without audio', async () => {
    expect(await record({})).toMatchSnapshot()
  })

  it('with the user\'s video filter', async () => {
    expect((await record({ videoFilter: 'none,hflip,vflip' })).join(' ')).toContain('-filter:v hflip,vflip,scale=')
    // GPU filters fail in the software encoder; the recording keeps only its own scaling.
    expect((await record({ videoFilter: 'hflip,format=nv12|vaapi,hwupload' })).join(' ')).toContain('-filter:v scale=')
  })

  it('from the camera, with audio and a video map', async () => {
    expect(await record({ audio: true, mapvideo: '0:1' })).toMatchSnapshot()
  })

  it('without repeating the frames of a camera that sends fewer, where the FFmpeg can', async () => {
    const args = await record({})
    vi.mocked(knownCapabilities).mockReturnValueOnce({ fpsMax: true })
    const capped = await record({})
    expect(args.slice(args.indexOf('-r'), args.indexOf('-r') + 2)).toEqual(['-r', '30'])
    expect(capped).toEqual(args.map(arg => arg === '-r' ? '-fpsmax' : arg))
  })

  it('from the prebuffer', async () => {
    expect(await record({ prebuffer: true }, true)).toMatchSnapshot()
  })

  it('silences a videoProcessor script\'s camera, which adds its own input', async () => {
    const args = await record({ source: 'video' })
    expect(args.slice(0, 1)).toEqual(['video'])
    expect(args.join(' ')).toContain('-map 0:v:0 -map 1:a:0')
  })
})

describe('background processes', () => {
  it('prebuffer', async () => {
    const preBuffer = new PreBuffer(log, '-rtsp_transport tcp -i rtsp://camera/stream', 'Cam', '/usr/bin/ffmpeg')
    await preBuffer.startPreBuffer()
    preBuffer.stop()
    expect(stable(spawned[0].args)).toMatchSnapshot()
  })

  it('prebuffer without audio', async () => {
    const preBuffer = new PreBuffer(log, '-rtsp_transport tcp -i rtsp://camera/stream', 'Cam', '/usr/bin/ffmpeg', false)
    await preBuffer.startPreBuffer()
    preBuffer.stop()
    expect(spawned[0].args.join(' ')).toContain('-vcodec copy -an -movflags')
  })

  it('motion detection', () => {
    const platform = new FfmpegPlatform(log, { platform: 'Camera-ffmpeg', videoProcessor: '/usr/bin/ffmpeg', cameras: [] } as any, { on: vi.fn(), hap } as any)
    ;(platform as any).startMotionDetection({ UUID: 'uuid' }, { name: 'Cam', motion: true, ffmpegMotionDetection: true, videoConfig: { source: '-i rtsp://camera/main', subSource: '-rtsp_transport tcp -i rtsp://camera/sub' } })
    expect(spawned[0].args).toMatchSnapshot()
  })
})

describe('play test tone', () => {
  it('through the speaker output of two-way audio', () => {
    expect(testTone({ source: '-i rtsp://camera/stream', returnAudioTarget: '-codec:a pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.168.1.21:5656' }, '/plugin/sounds/mic-check.wav')).toMatchSnapshot()
  })

  it('to the speaker of a camera the plugin talks to itself, in A-law and in \u00B5-law', () => {
    expect([testToneG711('PCMA', '/plugin/sounds/mic-check.wav'), testToneG711('PCMU', '/plugin/sounds/mic-check.wav')]).toMatchSnapshot()
  })
})

describe('preview', () => {
  const source = '-rtsp_transport tcp -i rtsp://user:pass@camera/stream'

  it('what HomeKit gets, on a phone at home', () => {
    expect(previewCommand({ source }, { mode: 'homekit', simulate: 'phone', format: 'h264' })).toMatchSnapshot()
  })

  it('what HomeKit gets, with AAC-ELD sound', () => {
    expect(previewCommand({ source, audio: true, mapaudio: '0:1' }, { mode: 'homekit', simulate: 'away', format: 'h264' })).toMatchSnapshot()
  })

  it('what HomeKit gets, with Opus sound', () => {
    expect(previewCommand({ source, audio: true, acodec: 'libopus' }, { mode: 'homekit', simulate: 'small', format: 'h264' })).toMatchSnapshot()
  })

  it('what HomeKit gets, from a hardware encoder on a watch', () => {
    expect(previewCommand({ source, vcodec: 'h264_vaapi' }, { mode: 'homekit', simulate: 'watch', format: 'h264' })).toMatchSnapshot()
  })

  it('camera stream only', () => {
    expect(previewCommand({ source, vcodec: 'h264_vaapi', videoFilter: 'hflip', maxWidth: 640 }, { mode: 'camera', simulate: 'phone', format: 'h264' })).toMatchSnapshot()
  })

  it('camera stream only, with sound and maps', () => {
    expect(previewCommand({ source, audio: true, mapvideo: '0:0', mapaudio: '0:2', acodec: 'libopus' }, { mode: 'camera', simulate: 'phone', format: 'h264' })).toMatchSnapshot()
  })

  it('what HomeKit gets, as pictures for the compatibility view, with Opus sound', () => {
    expect(previewCommand({ source, audio: true, acodec: 'libopus' }, { mode: 'homekit', simulate: 'away', format: 'jpeg' })).toMatchSnapshot()
  })

  it('camera stream only, as pictures for the compatibility view, with sound and maps', () => {
    expect(previewCommand({ source, audio: true, mapvideo: '0:0', mapaudio: '0:2' }, { mode: 'camera', simulate: 'phone', format: 'jpeg' })).toMatchSnapshot()
  })

  it('what HomeKit gets, as fragmented MP4 for the built-in player, with Opus sound', () => {
    expect(previewCommand({ source, audio: true, acodec: 'libopus' }, { mode: 'homekit', simulate: 'away', format: 'fmp4' })).toMatchSnapshot()
  })

  it('camera stream only, as fragmented MP4 for the built-in player, with sound', () => {
    expect(previewCommand({ source, audio: true }, { mode: 'camera', simulate: 'phone', format: 'fmp4' })).toMatchSnapshot()
  })

  it('camera stream only, its H.265 as it is for a browser that decodes it, with sound', () => {
    expect(previewCommand({ source, audio: true }, { mode: 'camera', simulate: 'away', format: 'h265' })).toMatchSnapshot()
  })

  it('what HomeKit gets with the camera\'s H.265 copied, for a browser that decodes it', () => {
    expect(previewCommand({ source, vcodec: 'copy', audio: true, acodec: 'libopus' }, { mode: 'homekit', simulate: 'away', format: 'h265' })).toMatchSnapshot()
  })
})

describe('tiers of HomeKit\'s newer camera form', () => {
  const videoConfig = {
    source: '-rtsp_transport tcp -i rtsp://user:pass@192.0.2.10/main',
    subSource: '-rtsp_transport tcp -i rtsp://user:pass@192.0.2.10/sub',
    mapvideo: '0:1',
    mapaudio: '0:2',
    tiers: [
      { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 20, bitrate: 1800 },
      { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180 },
    ],
  } as any

  function started(config: Record<string, unknown>, index: number, sound: boolean): Array<string> {
    const tier = plannedTiers({ videoConfig: config }).tiers[index]!
    const source = new FfmpegTierSource({ cameraName: 'Cam', log, videoProcessor: '/usr/bin/ffmpeg', tier, command: copyTierCommand(config, tier) })
    source.start({ tier: { sound }, reason: 'view', defer: vi.fn(), write: vi.fn(), fail: vi.fn() } as any)
    return spawned.at(-1)!.args
  }

  it('a tier passed through from the main stream, with its maps and the sound as Opus', () => {
    expect(started({ ...videoConfig, audio: true }, 0, true)).toMatchSnapshot()
  })

  it('a tier passed through from the small stream, with the sound and without it', () => {
    expect([started({ ...videoConfig, audio: true }, 1, true), started({ ...videoConfig, audio: true }, 1, false)]).toMatchSnapshot()
  })

  it('a camera without sound, with debug', () => {
    expect(started({ ...videoConfig, debug: true }, 0, true)).toMatchSnapshot()
  })
})

describe('talking back to a camera in HomeKit\'s newer form', () => {
  async function started(videoConfig: Record<string, unknown>): Promise<Spawned> {
    const route = talkbackRoute({ videoConfig }) as any
    // A key of the test's, where each talker gets a random one.
    void new FfmpegVoiceRoute({ cameraName: 'Cam', log, videoProcessor: '/usr/bin/ffmpeg', videoConfig, route, after: Promise.resolve(), srtpKey: Buffer.alloc(30, 7).toString('base64') })
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    return spawned[0]!
  }

  it('through returnAudioTarget, the voice read as RTP on this machine', async () => {
    expect(await started({ source: '-i rtsp://user:pass@192.0.2.10/stream', returnAudioTarget: '-codec:a pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.0.2.10:5656' })).toMatchSnapshot()
  })

  it('through a camera the plugin talks to itself, with debugReturn', async () => {
    expect(await started({ source: '-i rtsp://user:pass@192.0.2.10/stream', talkback: { type: 'tplink' }, debugReturn: true })).toMatchSnapshot()
  })
})
