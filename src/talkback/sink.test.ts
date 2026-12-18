import type { AddressInfo, Server, Socket } from 'node:net'

import type { Found } from './socket.js'

import { Buffer } from 'node:buffer'
import { createServer } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { G711Framer, TALKBACK, TalkbackFailure } from './sink.js'
import { connectTo, hostPort, socketFailure, SocketInput } from './socket.js'

/** Bytes 0, 1, 2 … so that which ones were kept shows. */
function counting(length: number, from = 0): Buffer {
  return Buffer.from(Array.from({ length }, (_, index) => (from + index) & 0xFF))
}

describe('the G.711 framer', () => {
  it('cuts any chunk sizes into 160-byte frames and keeps the rest', () => {
    const framer = new G711Framer()
    framer.push(counting(100))
    expect(framer.take()).toBeUndefined()
    framer.push(counting(250, 100))
    const first = framer.take()!
    const second = framer.take()!
    expect(first).toEqual(counting(160))
    expect(second).toEqual(counting(160, 160))
    expect(framer.take()).toBeUndefined()
    expect(framer.length).toBe(30)
  })

  it('copies what it is given, so the caller may reuse its buffer', () => {
    const framer = new G711Framer()
    const chunk = Buffer.alloc(160, 7)
    framer.push(chunk)
    chunk.fill(0)
    expect(framer.take()).toEqual(Buffer.alloc(160, 7))
  })

  it('keeps 0.8 s of backlog, then cuts it to the newest 0.2 s', () => {
    const framer = new G711Framer()
    framer.push(counting(TALKBACK.maxBacklogBytes))
    expect(framer.length).toBe(6400)
    expect(framer.dropped).toBe(0)
    framer.push(counting(10, 6400))
    expect(framer.length).toBe(1600)
    expect(framer.dropped).toBe(6410 - 1600)
    // The newest audio is what is left.
    expect(framer.take()).toEqual(counting(160, 6410 - 1600))
  })

  it('clear() drops everything', () => {
    const framer = new G711Framer()
    framer.push(counting(500))
    framer.clear()
    expect(framer.length).toBe(0)
    expect(framer.take()).toBeUndefined()
  })
})

describe('failures', () => {
  it('names its kind', () => {
    const failure = new TalkbackFailure('auth', 'The camera refused the user name or password.')
    expect(failure).toBeInstanceOf(Error)
    expect(failure.name).toBe('TalkbackFailure')
    expect(failure.kind).toBe('auth')
  })

  it('turns socket errors into failures without their text', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.9:554 rtsp://admin:hunter2@10.0.0.9'), { code: 'ECONNREFUSED' })
    expect(socketFailure(refused, '10.0.0.9:554')).toMatchObject({ kind: 'unreachable', message: 'Nothing answered at 10.0.0.9:554 (ECONNREFUSED).' })
    expect(socketFailure(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), 'h:1')).toMatchObject({ kind: 'timeout' })
    const own = new TalkbackFailure('auth', 'no')
    expect(socketFailure(own, 'h:1')).toBe(own)
  })

  it('writes IPv6 hosts in brackets', () => {
    expect(hostPort('fe80::1', 554)).toBe('[fe80::1]:554')
    expect(hostPort('[fe80::1]', 554)).toBe('[fe80::1]:554')
    expect(hostPort('192.168.1.20', 8800)).toBe('192.168.1.20:8800')
  })
})

describe('connections', () => {
  let server: Server | undefined
  const sockets: Array<Socket> = []

  afterEach(async () => {
    vi.useRealTimers()
    for (const socket of sockets.splice(0)) {
      socket.destroy()
    }
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()))
    server = undefined
  })

  /** A listener that hands each connection to `onSocket`. */
  async function listen(onSocket: (socket: Socket) => void = () => {}): Promise<number> {
    server = createServer((socket) => {
      sockets.push(socket)
      socket.on('error', () => {})
      onSocket(socket)
    })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    return (server.address() as AddressInfo).port
  }

  async function closedPort(): Promise<number> {
    const port = await listen()
    await new Promise<void>(resolve => server!.close(() => resolve()))
    server = undefined
    return port
  }

  const line: (buffer: Buffer) => Found<string> = (buffer) => {
    const end = buffer.indexOf('\n')
    return end < 0 ? undefined : { value: buffer.subarray(0, end).toString(), used: end + 1 }
  }

  it('finds an answer that arrives in pieces, and keeps what follows it', async () => {
    const port = await listen((socket) => {
      socket.write('hel')
      setImmediate(() => socket.write('lo\nworld\n'))
    })
    const socket = await connectTo({ host: '127.0.0.1', port, timeoutMs: 1000 })
    sockets.push(socket)
    const input = new SocketInput(socket, `127.0.0.1:${port}`, 1000)
    await expect(input.wait(line, 'a line')).resolves.toBe('hello')
    await expect(input.wait(line, 'a line')).resolves.toBe('world')
  })

  it('fails as unreachable on a port nothing listens on', async () => {
    const port = await closedPort()
    await expect(connectTo({ host: '127.0.0.1', port, timeoutMs: 1000 })).rejects.toMatchObject({ kind: 'unreachable', message: `Nothing answered at 127.0.0.1:${port} (ECONNREFUSED).` })
  })

  it('fails as unreachable when the camera hangs up during a wait', async () => {
    const port = await listen(socket => setImmediate(() => socket.end()))
    const socket = await connectTo({ host: '127.0.0.1', port, timeoutMs: 1000 })
    const input = new SocketInput(socket, `127.0.0.1:${port}`, 1000)
    await expect(input.wait(line, 'a line')).rejects.toMatchObject({ kind: 'unreachable', message: `The camera at 127.0.0.1:${port} closed the connection.` })
  })

  it('fails as a timeout when the camera stays silent', async () => {
    const port = await listen()
    const socket = await connectTo({ host: '127.0.0.1', port, timeoutMs: 1000 })
    sockets.push(socket)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const input = new SocketInput(socket, `127.0.0.1:${port}`, 3000)
    const waiting = input.wait(line, 'the sign-in')
    const settled = vi.fn()
    waiting.catch(settled)
    await vi.advanceTimersByTimeAsync(2999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(waiting).rejects.toMatchObject({ kind: 'timeout', message: `The camera at 127.0.0.1:${port} did not answer the sign-in.` })
  })

  it('gives up on a camera that sends far more than a handshake', async () => {
    const port = await listen(socket => socket.write(Buffer.alloc(70 * 1024, 0x41)))
    const socket = await connectTo({ host: '127.0.0.1', port, timeoutMs: 1000 })
    const input = new SocketInput(socket, `127.0.0.1:${port}`, 1000)
    await expect(input.wait(line, 'a line')).rejects.toMatchObject({ kind: 'unsupported' })
  })

  it('drops what arrives once told to ignore it', async () => {
    let send: ((text: string) => void) | undefined
    const port = await listen(socket => (send = text => socket.write(text)))
    const socket = await connectTo({ host: '127.0.0.1', port, timeoutMs: 1000 })
    sockets.push(socket)
    const input = new SocketInput(socket, `127.0.0.1:${port}`, 1000)
    await vi.waitFor(() => expect(send).toBeDefined())
    send!('first\n')
    await expect(input.wait(line, 'a line')).resolves.toBe('first')
    input.ignore()
    const arrived = new Promise(resolve => socket.once('data', resolve))
    send!('second\n')
    await arrived
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const waiting = input.wait(line, 'a line')
    waiting.catch(() => {})
    await vi.advanceTimersByTimeAsync(1000)
    await expect(waiting).rejects.toMatchObject({ kind: 'timeout' })
  })
})
