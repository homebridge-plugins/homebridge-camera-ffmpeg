/**
 * Pretend TP-Link cameras for the talk-back tests, on 127.0.0.1. Each checks Digest itself, with
 * its own hashing, so that it does not trust the code it tests, and records what it was sent.
 *
 * Test-only: the package leaves out every *.test.* file.
 */
import type { AddressInfo, Socket } from 'node:net'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'

function md5(text: string): string {
  return createHash('md5').update(text).digest('hex')
}

function digestParts(header: string): Record<string, string> {
  const parts: Record<string, string> = {}
  for (const match of header.replace(/^Digest\s+/i, '').matchAll(/(\w+)=(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g)) {
    parts[match[1]!] = (match[2] ?? match[3] ?? '').replace(/\\(.)/g, '$1')
  }
  return parts
}

/** What a pretend camera was sent: each request's text, with the audio apart. */
export interface FakeTplinkRequest {
  /** The connection it came on, from 1. */
  connection: number
  /** The whole request, head and body, as sent. */
  text: string
  headers: Record<string, string>
  body: string
}

/** Waiting on what the pretend camera records, without timers. */
class Waiters {
  private readonly list: Array<() => boolean> = []

  until(done: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const check = (): boolean => {
        if (done()) {
          resolve()
          return true
        }
        return false
      }
      if (!check()) {
        this.list.push(check)
      }
    })
  }

  notify(): void {
    for (const check of this.list) {
      if (check()) {
        this.list.splice(this.list.indexOf(check), 1)
      }
    }
  }
}

/** A server on 127.0.0.1 that counts its connections and can cut them. */
async function listen(onSocket: (socket: Socket, connection: number) => void, waiters: Waiters) {
  const sockets = new Set<Socket>()
  let count = 0
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => {
      sockets.delete(socket)
      waiters.notify()
    })
    count++
    waiters.notify()
    onSocket(socket, count)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => count,
    open: () => sockets.size,
    drop: () => {
      for (const socket of sockets) {
        socket.destroy()
      }
    },
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) {
        socket.destroy()
      }
      server.close(() => resolve())
    }),
  }
}

export interface FakeMultitransOptions {
  username?: string
  password?: string
  /** The error_code it answers the talk request with; 0 by default. */
  errorCode?: number
  /** The Session header's value. */
  session?: string
  /** Sends the talk answer in two pieces, split inside the JSON. */
  splitReply?: boolean
  /** Once talking, sends RTCP and text the client should drop. */
  chatter?: boolean
}

export interface FakeMultitrans {
  port: number
  requests: Array<FakeTplinkRequest>
  /** The RTP packets received, with their interleaved channel. */
  packets: Array<{ channel: number, data: Buffer, connection: number }>
  /** How many connections it has had, and has open. */
  connections: () => number
  open: () => number
  until: (done: () => boolean) => Promise<void>
  /** Refuses every password from now on, as after a password change. */
  refuseAll: () => void
  drop: () => void
  close: () => Promise<void>
}

const MULTITRANS_TALK = '{"type":"request","seq":0,"params":{"method":"get","talk":{"mode":"full_duplex"}}}'

/** A camera speaking MULTITRANS. */
export async function startFakeMultitrans(options: FakeMultitransOptions = {}): Promise<FakeMultitrans> {
  const username = options.username ?? 'admin'
  let password = options.password ?? 'hunter2'
  const session = options.session ?? '6B8B4567'
  const requests: Array<FakeTplinkRequest> = []
  const packets: FakeMultitrans['packets'] = []
  const nonces = new Set<string>()
  const waiters = new Waiters()
  let port = 0

  const server = await listen((socket, connection) => {
    let buffer = Buffer.alloc(0)
    let talking = false
    const reply = (cseq: string | undefined, status: string, headers: Array<string> = [], body = ''): void => {
      socket.write([`RTSP/1.0 ${status}`, `CSeq: ${cseq ?? ''}`, ...headers, ...(body ? [`Content-Length: ${body.length}`] : []), '', body].join('\r\n'))
    }
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length > 0) {
        if (buffer[0] === 0x24) {
          if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt16BE(2)) {
            return
          }
          const length = buffer.readUInt16BE(2)
          packets.push({ channel: buffer[1]!, data: Buffer.from(buffer.subarray(4, 4 + length)), connection })
          buffer = buffer.subarray(4 + length)
          waiters.notify()
          continue
        }
        const end = buffer.indexOf('\r\n\r\n')
        if (end < 0) {
          return
        }
        const [line = '', ...lines] = buffer.subarray(0, end).toString('latin1').split('\r\n')
        const headers: Record<string, string> = {}
        for (const header of lines) {
          headers[header.slice(0, header.indexOf(':')).toLowerCase()] = header.slice(header.indexOf(':') + 1).trim()
        }
        const length = Number(headers['content-length'] ?? 0)
        if (buffer.length < end + 4 + length) {
          return
        }
        const text = buffer.subarray(0, end + 4 + length).toString('latin1')
        const body = buffer.subarray(end + 4, end + 4 + length).toString('latin1')
        buffer = buffer.subarray(end + 4 + length)
        requests.push({ connection, text, headers, body })
        waiters.notify()

        const [method, uri] = line.split(' ')
        if (method !== 'MULTITRANS' || uri !== `rtsp://127.0.0.1:${port}/multitrans`) {
          reply(headers.cseq, '400 Bad Request')
          continue
        }
        if (headers.session !== undefined) {
          if (headers.session !== session || headers['content-type'] !== 'application/json' || body !== MULTITRANS_TALK) {
            reply(headers.cseq, '400 Bad Request')
            continue
          }
          const json = `{"type":"response","seq":0,"params":{"error_code":${options.errorCode ?? 0}}}`
          const answer = [`RTSP/1.0 200 OK`, `CSeq: ${headers.cseq}`, `Session: ${session}`, 'Content-Type: application/json', `Content-Length: ${json.length}`, '', json].join('\r\n')
          talking = options.errorCode === undefined || options.errorCode === 0
          // Once talking, the camera may send RTCP and answers of its own, which the client drops.
          const chatter = talking && options.chatter ? Buffer.concat([Buffer.from([0x24, 1, 0, 4, 0x81, 0xC9, 0, 0]), Buffer.from('RTSP/1.0 200 OK\r\nCSeq: 9\r\n\r\n')]) : Buffer.alloc(0)
          if (options.splitReply) {
            const cut = answer.indexOf('error_code') + 4
            socket.write(answer.slice(0, cut))
            setImmediate(() => socket.write(Buffer.concat([Buffer.from(answer.slice(cut)), chatter])))
          } else {
            socket.write(Buffer.concat([Buffer.from(answer), chatter]))
          }
          continue
        }
        const authorization = headers.authorization
        if (!authorization) {
          const nonce = randomBytes(8).toString('hex')
          nonces.add(nonce)
          reply(headers.cseq, '401 Unauthorized', [`WWW-Authenticate: Digest realm="TP-LINK IP-Camera", nonce="${nonce}"`])
          continue
        }
        const parts = digestParts(authorization)
        const expected = md5(`${md5(`${username}:${parts.realm}:${password}`)}:${parts.nonce}:${md5(`MULTITRANS:${parts.uri}`)}`)
        const valid = parts.username === username && nonces.has(parts.nonce ?? '') && parts.uri === uri && parts.qop === undefined && parts.response === expected
        if (!valid) {
          reply(headers.cseq, '401 Unauthorized')
          continue
        }
        reply(headers.cseq, '200 OK', [`Session: ${session}`])
      }
    })
  }, waiters)
  port = server.port
  return {
    port,
    requests,
    packets,
    connections: server.connections,
    open: server.open,
    until: done => waiters.until(done),
    refuseAll: () => {
      password = `${password}-changed`
    },
    drop: server.drop,
    close: server.close,
  }
}

export interface FakeStreamdOptions {
  username?: string
  /** What the camera puts into HA1: the password as the firmware obscures it, given by the test. */
  obscuredPassword: string
  /** Sends an opaque with the challenge; true by default. */
  opaque?: boolean
  /** The error_code it answers the talk request with; 0 by default. */
  errorCode?: number
  sessionId?: string
  /** A Content-Length on the 200 that starts the stream, as embedded servers give one that means nothing. */
  lengthOn200?: string
}

/** A part of the multipart stream the client sent. */
export interface FakeStreamdPart {
  connection: number
  headers: Record<string, string>
  body: Buffer
}

export interface FakeStreamd {
  port: number
  /** The request heads, each with its connection. */
  posts: Array<{ connection: number, text: string, authorization?: Record<string, string> }>
  /** Everything each connection sent after its head, by connection. */
  streams: Map<number, Buffer>
  parts: Array<FakeStreamdPart>
  connections: () => number
  open: () => number
  until: (done: () => boolean) => Promise<void>
  refuseAll: () => void
  drop: () => void
  close: () => Promise<void>
}

const STREAMD_BOUNDARY = '--client-stream-boundary--'
const STREAMD_TALK = '{"params":{"talk":{"mode":"aec"},"method":"get"},"seq":3,"type":"request"}'

/** An older camera speaking streamd: HTTP multipart, Digest over an obscured password. */
export async function startFakeStreamd(options: FakeStreamdOptions): Promise<FakeStreamd> {
  const username = options.username ?? 'admin'
  let secret = options.obscuredPassword
  const sessionId = options.sessionId ?? '42'
  const posts: FakeStreamd['posts'] = []
  const streams = new Map<number, Buffer>()
  const parts: Array<FakeStreamdPart> = []
  const nonces = new Set<string>()
  const waiters = new Waiters()
  let port = 0

  const server = await listen((socket, connection) => {
    let buffer = Buffer.alloc(0)
    let signedIn = false
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (signedIn) {
        streams.set(connection, Buffer.concat([streams.get(connection)!, chunk]))
      } else {
        const end = buffer.indexOf('\r\n\r\n')
        if (end < 0) {
          return
        }
        const text = buffer.subarray(0, end + 4).toString('latin1')
        buffer = buffer.subarray(end + 4)
        const authorization = /^Authorization: (.*)$/m.exec(text)?.[1]?.trim()
        const parts = authorization ? digestParts(authorization) : undefined
        posts.push({ connection, text, authorization: parts })
        waiters.notify()
        const expectedHead = `POST /stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`
        if (!text.startsWith(expectedHead) || !text.endsWith(`Content-Type: multipart/mixed; boundary=${STREAMD_BOUNDARY}\r\n\r\n`)) {
          socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n')
          return
        }
        if (!parts) {
          const nonce = randomBytes(8).toString('hex')
          nonces.add(nonce)
          const opaque = options.opaque === false ? '' : ', opaque="64943214654649846565646421"'
          socket.write(`HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Digest realm="TP-LINK IP-Camera", qop="auth", nonce="${nonce}"${opaque}\r\nContent-Length: 0\r\n\r\n`)
          return
        }
        const ha1 = md5(`${username}:${parts.realm}:${secret}`)
        const expected = md5(`${ha1}:${parts.nonce}:${parts.nc}:${parts.cnonce}:${parts.qop}:${md5('POST:/stream')}`)
        const opaqueRight = options.opaque === false
          ? parts.opaque === undefined && parts.algorithm === undefined
          : parts.opaque === '64943214654649846565646421' && parts.algorithm === 'MD5'
        if (parts.username !== username || !nonces.has(parts.nonce ?? '') || parts.uri !== '/stream' || parts.qop !== 'auth' || parts.nc !== '00000001' || !opaqueRight || parts.response !== expected) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n')
          return
        }
        signedIn = true
        streams.set(connection, Buffer.from(buffer))
        const length = options.lengthOn200 === undefined ? '' : `Content-Length: ${options.lengthOn200}\r\n`
        socket.write(`HTTP/1.1 200 OK\r\nContent-Type: multipart/mixed; boundary=--device-stream-boundary--\r\n${length}Connection: keep-alive\r\n\r\n`)
      }
      // The parts: the delimiter, headers, then Content-Length bytes; CRLFs between are skipped.
      while (true) {
        while (buffer.subarray(0, 2).toString('latin1') === '\r\n') {
          buffer = buffer.subarray(2)
        }
        const end = buffer.indexOf('\r\n\r\n')
        if (end < 0) {
          break
        }
        const [delimiter = '', ...lines] = buffer.subarray(0, end).toString('latin1').split('\r\n')
        const headers: Record<string, string> = {}
        for (const line of lines) {
          headers[line.slice(0, line.indexOf(':')).toLowerCase()] = line.slice(line.indexOf(':') + 1).trim()
        }
        const length = Number(headers['content-length'])
        if (delimiter !== `--${STREAMD_BOUNDARY}` || !Number.isInteger(length) || buffer.length < end + 4 + length) {
          break
        }
        const body = Buffer.from(buffer.subarray(end + 4, end + 4 + length))
        buffer = buffer.subarray(end + 4 + length)
        parts.push({ connection, headers, body })
        if (headers['content-type'] === 'application/json' && body.toString('latin1') === STREAMD_TALK) {
          const json = `{"type":"response","seq":3,"params":{"session_id":"${sessionId}"},"error_code":${options.errorCode ?? 0}}`
          socket.write(`--device-stream-boundary--\r\nContent-Type: application/json\r\nContent-Length: ${json.length}\r\n\r\n${json}\r\n`)
        }
      }
      waiters.notify()
    })
  }, waiters)
  port = server.port
  return {
    port,
    posts,
    streams,
    parts,
    connections: server.connections,
    open: server.open,
    until: done => waiters.until(done),
    refuseAll: () => {
      secret = `${secret}-changed`
    },
    drop: server.drop,
    close: server.close,
  }
}
