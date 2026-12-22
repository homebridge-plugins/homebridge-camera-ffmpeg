import type { TalkbackSettings } from '../../config/talkback.js'

import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'

import ffmpegForHomebridge from 'ffmpeg-for-homebridge'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { TEST_TONE_SECONDS } from '../../ffmpeg/args.js'
import { startFakeRtspServer } from '../../onvif/fakeRtspServer.test.helper.js'
import { startFakeHikvision } from '../../talkback/fakeHikvision.test.helper.js'
import { startFakeMultitrans } from '../../talkback/fakeTplink.test.helper.js'
import { ffmpegReason, RECORDINGS, TestToneService } from './testTone.js'

const realFfmpeg = ffmpegForHomebridge && existsSync(ffmpegForHomebridge) ? ffmpegForHomebridge : undefined

const PASSWORD = 'S3cr@t-hunter2'

// A stand-in for FFmpeg: it records its arguments, then ends as the last of them asks: fails,
// keeps running until "q", or finishes.
const fakeFfmpeg = `#!${execPath}
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
writeFileSync(process.argv[1] + '.args', JSON.stringify(args))
const target = args[args.length - 3]
if (target.includes('fail')) {
  process.stderr.write('[info] Input #0, wav, from mic-check.wav\\n')
  process.stderr.write('[rtp @ 0x1] [error] Connection to rtp://admin:secret@192.168.1.21:5656 failed: Connection refused\\n')
  process.stderr.write('[out#0/rtp @ 0x2] [error] Nothing was written into output file.\\n')
  process.exit(1)
}
if (target === 'pipe:1') {
  // The voice in G.711: 2 seconds at 8 kHz, a tenth of a second at a time.
  let sent = 0
  const timer = setInterval(() => {
    process.stdout.write(Buffer.alloc(800, args.includes('alaw') ? 0xD5 : 0xFF))
    if (++sent === 20) {
      clearInterval(timer)
      process.stdout.end(() => process.exit(0))
    }
  }, 5)
} else if (target.includes('hang')) {
  process.stdin.on('data', data => String(data).includes('q') && process.exit(255))
  setInterval(() => {}, 1000)
} else {
  process.exit(0)
}
`

describe('play test tone', () => {
  let folder: string
  let ffmpeg: string

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'test-tone-'))
    ffmpeg = join(folder, 'ffmpeg')
    writeFileSync(ffmpeg, fakeFfmpeg)
    chmodSync(ffmpeg, 0o755)
  })

  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it('plays the voice through the speaker output, with FFmpeg as the saved config names it', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg })
    expect(await service.play({ returnAudioTarget: ' -codec:a pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://127.0.0.1:5656 ' })).toEqual({ ok: true })
    const args = JSON.parse(readFileSync(`${ffmpeg}.args`, 'utf8')) as Array<string>
    expect(args.slice(0, 6)).toEqual(['-hide_banner', '-re', '-f', 'wav', '-i', RECORDINGS[0]])
    expect(args.slice(6, -2)).toEqual(['-codec:a', 'pcm_mulaw', '-ar', '8000', '-ac', '1', '-f', 'rtp', 'rtp://127.0.0.1:5656'])
  })

  it('says the other phrase the next time, and the same one again after one that did not go out', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg })
    const said = async (target: string): Promise<string | undefined> => {
      await service.play({ returnAudioTarget: `-f rtp ${target}` })
      return (JSON.parse(readFileSync(`${ffmpeg}.args`, 'utf8')) as Array<string>)[5]?.split(/[/\\]/).at(-1)
    }
    expect(await said('rtp://127.0.0.1:5656')).toBe('mic-check.wav')
    expect(await said('rtp://fail')).toBe('testing.wav')
    expect(await said('rtp://127.0.0.1:5656')).toBe('testing.wav')
    expect(await said('rtp://127.0.0.1:5656')).toBe('mic-check.wav')
  })

  it.skipIf(!realFfmpeg)('has recordings FFmpeg reads, at 16 kHz mono, no longer than it is given, and heard', () => {
    expect(RECORDINGS).toHaveLength(2)
    for (const recording of RECORDINGS) {
      const { stderr } = spawnSync(realFfmpeg!, ['-hide_banner', '-i', recording, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' })
      expect(stderr).toMatch(/pcm_s16le.*16000 Hz, (?:mono|1 channels)/)
      const [, seconds] = /Duration: 00:00:([\d.]+)/.exec(stderr)!
      expect(Number(seconds)).toBeGreaterThan(1.5)
      expect(Number(seconds)).toBeLessThanOrEqual(TEST_TONE_SECONDS)
      expect(Number(/max_volume: (-?[\d.]+) dB/.exec(stderr)![1])).toBeGreaterThan(-6)
    }
  })

  it('says FFmpeg\'s last error, without the password in it', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg })
    const answer = await service.play({ returnAudioTarget: '-f rtp rtp://fail' })
    expect(answer).toEqual({ ok: false, kind: 'failed', message: 'Connection to rtp://admin:***@192.168.1.21:5656 failed: Connection refused' })
  })

  it('plays one tone at a time, and stops one that does not end', async () => {
    const service = new TestToneService({ ffmpegPath: async () => ffmpeg, timeoutMs: 500 })
    const first = service.play({ returnAudioTarget: '-f rtp rtp://hang' })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await service.play({ returnAudioTarget: '-f rtp rtp://127.0.0.1:5656' })).toEqual({ ok: false, kind: 'busy' })
    expect(await first).toEqual({ ok: false, kind: 'timeout' })
  })

  it('needs a speaker output and an FFmpeg', async () => {
    expect(await new TestToneService({ ffmpegPath: async () => ffmpeg }).play({ returnAudioTarget: '  ' })).toEqual({ ok: false, kind: 'no-target' })
    expect(await new TestToneService({ ffmpegPath: async () => ffmpeg }).play({ returnAudioTarget: ['-f', 'rtp'] })).toEqual({ ok: false, kind: 'no-target' })
    const missing = await new TestToneService({ ffmpegPath: async () => join(folder, 'missing') }).play({ returnAudioTarget: '-f rtp rtp://127.0.0.1:5656' })
    expect(missing).toMatchObject({ ok: false, kind: 'no-ffmpeg' })
  })

  it('finds the line that says why', () => {
    expect(ffmpegReason(['[info] a', '[error] b', '[info] c'])).toBe('b')
    expect(ffmpegReason(['[tcp @ 0x1] [error] Connection refused', '[out#0/rtsp @ 0x2] [error] Nothing was written into output file.'])).toBe('Connection refused')
    expect(ffmpegReason(['[aost#0:0 @ 0x1] [fatal] Unknown encoder \'nosuch\'', '[fatal] Error opening output files: Encoder not found'])).toBe('Unknown encoder \'nosuch\'')
    expect(ffmpegReason(['[info] a', '[warning] only this'])).toBe('only this')
    expect(ffmpegReason([])).toBeUndefined()
  })

  describe('through a camera the plugin talks to itself', () => {
    const service = (timeoutMs?: number): TestToneService => new TestToneService({ ffmpegPath: async () => ffmpeg, timeoutMs })
    const source = (port: number, path = 'stream1'): string => `-rtsp_transport tcp -i rtsp://admin:${encodeURIComponent(PASSWORD)}@127.0.0.1:${port}/${path}`

    it('plays the voice at 8 kHz in the camera\'s G.711, signed in as the stream address is, and lets the speaker go', async () => {
      const camera = await startFakeHikvision({ password: PASSWORD, codec: 'G.711alaw' })
      try {
        const answer = await service().play({ source: source(554), talkback: { type: 'hikvision', port: camera.port } })
        expect(answer).toEqual({ ok: true })
        const args = JSON.parse(readFileSync(`${ffmpeg}.args`, 'utf8')) as Array<string>
        expect(args.join(' ')).toBe(`-hide_banner -re -f wav -i ${RECORDINGS[0]} -c:a pcm_alaw -ar 8000 -ac 1 -f alaw -flush_packets 1 pipe:1 -loglevel level+warning`)
        await camera.until(() => camera.requests.at(-1)?.path === '/ISAPI/System/TwoWayAudio/channels/1/close')
        expect(Buffer.concat(camera.audio)).toEqual(Buffer.alloc(16000, 0xD5))
      } finally {
        await camera.close()
      }
    })

    it('plays through a TP-Link camera\'s speaker', async () => {
      const camera = await startFakeMultitrans({ password: PASSWORD })
      try {
        expect(await service().play({ source: source(camera.port), talkback: { type: 'tplink' } })).toEqual({ ok: true })
        await camera.until(() => camera.open() === 0)
        expect(camera.packets.length).toBeGreaterThan(0)
      } finally {
        await camera.close()
      }
    })

    it('says the camera refused the sign-in, and nothing of it', async () => {
      const camera = await startFakeHikvision({ password: 'another' })
      try {
        const answer = await service().play({ source: source(554), talkback: { type: 'hikvision', port: camera.port } })
        expect(answer).toEqual({ ok: false, kind: 'auth', speaker: 'hikvision' })
      } finally {
        await camera.close()
      }
    })

    it('says an ONVIF camera has no backchannel, with the ONVIF link\'s sign-in', async () => {
      const camera = await startFakeRtspServer({ password: PASSWORD, username: 'onvif', backchannel: false })
      try {
        const answer = await service().play({
          source: `-i ${camera.url}`,
          talkback: { type: 'onvif' },
          onvif: { address: 'http://127.0.0.1/onvif/device_service', username: 'onvif', password: PASSWORD },
        })
        expect(answer).toEqual({ ok: false, kind: 'unsupported', speaker: 'onvif' })
      } finally {
        await camera.close()
      }
    })

    it('says where nothing answered, and where nothing answered in time', async () => {
      // Takes the connection and reads what comes, but never answers.
      const silent = createServer(socket => socket.resume())
      await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve))
      const port = (silent.address() as { port: number }).port
      try {
        expect(await service(300).play({ source: source(port), talkback: { type: 'tplink' } })).toEqual({ ok: false, kind: 'timeout', message: `127.0.0.1:${port}`, speaker: 'tplink' })
      } finally {
        await new Promise(resolve => silent.close(resolve))
      }
      // The port is free again: nothing listens on it.
      expect(await service(300).play({ source: source(port), talkback: { type: 'tplink' } })).toEqual({ ok: false, kind: 'unreachable', message: `127.0.0.1:${port}`, speaker: 'tplink' })
    })

    it('needs a camera to talk to, and uses the speaker output when both are set', async () => {
      const talkback: TalkbackSettings = { type: 'hikvision' }
      expect(await service().play({ source: '-i /dev/video0', talkback })).toEqual({ ok: false, kind: 'no-speaker', message: 'no-host', speaker: 'hikvision' })
      expect(await service().play({ source: '-i http://192.0.2.10/stream', talkback: { type: 'onvif' } })).toEqual({ ok: false, kind: 'no-speaker', message: 'not-rtsp', speaker: 'onvif' })
      expect(await service().play({ source: source(554), talkback: { type: 'reolink' } })).toEqual({ ok: false, kind: 'no-target' })
      expect(await service().play({ source: source(554), talkback: { https: false } })).toEqual({ ok: false, kind: 'no-target' })
      expect(await service().play({ source: source(554), talkback, returnAudioTarget: '-f rtp rtp://127.0.0.1:5656' })).toEqual({ ok: true })
      const args = JSON.parse(readFileSync(`${ffmpeg}.args`, 'utf8')) as Array<string>
      expect(args).toContain('rtp://127.0.0.1:5656')
    })

    it('plays one tone at a time, also while the speaker opens', async () => {
      const camera = await startFakeHikvision({ password: PASSWORD })
      try {
        const tones = service()
        const first = tones.play({ source: source(554), talkback: { type: 'hikvision', port: camera.port } })
        expect(await tones.play({ source: source(554), talkback: { type: 'hikvision', port: camera.port } })).toEqual({ ok: false, kind: 'busy' })
        expect(await first).toEqual({ ok: true })
      } finally {
        await camera.close()
      }
    })

    it('lets the speaker go when the server closes during a tone', async () => {
      const camera = await startFakeHikvision({ password: PASSWORD })
      try {
        const tones = service()
        const playing = tones.play({ source: source(554), talkback: { type: 'hikvision', port: camera.port } })
        await camera.until(() => camera.audio.length > 0)
        tones.close()
        expect(await playing).toMatchObject({ ok: false })
        await camera.until(() => camera.requests.at(-1)?.path === '/ISAPI/System/TwoWayAudio/channels/1/close')
      } finally {
        await camera.close()
      }
    })
  })
})
