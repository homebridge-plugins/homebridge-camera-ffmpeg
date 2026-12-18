import type { AddressInfo, Socket } from 'node:net'

import type { TalkbackFailure } from '../talkback/sink.js'
import type { Backchannel, BackchannelOptions } from './backchannel.js'
import type { FakeRtspOptions, FakeRtspServer } from './fakeRtspServer.test.helper.js'

import { Buffer } from 'node:buffer'
import { createServer } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { BACKCHANNEL_TAG, openBackchannel, probeBackchannel } from './backchannel.js'
import { startFakeRtspServer } from './fakeRtspServer.test.helper.js'

// A password with @ in it, as the plugin reads in camera addresses.
const PASSWORD = 'S3cr@t-hunter2'

let servers: Array<FakeRtspServer> = []
let sinks: Array<Backchannel> = []
/** Everything the module said: debug lines, reported failures, thrown errors and results. */
let output: Array<string> = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(sinks.map(sink => sink.close()))
  await Promise.all(servers.map(server => server.close()))
  servers = []
  sinks = []
  output = []
})

async function camera(options: FakeRtspOptions = {}): Promise<FakeRtspServer> {
  const server = await startFakeRtspServer({ password: PASSWORD, ...options })
  servers.push(server)
  return server
}

function options(server: FakeRtspServer, extra: Partial<BackchannelOptions> = {}): BackchannelOptions {
  return {
    url: server.url,
    username: 'admin',
    password: PASSWORD,
    debug: message => output.push(message),
    onError: failure => output.push(`${failure.kind}: ${failure.message}`),
    ...extra,
  }
}

async function open(server: FakeRtspServer, extra: Partial<BackchannelOptions> = {}): Promise<Backchannel> {
  const sink = await openBackchannel(options(server, extra))
  sinks.push(sink)
  return sink
}

/**
 * Waits, a turn of the event loop at a time, until `check` holds: socket traffic on 127.0.0.1
 * takes a few turns, and fake timers leave these turns alone.
 */
async function until(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 10_000 && !check(); turn++) {
    await new Promise(resolve => setImmediate(resolve))
  }
  expect(check()).toBe(true)
}

/** How many answers to this method the module has read, by its debug lines. */
function answered(method: string): number {
  return output.filter(line => line.startsWith(`RTSP ${method} to`)).length
}

/** The failure a promise rejects with, kept in the output. */
async function failure(promise: Promise<unknown>): Promise<TalkbackFailure> {
  try {
    await promise
  } catch (error) {
    output.push(String(error), (error as Error).message, (error as Error).stack ?? '', JSON.stringify(error))
    return error as TalkbackFailure
  }
  throw new Error('It did not fail.')
}

/** The ways a password can show: as it is, encoded in an address, and in a Basic header. */
function expectNoPassword(): void {
  const forms = [PASSWORD, encodeURIComponent(PASSWORD), Buffer.from(`admin:${PASSWORD}`).toString('base64')]
  for (const line of output) {
    for (const form of forms) {
      expect(line).not.toContain(form)
    }
  }
}

describe('probing', () => {
  it('finds the backchannel and its codec', async () => {
    const server = await camera()
    const probe = await probeBackchannel(options(server))
    output.push(JSON.stringify(probe))
    expect(probe).toEqual({ supported: true, codec: 'PCMU', payloadType: 0, sampleRate: 8000, control: server.trackUrl })
    const describe = await server.request('DESCRIBE')
    expect(describe.headers.require).toBe(BACKCHANNEL_TAG)
    expect(describe.headers.accept).toBe('application/sdp')
    expect(describe.url).toBe(server.url)
    await server.disconnected()
    expectNoPassword()
  })

  it('prefers PCMU, then PCMA', async () => {
    expect(await probeBackchannel(options(await camera({ codecs: ['PCMA/8000', 'G726-32/8000', 'PCMU/8000'] })))).toMatchObject({ codec: 'PCMU', payloadType: 0 })
    expect(await probeBackchannel(options(await camera({ codecs: ['G726-32/8000', 'PCMA/8000'] })))).toMatchObject({ codec: 'PCMA', payloadType: 8 })
  })

  it('takes a static payload type without an rtpmap', async () => {
    expect(await probeBackchannel(options(await camera({ staticTypes: [8] })))).toMatchObject({ supported: true, codec: 'PCMA', payloadType: 8 })
    expect(await probeBackchannel(options(await camera({ staticTypes: [0] })))).toMatchObject({ supported: true, codec: 'PCMU', payloadType: 0 })
  })

  it('says so when the camera answers 551, with or without Unsupported', async () => {
    expect(await probeBackchannel(options(await camera({ backchannel: false })))).toEqual({ supported: false, reason: 'option-not-supported' })
    expect(await probeBackchannel(options(await camera({ backchannel: false, unsupportedHeader: false })))).toEqual({ supported: false, reason: 'option-not-supported' })
  })

  it('says so when the SDP has no sendonly audio', async () => {
    expect(await probeBackchannel(options(await camera({ noSendonly: true })))).toEqual({ supported: false, reason: 'no-sendonly-audio', codecs: undefined })
  })

  it('says so, and which codecs, when the camera takes only codecs other than G.711', async () => {
    expect(await probeBackchannel(options(await camera({ codecs: ['G726-32/8000', 'PCMU/16000'] })))).toEqual({ supported: false, reason: 'no-g711', codecs: ['G726-32/8000', 'PCMU/16000'] })
  })

  it('fails as unsupported on another refusal, such as a wrong path', async () => {
    const server = await camera({ describeStatus: 404 })
    expect(await failure(probeBackchannel(options(server)))).toMatchObject({ kind: 'unsupported', message: 'The camera refused DESCRIBE (404).' })
  })
})

describe('signing in', () => {
  it('signs in with Basic', async () => {
    const server = await camera({ auth: 'basic' })
    expect(await probeBackchannel(options(server))).toMatchObject({ supported: true })
    expect(server.requests.map(request => [request.method, request.status, request.headers.authorization])).toEqual([['DESCRIBE', 401, undefined], ['DESCRIBE', 200, 'Basic (redacted)']])
  })

  it('signs in with Digest, with and without qop, on every request of the session', async () => {
    for (const digestWithoutQop of [false, true]) {
      const server = await camera({ auth: 'digest', digestWithoutQop })
      const sink = await open(server)
      await sink.close()
      expect(server.requests.map(request => `${request.method} ${request.status}`)).toEqual(['DESCRIBE 401', 'DESCRIBE 200', 'SETUP 200', 'PLAY 200', 'TEARDOWN 200'])
    }
    expectNoPassword()
  })

  it('fails as auth on a wrong password, after one try', async () => {
    const server = await camera({ auth: 'digest' })
    expect(await failure(openBackchannel(options(server, { password: 'wrong' })))).toMatchObject({ kind: 'auth', message: 'The camera refused the user name or password.' })
    expect(server.requests.map(request => request.status)).toEqual([401, 401])
    expect(await failure(probeBackchannel(options(await camera({ auth: 'basic' }), { password: 'wrong' })))).toMatchObject({ kind: 'auth' })
  })

  it('fails as auth when the camera wants a password and has none', async () => {
    const server = await camera({ auth: 'basic' })
    expect(await failure(probeBackchannel({ url: server.url }))).toMatchObject({ kind: 'auth', message: 'The camera wants a user name and password.' })
  })

  it('takes the user name and password from the address, and keeps them out of request lines', async () => {
    const server = await camera({ auth: 'digest' })
    const url = server.url.replace('rtsp://', `rtsp://admin:${PASSWORD}@`)
    const sink = await open(server, { url, username: undefined, password: undefined })
    sink.write(Buffer.alloc(160))
    await sink.close()
    expect(server.requests.map(request => request.status)).toEqual([401, 200, 200, 200, 200])
    for (const request of server.requests) {
      expect(request.url).not.toContain('@')
      expect(request.url).not.toContain('admin')
    }
    expectNoPassword()
  })
})

describe('opening', () => {
  it('sets up the sendonly track over TCP, then plays, with the Require header', async () => {
    const server = await camera()
    const sink = await open(server)
    expect(sink).toMatchObject({ codec: 'PCMU', sampleRate: 8000, payloadType: 0 })
    const setup = await server.request('SETUP')
    expect(setup).toMatchObject({ url: server.trackUrl, status: 200 })
    expect(setup.headers.transport).toBe('RTP/AVP/TCP;unicast;interleaved=0-1')
    expect(setup.headers.require).toBe(BACKCHANNEL_TAG)
    const play = await server.request('PLAY')
    expect(play.headers).toMatchObject({ session: 'F4K3535510N', require: BACKCHANNEL_TAG })
  })

  it('resolves relative control addresses against Content-Base, or else the address', async () => {
    for (const contentBase of [true, false]) {
      const server = await camera({ control: 'relative', contentBase })
      const probe = await probeBackchannel(options(server))
      expect(probe).toMatchObject({ supported: true, control: server.trackUrl })
      await open(server)
      expect((await server.request('SETUP')).status).toBe(200)
    }
  })

  it('fails as unsupported on a camera without a backchannel', async () => {
    const server = await camera({ backchannel: false })
    expect(await failure(openBackchannel(options(server)))).toMatchObject({ kind: 'unsupported', message: 'The camera has no audio backchannel (551 Option not supported).' })
  })

  it('fails as unreachable when nothing listens', async () => {
    const server = await camera()
    await server.close()
    servers = []
    expect(await failure(openBackchannel(options(server)))).toMatchObject({ kind: 'unreachable', message: `Nothing answered at 127.0.0.1:${server.port} (ECONNREFUSED).` })
  })

  it('fails as a timeout when the camera does not answer', async () => {
    const quiet: Array<Socket> = []
    const listener = createServer(socket => quiet.push(socket))
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
    const port = (listener.address() as AddressInfo).port
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const opening = openBackchannel({ url: `rtsp://admin:${PASSWORD}@127.0.0.1:${port}/s`, timeoutMs: 3000 })
      const failed = failure(opening)
      await until(() => quiet.length === 1)
      await vi.advanceTimersByTimeAsync(3000)
      expect(await failed).toMatchObject({ kind: 'timeout', message: `The camera at 127.0.0.1:${port} did not answer DESCRIBE.` })
      expectNoPassword()
    } finally {
      for (const socket of quiet) {
        socket.destroy()
      }
      await new Promise<void>(resolve => listener.close(() => resolve()))
    }
  })

  it('sends nothing before PLAY is answered', async () => {
    const server = await camera({ holdPlay: true })
    const opened = vi.fn()
    const opening = openBackchannel(options(server)).then((sink) => {
      sinks.push(sink)
      opened()
      return sink
    })
    await server.request('PLAY')
    expect(opened).not.toHaveBeenCalled()
    expect(server.packets).toEqual([])
    server.releasePlay()
    const sink = await opening
    sink.write(Buffer.alloc(480, 0xFF))
    await server.received(3)
    expect(server.packets.every(packet => packet.afterPlay)).toBe(true)
  })
})

describe('audio', () => {
  it('sends 160-byte RTP packets in order, on the channel the camera gave', async () => {
    const server = await camera({ codecs: ['PCMA/8000'], channels: [2, 3] })
    const sink = await open(server)
    const audio = Buffer.from(Array.from({ length: 500 }, (_, index) => index & 0xFF))
    // In uneven chunks; 20 bytes are left over, less than a frame.
    for (let at = 0; at < audio.length; at += 37) {
      sink.write(audio.subarray(at, at + 37))
    }
    await server.received(3)
    expect(server.packets).toHaveLength(3)
    const [first, second, third] = server.packets.map(packet => packet.data)
    for (const [index, packet] of server.packets.entries()) {
      expect(packet.channel).toBe(2)
      expect(packet.data).toHaveLength(172)
      expect(packet.data[0]).toBe(0x80)
      expect(packet.data[1]! & 0x7F).toBe(8)
      expect(packet.data.subarray(12)).toEqual(audio.subarray(index * 160, index * 160 + 160))
    }
    // The marker on the first packet only.
    expect([first![1]! >> 7, second![1]! >> 7, third![1]! >> 7]).toEqual([1, 0, 0])
    expect(second!.readUInt16BE(2)).toBe((first!.readUInt16BE(2) + 1) & 0xFFFF)
    expect(third!.readUInt16BE(2)).toBe((first!.readUInt16BE(2) + 2) & 0xFFFF)
    expect(second!.readUInt32BE(4)).toBe((first!.readUInt32BE(4) + 160) % 2 ** 32)
    expect(third!.readUInt32BE(4)).toBe((first!.readUInt32BE(4) + 320) % 2 ** 32)
    expect(new Set(server.packets.map(packet => packet.data.readUInt32BE(8))).size).toBe(1)
  })

  it('reads answers that come in one chunk with interleaved RTCP', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const server = await camera({ rtcpWithAnswers: true })
    const sink = await open(server)
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await server.request('GET_PARAMETER')).status).toBe(200)
    sink.write(Buffer.alloc(160))
    await server.received(1)
    await sink.close()
    expect((await server.request('TEARDOWN')).status).toBe(200)
    // No failure: the close was clean.
    expect(output.filter(line => line.startsWith('unreachable'))).toEqual([])
  })
})

describe('keepalive', () => {
  it('sends GET_PARAMETER with the session every half timeout', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const server = await camera({ sessionTimeout: 10 })
    await open(server)
    await vi.advanceTimersByTimeAsync(4999)
    expect(server.requests.filter(request => request.method === 'GET_PARAMETER')).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    const first = await server.request('GET_PARAMETER')
    expect(first.headers.session).toBe('F4K3535510N')
    await until(() => answered('GET_PARAMETER') === 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect((await server.request('GET_PARAMETER', 2)).status).toBe(200)
  })

  it('takes 60 s when the camera gives no timeout', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const server = await camera({ sessionTimeout: null })
    await open(server)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(server.requests.some(request => request.method === 'GET_PARAMETER')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await server.request('GET_PARAMETER')
  })

  for (const status of [405, 501] as const) {
    it(`switches to OPTIONS when GET_PARAMETER gets ${status}`, async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      const server = await camera({ getParameter: status })
      await open(server)
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await server.request('GET_PARAMETER')).status).toBe(status)
      // At once, then on every later round.
      expect((await server.request('OPTIONS')).headers.session).toBe('F4K3535510N')
      await until(() => answered('OPTIONS') === 1)
      await vi.advanceTimersByTimeAsync(30_000)
      await server.request('OPTIONS', 2)
      expect(server.requests.filter(request => request.method === 'GET_PARAMETER')).toHaveLength(1)
    })
  }

  it('keeps going when a keepalive goes unanswered', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const server = await camera({ getParameter: 'silent' })
    const sink = await open(server)
    await vi.advanceTimersByTimeAsync(30_000)
    await server.request('GET_PARAMETER')
    await vi.advanceTimersByTimeAsync(30_000)
    await server.request('GET_PARAMETER', 2)
    sink.write(Buffer.alloc(160))
    await server.received(1)
    expect(output.some(line => line.startsWith('unreachable'))).toBe(false)
  })
})

describe('closing', () => {
  it('takes a late answer to a keepalive for nothing else', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const server = await camera({ lateGetParameter: true })
    const sink = await open(server)
    await vi.advanceTimersByTimeAsync(30_000)
    await server.request('GET_PARAMETER')
    await vi.advanceTimersByTimeAsync(5000)
    await until(() => output.some(line => line.startsWith('RTSP keepalive:')))
    await sink.close()
    // The camera sent GET_PARAMETER's 501 just before TEARDOWN's 200.
    expect((await server.request('TEARDOWN')).status).toBe(200)
    expect(output.filter(line => line.startsWith('RTSP TEARDOWN to'))).toEqual([`RTSP TEARDOWN to 127.0.0.1:${server.port}: 200`])
  })

  it('sends TEARDOWN with the session and the tag, once however often it is called', async () => {
    const server = await camera()
    const sink = await open(server)
    const first = sink.close()
    expect(sink.close()).toBe(first)
    await first
    const teardown = await server.request('TEARDOWN')
    expect(teardown.headers).toMatchObject({ session: 'F4K3535510N', require: BACKCHANNEL_TAG })
    expect(server.requests.filter(request => request.method === 'TEARDOWN')).toHaveLength(1)
    await server.disconnected()
    // Writing after close does nothing.
    sink.write(Buffer.alloc(320))
    expect(server.packets).toEqual([])
  })

  it('stops waiting for TEARDOWN\'s answer after a second', async () => {
    const server = await camera({ silentTeardown: true })
    const sink = await open(server)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const closing = sink.close()
    const closed = vi.fn()
    void closing.then(closed)
    await server.request('TEARDOWN')
    await vi.advanceTimersByTimeAsync(999)
    expect(closed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(closing).resolves.toBeUndefined()
    await server.disconnected()
  })

  it('reports a dropped connection once, then ignores writes', async () => {
    const server = await camera()
    const errors: Array<TalkbackFailure> = []
    const sink = await open(server, { onError: error => errors.push(error) })
    server.drop()
    await until(() => errors.length > 0)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ kind: 'unreachable', message: `The camera at 127.0.0.1:${server.port} closed the talk connection.` })
    sink.write(Buffer.alloc(1600))
    await sink.close()
    expect(server.packets).toEqual([])
    expect(server.requests.some(request => request.method === 'TEARDOWN')).toBe(false)
    expect(errors).toHaveLength(1)
  })
})

describe('credentials', () => {
  it('never show in debug lines, failures or results', async () => {
    for (const auth of ['basic', 'digest'] as const) {
      const server = await camera({ auth })
      output.push(JSON.stringify(await probeBackchannel(options(server))))
      const sink = await open(server)
      sink.write(Buffer.alloc(320))
      await server.received(2)
      server.drop()
      await until(() => output.some(line => line.startsWith('unreachable')))
      await failure(openBackchannel(options(server, { password: `${PASSWORD}x` })))
      await failure(openBackchannel({ ...options(server), url: server.url.replace('rtsp://', `rtsp://admin:${encodeURIComponent(PASSWORD)}x@`), password: undefined }))
    }
    expect(output.length).toBeGreaterThan(10)
    expectNoPassword()
  })
})
