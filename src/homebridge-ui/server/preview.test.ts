import type { PreviewEvent } from '../protocol.js'
import type { PreviewLimits } from './preview.js'

import { Buffer } from 'node:buffer'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'
import { fileURLToPath } from 'node:url'

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { pictureArgs, previewCommand } from '../../ffmpeg/preview.js'
import { killAllFfmpeg, runningFfmpegCount } from '../../ffmpegRunner.js'
import { CAMERA_STATUS_PATH, ONVIF_PATHS } from '../protocol.js'
import { MatroskaSoundReader } from './bitstream.js'
import { configuredFfmpeg, packetFormat, PreviewRequestError, PreviewService, quietRepeatedRequests } from './preview.js'

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const ffmpegFixtures = fileURLToPath(new URL('../../ffmpeg/fixtures/', import.meta.url))

// A stand-in for FFmpeg that behaves by its source: `-i fake://<behaviour>`. With `-i pipe:0`, it
// is the Compatibility view's second FFmpeg: a picture for each piece of video it reads, each twice,
// as FFmpeg repeats pictures to keep ten a second.
function fakeFfmpeg(argsFile: string) {
  return `#!${execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const source = args[args.indexOf('-i') + 1]
fs.writeFileSync(${JSON.stringify(argsFile)} + (source === 'pipe:0' ? '.pictures' : ''), JSON.stringify(args))
const err = line => process.stderr.write(line + '\\n')
const write = (fd, data) => { try { fs.writeSync(fd, data) } catch {} }
if (source === 'pipe:0') {
  let pieces = 0
  let stubborn = false
  process.stdin.on('data', (data) => {
    if (String(data).includes('stubborn') && !stubborn) {
      stubborn = true
      process.on('SIGTERM', () => {})
      setInterval(() => {}, 1000)
    }
    if (String(data).includes('undecodable')) {
      err('[h264 @ 0x1] [error] no frame!')
      err('[vist#0:0/h264 @ 0x2] [error] Decoding error: Invalid data found when processing input')
      process.exit(187)
    }
    const jpeg = Buffer.from('\\xff\\xd8 picture ' + Math.ceil(++pieces / 2) + ' \\xff\\xd9', 'latin1')
    write(1, '--ffmpeg\\r\\nContent-type: image/jpeg\\r\\nContent-length: ' + jpeg.length + '\\r\\n\\r\\n')
    write(1, jpeg)
    write(1, '\\r\\n')
  })
  process.stdin.on('end', () => stubborn || process.exit(0))
} else if (source === 'fake://stubborn') {
  process.on('SIGTERM', () => {})
  process.stdin.resume()
  write(1, 'stubborn')
  setInterval(() => {}, 1000)
} else {
  process.stdin.on('data', data => String(data).includes('q') && process.exit(0))
}
if (source === 'fake://fail') {
  err("[info] Input #0, rtsp, from 'rtsp://admin:secret@camera/live':")
  err('[rtsp @ 0x1] [error] method DESCRIBE failed: 401 Unauthorized')
  err('[in#0 @ 0x2] [error] Error opening input: Server returned 401 Unauthorized (authorization failed)')
  process.exit(1)
}
if (source === 'fake://silent') {
  err("[info] Input #0, rtsp, from 'rtsp://camera/live':")
  setInterval(() => {}, 1000)
}
if (source === 'fake://undecodable') {
  err("[info] Input #0, rtsp, from 'rtsp://camera/live':")
  setInterval(() => write(1, 'undecodable'), 100)
}
if (source === 'fake://stream' || source === 'fake://mulaw') {
  process.stderr.write(fs.readFileSync(${JSON.stringify(join(ffmpegFixtures, 'homekit-h264-aac.stderr.txt'))}))
  const video = fs.readFileSync(${JSON.stringify(fixtures)} + (args.includes('hevc') ? 'testsrc-aud.hevc' : args.includes('mp4') ? 'testsrc.fmp4' : 'testsrc-aud.h264'))
  const sound = fs.readFileSync(${JSON.stringify(fixtures)} + (source === 'fake://mulaw' ? 'sine-mulaw.mka' : 'sine-opus.mka'))
  if (args.includes('pipe:4')) write(4, sound)
  let loops = 0
  const timer = setInterval(() => {
    // 20 pictures a tenth of a second: twice as fast as real time, to fill a backlog.
    write(1, video)
    if (args.includes('pipe:5')) write(5, Buffer.alloc(3200))
    write(3, 'frame=' + (++loops * 20) + '\\nfps=25.0\\nbitrate= 299.0kbits/s\\nspeed=1.01x\\nprogress=continue\\n')
    if (loops === 50) clearInterval(timer)
  }, 100)
}
`
}

describe('the preview', () => {
  let dir: string
  let ffmpeg: string
  let argsFile: string
  let events: Array<PreviewEvent>
  let accept: boolean
  const services: Array<PreviewService> = []

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-preview-'))
    argsFile = join(dir, 'args.json')
    ffmpeg = join(dir, 'ffmpeg')
    writeFileSync(ffmpeg, fakeFfmpeg(argsFile))
    chmodSync(ffmpeg, 0o755)
  })

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.close()
    }
    killAllFfmpeg()
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function service(limits: Partial<PreviewLimits> = {}): PreviewService {
    events = []
    accept = true
    const created = new PreviewService({
      ffmpegPath: () => ffmpeg,
      send: (event) => {
        events.push(event)
        return accept
      },
      limits,
    })
    services.push(created)
    return created
  }

  const body = (source: string, videoConfig: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => ({
    videoConfig: { source: `-i ${source}`, ...videoConfig },
    mode: 'homekit',
    simulate: 'away',
    stream: 'h264',
    sound: ['opus', 'aac', 'g711'],
    ...more,
  })

  const of = <T extends PreviewEvent['t']>(t: T) => events.filter(event => event.t === t) as Array<Extract<PreviewEvent, { t: T }>>
  const ended = () => of('end')[0]

  it('runs the live view\'s command with pipes, and sends pictures, sound and figures', async () => {
    const previews = service()
    const videoConfig = { audio: true, acodec: 'libopus' }
    const started = await previews.start(body('fake://stream', videoConfig))
    expect(started).toMatchObject({ limitSeconds: 60, maxSeconds: 300, video: { vcodec: 'libx264', width: 1280, height: 720, fps: 30, bitrate: 299 } })
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(20))

    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(previewCommand({ source: '-i fake://stream', ...videoConfig }, { mode: 'homekit', simulate: 'away', format: 'h264' }).args)
    const first = of('video')[0]!
    expect(first).toMatchObject({ id: started.id, n: 1, key: true, i: 0, of: 1 })
    expect(Buffer.from(first.data, 'base64').subarray(0, 5)).toEqual(Buffer.from([0, 0, 0, 1, 0x09]))
    expect(of('sound-format')).toEqual([{ id: started.id, t: 'sound-format', format: { codec: 'opus', config: expect.any(String), sampleRate: 24000, channels: 1 } }])
    expect(of('sound')[0]!.packets.length).toBeGreaterThan(10)
    await vi.waitFor(() => expect(of('stats').length).toBeGreaterThan(1))
    expect(of('stats')[0]!.stats.report!.streams[0]).toMatchObject({ direction: 'input', codec: 'h264', width: 1920 })
    expect(of('stats').at(-1)!.stats.progress).toMatchObject({ speed: 1.01, continuing: true })

    expect(previews.ack({ id: started.id, shown: 20 })).toEqual({ running: true, remainingSeconds: expect.any(Number) })
    expect(previews.ack({ id: started.id, shown: 20 }).remainingSeconds).toBeGreaterThan(58)
    expect(previews.stop({ id: started.id })).toEqual({ running: false, remainingSeconds: 0 })
    expect(ended()).toEqual({ id: started.id, t: 'end', reason: 'stopped' })
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
    // Nothing after the end.
    expect(events.at(-1)!.t).toBe('end')
    expect(previews.ack({ id: started.id, shown: 40 })).toEqual({ running: false, remainingSeconds: 0 })
  })

  it('sends a camera\'s G.711 as it is to a page that decodes it, and as PCM to one that does not', async () => {
    const previews = service()
    await previews.start(body('fake://mulaw', { audio: true }, { mode: 'camera' }))
    await vi.waitFor(() => expect(of('sound').length).toBeGreaterThan(0))
    expect(of('sound-format')[0]!.format).toEqual({ codec: 'g711', law: 'mu', sampleRate: 8000, channels: 1 })
    expect(of('pcm')).toEqual([])

    await previews.start(body('fake://mulaw', { audio: true }, { mode: 'camera', sound: ['opus'] }))
    await vi.waitFor(() => expect(of('pcm').length).toBeGreaterThan(2))
    expect(of('sound-format').at(-1)!.format).toEqual({ codec: 'pcm', sampleRate: 16000, channels: 1 })
    expect(Buffer.from(of('pcm').at(-1)!.data, 'base64').length % 2).toBe(0)
  })

  it('sends AAC-ELD for HomeKit as PCM', async () => {
    const previews = service()
    await previews.start(body('fake://stream', { audio: true }))
    await vi.waitFor(() => expect(of('pcm').length).toBeGreaterThan(1))
    expect(of('sound-format')[0]!.format).toEqual({ codec: 'pcm', sampleRate: 16000, channels: 1 })
    expect(of('sound')).toEqual([])
  })

  it('stops after its time, which the page can extend up to the most', async () => {
    const previews = service({ stepMs: 400, maxMs: 1000 })
    const { id } = await previews.start(body('fake://stream'))
    previews.extend({ id })
    previews.extend({ id })
    expect(previews.extend({ id }).remainingSeconds).toBeLessThanOrEqual(1)
    await vi.waitFor(() => expect(ended()?.reason).toBe('limit'), { timeout: 2000 })
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  it('stops when the page stops acknowledging pictures', async () => {
    const previews = service({ heartbeatMs: 300 })
    const { id } = await previews.start(body('fake://stream'))
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(previews.ack({ id, shown: 0 }).running).toBe(true)
    }
    await vi.waitFor(() => expect(ended()?.reason).toBe('heartbeat'), { timeout: 2000 })
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  it('runs one at a time', async () => {
    const previews = service()
    const first = await previews.start(body('fake://stream'))
    const second = await previews.start(body('fake://stream'))
    expect(events.find(event => event.t === 'end')).toEqual({ id: first.id, t: 'end', reason: 'replaced' })
    expect(previews.ack({ id: first.id, shown: 1 }).running).toBe(false)
    expect(previews.ack({ id: second.id, shown: 1 }).running).toBe(true)
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(1))
  })

  it('leaves out pictures up to the next keyframe once the page falls behind', async () => {
    const previews = service({ backlogMs: 150 })
    await previews.start(body('fake://stream'))
    await vi.waitFor(() => expect(of('stats').at(-1)?.stats.dropped).toBeGreaterThan(10), { timeout: 4000 })
    // After a gap, sending starts again at a keyframe.
    const sent = of('video').map(event => event.n)
    for (let i = 1; i < sent.length; i++) {
      if (sent[i]! > sent[i - 1]! + 1) {
        expect(of('video')[i]!.key).toBe(true)
      }
    }
  })

  it('does not leave out pictures for a page that keeps up', async () => {
    const previews = service({ backlogMs: 150 })
    const { id } = await previews.start(body('fake://stream'))
    const keepUp = setInterval(() => previews.ack({ id, shown: of('video').at(-1)?.n ?? 0 }), 20)
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(100), { timeout: 3000 })
    clearInterval(keepUp)
    expect(of('stats').at(-1)!.stats.dropped).toBe(0)
  })

  it('leaves out pictures up to the next keyframe when the channel stays backed up', async () => {
    const previews = service({ backedUpMs: 150 })
    await previews.start(body('fake://stream'))
    accept = false
    await vi.waitFor(() => expect(of('stats').at(-1)?.stats.dropped).toBeGreaterThan(10), { timeout: 4000 })
  })

  it('takes a send the channel did not take at once for a burst', async () => {
    let calls = 0
    events = []
    const previews = new PreviewService({
      ffmpegPath: () => ffmpeg,
      // Every tenth send finds the channel backed up, as a large keyframe might.
      send: (event) => {
        events.push(event)
        return ++calls % 10 !== 0
      },
      limits: { backedUpMs: 150 },
    })
    services.push(previews)
    const { id } = await previews.start(body('fake://stream'))
    const keepUp = setInterval(() => previews.ack({ id, shown: of('video').at(-1)?.n ?? 0 }), 20)
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(100), { timeout: 3000 })
    clearInterval(keepUp)
    expect(of('stats').at(-1)!.stats.dropped).toBe(0)
  })

  it('ends the first of two starts that overlap', async () => {
    const previews = service()
    const [first, second] = await Promise.all([previews.start(body('fake://stream')), previews.start(body('fake://stream'))])
    expect(of('end')).toEqual([{ id: first.id, t: 'end', reason: 'replaced' }])
    expect(previews.ack({ id: second.id, shown: 0 }).running).toBe(true)
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(1))
  })

  it('sends only keyframes to a page that asks', async () => {
    const previews = service()
    const { id } = await previews.start(body('fake://stream'))
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(0))
    previews.ack({ id, shown: 0, keyframesOnly: true })
    const from = of('video').length
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(from + 5))
    expect(of('video').slice(from).every(event => event.key)).toBe(true)
  })

  it('sends a camera\'s H.265 as it is to a page that decodes it, a picture at a time', async () => {
    const previews = service()
    const videoConfig = { vcodec: 'copy' }
    const started = await previews.start(body('fake://stream', videoConfig, { mode: 'camera', stream: 'h265' }))
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThanOrEqual(10))
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(previewCommand({ source: '-i fake://stream', ...videoConfig }, { mode: 'camera', simulate: 'away', format: 'h265' }).args)
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(expect.arrayContaining(['hevc_mp4toannexb,hevc_metadata=aud=insert', 'hevc']))
    // Each picture starts with its delimiter, type 35; every fifth is a keyframe.
    expect(of('video').slice(0, 10).map(event => [event.n, event.key, Buffer.from(event.data, 'base64')[4]! >> 1])).toEqual(
      Array.from({ length: 10 }, (_, i) => [i + 1, i % 5 === 0, 35]),
    )
    previews.stop({ id: started.id })
  })

  it('sends fragmented MP4 a fragment at a time, the init segment with the first, and the sound as PCM', async () => {
    const previews = service()
    const videoConfig = { audio: true }
    const started = await previews.start(body('fake://stream', videoConfig, { stream: 'fmp4', sound: [] }))
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThanOrEqual(20))
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(previewCommand({ source: '-i fake://stream', ...videoConfig }, { mode: 'homekit', simulate: 'away', format: 'fmp4' }).args)
    const box = (event: { data: string }) => Buffer.from(event.data, 'base64').toString('latin1', 4, 8)
    expect(of('video').slice(0, 20).map(event => [event.n, event.key, box(event)])).toEqual(
      Array.from({ length: 20 }, (_, i) => [i + 1, i % 10 === 0, i === 0 ? 'ftyp' : 'moof']),
    )
    expect(of('sound-format')).toEqual([{ id: started.id, t: 'sound-format', format: { codec: 'pcm', sampleRate: 16000, channels: 1 } }])
    previews.stop({ id: started.id })
  })

  it('sends JPEG pictures from a second FFmpeg, and the sound as PCM, for the Compatibility view', async () => {
    const previews = service()
    const videoConfig = { audio: true, acodec: 'libopus' }
    const started = await previews.start(body('fake://stream', videoConfig, { stream: 'jpeg' }))
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(5), { timeout: 3000 })
    const command = previewCommand({ source: '-i fake://stream', ...videoConfig }, { mode: 'homekit', simulate: 'away', format: 'jpeg' })
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(command.args)
    expect(JSON.parse(readFileSync(`${argsFile}.pictures`, 'utf8'))).toEqual(pictureArgs())
    const pictures = of('video')
    expect(pictures.every(event => event.key && event.of === 1)).toBe(true)
    expect(Buffer.from(pictures[0]!.data, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xFF, 0xD8]))
    // A picture FFmpeg repeats is sent once.
    for (let i = 1; i < pictures.length; i++) {
      expect(pictures[i]!.data).not.toBe(pictures[i - 1]!.data)
    }
    expect(of('sound-format')[0]!.format).toEqual({ codec: 'pcm', sampleRate: 16000, channels: 1 })
    await vi.waitFor(() => expect(of('pcm').length).toBeGreaterThan(1))
    expect(of('sound')).toEqual([])
    // The figures are the first FFmpeg's, the one that runs the live view's command.
    expect(of('stats')[0]!.stats.report!.streams[0]).toMatchObject({ direction: 'input', codec: 'h264', width: 1920 })
    expect(runningFfmpegCount()).toBe(2)
    previews.stop({ id: started.id })
    expect(ended()).toEqual({ id: started.id, t: 'end', reason: 'stopped' })
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  it('leaves out JPEG pictures the page has no room for, and sends again once it has', async () => {
    const previews = service({ backlogMs: 150 })
    const { id } = await previews.start(body('fake://stream', {}, { stream: 'jpeg' }))
    await vi.waitFor(() => expect(of('stats').at(-1)?.stats.dropped).toBeGreaterThan(3), { timeout: 4000 })
    const sent = of('video').length
    previews.ack({ id, shown: of('video').at(-1)!.n })
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(sent))
  })

  it('sends a JPEG now and then while the channel stays backed up', async () => {
    const previews = service({ backedUpMs: 300 })
    const { id } = await previews.start(body('fake://stream', {}, { stream: 'jpeg' }))
    const keepUp = setInterval(() => previews.ack({ id, shown: of('video').at(-1)?.n ?? 0 }), 20)
    await vi.waitFor(() => expect(of('video').length).toBeGreaterThan(0))
    accept = false
    const from = of('video').length
    await vi.waitFor(() => expect(of('stats').at(-1)?.stats.dropped).toBeGreaterThan(5), { timeout: 4000 })
    clearInterval(keepUp)
    const late = of('video').slice(from)
    expect(late.length).toBeGreaterThan(0)
    for (let i = 1; i < late.length; i++) {
      expect(late[i]!.at - late[i - 1]!.at).toBeGreaterThanOrEqual(300)
    }
  })

  it('fails with the first FFmpeg\'s lines when it fails, not the second one\'s', async () => {
    const previews = service()
    await previews.start(body('fake://fail', {}, { stream: 'jpeg' }))
    await vi.waitFor(() => expect(ended()).toBeDefined())
    expect(ended()!.failure).toMatchObject({ kind: 'auth', exit: { code: 1 } })
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  it('fails with the second FFmpeg\'s last line when only it fails', async () => {
    const previews = service()
    await previews.start(body('fake://undecodable', {}, { stream: 'jpeg' }))
    await vi.waitFor(() => expect(ended()).toBeDefined(), { timeout: 2000 })
    expect(ended()!.failure).toMatchObject({ kind: 'unknown', exit: { code: 187 }, line: 'Decoding error: Invalid data found when processing input' })
    expect(ended()!.failure!.output.at(-1)).toContain('Decoding error')
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  it('fails with FFmpeg\'s last lines, passwords hidden', async () => {
    const previews = service()
    await previews.start(body('fake://fail'))
    await vi.waitFor(() => expect(ended()).toBeDefined())
    expect(ended()).toMatchObject({ reason: 'failed', failure: { exit: { code: 1, signal: null }, kind: 'auth', line: 'Error opening input: Server returned 401 Unauthorized (authorization failed)' } })
    const output = ended()!.failure!.output
    expect(output.at(-1)).toContain('401 Unauthorized')
    expect(output.join('\n')).toContain('rtsp://admin:***@camera/live')
    expect(output.join('\n')).not.toContain('secret')
  })

  it('fails when no picture arrives in time, saying whether FFmpeg reached the camera', async () => {
    const previews = service({ firstPictureMs: 300 })
    await previews.start(body('fake://silent'))
    await vi.waitFor(() => expect(ended()).toBeDefined(), { timeout: 2000 })
    expect(ended()!.failure).toMatchObject({ noPicture: { connected: true, seconds: 0.3 }, kind: 'no-picture' })
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  it('fails when FFmpeg is not there', async () => {
    events = []
    const previews = new PreviewService({ ffmpegPath: () => join(dir, 'missing'), send: event => events.push(event) > 0 })
    services.push(previews)
    await previews.start(body('fake://stream'))
    await vi.waitFor(() => expect(ended()).toBeDefined())
    expect(ended()!.failure).toMatchObject({ kind: 'ffmpeg-missing', path: join(dir, 'missing') })
  })

  it('leaves no FFmpeg behind when the server closes, not even one that ignores a request to stop', async () => {
    const previews = service()
    await previews.start(body('fake://stubborn'))
    await vi.waitFor(() => expect(readFileSync(argsFile, 'utf8')).toContain('stubborn'))
    previews.close()
    killAllFfmpeg()
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0), { timeout: 500 })
  })

  it('leaves neither FFmpeg of the Compatibility view behind when the server closes', async () => {
    const previews = service()
    await previews.start(body('fake://stubborn', {}, { stream: 'jpeg' }))
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(2))
    await new Promise(resolve => setTimeout(resolve, 200))
    previews.close()
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0), { timeout: 500 })
  })

  it('takes only requests it can run', async () => {
    const previews = service()
    for (const bad of [undefined, {}, { ...body('x'), videoConfig: { source: ' ' } }, body('fake://stream', {}, { mode: 'other' }), body('fake://stream', {}, { simulate: 'toString' }), body('fake://stream', {}, { stream: 'mjpeg' })]) {
      await expect(previews.start(bad)).rejects.toBeInstanceOf(PreviewRequestError)
    }
    expect(runningFfmpegCount()).toBe(0)
    expect(previews.ack({ id: 'nobody', shown: 1 })).toEqual({ running: false, remainingSeconds: 0 })
    expect(previews.stop(null)).toEqual({ running: false, remainingSeconds: 0 })
  })
})

describe('the preview\'s FFmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-config-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('is the one the saved config names, or the plugin\'s own', async () => {
    const config = join(dir, 'config.json')
    writeFileSync(config, JSON.stringify({ platforms: [{ platform: 'Other', videoProcessor: '/other' }, { platform: 'Camera-ffmpeg', videoProcessor: '/opt/ffmpeg' }] }))
    expect(await configuredFfmpeg(config, '/bundled')).toBe('/opt/ffmpeg')
    writeFileSync(config, JSON.stringify({ platforms: [{ platform: 'Camera-ffmpeg', cameras: [] }] }))
    expect(await configuredFfmpeg(config, '/bundled')).toBe('/bundled')
    writeFileSync(config, '{ not json')
    expect(await configuredFfmpeg(config, '/bundled')).toBe('/bundled')
    expect(await configuredFfmpeg(undefined, '/bundled')).toBe('/bundled')
  })
})

describe('the server\'s log', () => {
  it('leaves out the requests a preview and the event view repeat every few seconds', () => {
    const lines: Array<Array<unknown>> = []
    const target = { log: (...args: Array<unknown>) => lines.push(args) }
    quietRepeatedRequests(target)
    target.log('Incoming Request:', '/preview/ack')
    target.log('Incoming Request:', ONVIF_PATHS.listenBeat)
    target.log('Incoming Request:', CAMERA_STATUS_PATH)
    target.log('Incoming Request:', ONVIF_PATHS.listen)
    target.log('Incoming Request:', '/runtime')
    target.log('something else')
    expect(lines).toEqual([['Incoming Request:', ONVIF_PATHS.listen], ['Incoming Request:', '/runtime'], ['something else']])
  })
})

describe('the preview\'s sound, by mode and source', () => {
  const ALL = ['opus', 'aac', 'g711'] as const
  const track = (fixture: string) => {
    const reader = new MatroskaSoundReader()
    reader.push(readFileSync(join(fixtures, fixture)))
    return reader.track!
  }

  it('sends a camera\'s AAC-LC and Opus as they are', () => {
    expect(packetFormat(track('camera-aac.mka'), [...ALL])).toEqual({ codec: 'aac', config: 'FAhW5QA=', sampleRate: 16000, channels: 1 })
    expect(packetFormat(track('sine-opus.mka'), [...ALL])).toMatchObject({ codec: 'opus', sampleRate: 24000, channels: 1 })
    expect(packetFormat(track('sine-opus-stereo.mka'), [...ALL])).toMatchObject({ codec: 'opus', sampleRate: 48000, channels: 2 })
  })

  it('sends a camera\'s G.711 as it is, for the page\'s table', () => {
    expect(packetFormat(track('sine-mulaw.mka'), [...ALL])).toEqual({ codec: 'g711', law: 'mu', sampleRate: 8000, channels: 1 })
    expect(packetFormat({ codecId: 'A_MS/ACM', codecPrivate: Buffer.from([6, 0]), sampleRate: 8000, channels: 1 }, [...ALL])).toMatchObject({ codec: 'g711', law: 'a' })
  })

  it('leaves other codecs, and what the page cannot decode, to the PCM the server makes', () => {
    // AAC-ELD: object type 39, written as 31 and then 7.
    expect(packetFormat({ codecId: 'A_AAC', codecPrivate: Buffer.from([0xF8, 0xE6, 0x20]), sampleRate: 16000, channels: 1 }, [...ALL])).toBeUndefined()
    expect(packetFormat({ codecId: 'A_MPEG/L3', sampleRate: 16000, channels: 1 }, [...ALL])).toBeUndefined()
    expect(packetFormat({ codecId: 'A_PCM/INT/LIT', sampleRate: 16000, channels: 1 }, [...ALL])).toBeUndefined()
    expect(packetFormat(track('camera-aac.mka'), ['opus', 'g711'])).toBeUndefined()
    expect(packetFormat(track('sine-mulaw.mka'), ['opus', 'aac'])).toBeUndefined()
  })

  it('sends HomeKit\'s Opus as it is', () => {
    // What HomeKit gets offers the page Opus only; its AAC-ELD goes as PCM (see "sends AAC-ELD for HomeKit as PCM").
    expect(packetFormat(track('sine-opus.mka'), ['opus'])).toMatchObject({ codec: 'opus', sampleRate: 24000 })
  })
})
