import type { AddressInfo, Socket } from 'node:net'

import type { FakeHikvision, FakeHikvisionOptions } from './fakeHikvision.test.helper.js'
import type { HikvisionTalkOptions } from './hikvision.js'
import type { TalkbackFailure, TalkbackSink } from './sink.js'

import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startFakeHikvision } from './fakeHikvision.test.helper.js'
import { openHikvisionTalkback } from './hikvision.js'

const PASSWORD = 'S3cr@t-hunter2'
const BASIC = Buffer.from(`admin:${PASSWORD}`).toString('base64')
const CHANNEL = '/ISAPI/System/TwoWayAudio/channels/1'

let cameras: Array<{ close: () => Promise<void> }> = []
let sinks: Array<TalkbackSink> = []
let output: Array<string> = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(sinks.map(sink => sink.close()))
  await Promise.all(cameras.map(camera => camera.close()))
  cameras = []
  sinks = []
  output = []
})

async function until(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 10_000 && !check(); turn++) {
    await new Promise(resolve => setImmediate(resolve))
  }
  expect(check()).toBe(true)
}

async function failure(promise: Promise<unknown>): Promise<TalkbackFailure> {
  try {
    await promise
  } catch (error) {
    output.push(String(error), (error as Error).message, (error as Error).stack ?? '', JSON.stringify(error))
    return error as TalkbackFailure
  }
  throw new Error('It did not fail.')
}

async function camera(options: FakeHikvisionOptions = {}): Promise<FakeHikvision> {
  const fake = await startFakeHikvision({ password: PASSWORD, ...options })
  cameras.push(fake)
  return fake
}

function options(fake: FakeHikvision, extra: Partial<HikvisionTalkOptions> = {}): HikvisionTalkOptions {
  return {
    host: '127.0.0.1',
    port: fake.port,
    username: 'admin',
    password: PASSWORD,
    debug: message => output.push(message),
    onError: failure => output.push(`${failure.kind}: ${failure.message}`),
    ...extra,
  }
}

async function open(fake: FakeHikvision, extra: Partial<HikvisionTalkOptions> = {}): Promise<TalkbackSink> {
  const sink = await openHikvisionTalkback(options(fake, extra))
  sinks.push(sink)
  return sink
}

const steps = (fake: FakeHikvision): Array<string> => fake.requests.map(request => `${request.method} ${request.path.replace(CHANNEL, '')} ${request.status ?? '-'}`)

describe('opening', () => {
  it('reads the codec, opens, then sends the audio request as FFmpeg would', async () => {
    const fake = await camera()
    const sink = await open(fake)
    expect(sink).toMatchObject({ codec: 'PCMU', sampleRate: 8000 })
    await fake.until(() => fake.audioHeads.length === 1)
    expect(steps(fake)).toEqual(['GET  401', 'GET  200', 'PUT /open 401', 'PUT /open 200', 'PUT /audioData 0'])
    expect(fake.requests.slice(0, 4).map(request => request.headers.authorization)).toEqual([undefined, 'Digest (redacted)', undefined, 'Digest (redacted)'])
    expect(fake.audioHeads[0]).toBe(`PUT ${CHANNEL}/audioData HTTP/1.1\r\nUser-Agent: homebridge-camera-ffmpeg\r\nAccept: */*\r\nConnection: close\r\n`
      + `Host: 127.0.0.1:${fake.port}\r\nAuthorization: Basic ${BASIC}\r\n\r\n`)
  })

  it('puts the session id the camera gave on the audio address', async () => {
    const fake = await camera({ sessionId: '3a9f2c' })
    await open(fake)
    await fake.until(() => fake.audioHeads.length === 1)
    expect(fake.audioHeads[0]).toMatch(new RegExp(`^PUT ${CHANNEL}/audioData\\?sessionId=3a9f2c HTTP/1\\.1\\r\\n`))
  })

  it('takes the codec the camera names, and PCMU when it will not say', async () => {
    expect((await open(await camera({ codec: 'G.711alaw' }))).codec).toBe('PCMA')
    expect((await open(await camera({ codec: 'G.711ulaw' }))).codec).toBe('PCMU')
    const quiet = await camera({ codec: null })
    expect((await open(quiet)).codec).toBe('PCMU')
    expect(steps(quiet).slice(0, 2)).toEqual(['GET  401', 'GET  404'])
  })

  it('fails as unsupported for another codec, without opening', async () => {
    const fake = await camera({ codec: 'G.726' })
    expect(await failure(openHikvisionTalkback(options(fake)))).toMatchObject({ kind: 'unsupported', message: `The camera at 127.0.0.1:${fake.port} talks in G.726, not in G.711.` })
    expect(steps(fake)).toEqual(['GET  401', 'GET  200'])
  })

  it('fails as auth on a wrong password, after one try', async () => {
    const fake = await camera()
    expect(await failure(openHikvisionTalkback(options(fake, { password: 'wrong' })))).toMatchObject({ kind: 'auth', message: 'The camera refused the user name or password.' })
    expect(steps(fake)).toEqual(['GET  401', 'GET  401'])
  })

  it('closes a session left open, and opens again once', async () => {
    const fake = await camera({ busyOpens: 1 })
    await open(fake)
    await fake.until(() => fake.audioHeads.length === 1)
    expect(steps(fake).slice(2)).toEqual(['PUT /open 401', 'PUT /open 403', 'PUT /close 401', 'PUT /close 200', 'PUT /open 401', 'PUT /open 200', 'PUT /audioData 0'])
  })

  it('fails as unsupported when the channel stays busy', async () => {
    const fake = await camera({ busyOpens: 2 })
    expect(await failure(openHikvisionTalkback(options(fake)))).toMatchObject({ kind: 'unsupported', message: `The camera at 127.0.0.1:${fake.port} refused to open two-way audio (403).` })
  })

  it('fails as unreachable when nothing listens', async () => {
    const fake = await camera()
    await fake.close()
    cameras = []
    expect(await failure(openHikvisionTalkback(options(fake)))).toMatchObject({ kind: 'unreachable', message: `Nothing answered at 127.0.0.1:${fake.port} (ECONNREFUSED).` })
  })

  it('fails as a timeout when the camera does not answer', async () => {
    const quiet: Array<Socket> = []
    const listener = createServer(socket => quiet.push(socket))
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
    const port = (listener.address() as AddressInfo).port
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const failed = failure(openHikvisionTalkback({ host: '127.0.0.1', port, username: 'admin', password: PASSWORD }))
      await until(() => quiet.length === 1)
      await vi.advanceTimersByTimeAsync(5000)
      expect(await failed).toMatchObject({ kind: 'timeout', message: `The camera did not answer at 127.0.0.1:${port}.` })
    } finally {
      for (const socket of quiet) {
        socket.destroy()
      }
      await new Promise<void>(resolve => listener.close(() => resolve()))
    }
  })
})

describe('audio', () => {
  it('sends the raw G.711 in whole 20 ms frames', async () => {
    const fake = await camera()
    const sink = await open(fake)
    const audio = Buffer.from(Array.from({ length: 400 }, (_, index) => index & 0xFF))
    sink.write(audio.subarray(0, 250))
    sink.write(audio.subarray(250))
    await fake.until(() => fake.audio[0]?.length === 320)
    expect(fake.audio[0]).toEqual(audio.subarray(0, 320))
  })

  it('keeps only the newest audio while the camera takes none', async () => {
    const fake = await camera()
    const sink = await open(fake)
    await fake.until(() => fake.audio.length === 1)
    fake.pause()
    // More than any socket buffers: 24 MB of numbered frames.
    const frames = 150_000
    const frame = (index: number): Buffer => {
      const bytes = Buffer.alloc(160)
      bytes.writeUInt32BE(index)
      return bytes
    }
    for (let index = 0; index < frames; index++) {
      sink.write(frame(index))
    }
    fake.resume()
    const last = frame(frames - 1)
    await fake.until(() => fake.audio[0]!.subarray(-160).equals(last))
    const received = fake.audio[0]!
    expect(received.length % 160).toBe(0)
    expect(received.length).toBeLessThan(frames * 160)
    const numbers = Array.from({ length: received.length / 160 }, (_, index) => received.readUInt32BE(index * 160))
    expect(numbers[0]).toBe(0)
    // In order, with one gap where the oldest waiting audio was dropped.
    const gaps = numbers.slice(1).filter((number, index) => number !== numbers[index]! + 1)
    expect(gaps).toHaveLength(1)
    // What was left: at most 0.8 s, at least 0.2 s.
    const tail = numbers.length - numbers.indexOf(gaps[0]!)
    expect(tail).toBeGreaterThanOrEqual(10)
    expect(tail).toBeLessThanOrEqual(40)
  }, 30_000)
})

describe('closing', () => {
  it('ends the audio, then closes the session with Digest, once however often it is called', async () => {
    const fake = await camera()
    const sink = await open(fake)
    await fake.until(() => fake.audio.length === 1)
    const first = sink.close()
    expect(sink.close()).toBe(first)
    await first
    expect(steps(fake).slice(-2)).toEqual(['PUT /close 401', 'PUT /close 200'])
    sink.write(Buffer.alloc(320))
    expect(fake.audio[0]).toHaveLength(0)
    expect(output.some(line => /^(?:unreachable|auth|unsupported):/.test(line))).toBe(false)
  })

  it('closes the session once when the audio connection drops, and reports it once', async () => {
    const fake = await camera()
    const errors: Array<TalkbackFailure> = []
    const sink = await open(fake, { onError: error => errors.push(error) })
    await fake.until(() => fake.audio.length === 1)
    fake.dropAudio()
    await fake.until(() => fake.requests.filter(request => request.path.endsWith('/close') && request.status === 200).length === 1)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ kind: 'unreachable', message: `The camera at 127.0.0.1:${fake.port} ended the talk connection.` })
    await sink.close()
    sink.write(Buffer.alloc(320))
    expect(fake.requests.filter(request => request.path.endsWith('/close'))).toHaveLength(2)
    expect(errors).toHaveLength(1)
  })

  it('reports a camera that refuses Basic for audio, and closes the session', async () => {
    const fake = await camera({ digestOnly: true })
    const errors: Array<TalkbackFailure> = []
    const sink = await open(fake, { onError: error => errors.push(error) })
    await fake.until(() => fake.requests.filter(request => request.path.endsWith('/close') && request.status === 200).length === 1)
    expect(errors.map(error => [error.kind, error.message])).toEqual([['auth', 'The camera refused the user name or password for audio (Basic).']])
    await sink.close()
    expect(fake.requests.filter(request => request.path.endsWith('/close'))).toHaveLength(2)
  })
})

describe('https', () => {
  let openssl = true
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' })
  } catch {
    openssl = false
  }

  it.skipIf(!openssl)('talks over TLS to a camera with a certificate of its own', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'talkback-'))
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', join(folder, 'key.pem'), '-out', join(folder, 'cert.pem')], { stdio: 'ignore' })
      const fake = await camera({ tls: { key: readFileSync(join(folder, 'key.pem'), 'utf8'), cert: readFileSync(join(folder, 'cert.pem'), 'utf8') }, codec: 'G.711alaw' })
      const sink = await open(fake, { https: true })
      expect(sink.codec).toBe('PCMA')
      sink.write(Buffer.alloc(160, 0xD5))
      await fake.until(() => fake.audio[0]?.length === 160)
      await sink.close()
      expect(steps(fake).slice(-2)).toEqual(['PUT /close 401', 'PUT /close 200'])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('credentials', () => {
  it('never show in debug lines or failures', async () => {
    const fake = await camera({ sessionId: 'abc' })
    const sink = await open(fake)
    sink.write(Buffer.alloc(320))
    await fake.until(() => fake.audio[0]?.length === 320)
    fake.dropAudio()
    await until(() => output.some(line => line.startsWith('unreachable')))
    await sink.close()
    await failure(openHikvisionTalkback(options(fake, { password: 'wrong' })))
    await open(await camera({ digestOnly: true }))
    await until(() => output.some(line => line.startsWith('auth')))
    expect(output.length).toBeGreaterThan(8)
    for (const line of output) {
      expect(line).not.toContain(PASSWORD)
      expect(line).not.toContain(BASIC)
      expect(line).not.toContain(encodeURIComponent(PASSWORD))
    }
  })
})
