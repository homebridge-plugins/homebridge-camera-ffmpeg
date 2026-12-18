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
