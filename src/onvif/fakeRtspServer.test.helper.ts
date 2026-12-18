/**
 * A pretend RTSP camera with an ONVIF audio backchannel, for the tests, on 127.0.0.1. It answers
 * DESCRIBE, SETUP, PLAY, GET_PARAMETER, OPTIONS and TEARDOWN as the test sets it up, checks Basic
 * and Digest itself (so it does not trust the code it tests), and records the requests and the
 * RTP packets it receives on the interleaved channels.
 *
 * Test-only: the package leaves out every *.test.* file.
 */
import type { AddressInfo, Socket } from 'node:net'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'

const TAG = 'www.onvif.org/ver20/backchannel'
const SESSION = 'F4K3535510N'

export interface FakeRtspOptions {
  username?: string
  password?: string
  /** How it wants a user name and password: not at all by default. */
  auth?: 'basic' | 'digest' | 'none'
  /** Digest without qop, as older cameras ask. */
  digestWithoutQop?: boolean
  /** false: DESCRIBE with the tag gets 551 Option not supported, as a camera without a backchannel. */
  backchannel?: boolean
  /** With backchannel false: whether the 551 names the tag in Unsupported (true by default). */
  unsupportedHeader?: boolean
  /** The rtpmaps of the backchannel section, such as PCMU/8000; PCMU/8000 by default. */
  codecs?: Array<string>
  /** Payload types on the m= line with no rtpmap, as the static G.711 types can be given. */
  staticTypes?: Array<number>
  /** Mark the backchannel section recvonly: an SDP with no audio for the camera to receive. */
  noSendonly?: boolean
  /** a=control values: rtsp:// addresses (the default) or relative to a base. */
  control?: 'absolute' | 'relative'
  /** With relative controls, whether the answer has a Content-Base (true by default). */
  contentBase?: boolean
  /** The session timeout in seconds; null leaves it out. 60 by default. */
  sessionTimeout?: number | null
  /** How it answers GET_PARAMETER; 'silent' never answers. 200 by default. */
  getParameter?: 200 | 405 | 501 | 'silent'
  /** Answers GET_PARAMETER with 501 only when the next request comes, just before that one's answer. */
  lateGetParameter?: boolean
  /** Reads TEARDOWN but never answers it. */
  silentTeardown?: boolean
  /** Holds back PLAY's answer until releasePlay(). */
  holdPlay?: boolean
  /** Writes an RTCP report on channel 1 in front of each answer after SETUP, in the same chunk. */
  rtcpWithAnswers?: boolean
  /** The interleaved channels its SETUP answer gives, whatever was asked. */
  channels?: [number, number]
  /** Answers DESCRIBE with this status instead. */
  describeStatus?: number
  /** The path of its address. */
  path?: string
}

export interface FakeRtspRequest {
  method: string
  url: string
  /** By lower-case name; Authorization shows only its scheme. */
  headers: Record<string, string>
  /** What it answered; undefined while it holds the answer, or when it stays silent. */
  status?: number
}

export interface FakeRtpPacket {
  channel: number
  data: Buffer
  /** Whether PLAY's answer had been sent when it arrived. */
  afterPlay: boolean
}

export interface FakeRtspServer {
  /** rtsp://127.0.0.1:<port>/<path>, with no user name or password. */
  url: string
  port: number
  /** The address of the backchannel track that SETUP must name. */
  trackUrl: string
  requests: Array<FakeRtspRequest>
  packets: Array<FakeRtpPacket>
  /** Resolves with the `count`th request of this method, once it has arrived. */
  request: (method: string, count?: number) => Promise<FakeRtspRequest>
  /** Resolves once this many packets have arrived. */
  received: (count: number) => Promise<void>
  /** Resolves once every connection has ended. */
  disconnected: () => Promise<void>
  releasePlay: () => void
  /** Cuts every connection. */
  drop: () => void
  close: () => Promise<void>
}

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

export async function startFakeRtspServer(options: FakeRtspOptions = {}): Promise<FakeRtspServer> {
  const username = options.username ?? 'admin'
  const password = options.password ?? 'hunter2'
  const auth = options.auth ?? 'none'
  const path = options.path ?? '/onvif/media1'
  const requests: Array<FakeRtspRequest> = []
  const packets: Array<FakeRtpPacket> = []
  const sockets = new Set<Socket>()
  const nonces = new Set<string>()
  const waiters: Array<() => boolean> = []
  const heldPlays: Array<() => void> = []
  let port = 0

  const notify = (): void => {
    for (const waiter of waiters) {
      if (waiter()) {
        waiters.splice(waiters.indexOf(waiter), 1)
      }
    }
  }
  const until = (done: () => boolean): Promise<void> => new Promise((resolve) => {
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
  })

  const base = (): string => `rtsp://127.0.0.1:${port}${path}/`
  const trackUrl = (track: number): string => `${base()}trackID=${track}`
  const control = (track: number): string => options.control === 'relative' ? `trackID=${track}` : trackUrl(track)

  const sdp = (): string => {
    const codecs = options.staticTypes ? [] : (options.codecs ?? ['PCMU/8000'])
    const types = options.staticTypes ?? codecs.map((codec, index) => /^PCMU\/8000$/i.test(codec) ? 0 : /^PCMA\/8000$/i.test(codec) ? 8 : 96 + index)
    return [
      'v=0',
      'o=- 2890842807 1 IN IP4 127.0.0.1',
      's=Pretend camera with an audio backchannel',
      't=0 0',
      `a=control:${options.control === 'relative' ? '*' : base()}`,
      'm=video 0 RTP/AVP 96',
      'a=rtpmap:96 H264/90000',
      `a=control:${control(1)}`,
      'a=recvonly',
      'm=audio 0 RTP/AVP 97',
      'a=rtpmap:97 MPEG4-GENERIC/16000/1',
      `a=control:${control(2)}`,
      'a=recvonly',
      `m=audio 0 RTP/AVP ${types.join(' ')}`,
      `a=control:${control(5)}`,
      ...codecs.map((codec, index) => `a=rtpmap:${types[index]} ${codec}`),
      options.noSendonly ? 'a=recvonly' : 'a=sendonly',
      '',
    ].join('\r\n')
  }

  const authorized = (method: string, url: string, header: string | undefined): boolean => {
    if (auth === 'none') {
      return true
    }
    if (auth === 'basic') {
      return header === `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    }
    if (!header?.startsWith('Digest ')) {
      return false
    }
    const parts = digestParts(header)
    if (parts.username !== username || !parts.nonce || !nonces.has(parts.nonce) || parts.uri !== url) {
      return false
    }
    const ha1 = md5(`${username}:${parts.realm}:${password}`)
    const ha2 = md5(`${method}:${parts.uri}`)
    const expected = options.digestWithoutQop ? md5(`${ha1}:${parts.nonce}:${ha2}`) : md5(`${ha1}:${parts.nonce}:${parts.nc}:${parts.cnonce}:auth:${ha2}`)
    return (options.digestWithoutQop ? parts.qop === undefined : parts.qop === 'auth') && expected === parts.response
  }

  const challenge = (): string => {
    if (auth === 'basic') {
      return 'WWW-Authenticate: Basic realm="Pretend Camera"'
    }
    const nonce = randomBytes(8).toString('hex')
    nonces.add(nonce)
    return `WWW-Authenticate: Digest realm="Pretend Camera", nonce="${nonce}"${options.digestWithoutQop ? '' : ', qop="auth"'}`
  }

  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => {
      sockets.delete(socket)
      notify()
    })
    let buffer = Buffer.alloc(0)
    let setUp = false
    let playing = false

    const answer = (record: FakeRtspRequest, cseq: string, status: number, headers: Array<string> = [], body = ''): void => {
      record.status = status
      const reason = { 200: 'OK', 401: 'Unauthorized', 404: 'Not Found', 405: 'Method Not Allowed', 454: 'Session Not Found', 461: 'Unsupported Transport', 501: 'Not Implemented', 551: 'Option not supported' }[status] ?? 'Error'
      const text = [`RTSP/1.0 ${status} ${reason}`, `CSeq: ${cseq}`, ...headers, ...(body ? [`Content-Length: ${Buffer.byteLength(body)}`] : []), '', body].join('\r\n')
      const rtcp = Buffer.from([0x24, 1, 0, 8, 0x81, 0xC9, 0x00, 0x01, 0xCA, 0xFE, 0xBA, 0xBE])
      socket.write(options.rtcpWithAnswers && setUp ? Buffer.concat([rtcp, Buffer.from(text)]) : Buffer.from(text))
      notify()
    }

    let late: (() => void) | undefined
    const handle = (method: string, url: string, headers: Record<string, string>): void => {
      late?.()
      late = undefined
      const record: FakeRtspRequest = { method, url, headers: { ...headers } }
      if (record.headers.authorization) {
        record.headers.authorization = `${record.headers.authorization.split(' ')[0]} (redacted)`
      }
      requests.push(record)
      notify()
      const cseq = headers.cseq ?? ''
      if (!authorized(method, url, headers.authorization)) {
        answer(record, cseq, 401, [challenge()])
        return
      }
      const session = [`Session: ${SESSION}${options.sessionTimeout === null ? '' : `;timeout=${options.sessionTimeout ?? 60}`}`]
      const required = headers.require === TAG
      switch (method) {
        case 'DESCRIBE':
          if (options.describeStatus) {
            answer(record, cseq, options.describeStatus)
          } else if (options.backchannel === false && required) {
            answer(record, cseq, 551, options.unsupportedHeader === false ? [] : [`Unsupported: ${TAG}`])
          } else {
            const contentBase = options.control === 'relative' && options.contentBase !== false ? [`Content-Base: ${base()}`] : []
            answer(record, cseq, 200, ['Content-Type: application/sdp', ...contentBase], sdp())
          }
          return
        case 'SETUP': {
          const transport = headers.transport ?? ''
          if (url !== trackUrl(5)) {
            answer(record, cseq, 404)
          } else if (!required) {
            answer(record, cseq, 551, [`Unsupported: ${TAG}`])
          } else if (!/^RTP\/AVP\/TCP;unicast;interleaved=\d+-\d+$/.test(transport)) {
            answer(record, cseq, 461)
          } else {
            setUp = true
            const channels = options.channels ? `interleaved=${options.channels.join('-')}` : /interleaved=\d+-\d+/.exec(transport)![0]
            answer(record, cseq, 200, [...session, `Transport: RTP/AVP/TCP;unicast;${channels};ssrc=0;mode="PLAY"`])
          }
          return
        }
        case 'PLAY': {
          if (!setUp || headers.session !== SESSION) {
            answer(record, cseq, 454)
            return
          }
          const play = (): void => {
            answer(record, cseq, 200, [...session, 'RTP-Info: url=trackID=5;seq=0;rtptime=0'])
            playing = true
          }
          if (options.holdPlay) {
            heldPlays.push(play)
          } else {
            play()
          }
          return
        }
        case 'GET_PARAMETER':
          if (options.lateGetParameter) {
            late = () => answer(record, cseq, 501)
            return
          }
          if (options.getParameter === 'silent') {
            return
          }
          answer(record, cseq, options.getParameter ?? 200, headers.session === SESSION ? session : [])
          return
        case 'OPTIONS':
          answer(record, cseq, 200, ['Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN, GET_PARAMETER'])
          return
        case 'TEARDOWN':
          if (!options.silentTeardown) {
            answer(record, cseq, headers.session === SESSION ? 200 : 454)
          }
          return
        default:
          answer(record, cseq, 501)
      }
    }

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length > 0) {
        if (buffer[0] === 0x24) {
          if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt16BE(2)) {
            return
          }
          const length = buffer.readUInt16BE(2)
          packets.push({ channel: buffer[1]!, data: Buffer.from(buffer.subarray(4, 4 + length)), afterPlay: playing })
          buffer = buffer.subarray(4 + length)
          notify()
          continue
        }
        const end = buffer.indexOf('\r\n\r\n')
        if (end < 0) {
          return
        }
        const [line = '', ...lines] = buffer.subarray(0, end).toString('latin1').split('\r\n')
        const headers: Record<string, string> = {}
        for (const header of lines) {
          const colon = header.indexOf(':')
          headers[header.slice(0, colon).trim().toLowerCase()] = header.slice(colon + 1).trim()
        }
        const length = Number(headers['content-length'] ?? 0)
        if (buffer.length < end + 4 + length) {
          return
        }
        buffer = buffer.subarray(end + 4 + length)
        const [method = '', url = ''] = line.split(' ')
        handle(method, url, headers)
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port

  const ofMethod = (method: string): Array<FakeRtspRequest> => requests.filter(request => request.method === method)
  return {
    url: `rtsp://127.0.0.1:${port}${path}`,
    port,
    trackUrl: trackUrl(5),
    requests,
    packets,
    request: async (method, count = 1) => {
      await until(() => ofMethod(method).length >= count)
      return ofMethod(method)[count - 1]!
    },
    received: count => until(() => packets.length >= count),
    disconnected: () => until(() => sockets.size === 0),
    releasePlay: () => {
      for (const play of heldPlays.splice(0)) {
        play()
      }
    },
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
