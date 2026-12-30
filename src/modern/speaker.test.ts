import type { TalkbackSink, Talker } from '@homebridge/hap-nodejs'

import type { Logger } from '../logger.js'
import type { VoiceRoute } from './speaker.js'

import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CameraReporter } from '@homebridge/hap-nodejs/dist/lib/camera/diagnostics/CameraReporter.js'
import { SessionTalkback } from '@homebridge/hap-nodejs/dist/lib/camera/session/SessionTalkback.js'
import ffmpegForHomebridge from 'ffmpeg-for-homebridge'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { talkbackRoute } from '../config/talkback.js'
import { killAllFfmpeg, runningFfmpegCount } from '../ffmpegRunner.js'
import { startFakeMultitrans } from '../talkback/fakeTplink.test.helper.js'
import { FfmpegVoiceRoute, FLOOR_IDLE_MS, isTalkbackPacket, MAX_QUEUED_PACKETS, ModernSpeaker } from './speaker.js'

// Talking back to a camera in HomeKit's newer form, through HAP-NodeJS 2.4's own talkback of a
// session: the one every path, at home and from away, hands a talker's voice through.

const ffmpeg = ffmpegForHomebridge && existsSync(ffmpegForHomebridge) ? ffmpegForHomebridge : undefined
const home = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-speaker-'))
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(() => rmSync(home, { recursive: true, force: true }))
// An FFmpeg that waits for a voice with -listen_timeout -1 outlives a test that ends before it is
// killed, two seconds after it was asked to stop: the plugin kills it as Homebridge exits.
afterAll(() => killAllFfmpeg())

function logger(): Logger & Record<'debug' | 'info' | 'warn' | 'error', ReturnType<typeof vi.fn>> {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() } as any
}

/** An RTP packet of the voice: Opus on payload type 110, with the marker bit when asked. */
function voice(sequence: number, { marker = false, payloadType = 110, ssrc = 0x1234 } = {}): Buffer {
  const packet = Buffer.alloc(12 + 3)
  packet[0] = 0x80
  packet[1] = (marker ? 0x80 : 0) | payloadType
  packet.writeUInt16BE(sequence & 0xFFFF, 2)
  packet.writeUInt32BE(sequence * 960, 4)
  packet.writeUInt32BE(ssrc, 8)
  return packet
}

/** One viewer's talkback as HAP-NodeJS runs it for a session, with the session's own end. */
function session(start: (talker: Talker) => TalkbackSink | undefined, name: string): { write: (packet: Buffer) => boolean, end: () => void } {
  const stack: Array<() => void> = []
  let ended = false
  const talkback = new SessionTalkback({
    defer: release => void stack.push(release),
    ended: () => ended,
    reporter: new CameraReporter(() => undefined),
    sensorUUID: '00000000-0000-4000-8000-000000000001',
    session: `multi-tier session ${name}`,
    sessionIdentifier: name,
    start,
  })
  return {
    write: packet => talkback.write(packet),
    end: () => {
      ended = true
      for (const release of stack.splice(0).reverse()) {
        release()
      }
    },
  }
}

/** Routes that record what they are given, in the order they were opened. */
function routes(): { open: (after: Promise<void>) => VoiceRoute, opened: Array<{ packets: Array<Buffer>, closed: boolean, after: Promise<void>, route: VoiceRoute }> } {
  const opened: Array<{ packets: Array<Buffer>, closed: boolean, after: Promise<void>, route: VoiceRoute }> = []
  return {
    opened,
    open: (after) => {
      const record = { packets: [] as Array<Buffer>, closed: false, after, route: undefined as unknown as VoiceRoute }
      record.route = {
        write: packet => void record.packets.push(packet),
        close: () => {
          record.closed = true
        },
        closed: Promise.resolve(),
      }
      opened.push(record)
      return record.route
    },
  }
}

function speaker(): { speaker: ModernSpeaker, log: ReturnType<typeof logger>, opened: ReturnType<typeof routes>['opened'] } {
  const log = logger()
  const { open, opened } = routes()
  return { speaker: new ModernSpeaker({ cameraName: 'Porch', log, open }), log, opened }
}

describe('the voice of a viewer of a camera in HomeKit\'s newer form', () => {
  it('is RTP of payload type 110, its marker bit aside', () => {
    expect(isTalkbackPacket(voice(1))).toBe(true)
    expect(isTalkbackPacket(voice(1, { marker: true }))).toBe(true)
    expect(isTalkbackPacket(voice(1, { payloadType: 111 }))).toBe(false)
    expect(isTalkbackPacket(Buffer.from([0x40, 110, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1]))).toBe(false)
    expect(isTalkbackPacket(voice(1).subarray(0, 12))).toBe(false)
  })
})

describe('the camera\'s speaker in HomeKit\'s newer form', () => {
  it('plays one voice at a time, and the next once the first viewer is gone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { speaker: camera, log, opened } = speaker()
    const start = (talker: Talker): TalkbackSink => camera.talkerStarted(talker)
    const first = session(start, 'A')
    const second = session(start, 'B')

    expect(first.write(voice(1, { marker: true }))).toBe(true)
    first.write(voice(2))
    expect(opened).toHaveLength(1)
    // The second viewer is given a sink of its own, which is not heard while the first talks.
    expect(second.write(voice(100))).toBe(true)
    second.write(voice(101))
    expect(opened).toHaveLength(1)
    expect(opened[0]!.packets.map(packet => packet.readUInt16BE(2))).toEqual([1, 2])
    expect(log.debug.mock.calls.filter(([message]) => message.startsWith('Another viewer has the camera\'s speaker'))).toHaveLength(1)

    first.end()
    expect(opened[0]!.closed).toBe(true)
    expect(first.write(voice(3))).toBe(false)
    second.write(voice(102))
    expect(opened).toHaveLength(2)
    // The second route opens once the first has let the speaker go.
    expect(opened[1]!.after).toBe(opened[0]!.route.closed)
    expect(opened[1]!.packets.map(packet => packet.readUInt16BE(2))).toEqual([102])
    second.end()
    expect(opened[1]!.closed).toBe(true)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it('passes from a viewer who stopped talking to one who talks', () => {
    vi.useFakeTimers()
    const { speaker: camera, opened } = speaker()
    const start = (talker: Talker): TalkbackSink => camera.talkerStarted(talker)
    const first = session(start, 'A')
    const second = session(start, 'B')
    first.write(voice(1))
    vi.advanceTimersByTime(FLOOR_IDLE_MS - 500)
    second.write(voice(100))
    expect(opened).toHaveLength(1)
    vi.advanceTimersByTime(600)
    second.write(voice(101))
    expect(opened).toHaveLength(2)
    expect(opened[0]!.closed).toBe(true)
    expect(opened[1]!.packets.map(packet => packet.readUInt16BE(2))).toEqual([101])
    // The first viewer talks again, and waits for the second, who talks.
    first.write(voice(2))
    expect(opened).toHaveLength(2)
    // The first viewer's end lets nothing go that it does not have.
    first.end()
    expect(opened[1]!.closed).toBe(false)
  })

  it('takes only the voice, and lets the speaker go when Homebridge shuts down', () => {
    const { speaker: camera, opened } = speaker()
    const viewer = session(talker => camera.talkerStarted(talker), 'A')
    viewer.write(Buffer.from('not RTP at all'))
    viewer.write(voice(1, { payloadType: 96 }))
    expect(opened).toEqual([])
    viewer.write(voice(2))
    expect(opened).toHaveLength(1)
    camera.stop()
    expect(opened[0]!.closed).toBe(true)
    viewer.write(voice(3))
    const later = session(talker => camera.talkerStarted(talker), 'B')
    later.write(voice(4))
    expect(opened).toHaveLength(1)
    expect(opened[0]!.packets).toHaveLength(1)
  })
})

describe('a route to the camera\'s speaker', () => {
  it('keeps the newest voice while FFmpeg starts, and sends nothing once it is closed', async () => {
    const log = logger()
    // An FFmpeg that cannot start: the route stays quiet, with one error from the process.
    const route = new FfmpegVoiceRoute({ cameraName: 'Porch', log, videoProcessor: join(home, 'no-such-ffmpeg'), videoConfig: { returnAudioTarget: '-f null -' }, route: { way: 'ffmpeg', options: '-f null -', ignored: false }, after: Promise.resolve() })
    for (let sequence = 0; sequence < MAX_QUEUED_PACKETS + 10; sequence++) {
      route.write(voice(sequence))
    }
    expect((route as any).queue).toHaveLength(MAX_QUEUED_PACKETS)
    expect((route as any).queue[0].readUInt16BE(2)).toBe(10)
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^FFmpeg process creation failed: .*Talking back is off for this stream/), 'Porch] [Two-way'))
    route.write(voice(100))
    route.close()
    await route.closed
    expect((route as any).queue).toEqual([])
  })
})

describe.skipIf(!ffmpeg)('a viewer\'s voice through the camera\'s speaker, with the FFmpeg that comes with the plugin', () => {
  // A viewer's voice as HAP-NodeJS hands it over: Opus in RTP on payload type 110, 20 ms a packet,
  // a 440 Hz tone for 1.5 seconds.
  const packets: Array<Buffer> = []
  beforeAll(async () => {
    const capture = createSocket('udp4')
    await new Promise<void>(resolve => capture.bind(0, '127.0.0.1', resolve))
    capture.on('message', packet => packets.push(packet))
    const maker = spawn(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1.5', '-c:a', 'libopus', '-application', 'lowdelay', '-frame_duration', '20', '-ac', '1', '-b:a', '24k', '-payload_type', '110', '-f', 'rtp', `rtp://127.0.0.1:${capture.address().port}`])
    await new Promise(resolve => maker.on('exit', resolve))
    await new Promise(resolve => setTimeout(resolve, 100))
    capture.close()
  }, 20_000)

  /** Sends the voice through a viewer's talkback, a packet each 20 ms, as a viewer at home talks. */
  async function talk(viewer: { write: (packet: Buffer) => boolean }): Promise<void> {
    expect(packets.length).toBeGreaterThan(60)
    for (const packet of packets) {
      viewer.write(packet)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }

  it('plays through returnAudioTarget\'s FFmpeg, which waits through a pause, and is stopped when the viewer is gone', async () => {
    const out = join(home, 'speaker.ulaw')
    const log = logger()
    const videoConfig = { returnAudioTarget: `-codec:a pcm_mulaw -ar 8000 -ac 1 -flush_packets 1 -f mulaw ${out}` }
    const speaker = new ModernSpeaker({
      cameraName: 'Porch',
      log,
      open: after => new FfmpegVoiceRoute({ cameraName: 'Porch', log, videoProcessor: ffmpeg!, videoConfig, route: talkbackRoute({ videoConfig }) as any, after }),
    })
    const viewer = session(talker => speaker.talkerStarted(talker), 'A')
    await talk(viewer)
    // 8000 bytes a second of µ-law; the first moments may go while FFmpeg starts, more on a slow machine.
    await vi.waitFor(() => expect(existsSync(out) && statSync(out).size).toBeGreaterThan(8000 * 0.5), { timeout: 5000 })
    const route = (speaker as any).route as FfmpegVoiceRoute
    viewer.end()
    await route.closed
    expect(log.error).not.toHaveBeenCalled()
  }, 20_000)

  it('plays only the voice the plugin encrypted, not what anything else on this machine sends to FFmpeg\'s port', async () => {
    const out = join(home, 'injected.ulaw')
    const log = logger()
    const videoConfig = { returnAudioTarget: `-codec:a pcm_mulaw -ar 8000 -ac 1 -flush_packets 1 -f mulaw ${out}` }
    const route = new FfmpegVoiceRoute({ cameraName: 'Porch', log, videoProcessor: ffmpeg!, videoConfig, route: talkbackRoute({ videoConfig }) as any, after: Promise.resolve() })
    await vi.waitFor(() => expect((route as any).listening).toBe(true), { timeout: 5000 })
    // Plain RTP of the same voice, as another program would send it, then the route's own.
    const other = createSocket('udp4')
    await new Promise<void>(resolve => other.bind(0, '127.0.0.1', resolve))
    for (const packet of packets) {
      other.send(packet, (route as any).port, '127.0.0.1')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    other.close()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(existsSync(out) ? statSync(out).size : 0).toBe(0)
    for (const packet of packets) {
      route.write(packet)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    await vi.waitFor(() => expect(existsSync(out) && statSync(out).size).toBeGreaterThan(8000 * 0.5), { timeout: 5000 })
    // The route's packets come from 127.0.0.1.
    expect((route as any).socket.address().address).toBe('127.0.0.1')
    route.close()
    await route.closed
    expect(log.error).not.toHaveBeenCalled()
  }, 20_000)

  it('plays through a TP-Link camera\'s speaker, in its G.711', async () => {
    const camera = await startFakeMultitrans()
    try {
      const log = logger()
      const config = { videoConfig: { source: `-i rtsp://admin:hunter2@127.0.0.1:${camera.port}/stream1`, talkback: { type: 'tplink' } } }
      const route = talkbackRoute(config)
      expect(route.way).toBe('built-in')
      const speaker = new ModernSpeaker({
        cameraName: 'Porch',
        log,
        open: after => new FfmpegVoiceRoute({ cameraName: 'Porch', log, videoProcessor: ffmpeg!, videoConfig: config.videoConfig as any, route: route as any, after }),
      })
      const viewer = session(talker => speaker.talkerStarted(talker), 'A')
      await talk(viewer)
      // 50 RTP packets a second of 20 ms of G.711 each, the first moments aside.
      await camera.until(() => camera.packets.length > 50)
      viewer.end()
      await ((speaker as any).lastClosed as Promise<void>)
      await camera.until(() => camera.open() === 0)
      // The camera's speaker is let go at once; its FFmpeg ends within the two seconds it gets.
      await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0), { timeout: 5000 })
      expect(log.warn).not.toHaveBeenCalled()
      expect(log.error).not.toHaveBeenCalled()
    } finally {
      await camera.close()
    }
  }, 20_000)
})
