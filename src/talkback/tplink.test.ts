import type { FakeMultitrans, FakeMultitransOptions, FakeStreamd, FakeStreamdOptions } from './fakeTplink.test.helper.js'
import type { TalkbackFailure, TalkbackSink } from './sink.js'
import type { TplinkTalkOptions } from './tplink.js'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startFakeMultitrans, startFakeStreamd } from './fakeTplink.test.helper.js'
import { programTables } from './mpegts.js'
import { findTalkReply, obscuredPassword, openMultitransTalkback, openStreamdTalkback } from './tplink.js'

const PASSWORD = 'S3cr@t-hunter2'
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const CNONCE = '5ccc069c403ebaf9f0171e9517f40e41'
// PASSWORD as the older firmware obscures it, from the code the cameras were tested with.
const OBSCURED = 'L14RL89oz31VM8K'

const md5 = (text: string): string => createHash('md5').update(text).digest('hex')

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

/** Waits, a turn of the event loop at a time, until `check` holds; fake timers leave these turns alone. */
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

function expectNoPassword(): void {
  for (const line of output) {
    expect(line).not.toContain(PASSWORD)
    expect(line).not.toContain(encodeURIComponent(PASSWORD))
    expect(line).not.toContain(OBSCURED)
  }
}

/** A frame of 160 bytes that says which it is. */
function numbered(index: number): Buffer {
  return Buffer.alloc(160, index)
}

describe('multitrans', () => {
  async function camera(options: FakeMultitransOptions = {}): Promise<FakeMultitrans> {
    const fake = await startFakeMultitrans({ password: PASSWORD, ...options })
    cameras.push(fake)
    return fake
  }

  function options(fake: FakeMultitrans, extra: Partial<TplinkTalkOptions> = {}): TplinkTalkOptions {
    return {
      host: '127.0.0.1',
      port: fake.port,
      username: 'admin',
      password: PASSWORD,
      uuid: () => UUID,
      debug: message => output.push(message),
      onError: failure => output.push(`${failure.kind}: ${failure.message}`),
      ...extra,
    }
  }

  async function open(fake: FakeMultitrans, extra: Partial<TplinkTalkOptions> = {}): Promise<TalkbackSink> {
    const sink = await openMultitransTalkback(options(fake, extra))
    sinks.push(sink)
    return sink
  }

  it('signs in and asks to talk with the bytes the cameras were tested with', async () => {
    const fake = await camera()
    const sink = await open(fake)
    expect(sink).toMatchObject({ codec: 'PCMA', sampleRate: 8000 })
    const uri = `rtsp://127.0.0.1:${fake.port}/multitrans`
    const [first, second, third] = fake.requests
    expect(first!.text).toBe(`MULTITRANS ${uri} RTSP/1.0\r\nCSeq: 0\r\nX-Client-UUID: ${UUID}\r\n\r\n`)
    const nonce = /nonce="([^"]+)"/.exec(second!.text)![1]!
    const response = md5(`${md5(`admin:TP-LINK IP-Camera:${PASSWORD}`)}:${nonce}:${md5(`MULTITRANS:${uri}`)}`)
    expect(second!.text).toBe(`MULTITRANS ${uri} RTSP/1.0\r\nCSeq: 1\r\n`
      + `Authorization: Digest username="admin", realm="TP-LINK IP-Camera", nonce="${nonce}", uri="${uri}", response="${response}"\r\n`
      + `X-Client-UUID: ${UUID}\r\n\r\n`)
    const json = '{"type":"request","seq":0,"params":{"method":"get","talk":{"mode":"full_duplex"}}}'
    expect(third!.text).toBe(`MULTITRANS ${uri} RTSP/1.0\r\nCSeq: 2\r\nSession: 6B8B4567\r\nContent-Type: application/json\r\nContent-Length: ${json.length}\r\n\r\n${json}`)
    expect(fake.requests).toHaveLength(3)
    expect(fake.requests.every(request => request.connection === 1)).toBe(true)
  })

  it('sends RTP with payload type 8 on channel 1, numbered from 1 and 0, without a marker', async () => {
    const fake = await camera()
    const sink = await open(fake)
    sink.write(Buffer.concat([numbered(1), numbered(2), Buffer.alloc(80, 3)]))
    await fake.until(() => fake.packets.length === 2)
    const ssrc = fake.packets[0]!.data.readUInt32BE(8)
    expect(fake.packets.map(packet => packet.channel)).toEqual([1, 1])
    expect(fake.packets[0]!.data.subarray(0, 8).toString('hex')).toBe('8008000100000000')
    expect(fake.packets[1]!.data.subarray(0, 8).toString('hex')).toBe('80080002000000a0')
    expect(fake.packets[1]!.data.readUInt32BE(8)).toBe(ssrc)
    expect(fake.packets.map(packet => packet.data.subarray(12))).toEqual([numbered(1), numbered(2)])
  })

  it('takes the answer in pieces, and drops what the camera sends while talking', async () => {
    const fake = await camera({ splitReply: true, chatter: true })
    const sink = await open(fake)
    sink.write(numbered(7))
    await fake.until(() => fake.packets.length === 1)
    expect(fake.packets[0]!.data.subarray(12)).toEqual(numbered(7))
  })

  it('gives the Session back as the camera wrote it', async () => {
    const fake = await camera({ session: 'ABCD;timeout=60' })
    await open(fake)
    expect(fake.requests[2]!.headers.session).toBe('ABCD;timeout=60')
  })

  it('fails as auth on a wrong password, after one try', async () => {
    const fake = await camera()
    expect(await failure(openMultitransTalkback(options(fake, { password: 'wrong' })))).toMatchObject({ kind: 'auth', message: 'The camera refused the user name or password.' })
    expect(fake.requests).toHaveLength(2)
    expect(await failure(openMultitransTalkback(options(fake, { username: undefined, password: undefined })))).toMatchObject({ kind: 'auth', message: 'The camera wants a user name and password.' })
  })

  it('fails as unsupported when the camera will not talk', async () => {
    const fake = await camera({ errorCode: -40401 })
    expect(await failure(openMultitransTalkback(options(fake)))).toMatchObject({ kind: 'unsupported', message: `The camera at 127.0.0.1:${fake.port} refused to talk (error -40401).` })
    await fake.until(() => fake.open() === 0)
  })

  it('fails as unsupported on something that is not a camera', async () => {
    const server = createServer((socket) => {
      socket.resume()
      socket.end('<html>Router login</html>\r\n\r\n')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cameras.push({ close: () => new Promise<void>(resolve => server.close(() => resolve())) })
    const port = (server.address() as { port: number }).port
    expect(await failure(openMultitransTalkback({ host: '127.0.0.1', port, username: 'admin', password: PASSWORD }))).toMatchObject({ kind: 'unsupported' })
  })

  it('fails as unreachable when nothing listens', async () => {
    const fake = await camera()
    await fake.close()
    cameras = []
    expect(await failure(openMultitransTalkback(options(fake)))).toMatchObject({ kind: 'unreachable' })
  })

  it('connects again 5 s after a drop, and reports the drop once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const errors: Array<TalkbackFailure> = []
    const sink = await open(fake, { onError: error => errors.push(error) })
    fake.drop()
    await until(() => errors.length === 1)
    expect(errors[0]).toMatchObject({ kind: 'unreachable', message: `The camera at 127.0.0.1:${fake.port} dropped the talk connection; connecting again in 5 s.` })
    await vi.advanceTimersByTimeAsync(4999)
    expect(fake.connections()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await fake.until(() => fake.requests.length === 6)
    await until(() => output.includes(`Talking to 127.0.0.1:${fake.port} again`))
    sink.write(numbered(9))
    await fake.until(() => fake.packets.length === 1)
    expect(fake.packets[0]).toMatchObject({ connection: 2 })
    expect(errors).toHaveLength(1)
  })

  it('keeps only the newest 0.2 s once more than 0.8 s waited', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const sink = await open(fake)
    fake.drop()
    await until(() => output.some(line => line.startsWith('unreachable')))
    // 41 frames: the 41st takes the backlog past 6400 bytes.
    for (let index = 0; index <= 40; index++) {
      sink.write(numbered(index))
    }
    await vi.advanceTimersByTimeAsync(5000)
    await fake.until(() => fake.packets.length === 10)
    await until(() => output.includes(`Talking to 127.0.0.1:${fake.port} again`))
    expect(fake.packets.map(packet => packet.data[12])).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, 40])
  })

  it('keeps trying while the camera will not talk, and stops when it refuses the password', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const errors: Array<TalkbackFailure> = []
    const sink = await open(fake, { onError: error => errors.push(error) })
    fake.refuseAll()
    fake.drop()
    await until(() => errors.length === 1)
    await vi.advanceTimersByTimeAsync(5000)
    await until(() => errors.length === 2)
    expect(errors[1]).toMatchObject({ kind: 'auth' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.connections()).toBe(2)
    sink.write(numbered(1))
    expect(fake.packets).toEqual([])
  })

  it('closes the connection, once however often it is called, and connects no more', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const sink = await open(fake)
    const first = sink.close()
    expect(sink.close()).toBe(first)
    await first
    await fake.until(() => fake.open() === 0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.connections()).toBe(1)
    sink.write(numbered(1))
    expect(fake.packets).toEqual([])
    expect(output.some(line => line.startsWith('unreachable'))).toBe(false)
  })

  it('never shows the password', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const sink = await open(fake)
    sink.write(numbered(1))
    fake.drop()
    await until(() => output.some(line => line.startsWith('unreachable')))
    await vi.advanceTimersByTimeAsync(5000)
    await until(() => output.includes(`Talking to 127.0.0.1:${fake.port} again`))
    await failure(openMultitransTalkback(options(fake, { password: `${PASSWORD}x` })))
    expect(output.length).toBeGreaterThan(5)
    expectNoPassword()
  })
})

describe('talk replies', () => {
  const found = (text: string) => findTalkReply(Buffer.from(text))?.value

  it('finds the error_code and session_id in the first whole object that has one', () => {
    expect(found('--b\r\nContent-Type: application/json\r\n\r\n{"seq":3,"params":{"session_id":"42"},"error_code":0}\r\n')).toEqual({ errorCode: 0, sessionId: '42' })
    expect(found('{"type":"ping"}{"error_code":-1}')).toEqual({ errorCode: -1, sessionId: undefined })
    expect(found('{"a":"}{","error_code":-2}')).toEqual({ errorCode: -2, sessionId: undefined })
  })

  it('counts any error_code of 0 as success', () => {
    expect(found('{"error_code":-1,"result":{"error_code":0}}')?.errorCode).toBe(0)
  })

  it('waits for the whole object', () => {
    expect(found('{"params":{"session_id":"42"},"error_code":0')).toBeUndefined()
    expect(found('no json yet')).toBeUndefined()
  })
})

describe('the obscured password', () => {
  it('comes out as the code the cameras were tested with makes it', () => {
    expect(obscuredPassword('')).toBe('tyWcQbhc9TefbwK')
    expect(obscuredPassword('a')).toBe('WyWcQbhc9TefbwK')
    expect(obscuredPassword('admin')).toBe('WaQ7xbhc9TefbwK')
    expect(obscuredPassword('hunter2')).toBe('zi3tUMbc9TefbwK')
    expect(obscuredPassword('S3cret!pass')).toBe('L14RU8wa8dUfbwK')
    expect(obscuredPassword(PASSWORD)).toBe(OBSCURED)
    expect(obscuredPassword('Pa55word-that-is-much-longer-than-fifteen')).toBe('wH063wiBJ4Ug8DH9MHoimMoCAYUYM7m4AMbwb7UUA')
  })
})

describe('streamd', () => {
  async function camera(options: Partial<FakeStreamdOptions> = {}): Promise<FakeStreamd> {
    const fake = await startFakeStreamd({ obscuredPassword: OBSCURED, ...options })
    cameras.push(fake)
    return fake
  }

  function options(fake: FakeStreamd, extra: Partial<TplinkTalkOptions> = {}): TplinkTalkOptions {
    return {
      host: '127.0.0.1',
      port: fake.port,
      username: 'admin',
      password: PASSWORD,
      cnonce: () => CNONCE,
      debug: message => output.push(message),
      onError: failure => output.push(`${failure.kind}: ${failure.message}`),
      ...extra,
    }
  }

  async function open(fake: FakeStreamd, extra: Partial<TplinkTalkOptions> = {}): Promise<TalkbackSink> {
    const sink = await openStreamdTalkback(options(fake, extra))
    sinks.push(sink)
    return sink
  }

  const head = (port: number, authorization = ''): string => `POST /stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${authorization}Content-Type: multipart/mixed; boundary=--client-stream-boundary--\r\n\r\n`
  const talk = '{"params":{"talk":{"mode":"aec"},"method":"get"},"seq":3,"type":"request"}'

  for (const opaque of [true, false]) {
    it(`reads the challenge, then signs in over the obscured password, ${opaque ? 'with' : 'without'} an opaque`, async () => {
      const fake = await camera({ opaque })
      const sink = await open(fake)
      expect(sink).toMatchObject({ codec: 'PCMA', sampleRate: 8000 })
      expect(fake.posts.map(post => post.connection)).toEqual([1, 2])
      expect(fake.posts[0]!.text).toBe(head(fake.port))
      const nonce = fake.posts[1]!.authorization!.nonce!
      const response = md5(`${md5(`admin:TP-LINK IP-Camera:${OBSCURED}`)}:${nonce}:00000001:${CNONCE}:auth:${md5('POST:/stream')}`)
      const tail = opaque ? ', opaque="64943214654649846565646421", algorithm=MD5' : ''
      expect(fake.posts[1]!.text).toBe(head(fake.port, `Authorization: Digest username="admin", realm="TP-LINK IP-Camera", nonce="${nonce}", uri="/stream", qop=auth, nc=00000001, cnonce="${CNONCE}", response="${response}"${tail}\r\n`))
      // The first connection is dropped once read.
      await fake.until(() => fake.open() === 1)
    })
  }

  it('asks to talk, then sends the program tables, with the session id', async () => {
    const fake = await camera({ sessionId: '1234' })
    await open(fake)
    await fake.until(() => fake.parts.length === 2)
    const tables = programTables()
    expect(fake.streams.get(2)).toEqual(Buffer.concat([
      Buffer.from(`----client-stream-boundary--\r\nContent-Type: application/json\r\nContent-Length: ${talk.length}\r\n\r\n${talk}\r\n`),
      Buffer.from(`----client-stream-boundary--\r\nContent-Type: audio/mp2t\r\nX-If-Encrypt: 0\r\nX-Session-Id: 1234\r\nContent-Length: ${tables.length}\r\n\r\n`),
      tables,
    ]))
  })

  it('sends each 20 ms frame as a part of MPEG-TS, with nothing after its body', async () => {
    const fake = await camera()
    const sink = await open(fake)
    sink.write(Buffer.concat([numbered(5), numbered(6), Buffer.alloc(100, 7)]))
    await fake.until(() => fake.parts.length === 4)
    const [, , first, second] = fake.parts
    for (const [index, part] of [first!, second!].entries()) {
      expect(part.headers).toEqual({ 'content-type': 'audio/mp2t', 'x-if-encrypt': '0', 'x-session-id': '42', 'content-length': '188' })
      expect(part.body).toHaveLength(188)
      // PID 0x100 with the payload start, continuity counting from 0, the frame at the end.
      expect(part.body.subarray(0, 4).toString('hex')).toBe(`4741003${index}`)
      expect(part.body.subarray(28)).toEqual(numbered(5 + index))
    }
    const stream = fake.streams.get(2)!
    expect(stream.subarray(stream.length - 188)).toEqual(second!.body)
  })

  for (const lengthOn200 of ['99999999', '-1', '0']) {
    it(`takes the 200 that starts the stream whatever its Content-Length says (${lengthOn200})`, async () => {
      const fake = await camera({ lengthOn200 })
      const sink = await open(fake)
      sink.write(numbered(3))
      await fake.until(() => fake.parts.length === 3)
      expect(fake.parts[2]!.body.subarray(28)).toEqual(numbered(3))
    })
  }

  it('fails as auth on a wrong password, after one signed-in try', async () => {
    const fake = await camera()
    expect(await failure(openStreamdTalkback(options(fake, { password: 'wrong' })))).toMatchObject({ kind: 'auth', message: 'The camera refused the user name or password.' })
    expect(fake.posts.map(post => post.authorization === undefined)).toEqual([true, false])
  })

  it('fails as unsupported when the camera will not talk', async () => {
    const fake = await camera({ errorCode: -1 })
    expect(await failure(openStreamdTalkback(options(fake)))).toMatchObject({ kind: 'unsupported', message: `The camera at 127.0.0.1:${fake.port} refused to talk (error -1).` })
  })

  it('connects again 5 s after a drop, signing in afresh, and keeps the newest audio', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const errors: Array<TalkbackFailure> = []
    const sink = await open(fake, { onError: error => errors.push(error) })
    fake.drop()
    await until(() => errors.length === 1)
    for (let index = 0; index <= 40; index++) {
      sink.write(numbered(index))
    }
    await vi.advanceTimersByTimeAsync(5000)
    await until(() => output.includes(`Talking to 127.0.0.1:${fake.port} again`))
    await fake.until(() => fake.parts.filter(part => part.connection === 4).length === 12)
    expect(fake.posts.map(post => post.connection)).toEqual([1, 2, 3, 4])
    const audio = fake.parts.filter(part => part.connection === 4).slice(2)
    expect(audio.map(part => part.body[187 - 159])).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, 40])
    expect(errors).toHaveLength(1)
  })

  it('closes once, and connects no more', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const sink = await open(fake)
    const first = sink.close()
    expect(sink.close()).toBe(first)
    await first
    await fake.until(() => fake.open() === 0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.connections()).toBe(2)
  })

  it('never shows the password, or what the firmware makes of it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fake = await camera()
    const sink = await open(fake)
    sink.write(numbered(1))
    fake.refuseAll()
    fake.drop()
    await until(() => output.some(line => line.startsWith('unreachable')))
    await vi.advanceTimersByTimeAsync(5000)
    await until(() => output.some(line => line.startsWith('auth')))
    await failure(openStreamdTalkback(options(fake, { password: 'wrong' })))
    expect(output.length).toBeGreaterThan(5)
    expectNoPassword()
  })
})
