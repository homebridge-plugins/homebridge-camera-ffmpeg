import type { Logger } from './logger.js'

import { Buffer } from 'node:buffer'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env, execPath } from 'node:process'
import { PassThrough } from 'node:stream'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { PreBuffer } from './prebuffer.js'
import { parseFragmentedMP4 } from './recordingDelegate.js'

const log = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
} as unknown as Logger

// Stands in for FFmpeg. It writes video to stdout and progress to stderr, as FFmpeg does with
// "-progress pipe:2 ... pipe:1", and acts as FAKE_FFMPEG_MODE says: hang (sends nothing), exit
// (sends a header, then quits with an error, like a camera that drops the stream), stream (keeps
// sending fragments) or slow-gop (sends a header, then reports frames but no fragment, like a
// camera whose keyframes are far apart).
const fakeFfmpegSource = `#!${execPath}
import { Buffer } from 'node:buffer'
const mode = process.env.FAKE_FFMPEG_MODE ?? 'hang'
const box = (type, body = Buffer.alloc(0)) => {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + body.length, 0)
  header.write(type, 4, 'latin1')
  return Buffer.concat([header, body])
}
if (mode === 'hang') {
  setInterval(() => {}, 1000)
} else {
  process.stdout.write(Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', Buffer.from('header'))]))
  if (mode === 'exit') {
    process.stderr.write('frame=1\\nbitrate=  16.0kbits/s\\nprogress=continue\\n')
    process.stderr.write('Connection to the camera was lost\\n')
    process.stdout.end(() => process.exit(1))
  } else if (mode === 'slow-gop') {
    let frame = 0
    setInterval(() => process.stderr.write(\`frame=\${++frame}\\nprogress=continue\\n\`), 50)
  } else {
    setInterval(() => process.stdout.write(Buffer.concat([box('moof'), box('mdat', Buffer.alloc(16))])), 50)
  }
}
`

let fakeDir: string
let fakeFfmpeg: string

beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-test-'))
  fakeFfmpeg = join(fakeDir, 'ffmpeg.mjs')
  writeFileSync(fakeFfmpeg, fakeFfmpegSource)
  chmodSync(fakeFfmpeg, 0o755)
})

afterAll(() => {
  rmSync(fakeDir, { recursive: true, force: true })
})

async function waitFor(condition: () => boolean, timeout = 4000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) {
      throw new Error('Timed out waiting for the condition')
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

function warnings(): Array<string> {
  return vi.mocked(log.warn).mock.calls.map(([message]) => message)
}

describe('preBuffer', () => {
  const preBuffers: Array<PreBuffer> = []

  function create(source = '-i rtsp://camera', ffmpeg = fakeFfmpeg): PreBuffer {
    const preBuffer = new PreBuffer(log, source, 'Camera', ffmpeg)
    preBuffers.push(preBuffer)
    return preBuffer
  }

  beforeEach(() => {
    vi.clearAllMocks()
    env.FAKE_FFMPEG_MODE = 'hang'
  })

  afterEach(() => {
    for (const preBuffer of preBuffers.splice(0)) {
      preBuffer.stop()
    }
    delete env.FAKE_FFMPEG_MODE
  })

  it('starts one session per camera and reuses it for that camera', async () => {
    const first = create('-i rtsp://camera-1')
    const second = create('-i rtsp://camera-2')

    const firstSession = await first.startPreBuffer()
    const secondSession = await second.startPreBuffer()

    expect(secondSession).not.toBe(firstSession)
    expect(secondSession.process).not.toBe(firstSession.process)
    expect(await first.startPreBuffer()).toBe(firstSession)
  })

  it('starts a single FFmpeg when asked twice at once', async () => {
    const preBuffer = create()

    const [first, second] = await Promise.all([preBuffer.startPreBuffer(), preBuffer.startPreBuffer()])

    expect(second).toBe(first)
  })

  it('does not log the camera source, which can hold credentials', async () => {
    const preBuffer = create('-i rtsp://alice:secret-password@camera/private')
    await preBuffer.startPreBuffer()

    const logged = JSON.stringify(Object.values(log).flatMap(fn => vi.mocked(fn).mock.calls))
    expect(logged).not.toContain('secret-password')
    expect(logged).not.toContain('rtsp://')
  })

  it('keeps running and restarts when the camera stream ends', async () => {
    env.FAKE_FFMPEG_MODE = 'exit'
    const preBuffer = create()
    ;(preBuffer as unknown as { restartDelay: number }).restartDelay = 100
    const firstSession = await preBuffer.startPreBuffer()

    await waitFor(() => warnings().some(message => message.startsWith('The prebuffer stopped')))
    const warning = warnings().find(message => message.startsWith('The prebuffer stopped'))!
    expect(warning).toContain('FFmpeg said: Connection to the camera was lost')
    expect(warning).toContain('Restarting it in 0.1 seconds')
    // The next run sends its own stream header.
    expect(preBuffer.ftyp).toBeUndefined()
    expect(preBuffer.moov).toBeUndefined()
    expect(preBuffer.ready).toBe(false)

    env.FAKE_FFMPEG_MODE = 'stream'
    await waitFor(() => preBuffer.ready)
    expect(await preBuffer.startPreBuffer()).not.toBe(firstSession)
  })

  it('restarts when the camera stops sending video', async () => {
    const preBuffer = create()
    ;(preBuffer as unknown as { stallTimeout: number }).stallTimeout = 300
    await preBuffer.startPreBuffer()

    await waitFor(() => warnings().some(message => message.includes('no video from the camera')))
  })

  it('does not restart a camera whose keyframes are far apart', async () => {
    env.FAKE_FFMPEG_MODE = 'slow-gop'
    const preBuffer = create()
    ;(preBuffer as unknown as { stallTimeout: number }).stallTimeout = 300
    await preBuffer.startPreBuffer()

    await new Promise(resolve => setTimeout(resolve, 1000))
    expect(warnings()).toEqual([])
  })

  it('keeps running when FFmpeg cannot be started', async () => {
    const preBuffer = create('-i rtsp://alice:secret-password@camera/private', join(fakeDir, 'missing-ffmpeg'))
    await preBuffer.startPreBuffer()

    await waitFor(() => warnings().some(message => message.includes('FFmpeg could not be started')))
    expect(JSON.stringify(warnings())).not.toContain('secret-password')
  })

  it('stops for good: kills FFmpeg and does not restart', async () => {
    const preBuffer = create()
    const session = await preBuffer.startPreBuffer()

    preBuffer.stop()

    await session.process.exited
    expect(warnings()).toEqual([])
    expect(preBuffer.ready).toBe(false)
  })

  it('starts again after it was stopped', async () => {
    env.FAKE_FFMPEG_MODE = 'stream'
    const preBuffer = create()
    await preBuffer.startPreBuffer()
    await waitFor(() => preBuffer.ready)

    preBuffer.stop()
    expect(preBuffer.ready).toBe(false)
    await preBuffer.startPreBuffer()

    await waitFor(() => preBuffer.ready)
    expect(warnings()).toEqual([])
  })

  it('ends the recordings reading from it when it stops', async () => {
    env.FAKE_FFMPEG_MODE = 'stream'
    const preBuffer = create()
    await preBuffer.startPreBuffer()
    await waitFor(() => preBuffer.ready)

    const recording = new PassThrough()
    let received = 0
    recording.on('data', (data: Buffer) => {
      received += data.length
    })
    const closed = new Promise(resolve => recording.once('close', resolve))
    preBuffer.feed(recording, 4000)
    await waitFor(() => received > 0)

    preBuffer.stop()

    await closed
  })

  it('sends a recording the header, then the live video', async () => {
    env.FAKE_FFMPEG_MODE = 'stream'
    const preBuffer = create()
    await preBuffer.startPreBuffer()
    await waitFor(() => preBuffer.ready)

    const recording = new PassThrough()
    const types: Array<string> = []
    ;(async () => {
      for await (const atom of parseFragmentedMP4(recording)) {
        types.push(atom.type)
      }
    })().catch(() => {})
    preBuffer.feed(recording, 4000)
    await waitFor(() => types.length >= 6)

    expect(types.slice(0, 4)).toEqual(['ftyp', 'moov', 'moof', 'mdat'])
    recording.destroy()
    // The prebuffer lets go of a recording that ended.
    await waitFor(() => preBuffer.events.listenerCount('atom') === 0)
  })

  describe('buffer size', () => {
    const atom = (type: string) => ({ type, header: Buffer.from(type), data: Buffer.alloc(0), length: 0 })
    // Fragments completed at the given number of milliseconds before now.
    function fill(preBuffer: PreBuffer, now: number, ages: Array<number>): void {
      preBuffer.prebufferFmp4 = ages.flatMap(age => [{ atom: atom('moof'), time: now - age }, { atom: atom('mdat'), time: now - age }])
    }

    it('keeps only what a recording can ask for', () => {
      const preBuffer = create()
      const now = Date.now()
      fill(preBuffer, now, [10000, 8000, 6000, 5000, 4000, 3000, 2000, 1000])
      ;(preBuffer as any).trim(now)

      expect(preBuffer.prebufferFmp4.map(prebuffer => now - prebuffer.time)).toEqual([4000, 4000, 3000, 3000, 2000, 2000, 1000, 1000])
    })

    it('keeps the newest fragment of a camera whose keyframes are far apart', () => {
      const preBuffer = create()
      const now = Date.now()
      fill(preBuffer, now, [14000, 6000])
      ;(preBuffer as any).trim(now)

      expect(preBuffer.prebufferFmp4.map(prebuffer => now - prebuffer.time)).toEqual([6000, 6000])

      // A recording gets that fragment, rather than nothing until the next keyframe.
      preBuffer.ftyp = atom('ftyp')
      preBuffer.moov = atom('moov')
      const recording = new PassThrough()
      const sent: Array<string> = []
      recording.on('data', (data: Buffer) => sent.push(data.toString()))
      preBuffer.feed(recording, 4000)
      expect(sent).toEqual(['ftyp', 'moov', 'moof', 'mdat'])
      recording.destroy()
    })
  })

  describe('newest keyframe, for snapshots', () => {
    const atom = (type: string, data = '') => ({ type, header: Buffer.from(`[${type}]`), data: Buffer.from(data), length: data.length })
    function running(preBuffer: PreBuffer): void {
      ;(preBuffer as any).prebufferSession = { process: { kill: () => {} } }
      preBuffer.ftyp = atom('ftyp')
      preBuffer.moov = atom('moov')
    }

    it('is the newest whole fragment, behind the stream header', () => {
      const preBuffer = create()
      running(preBuffer)
      const now = Date.now()
      const newest = atom('moof', '2')
      preBuffer.prebufferFmp4 = [
        { atom: atom('moof', '1'), time: now - 2000 },
        { atom: atom('mdat', 'a'), time: now - 2000 },
        { atom: newest, time: now - 500 },
        { atom: atom('mdat', 'b'), time: now - 500 },
        // Its video has not arrived yet.
        { atom: atom('moof', '3'), time: now },
      ]
      preBuffer.idrInterval = 1500

      const keyframe = preBuffer.newestKeyframe()!
      expect(keyframe.fragment).toBe(newest)
      expect(keyframe.mp4().toString()).toBe('[ftyp][moov][moof]2[mdat]b')
      // Written out when the next keyframe came, one keyframe interval after its own.
      expect(keyframe.time).toBe(now - 2000)
    })

    it('is as old as the run while there is only one fragment', () => {
      const preBuffer = create()
      running(preBuffer)
      ;(preBuffer as any).startTime = 1000
      preBuffer.prebufferFmp4 = [{ atom: atom('moof'), time: 5000 }, { atom: atom('mdat'), time: 5000 }]

      expect(preBuffer.newestKeyframe()!.time).toBe(1000)
    })

    it('is not there before the first fragment, or while the prebuffer is stopped', () => {
      const preBuffer = create()
      expect(preBuffer.newestKeyframe()).toBeUndefined()
      running(preBuffer)
      expect(preBuffer.newestKeyframe()).toBeUndefined()
      preBuffer.prebufferFmp4 = [{ atom: atom('moof'), time: 5000 }]
      expect(preBuffer.newestKeyframe()).toBeUndefined()
    })
  })

  it('ends a recording at once when it has no video to give', async () => {
    const preBuffer = create()
    await preBuffer.startPreBuffer()

    const recording = new PassThrough()
    preBuffer.feed(recording, 4000)

    expect(recording.destroyed).toBe(true)
  })

  it('ignores the progress lines when it says why FFmpeg stopped', async () => {
    env.FAKE_FFMPEG_MODE = 'exit'
    const preBuffer = create()
    await preBuffer.startPreBuffer()

    await waitFor(() => warnings().length > 0)
    expect(warnings()[0]).toContain('FFmpeg said: Connection to the camera was lost')
    expect(JSON.stringify(vi.mocked(log.debug).mock.calls)).not.toContain('frame=')
  })
})
