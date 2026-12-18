/**
 * Talking through Hikvision cameras over ISAPI, on the camera's web port (http or https):
 * 1. `GET /ISAPI/System/TwoWayAudio/channels/<channel>` (Digest): audioCompressionType gives the
 *    codec, G.711ulaw (PCMU) or G.711alaw (PCMA). Another codec is unsupported; a camera that does
 *    not say gets PCMU.
 * 2. `PUT …/open` (Digest). A sessionId in the answer goes on the audio's address.
 * 3. `PUT …/audioData` with Basic, not chunked and with no length: the raw G.711 follows the head
 *    for as long as the connection lasts. The cameras refuse Digest and chunked bodies here.
 * 4. `PUT …/close` (Digest), when the sink closes, and when the audio connection ends first.
 *
 * The audio request has the head FFmpeg's HTTP output gives it with `-method PUT -auth_type basic
 * -chunked_post 0`, which is how this was tested on cameras, but for the User-Agent.
 */
import type { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'

import type { Credentials } from './digest.js'
import type { TalkbackCodec, TalkbackOptions, TalkbackSink } from './sink.js'

import { Buffer } from 'node:buffer'
import http from 'node:http'
import https from 'node:https'

import { authorization, basicAuthorization, parseChallenges, pickChallenge } from './digest.js'
import { readMessage } from './rtsp.js'
import { G711Framer, TALKBACK, TalkbackFailure } from './sink.js'
import { connectTo, hostPort, socketFailure } from './socket.js'

const USER_AGENT = 'homebridge-camera-ffmpeg'

/** The most of an ISAPI answer that is read: a few kilobytes of XML. */
const MAX_ANSWER_BYTES = 64 * 1024

export interface HikvisionTalkOptions extends TalkbackOptions {
  host: string
  /** 80, or 443 over https, by default. */
  port?: number
  /** Over https. Cameras sign their own certificates, so a certificate is taken as it is. */
  https?: boolean
  /** The two-way audio channel; 1 by default. */
  channel?: number
}

interface Target {
  host: string
  port: number
  https: boolean
  at: string
  /** The Host header: the port only when it is not the scheme's. */
  hostHeader: string
  credentials: Credentials
  timeoutMs: number
  debug?: (message: string) => void
}

interface Answer {
  status: number
  challenges: Array<string>
  body: string
}

/** One HTTP request on a connection of its own, within the time limit. */
function call(target: Target, method: string, path: string, auth?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    let settled = false
    let request: http.ClientRequest | undefined
    const finish = (error?: TalkbackFailure, answer?: Answer): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      if (error) {
        request?.destroy()
        reject(error)
      } else {
        resolve(answer!)
      }
    }
    const options = { host: target.host, port: target.port, method, path, agent: false as const, headers: { 'User-Agent': USER_AGENT, ...(auth ? { Authorization: auth } : {}) } }
    const onAnswer = (response: IncomingMessage): void => {
      const chunks: Array<Buffer> = []
      let length = 0
      response.on('data', (chunk: Buffer) => {
        length += chunk.length
        if (length <= MAX_ANSWER_BYTES) {
          chunks.push(chunk)
        }
      })
      response.on('error', error => finish(socketFailure(error, target.at)))
      response.on('end', () => {
        // Each WWW-Authenticate on its own: a camera may send several.
        const challenges = response.rawHeaders.filter((_, index) => index % 2 === 1 && /^www-authenticate$/i.test(response.rawHeaders[index - 1]!))
        finish(undefined, { status: response.statusCode ?? 0, challenges, body: Buffer.concat(chunks).toString('utf8') })
      })
    }
    // Cameras sign their own certificates, so there is nothing to check one against.
    request = target.https ? https.request({ ...options, rejectUnauthorized: false }, onAnswer) : http.request(options, onAnswer)
    request.on('error', error => finish(socketFailure(error, target.at)))
    timer = setTimeout(() => finish(new TalkbackFailure('timeout', `The camera did not answer at ${target.at}.`)), target.timeoutMs)
    request.end()
  })
}

/** A request with Digest: a first try without, then one signed in to the camera's challenge. */
async function signedCall(target: Target, method: string, path: string): Promise<Answer> {
  const first = await call(target, method, path)
  target.debug?.(`ISAPI ${method} ${path} at ${target.at}: ${first.status}`)
  if (first.status !== 401) {
    return first
  }
  const challenge = pickChallenge(parseChallenges(first.challenges))
  if (!challenge) {
    throw new TalkbackFailure('auth', 'The camera asks for a sign-in the plugin cannot do.')
  }
  if (!target.credentials.username) {
    throw new TalkbackFailure('auth', 'The camera wants a user name and password.')
  }
  const again = await call(target, method, path, authorization(challenge, target.credentials, method, path))
  target.debug?.(`ISAPI ${method} ${path} at ${target.at}, signed in: ${again.status}`)
  if (again.status === 401) {
    throw new TalkbackFailure('auth', 'The camera refused the user name or password.')
  }
  return again
}

function succeeded(answer: Answer): boolean {
  return answer.status >= 200 && answer.status < 300
}

/** The text of the first element with this local name, whatever its prefix. */
function element(xml: string, name: string): string | undefined {
  return new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>\\s*([^<]*?)\\s*</`).exec(xml)?.[1]
}

/**
 * The codec the camera says it takes. A camera that answers without saying gets PCMU; one that
 * names another codec, none. One that cannot be reached or refuses the password fails here.
 */
async function codecOf(target: Target, base: string): Promise<TalkbackCodec> {
  const answer = await signedCall(target, 'GET', base)
  const type = succeeded(answer) ? element(answer.body, 'audioCompressionType') : undefined
  if (type === undefined || /^G\.?711\s*u-?law$/i.test(type)) {
    return 'PCMU'
  }
  if (/^G\.?711\s*a-?law$/i.test(type)) {
    return 'PCMA'
  }
  // The camera's own word, cut to the characters a codec name has.
  throw new TalkbackFailure('unsupported', `The camera at ${target.at} talks in ${type.replace(/[^\w.-]/g, '').slice(0, 24)}, not in G.711.`)
}

/** Opens two-way audio; resolves to the sessionId the camera gave, if it gave one. */
async function openSession(target: Target, base: string): Promise<string | undefined> {
  let answer = await signedCall(target, 'PUT', `${base}/open`)
  if (!succeeded(answer)) {
    // A session left open, as when Homebridge stopped mid-sentence, keeps the channel busy.
    target.debug?.(`ISAPI open at ${target.at} refused (${answer.status}); closing and trying once more`)
    await signedCall(target, 'PUT', `${base}/close`).catch(() => undefined)
    answer = await signedCall(target, 'PUT', `${base}/open`)
  }
  if (!succeeded(answer)) {
    throw new TalkbackFailure('unsupported', `The camera at ${target.at} refused to open two-way audio (${answer.status}).`)
  }
  return element(answer.body, 'sessionId') || undefined
}

/**
 * Talks through a Hikvision camera over ISAPI. Resolves once the audio connection is open; the
 * codec is the camera's. When that connection ends or the camera refuses it, the sink reports it
 * once, closes the session and takes no more audio.
 */
export async function openHikvisionTalkback(options: HikvisionTalkOptions): Promise<TalkbackSink> {
  const secure = options.https ?? false
  const port = options.port ?? (secure ? 443 : 80)
  const host = options.host.replace(/^\[(.*)\]$/, '$1')
  const target: Target = {
    host,
    port,
    https: secure,
    at: hostPort(host, port),
    hostHeader: port === (secure ? 443 : 80) ? (host.includes(':') ? `[${host}]` : host) : hostPort(host, port),
    credentials: { username: options.username ?? '', password: options.password ?? '' },
    timeoutMs: options.timeoutMs ?? TALKBACK.timeoutMs,
    debug: options.debug,
  }
  const base = `/ISAPI/System/TwoWayAudio/channels/${options.channel ?? 1}`
  const codec = await codecOf(target, base)
  const sessionId = await openSession(target, base)
  let socket: Socket
  try {
    socket = await connectTo({ host, port, tls: secure, timeoutMs: target.timeoutMs })
  } catch (error) {
    await signedCall(target, 'PUT', `${base}/close`).catch(() => undefined)
    throw error
  }
  const path = `${base}/audioData${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`
  socket.write([
    `PUT ${path} HTTP/1.1`,
    `User-Agent: ${USER_AGENT}`,
    'Accept: */*',
    'Connection: close',
    `Host: ${target.hostHeader}`,
    `Authorization: ${basicAuthorization(target.credentials.username, target.credentials.password)}`,
    '',
    '',
  ].join('\r\n'))
  target.debug?.(`ISAPI audio to ${target.at}: ${codec}${sessionId ? ', with a session id' : ''}`)
  return new HikvisionSink(codec, socket, target, base, options)
}

class HikvisionSink implements TalkbackSink {
  readonly sampleRate = 8000
  private state: 'closed' | 'lost' | 'open' = 'open'
  private readonly framer = new G711Framer()
  private closing?: Promise<void>
  private answer = Buffer.alloc(0)

  constructor(readonly codec: TalkbackCodec, private readonly socket: Socket, private readonly target: Target, private readonly base: string, private readonly options: HikvisionTalkOptions) {
    socket.on('drain', () => this.flush())
    socket.on('data', (chunk: Buffer) => this.read(chunk))
    socket.on('close', () => this.lose(new TalkbackFailure('unreachable', `The camera at ${target.at} ended the talk connection.`)))
  }

  write = (g711: Buffer): void => {
    if (this.state === 'open') {
      this.framer.push(g711)
      this.flush()
    }
  }

  close = (): Promise<void> => {
    if (this.state === 'open') {
      this.state = 'closed'
    }
    this.closing ??= this.shutDown()
    return this.closing
  }

  private flush(): void {
    while (this.state === 'open' && !this.socket.writableNeedDrain) {
      const frame = this.framer.take()
      if (!frame) {
        return
      }
      this.socket.write(frame)
    }
  }

  /** The camera says nothing while it takes audio; an answer of 400 or more means it stopped. */
  private read(chunk: Buffer): void {
    if (this.state !== 'open') {
      return
    }
    this.answer = Buffer.concat([this.answer, chunk]).subarray(0, MAX_ANSWER_BYTES)
    const read = readMessage(this.answer)
    if (read === undefined) {
      return
    }
    const status = read === 'invalid' ? 0 : read.message.status ?? 0
    this.answer = read === 'invalid' ? Buffer.alloc(0) : this.answer.subarray(read.used)
    this.target.debug?.(`ISAPI audio at ${this.target.at}: ${status || 'unreadable answer'}`)
    if (status === 401) {
      this.lose(new TalkbackFailure('auth', 'The camera refused the user name or password for audio (Basic).'))
    } else if (status >= 400) {
      this.lose(new TalkbackFailure('unsupported', `The camera at ${this.target.at} refused the audio (${status}).`))
    }
  }

  private lose(failure: TalkbackFailure): void {
    if (this.state !== 'open') {
      return
    }
    this.state = 'lost'
    try {
      this.options.onError?.(failure)
    } catch {}
    void this.close()
  }

  private async shutDown(): Promise<void> {
    this.framer.clear()
    // The end of the connection ends the audio, as it has no length.
    this.socket.end()
    try {
      const answer = await signedCall(this.target, 'PUT', `${this.base}/close`)
      this.target.debug?.(`ISAPI close at ${this.target.at}: ${answer.status}`)
    } catch (error) {
      this.target.debug?.(`ISAPI close at ${this.target.at}: ${error instanceof TalkbackFailure ? error.message : 'failed'}`)
    }
    this.socket.destroy()
  }
}
