/**
 * A pretend Hikvision camera for the talk-back tests, on 127.0.0.1, over plain TCP or TLS. It
 * speaks HTTP itself rather than through node:http, because the audio request has no length and
 * a server built on node:http would take its body for the next request. It checks Digest and Basic
 * with its own hashing, and records the requests and the audio.
 *
 * Test-only: the package leaves out every *.test.* file.
 */
import type { AddressInfo, Server, Socket } from 'node:net'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { createServer as createTlsServer } from 'node:tls'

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

export interface FakeHikvisionOptions {
  username?: string
  password?: string
  /** What GET …/channels/1 names as audioCompressionType; null answers 404. G.711ulaw by default. */
  codec?: string | null
  /** A sessionId in open's answer. */
  sessionId?: string
  /** Refuses this many opens with 403, as a camera whose channel is still busy. */
  busyOpens?: number
  /** Refuses Basic on audioData, as a camera set to Digest only. */
  digestOnly?: boolean
  /** Serve TLS with this key and certificate. */
  tls?: { key: string, cert: string }
}

export interface FakeHikvisionRequest {
  connection: number
  method: string
  path: string
  /** By lower-case name; Authorization shows only its scheme. */
  headers: Record<string, string>
  status?: number
}

export interface FakeHikvision {
  port: number
  requests: Array<FakeHikvisionRequest>
  /** The audio request's head as sent, Basic credentials and all. */
  audioHeads: Array<string>
  /** The audio received on each audioData connection. */
  audio: Array<Buffer>
  until: (done: () => boolean) => Promise<void>
  /** Stops reading the audio, as a camera that takes no more; resume() reads on. */
  pause: () => void
  resume: () => void
  /** Cuts the audio connections. */
  dropAudio: () => void
  close: () => Promise<void>
}

const XMLNS = 'xmlns="http://www.hikvision.com/ver20/XMLSchema"'

export async function startFakeHikvision(options: FakeHikvisionOptions = {}): Promise<FakeHikvision> {
  const username = options.username ?? 'admin'
  const password = options.password ?? 'hunter2'
  const requests: Array<FakeHikvisionRequest> = []
  const audioHeads: Array<string> = []
  const audio: Array<Buffer> = []
  const audioSockets = new Set<Socket>()
  const sockets = new Set<Socket>()
  const nonces = new Set<string>()
  const waiters: Array<() => boolean> = []
  let busy = options.busyOpens ?? 0
  let count = 0

  const notify = (): void => {
    for (const waiter of waiters) {
      if (waiter()) {
        waiters.splice(waiters.indexOf(waiter), 1)
      }
    }
  }

  const digestValid = (method: string, path: string, header: string | undefined): boolean => {
    if (!header?.startsWith('Digest ')) {
      return false
    }
    const parts = digestParts(header)
    const ha1 = md5(`${username}:${parts.realm}:${password}`)
    const expected = md5(`${ha1}:${parts.nonce}:${parts.nc}:${parts.cnonce}:${parts.qop}:${md5(`${method}:${parts.uri}`)}`)
    return parts.username === username && nonces.has(parts.nonce ?? '') && parts.uri === path && parts.qop === 'auth' && parts.response === expected
  }

  const handle = (socket: Socket): void => {
    const connection = ++count
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => {
      sockets.delete(socket)
      audioSockets.delete(socket)
      notify()
    })
    let buffer = Buffer.alloc(0)
    let audioIndex: number | undefined
    const send = (record: FakeHikvisionRequest, status: number, body = '', headers: Array<string> = []): void => {
      record.status = status
      const reason = { 200: 'OK', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found' }[status] ?? 'Error'
      socket.end([`HTTP/1.1 ${status} ${reason}`, ...headers, 'Content-Type: application/xml; charset="UTF-8"', `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close', '', body].join('\r\n'))
      notify()
    }
    const challenge = (): string => {
      const nonce = randomBytes(8).toString('hex')
      nonces.add(nonce)
      return `WWW-Authenticate: Digest qop="auth", realm="IP Camera(C1234)", nonce="${nonce}", stale="FALSE"`
    }
    socket.on('data', (chunk: Buffer) => {
      if (audioIndex !== undefined) {
        audio[audioIndex] = Buffer.concat([audio[audioIndex]!, chunk])
        notify()
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) {
        return
      }
      const head = buffer.subarray(0, end + 4).toString('latin1')
      const rest = buffer.subarray(end + 4)
      const [line = '', ...lines] = head.slice(0, -4).split('\r\n')
      const headers: Record<string, string> = {}
      for (const header of lines) {
        headers[header.slice(0, header.indexOf(':')).toLowerCase()] = header.slice(header.indexOf(':') + 1).trim()
      }
      const [method = '', path = ''] = line.split(' ')
      const record: FakeHikvisionRequest = { connection, method, path, headers: { ...headers } }
      if (record.headers.authorization) {
        record.headers.authorization = `${record.headers.authorization.split(' ')[0]} (redacted)`
      }
      requests.push(record)
      notify()

      const channel = '/ISAPI/System/TwoWayAudio/channels/1'
      if (method === 'PUT' && path.split('?')[0] === `${channel}/audioData`) {
        const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
        if (headers['transfer-encoding'] || headers['content-length'] !== undefined) {
          send(record, 400)
        } else if (options.digestOnly || headers.authorization !== basic) {
          send(record, 401, '', [challenge()])
        } else {
          // No answer while it takes audio: the body runs until the connection ends.
          record.status = 0
          audioHeads.push(head)
          audioSockets.add(socket)
          audioIndex = audio.push(Buffer.from(rest)) - 1
          notify()
        }
        return
      }
      if (!digestValid(method, path, headers.authorization)) {
        send(record, 401, '', [challenge()])
        return
      }
      if (method === 'GET' && path === channel) {
        if (options.codec === null) {
          send(record, 404)
        } else {
          send(record, 200, `<?xml version="1.0" encoding="UTF-8"?>\n<TwoWayAudioChannel version="2.0" ${XMLNS}>\n<id>1</id>\n<enabled>false</enabled>\n<audioCompressionType>${options.codec ?? 'G.711ulaw'}</audioCompressionType>\n<audioInputType>MicIn</audioInputType>\n<speakerVolume>50</speakerVolume>\n</TwoWayAudioChannel>\n`)
        }
      } else if (method === 'PUT' && path === `${channel}/open`) {
        if (busy > 0) {
          busy--
          send(record, 403, `<ResponseStatus version="2.0" ${XMLNS}><statusCode>3</statusCode><statusString>Device Busy</statusString></ResponseStatus>`)
        } else if (options.sessionId) {
          send(record, 200, `<?xml version="1.0" encoding="UTF-8"?>\n<TwoWayAudioSession version="2.0" ${XMLNS}>\n<sessionId>${options.sessionId}</sessionId>\n</TwoWayAudioSession>\n`)
        } else {
          send(record, 200, `<ResponseStatus version="2.0" ${XMLNS}><requestURL>${path}</requestURL><statusCode>1</statusCode><statusString>OK</statusString></ResponseStatus>`)
        }
      } else if (method === 'PUT' && path === `${channel}/close`) {
        send(record, 200, `<ResponseStatus version="2.0" ${XMLNS}><statusCode>1</statusCode><statusString>OK</statusString></ResponseStatus>`)
      } else {
        send(record, 404)
      }
    })
  }

  const server: Server = options.tls ? createTlsServer(options.tls, handle) : createServer(handle)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    audioHeads,
    audio,
    until: done => new Promise<void>((resolve) => {
      const waiter = (): boolean => {
        if (done()) {
          resolve()
          return true
        }
        return false
      }
      if (!waiter()) {
        waiters.push(waiter)
      }
    }),
    pause: () => {
      for (const socket of audioSockets) {
        socket.pause()
      }
    },
    resume: () => {
      for (const socket of audioSockets) {
        socket.resume()
      }
    },
    dropAudio: () => {
      for (const socket of audioSockets) {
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
