/**
 * Talking through TP-Link cameras, which have no ONVIF backchannel but two protocols of their own.
 *
 * MULTITRANS, on newer firmware, at port 554:
 * 1. `MULTITRANS rtsp://host:554/multitrans RTSP/1.0` with a random X-Client-UUID; the camera
 *    answers 401 with a Digest challenge.
 * 2. The same with Digest in its plain form (no qop); the camera answers 200 with a Session.
 * 3. The same with the Session and a JSON body asking to talk in full duplex; the camera answers
 *    with JSON whose error_code is 0.
 * 4. Audio: RTP, payload type 8 (PCMA), 20 ms a packet, interleaved on channel 1. What the camera
 *    sends from then on is dropped.
 *
 * streamd, on older firmware such as the TL-IPC43AN's, at port 8800:
 * 1. `POST /stream HTTP/1.1`, multipart, without a sign-in, only for the Digest challenge; that
 *    connection is dropped.
 * 2. The same POST on a new connection, with Digest (qop=auth) whose HA1 takes the password as
 *    obscuredPassword() makes it, not as it is.
 * 3. After the camera's 200, a JSON part asking to talk (mode aec); the camera answers with an
 *    error_code of 0 and a session_id.
 * 4. A part with the program tables, then a part for each 20 ms frame of A-law in MPEG-TS, each
 *    with the session id (see mpegts.ts).
 *
 * The request bytes are those the cameras were tested with; keep them so.
 */
import type { Socket } from 'node:net'

import type { Challenge, Credentials } from './digest.js'
import type { ReconnectingOptions, TalkConnection } from './reconnecting.js'
import type { RtspMessage } from './rtsp.js'
import type { TalkbackSink } from './sink.js'
import type { Found } from './socket.js'

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'

import { digestResponse, formatDigest, newCnonce, parseChallenges } from './digest.js'
import { programTables, TsMuxer } from './mpegts.js'
import { openReconnecting } from './reconnecting.js'
import { interleaved, RtpPacketizer } from './rtp.js'
import { formatRequest, headerOf, headersOf, readMessage } from './rtsp.js'
import { TALKBACK, TalkbackFailure } from './sink.js'
import { connectTo, hostPort, SocketInput } from './socket.js'

export interface TplinkTalkOptions extends ReconnectingOptions {
  host: string
  /** 554 for MULTITRANS and 8800 for streamd by default. */
  port?: number
  /** Makes MULTITRANS's X-Client-UUID; for the tests. */
  uuid?: () => string
  /** Makes streamd's Digest client nonce; for the tests. */
  cnonce?: () => string
}

/** The camera's answer to a talk request: its error_code (0 when it will talk), and a session_id. */
export interface TalkReply {
  errorCode: number
  sessionId?: string
}

/** Where the JSON object that starts at `from` ends, or -1 when it has not all arrived. */
function objectEnd(text: string, from: number): number {
  let depth = 0
  let quoted = false
  for (let index = from; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '\\') {
        index++
      } else if (char === '"') {
        quoted = false
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === '{') {
      depth++
    } else if (char === '}' && --depth === 0) {
      return index
    }
  }
  return -1
}

/**
 * Finds the camera's answer to a talk request: the first whole JSON object with an error_code,
 * wherever the camera puts it (an RTSP body, or a part of a multipart stream). It counts as 0 when
 * any error_code in it is 0, as the cameras were tested.
 */
export function findTalkReply(buffer: Buffer): Found<TalkReply> {
  const text = buffer.toString('latin1')
  let from = text.indexOf('{')
  while (from >= 0) {
    const end = objectEnd(text, from)
    if (end < 0) {
      return undefined
    }
    const object = text.slice(from, end + 1)
    const codes = [...object.matchAll(/"error_code"\s*:\s*(-?\d+)/g)].map(match => Number(match[1]))
    if (codes.length > 0) {
      return { value: { errorCode: codes.includes(0) ? 0 : codes[0]!, sessionId: /"session_id"\s*:\s*"?(\d+)/.exec(object)?.[1] }, used: end + 1 }
    }
    from = text.indexOf('{', end + 1)
  }
  return undefined
}

/** The message at the start of the bytes, as SocketInput finds things. */
function findMessage(buffer: Buffer): Found<RtspMessage | 'invalid'> {
  return findAnswer(buffer, false)
}

/** An answer's head alone: streamd's answers start streams, whatever their Content-Length says. */
function findHead(buffer: Buffer): Found<RtspMessage | 'invalid'> {
  return findAnswer(buffer, true)
}

function findAnswer(buffer: Buffer, headOnly: boolean): Found<RtspMessage | 'invalid'> {
  const read = readMessage(buffer, headOnly)
  if (read === 'invalid') {
    return { value: 'invalid', used: buffer.length }
  }
  return read && { value: read.message, used: read.used }
}

/** The answer to MULTITRANS's talk request: JSON with an error_code, or a refusal without any. */
function findMultitransReply(buffer: Buffer): Found<{ errorCode?: number, status?: number }> {
  const read = readMessage(buffer)
  if (typeof read === 'object' && read.message.status !== 200 && !read.message.body.includes('{')) {
    return { value: { status: read.message.status }, used: read.used }
  }
  return findTalkReply(buffer)
}

function credentialsOf(options: TplinkTalkOptions): Credentials | undefined {
  return options.username ? { username: options.username, password: options.password ?? '' } : undefined
}

const MULTITRANS_TALK = '{"type":"request","seq":0,"params":{"method":"get","talk":{"mode":"full_duplex"}}}'

/** One MULTITRANS handshake; resolves to the socket once the camera takes audio. */
async function multitransHandshake(options: TplinkTalkOptions, port: number, timeoutMs: number): Promise<Socket> {
  const at = hostPort(options.host, port)
  const uri = `rtsp://${at}/multitrans`
  const uuid = options.uuid?.() ?? randomUUID()
  const socket = await connectTo({ host: options.host, port, timeoutMs })
  try {
    const input = new SocketInput(socket, at, timeoutMs)
    const ask = async (headers: Array<[string, string]>): Promise<RtspMessage> => {
      socket.write(formatRequest('MULTITRANS', uri, headers))
      const message = await input.wait(findMessage, 'MULTITRANS')
      if (message === 'invalid') {
        throw new TalkbackFailure('unsupported', `The camera at ${at} does not speak MULTITRANS.`)
      }
      options.debug?.(`MULTITRANS to ${at}: ${message.status}`)
      return message
    }
    let message = await ask([['CSeq', '0'], ['X-Client-UUID', uuid]])
    if (message.status === 401) {
      const challenge = parseChallenges(headersOf(message, 'WWW-Authenticate')).find(found => found.scheme === 'digest' && found.params.nonce !== undefined)
      const credentials = credentialsOf(options)
      if (!challenge) {
        throw new TalkbackFailure('unsupported', `The camera at ${at} asks for a sign-in the plugin cannot do.`)
      }
      if (!credentials) {
        throw new TalkbackFailure('auth', 'The camera wants a user name and password.')
      }
      const { realm = '', nonce = '' } = challenge.params
      const response = digestResponse({ ...credentials, realm, nonce, method: 'MULTITRANS', uri })
      const authorization = formatDigest([['username', credentials.username], ['realm', realm], ['nonce', nonce], ['uri', uri], ['response', response]])
      message = await ask([['CSeq', '1'], ['Authorization', authorization], ['X-Client-UUID', uuid]])
      if (message.status === 401 || message.status === 403) {
        throw new TalkbackFailure('auth', 'The camera refused the user name or password.')
      }
    }
    // Given back as the camera wrote it, parameters and all, as the cameras were tested.
    const session = headerOf(message, 'Session')?.split(/\s/)[0]
    if (message.status !== 200) {
      throw new TalkbackFailure('unsupported', `The camera at ${at} refused MULTITRANS (${message.status}).`)
    }
    if (!session) {
      throw new TalkbackFailure('unsupported', `The camera at ${at} opened no MULTITRANS session.`)
    }
    socket.write(formatRequest('MULTITRANS', uri, [['CSeq', '2'], ['Session', session], ['Content-Type', 'application/json']], MULTITRANS_TALK))
    const reply = await input.wait(findMultitransReply, 'the talk request')
    if (reply.errorCode !== 0) {
      throw new TalkbackFailure('unsupported', reply.errorCode === undefined
        ? `The camera at ${at} refused to talk (${reply.status}).`
        : `The camera at ${at} refused to talk (error ${reply.errorCode}).`)
    }
    input.ignore()
    options.debug?.(`MULTITRANS to ${at}: talking`)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

/**
 * Talks through a TP-Link camera over MULTITRANS. Resolves once the camera takes audio; always
 * PCMA. A dropped connection is reported through onError and connected again after 5 s.
 */
export function openMultitransTalkback(options: TplinkTalkOptions): Promise<TalkbackSink> {
  const port = options.port ?? 554
  const timeoutMs = options.timeoutMs ?? TALKBACK.timeoutMs
  // One numbering for the whole sink, across connections, as the cameras were tested.
  const rtp = new RtpPacketizer({ payloadType: 8, sequence: 1, timestamp: 0 })
  const connect = async (): Promise<TalkConnection> => {
    const socket = await multitransHandshake(options, port, timeoutMs)
    return { socket, send: frame => socket.write(interleaved(1, rtp.packet(frame))) }
  }
  return openReconnecting('PCMA', hostPort(options.host, port), connect, options)
}

const STREAMD_BOUNDARY = '--client-stream-boundary--'
const STREAMD_TALK = '{"params":{"talk":{"mode":"aec"},"method":"get"},"seq":3,"type":"request"}'

// The key and the alphabet of the obscuring that older TP-Link firmware puts into Digest's HA1.
const OBSCURE_KEY = 'RDpbLfCPsJZ7fiv'
const OBSCURE_ALPHABET = 'yLwVl0zKqws7LgKPRQ84Mdt708T1qQ3Ha7xv3H7NyU84p21BriUWBU43odz3iP4r'
  + 'BL3cD02KZciXTysVXiV8ngg6vL48rPJyAUw0HurW20xqxv9aYb4M9wK1Ae0wlro5'
  + '10qXeU07kV57fQMc8L6aLgMLwygtc0F10a0Dg70TOoouyFhdysuRMO51yY5ZlOZZ'
  + 'LEal1h0t9YQW0Ko7oBwmCAHoic4HYbUyVeU3sfQ1xtXcPcf1aT303wAQhv66qzW'

/**
 * The password as older TP-Link firmware takes it for Digest: each character XORed with the
 * key's (187 past the end of either), and the result picked from the alphabet. It is as long as
 * the longer of the two, so short passwords come out 15 characters long.
 */
export function obscuredPassword(password: string): string {
  let obscured = ''
  for (let index = 0; index < Math.max(OBSCURE_KEY.length, password.length); index++) {
    const key = index < OBSCURE_KEY.length ? OBSCURE_KEY.charCodeAt(index) : 187
    const char = index < password.length ? password.charCodeAt(index) : 187
    obscured += OBSCURE_ALPHABET[(key ^ char) % OBSCURE_ALPHABET.length]
  }
  return obscured
}

function streamdPost(at: string, authorization?: string): string {
  return `POST /stream HTTP/1.1\r\nHost: ${at}\r\n${authorization ? `Authorization: ${authorization}\r\n` : ''}Content-Type: multipart/mixed; boundary=${STREAMD_BOUNDARY}\r\n\r\n`
}

/** A part of the multipart stream: its headers, Content-Length last, and the body. */
function streamdPart(headers: Array<[string, string]>, body: Buffer, after = ''): Buffer {
  const head = [`--${STREAMD_BOUNDARY}`, ...headers.map(([name, value]) => `${name}: ${value}`), `Content-Length: ${body.length}`, '', ''].join('\r\n')
  return Buffer.concat([Buffer.from(head, 'latin1'), body, Buffer.from(after, 'latin1')])
}

/** The first connection: the camera's Digest challenge, read without signing in. */
async function streamdChallenge(options: TplinkTalkOptions, port: number, timeoutMs: number): Promise<Challenge> {
  const at = hostPort(options.host, port)
  const socket = await connectTo({ host: options.host, port, timeoutMs })
  try {
    socket.write(streamdPost(at))
    const message = await new SocketInput(socket, at, timeoutMs).wait(findHead, 'the first POST')
    if (message === 'invalid') {
      throw new TalkbackFailure('unsupported', `The camera at ${at} does not take talk-back audio on this port.`)
    }
    options.debug?.(`streamd POST to ${at}: ${message.status}`)
    const challenge = parseChallenges(headersOf(message, 'WWW-Authenticate')).find(found => found.scheme === 'digest' && found.params.nonce !== undefined)
    if (!challenge) {
      throw new TalkbackFailure('unsupported', `The camera at ${at} asked for no Digest sign-in (${message.status}).`)
    }
    return challenge
  } finally {
    socket.destroy()
  }
}

/** One streamd handshake: resolves once the camera takes audio, with the session id for its parts. */
async function streamdHandshake(options: TplinkTalkOptions, port: number, timeoutMs: number): Promise<{ socket: Socket, sessionId: string }> {
  const at = hostPort(options.host, port)
  const challenge = await streamdChallenge(options, port, timeoutMs)
  const credentials = credentialsOf(options)
  if (!credentials) {
    throw new TalkbackFailure('auth', 'The camera wants a user name and password.')
  }
  const { realm = '', nonce = '', opaque } = challenge.params
  const qop = { nc: '00000001', cnonce: options.cnonce?.() ?? newCnonce() }
  const response = digestResponse({ username: credentials.username, password: obscuredPassword(credentials.password), realm, nonce, method: 'POST', uri: '/stream', qop })
  const fields: Array<[string, string, 'bare'?]> = [['username', credentials.username], ['realm', realm], ['nonce', nonce], ['uri', '/stream'], ['qop', 'auth', 'bare'], ['nc', qop.nc, 'bare'], ['cnonce', qop.cnonce], ['response', response]]
  // The cameras were tested with algorithm=MD5 given only beside an opaque.
  if (opaque !== undefined) {
    fields.push(['opaque', opaque], ['algorithm', 'MD5', 'bare'])
  }
  const socket = await connectTo({ host: options.host, port, timeoutMs })
  try {
    const input = new SocketInput(socket, at, timeoutMs)
    socket.write(streamdPost(at, formatDigest(fields)))
    const message = await input.wait(findHead, 'the signed-in POST')
    if (message === 'invalid') {
      throw new TalkbackFailure('unsupported', `The camera at ${at} does not take talk-back audio on this port.`)
    }
    options.debug?.(`streamd POST to ${at}, signed in: ${message.status}`)
    if (message.status === 401 || message.status === 403) {
      throw new TalkbackFailure('auth', 'The camera refused the user name or password.')
    }
    if (message.status !== 200) {
      throw new TalkbackFailure('unsupported', `The camera at ${at} refused the talk stream (${message.status}).`)
    }
    socket.write(streamdPart([['Content-Type', 'application/json']], Buffer.from(STREAMD_TALK, 'latin1'), '\r\n'))
    const reply = await input.wait(findTalkReply, 'the talk request')
    if (reply.errorCode !== 0) {
      throw new TalkbackFailure('unsupported', `The camera at ${at} refused to talk (error ${reply.errorCode}).`)
    }
    input.ignore()
    options.debug?.(`streamd to ${at}: talking`)
    return { socket, sessionId: reply.sessionId ?? '1' }
  } catch (error) {
    socket.destroy()
    throw error
  }
}

/**
 * Talks through an older TP-Link camera over streamd. Resolves once the camera takes audio;
 * always PCMA. A dropped connection is reported through onError and connected again after 5 s.
 */
export function openStreamdTalkback(options: TplinkTalkOptions): Promise<TalkbackSink> {
  const port = options.port ?? 8800
  const timeoutMs = options.timeoutMs ?? TALKBACK.timeoutMs
  // One stream for the whole sink, across connections, as the cameras were tested.
  const muxer = new TsMuxer()
  const part = (sessionId: string, body: Buffer): Buffer => streamdPart([['Content-Type', 'audio/mp2t'], ['X-If-Encrypt', '0'], ['X-Session-Id', sessionId]], body)
  const connect = async (): Promise<TalkConnection> => {
    const { socket, sessionId } = await streamdHandshake(options, port, timeoutMs)
    socket.write(part(sessionId, programTables()))
    return { socket, send: frame => socket.write(part(sessionId, muxer.mux(frame))) }
  }
  return openReconnecting('PCMA', hostPort(options.host, port), connect, options)
}
