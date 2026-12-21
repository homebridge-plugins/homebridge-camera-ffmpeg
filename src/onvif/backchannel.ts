/**
 * Talking through an ONVIF camera's speaker over the RTSP audio backchannel (ONVIF Streaming
 * Specification, "Back channel connection"). FFmpeg cannot send the Require header this needs, so
 * the plugin speaks RTSP itself here, over TCP only (rtsp://, port 554 unless the address says).
 *
 * | Step          | The plugin sends                                     | The camera                         |
 * | ------------- | ---------------------------------------------------- | ---------------------------------- |
 * | DESCRIBE      | Require: www.onvif.org/ver20/backchannel             | 551 without a backchannel; else an |
 * |               |                                                      | SDP with an a=sendonly audio track |
 * | SETUP         | that track, RTP/AVP/TCP interleaved, Require         | a Session and its timeout          |
 * | PLAY          | Session, Require                                     | after its 200, audio may flow      |
 * | (every half   | GET_PARAMETER, or OPTIONS once the camera answered   |                                    |
 * | the timeout)  | 405 or 501                                           |                                    |
 * | TEARDOWN      | Session, Require, on close                           |                                    |
 *
 * Audio goes as RTP on the interleaved channel the SETUP answer names, 20 ms a packet. What the
 * camera sends back (RTCP, answers) is read and dropped. A user name and password come from the
 * options or the address, and never reach a request line, a message or a thrown error.
 */
import type { Buffer } from 'node:buffer'
import type { Socket } from 'node:net'

import type { Challenge, Credentials } from '../talkback/digest.js'
import type { RtspMessage, RtspTarget } from '../talkback/rtsp.js'
import type { TalkbackCodec, TalkbackOptions, TalkbackSink } from '../talkback/sink.js'
import type { NoBackchannel } from './sdp.js'

import { authorization, parseChallenges, pickChallenge } from '../talkback/digest.js'
import { interleaved, RtpPacketizer } from '../talkback/rtp.js'
import { formatRequest, headerOf, headersOf, resolveControl, RtspReader, rtspTarget } from '../talkback/rtsp.js'
import { G711Framer, TALKBACK, TalkbackFailure } from '../talkback/sink.js'
import { connectTo, hostPort, socketFailure } from '../talkback/socket.js'
import { findBackchannel, parseSdp } from './sdp.js'

/** The RTSP feature tag of the ONVIF backchannel. */
export const BACKCHANNEL_TAG = 'www.onvif.org/ver20/backchannel'

export const BACKCHANNEL = {
  /** The session timeout, in seconds, when the camera gives none (RFC 2326's default). */
  sessionTimeoutS: 60,
  /** How long close() waits for TEARDOWN's answer. */
  teardownMs: 1000,
  /** Keepalives come no more often than this, whatever timeout the camera gives. */
  shortestKeepaliveMs: 1000,
} as const

const USER_AGENT = 'homebridge-camera-ffmpeg'

export interface BackchannelOptions extends TalkbackOptions {
  /** The camera's RTSP address, rtsp://…; its user name and password count when the options give none. */
  url: string
}

/** What the camera's DESCRIBE with the backchannel tag says. */
export type BackchannelProbe
  = | {
    supported: true
    codec: TalkbackCodec
    payloadType: number
    sampleRate: 8000
    /** The backchannel track's control address, without a user name or password. */
    control: string
  }
  | {
    supported: false
    /**
     * - `option-not-supported`: the camera answered 551 Option not supported, or named the tag
     *   Unsupported: it has no backchannel;
     * - `no-sendonly-audio`, `no-g711`: see NoBackchannel.
     */
    reason: 'option-not-supported' | NoBackchannel
    /** With `no-g711`: the codecs it takes instead, as it names them. */
    codecs?: Array<string>
  }

/** An open backchannel: a TalkbackSink, and the payload type the camera chose. */
export interface Backchannel extends TalkbackSink {
  readonly payloadType: number
}

interface Pending {
  method: string
  resolve: (message: RtspMessage) => void
  reject: (failure: TalkbackFailure) => void
  timer: NodeJS.Timeout
}

/** One RTSP connection: requests numbered by CSeq, answers matched to them, and signing in. */
class RtspConnection {
  readonly at: string
  /** Hears once when the connection ends. */
  onEnd?: () => void
  private cseq = 0
  private readonly pending = new Map<number, Pending>()
  private challenge?: Challenge
  private nc = 0
  private ended?: TalkbackFailure
  private lastError?: unknown

  constructor(readonly socket: Socket, target: RtspTarget, private readonly credentials: Credentials | undefined, private readonly timeoutMs: number, private readonly debug?: (message: string) => void) {
    this.at = hostPort(target.host, target.port)
    const reader = new RtspReader({ message: message => this.receive(message) })
    socket.on('data', (chunk: Buffer) => reader.push(chunk))
    socket.on('error', (error) => {
      this.lastError = error
    })
    socket.on('close', () => {
      this.ended = this.lastError === undefined ? new TalkbackFailure('unreachable', `The camera at ${this.at} closed the connection.`) : socketFailure(this.lastError, this.at)
      for (const [cseq, pending] of this.pending) {
        clearTimeout(pending.timer)
        this.pending.delete(cseq)
        pending.reject(this.ended)
      }
      this.onEnd?.()
    })
  }

  /** Sends a request and waits for its answer, signing in once if the camera asks. */
  async request(method: string, url: string, headers: Array<[string, string]>, timeoutMs = this.timeoutMs): Promise<RtspMessage> {
    const answer = await this.send(method, url, headers, timeoutMs)
    this.debug?.(`RTSP ${method} to ${this.at}: ${answer.status}`)
    if (answer.status !== 401) {
      return answer
    }
    const challenge = pickChallenge(parseChallenges(headersOf(answer, 'WWW-Authenticate')))
    if (!this.credentials) {
      throw new TalkbackFailure('auth', 'The camera wants a user name and password.')
    }
    if (!challenge) {
      throw new TalkbackFailure('auth', 'The camera asks for a sign-in the plugin cannot do.')
    }
    this.challenge = challenge
    this.nc = 0
    const again = await this.send(method, url, headers, timeoutMs)
    this.debug?.(`RTSP ${method} to ${this.at}, signed in: ${again.status}`)
    if (again.status === 401) {
      throw new TalkbackFailure('auth', 'The camera refused the user name or password.')
    }
    return again
  }

  private send(method: string, url: string, headers: Array<[string, string]>, timeoutMs: number): Promise<RtspMessage> {
    if (this.ended) {
      return Promise.reject(this.ended)
    }
    const cseq = ++this.cseq
    const all: Array<[string, string]> = [['CSeq', String(cseq)], ['User-Agent', USER_AGENT], ...headers]
    if (this.challenge && this.credentials) {
      all.push(['Authorization', authorization(this.challenge, this.credentials, method, url, ++this.nc)])
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(cseq)
        reject(new TalkbackFailure('timeout', `The camera at ${this.at} did not answer ${method}.`))
      }, timeoutMs)
      this.pending.set(cseq, { method, resolve, reject, timer })
      this.socket.write(formatRequest(method, url, all))
    })
  }

  private receive(message: RtspMessage): void {
    if (message.status === undefined) {
      // The camera asks something of the plugin, which offers nothing.
      const cseq = headerOf(message, 'CSeq')
      this.socket.write(`RTSP/1.0 501 Not Implemented\r\n${cseq === undefined ? '' : `CSeq: ${cseq.replace(/\D/g, '')}\r\n`}\r\n`)
      return
    }
    // An answer without a CSeq is taken for the oldest request; one with a CSeq that waits for
    // nothing any more (a late answer to a keepalive that timed out) is dropped.
    const header = headerOf(message, 'CSeq')
    const key = header === undefined ? this.pending.keys().next().value : Number(header)
    const pending = key === undefined ? undefined : this.pending.get(key)
    if (key === undefined || !pending) {
      return
    }
    this.pending.delete(key)
    clearTimeout(pending.timer)
    pending.resolve(message)
  }
}

function credentialsOf(options: BackchannelOptions, target: RtspTarget): Credentials | undefined {
  const username = options.username || target.username
  return username ? { username, password: options.password || target.password || '' } : undefined
}

function refused(answer: RtspMessage, method: string): TalkbackFailure {
  return answer.status === 403
    ? new TalkbackFailure('auth', `The camera refused ${method} to this user (403).`)
    : new TalkbackFailure('unsupported', `The camera refused ${method} (${answer.status}).`)
}

function succeeded(answer: RtspMessage): boolean {
  return answer.status !== undefined && answer.status >= 200 && answer.status < 300
}

/** The Session header's id and timeout in seconds, as in `Session: 12345678;timeout=60`. */
function sessionOf(answer: RtspMessage): { id: string, timeoutS?: number } | undefined {
  const value = headerOf(answer, 'Session')
  if (!value) {
    return undefined
  }
  const [id = '', ...params] = value.split(';')
  const timeout = params.map(param => /^\s*timeout\s*=\s*(\d+(?:\.\d+)?)\s*$/i.exec(param)?.[1]).find(Boolean)
  const timeoutS = timeout === undefined ? undefined : Number(timeout)
  return id.trim() ? { id: id.trim(), timeoutS: timeoutS && timeoutS > 0 ? timeoutS : undefined } : undefined
}

/** DESCRIBE with the backchannel tag, and what its SDP offers. */
async function describe(connection: RtspConnection, target: RtspTarget): Promise<{ probe: BackchannelProbe, aggregate: string }> {
  const answer = await connection.request('DESCRIBE', target.url, [['Accept', 'application/sdp'], ['Require', BACKCHANNEL_TAG]])
  const unsupported = headersOf(answer, 'Unsupported').some(value => value.toLowerCase().includes(BACKCHANNEL_TAG))
  if (answer.status === 551 || (unsupported && !succeeded(answer))) {
    return { probe: { supported: false, reason: 'option-not-supported' }, aggregate: target.url }
  }
  if (!succeeded(answer)) {
    throw refused(answer, 'DESCRIBE')
  }
  const sdp = parseSdp(answer.body.toString('utf8'))
  // Content-Base should be absolute; one that is not is taken from the address described.
  const base = resolveControl(headerOf(answer, 'Content-Base') ?? headerOf(answer, 'Content-Location'), target.url)
  const aggregate = resolveControl(sdp.control, base)
  const track = findBackchannel(sdp)
  if ('reason' in track) {
    return { probe: { supported: false, reason: track.reason, codecs: track.reason === 'no-g711' ? track.codecs : undefined }, aggregate }
  }
  return { probe: { supported: true, codec: track.codec, payloadType: track.payloadType, sampleRate: 8000, control: resolveControl(track.control, base) }, aggregate }
}

async function connect(options: BackchannelOptions): Promise<RtspConnection> {
  const target = rtspTarget(options.url)
  const timeoutMs = options.timeoutMs ?? TALKBACK.timeoutMs
  const socket = await connectTo({ host: target.host, port: target.port, timeoutMs })
  return new RtspConnection(socket, target, credentialsOf(options, target), timeoutMs, options.debug)
}

/**
 * Asks the camera whether it takes audio back, and in which codec: one DESCRIBE, then the
 * connection is closed. Throws a TalkbackFailure when the camera cannot be asked: unreachable,
 * timeout, auth, or unsupported for an answer other than the backchannel's (a wrong path, say).
 */
export async function probeBackchannel(options: BackchannelOptions): Promise<BackchannelProbe> {
  const connection = await connect(options)
  try {
    return (await describe(connection, rtspTarget(options.url))).probe
  } finally {
    connection.socket.destroy()
  }
}

/**
 * Opens the backchannel: resolves once the camera answered PLAY, when it takes audio. A camera
 * without one fails as `unsupported`.
 */
export async function openBackchannel(options: BackchannelOptions): Promise<Backchannel> {
  const connection = await connect(options)
  try {
    const { probe, aggregate } = await describe(connection, rtspTarget(options.url))
    if (!probe.supported) {
      throw new TalkbackFailure('unsupported', {
        'option-not-supported': 'The camera has no audio backchannel (551 Option not supported).',
        'no-sendonly-audio': 'The camera described no audio backchannel.',
        'no-g711': 'The camera takes audio back only in codecs other than G.711.',
      }[probe.reason])
    }
    const setup = await connection.request('SETUP', probe.control, [['Transport', 'RTP/AVP/TCP;unicast;interleaved=0-1'], ['Require', BACKCHANNEL_TAG]])
    if (!succeeded(setup)) {
      throw refused(setup, 'SETUP')
    }
    const session = sessionOf(setup)
    if (!session) {
      throw new TalkbackFailure('unsupported', 'The camera set up the backchannel without a session.')
    }
    const channel = Number(/interleaved\s*=\s*(\d+)/i.exec(headerOf(setup, 'Transport') ?? '')?.[1] ?? 0)
    const play = await connection.request('PLAY', aggregate, [['Session', session.id], ['Require', BACKCHANNEL_TAG]])
    if (!succeeded(play)) {
      throw refused(play, 'PLAY')
    }
    const timeoutS = sessionOf(play)?.timeoutS ?? session.timeoutS ?? BACKCHANNEL.sessionTimeoutS
    options.debug?.(`RTSP backchannel to ${connection.at} open: ${probe.codec}, payload type ${probe.payloadType}, channel ${channel}, session timeout ${timeoutS} s`)
    return new OpenBackchannel(connection, options, { codec: probe.codec, payloadType: probe.payloadType, aggregate, session: session.id, channel, timeoutS })
  } catch (error) {
    connection.socket.destroy()
    throw error
  }
}

interface Established {
  codec: TalkbackCodec
  payloadType: number
  aggregate: string
  session: string
  channel: number
  timeoutS: number
}

class OpenBackchannel implements Backchannel {
  readonly codec: TalkbackCodec
  readonly payloadType: number
  readonly sampleRate = 8000
  private state: 'closed' | 'lost' | 'open' = 'open'
  private readonly framer = new G711Framer()
  private readonly rtp: RtpPacketizer
  private readonly keepalive: NodeJS.Timeout
  private keepaliveMethod = 'GET_PARAMETER'
  private keepaliveBusy = false
  private closing?: Promise<void>

  constructor(private readonly connection: RtspConnection, private readonly options: BackchannelOptions, private readonly established: Established) {
    this.codec = established.codec
    this.payloadType = established.payloadType
    this.rtp = new RtpPacketizer({ payloadType: established.payloadType, markFirst: true })
    connection.onEnd = () => this.lose(new TalkbackFailure('unreachable', `The camera at ${connection.at} closed the talk connection.`))
    connection.socket.on('drain', () => this.flush())
    const every = Math.max(BACKCHANNEL.shortestKeepaliveMs, established.timeoutS * 1000 / 2)
    this.keepalive = setInterval(() => this.keepAlive(), every)
  }

  write = (g711: Buffer): void => {
    if (this.state === 'open') {
      this.framer.push(g711)
      this.flush()
    }
  }

  close = (): Promise<void> => {
    this.closing ??= this.shutDown()
    return this.closing
  }

  /** Sends whole frames while the socket takes them; the rest waits in the framer for 'drain'. */
  private flush(): void {
    const socket = this.connection.socket
    while (this.state === 'open' && !socket.writableNeedDrain) {
      const frame = this.framer.take()
      if (!frame) {
        return
      }
      socket.write(interleaved(this.established.channel, this.rtp.packet(frame)))
    }
  }

  private keepAlive(): void {
    if (this.state !== 'open' || this.keepaliveBusy) {
      return
    }
    this.keepaliveBusy = true
    const method = this.keepaliveMethod
    this.connection.request(method, this.established.aggregate, [['Session', this.established.session]]).then((answer) => {
      this.keepaliveBusy = false
      if (method === 'GET_PARAMETER' && (answer.status === 405 || answer.status === 501)) {
        this.keepaliveMethod = 'OPTIONS'
        this.keepAlive()
      } else if (answer.status === 454) {
        this.lose(new TalkbackFailure('unreachable', `The camera at ${this.connection.at} ended the talk session.`))
      }
    }, (failure: TalkbackFailure) => {
      this.keepaliveBusy = false
      this.options.debug?.(`RTSP keepalive: ${failure.message}`)
    })
  }

  private lose(failure: TalkbackFailure): void {
    if (this.state !== 'open') {
      return
    }
    this.state = 'lost'
    clearInterval(this.keepalive)
    this.framer.clear()
    this.connection.socket.destroy()
    try {
      this.options.onError?.(failure)
    } catch {}
  }

  private async shutDown(): Promise<void> {
    const open = this.state === 'open'
    this.state = 'closed'
    clearInterval(this.keepalive)
    this.framer.clear()
    if (open) {
      try {
        await this.connection.request('TEARDOWN', this.established.aggregate, [['Session', this.established.session], ['Require', BACKCHANNEL_TAG]], BACKCHANNEL.teardownMs)
      } catch (error) {
        this.options.debug?.(`RTSP TEARDOWN: ${error instanceof TalkbackFailure ? error.message : 'failed'}`)
      }
    }
    this.connection.socket.destroy()
  }
}
