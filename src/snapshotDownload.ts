/**
 * Downloading a camera's own snapshot, a JPEG at an http or https address, in Node: no FFmpeg.
 *
 * A camera that asks for a sign-in gets one, as FFmpeg gives it: never before the camera asks, then
 * Digest when the camera offers it (RFC 7616: SHA-256 or MD5, also their -sess forms, qop=auth or
 * none) and Basic otherwise. The sign-in comes from the address's user info, which FFmpeg reads the
 * same way (the last @ ends it, percent escapes are decoded, the first colon splits it), or else
 * from the camera's ONVIF sign-in. A camera's Digest challenge is kept for the next download, so that
 * each takes one round trip; the camera's nonce count goes up with each.
 *
 * Credentials go to the camera only: a redirect to another host, or from https to http, drops
 * them. A redirect never leads to this computer, where a server may trust what comes from it, unless
 * the address asked is on it; and one of an address the camera gave through ONVIF only to the same
 * host. Once a camera's address asked for Digest, a later challenge there that offers only Basic is
 * refused, as one that would take the password in clear; and the camera's ONVIF sign-in, given
 * beside the address, is never sent as Basic over plain http. The Authorization header is never
 * logged, nor put in an error.
 *
 * Only a whole JPEG counts, whatever the content type says: an HTML page, such as a camera's login
 * page, an MJPEG stream or another image is refused as soon as its first bytes show, and a picture
 * without a frame header, a scan and an end marker when it ends (see jpeg.ts). Node checks an
 * https address's certificate, as for any download.
 *
 * Runs in the plugin and in the settings page's server. No Homebridge here.
 */
import type { IncomingMessage } from 'node:http'
import type { LookupFunction } from 'node:net'

import type { JpegFault } from './jpeg.js'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

import { jpegFault } from './jpeg.js'

// Give up on a snapshot after this long. HomeKit stops waiting at about the same time.
export const SNAPSHOT_TIMEOUT = 20 * 1000
// No camera snapshot comes close to this. More means the source is a video stream, not an image.
export const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024
// A camera's snapshot address may send the request on, such as to a login-free path; no more often.
export const MAX_REDIRECTS = 3

/**
 * Why a download gave no JPEG. `downgrade`: the camera offered only Basic where it asked for Digest
 * before. `clear-sign-in`: it asked for Basic over plain http, where the sign-in to send is the
 * camera's ONVIF one. `refused-redirect`: it sent the request on to a host it may not.
 */
export type DownloadFailureKind
  = | 'status'
    | 'auth'
    | 'downgrade'
    | 'clear-sign-in'
    | 'not-jpeg'
    | 'too-large'
    | 'timeout'
    | 'network'
    | 'certificate'
    | 'redirects'
    | 'refused-redirect'
    | 'aborted'

/** What answered instead of a JPEG: `broken` is one that is not whole, such as one cut off. */
export type NotJpeg = 'html' | 'mjpeg' | 'other' | 'broken'

export class SnapshotDownloadError extends Error {
  constructor(
    readonly kind: DownloadFailureKind,
    message: string,
    /**
     * `received`: for a timeout, how many bytes of the picture had come; 0 when none had.
     * `signedIn`: for an answer that is not a JPEG, how the request it came to was signed in, if it was.
     */
    readonly details: { status?: number, notJpeg?: NotJpeg, contentType?: string, code?: string, received?: number, signedIn?: 'basic' | 'digest' } = {},
  ) {
    super(message)
    this.name = 'SnapshotDownloadError'
  }
}

export interface SignIn {
  username: string
  password: string
}

/**
 * What a camera asked for when it last asked: kept between downloads of its address, so that the
 * next one answers at once. One per address and sign-in.
 */
export interface AuthSession {
  scheme?: 'basic' | 'digest'
  challenge?: DigestChallenge
  /** How many requests this nonce has signed. */
  count?: number
  /** Where the challenge came from: scheme, host and port. */
  origin?: string
  /** Where the camera has asked for Digest, scheme, host and port: Basic is not answered there from then on. */
  digestOrigins?: Array<string>
}

export interface DownloadOptions {
  /**
   * The camera's ONVIF sign-in: used when the address has no user info of its own, and only when the
   * camera asks; never as Basic over plain http, which would send its password in clear.
   */
  signIn?: SignIn
  /** Follow a redirect only to the host of the address, on any port: for one the camera gave itself. */
  sameHost?: boolean
  /** Keeps the camera's challenge for the next download. */
  session?: AuthSession
  /** Milliseconds for the whole download, redirects and sign-in included. */
  timeout?: number
  maxBytes?: number
  signal?: AbortSignal
}

export interface Downloaded {
  image: Buffer
  /** The content type the camera gave, or image/jpeg for a JPEG it gave none for. */
  type: string
  /** How the camera was signed in to, if it asked. */
  auth?: 'basic' | 'digest'
  /** The address the picture came from, after any redirect, without user info. */
  address: string
}

export interface DigestChallenge {
  realm: string
  nonce: string
  opaque?: string
  algorithm: 'MD5' | 'MD5-sess' | 'SHA-256' | 'SHA-256-sess'
  /** Undefined for a camera that gives no qop, as RFC 2069 has it. */
  qop?: 'auth'
  /** How the camera named the algorithm, to name it back the same way; undefined when it gave none. */
  algorithmAsGiven?: string
}

interface Challenge {
  scheme: string
  params: Record<string, string>
}

const ADDRESS = /^(https?):\/\/([^/?#]*)((?:[/?#].*)?)$/is
const JPEG_TYPES = /^image\/(?:jpeg|jpg|pjpeg)\b/i

/** Decodes %XX escapes as FFmpeg does: an escape that is not one is left as it is. */
export function decodeLeniently(text: string): string {
  if (!text.includes('%')) {
    return text
  }
  const bytes: Array<number> = []
  for (let index = 0; index < text.length; index++) {
    const escape = /^%[0-9a-f]{2}/i.exec(text.slice(index, index + 3))
    if (escape) {
      bytes.push(Number.parseInt(text.slice(index + 1, index + 3), 16))
      index += 2
    } else {
      const codePoint = text.codePointAt(index)!
      const character = String.fromCodePoint(codePoint)
      bytes.push(...Buffer.from(character, 'utf8'))
      index += character.length - 1
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/**
 * Splits an address into the one requested and its sign-in, as FFmpeg reads it: the last @ before
 * the path ends the user info, which is percent-decoded, and the first colon splits it.
 */
export function splitAddress(address: string): { url: URL, signIn?: SignIn } {
  const parts = ADDRESS.exec(address.trim())
  if (!parts) {
    throw new SnapshotDownloadError('network', 'The snapshot address must start with http:// or https://.')
  }
  const [, scheme, authority, rest] = parts
  const at = authority.lastIndexOf('@')
  const userInfo = at < 0 ? undefined : decodeLeniently(authority.slice(0, at))
  let url: URL
  try {
    url = new URL(`${scheme.toLowerCase()}://${authority.slice(at + 1)}${rest}`)
  } catch {
    throw new SnapshotDownloadError('network', 'The snapshot address is not a valid address.')
  }
  url.hash = ''
  if (userInfo === undefined || userInfo === '') {
    return { url }
  }
  const colon = userInfo.indexOf(':')
  return { url, signIn: colon < 0 ? { username: userInfo, password: '' } : { username: userInfo.slice(0, colon), password: userInfo.slice(colon + 1) } }
}

/** The challenges in WWW-Authenticate headers: a header may hold several, and there may be several headers. */
export function parseChallenges(values: ReadonlyArray<string>): Array<Challenge> {
  const challenges: Array<Challenge> = []
  for (const value of values) {
    let index = 0
    let current: Challenge | undefined
    const skip = (characters: RegExp): void => {
      while (index < value.length && characters.test(value[index]!)) {
        index++
      }
    }
    while (index < value.length) {
      skip(/[\s,]/)
      const start = index
      while (index < value.length && !/[\s,=]/.test(value[index]!)) {
        index++
      }
      const token = value.slice(start, index)
      if (token === '') {
        index++
        continue
      }
      skip(/\s/)
      if (value[index] === '=' && current) {
        index++
        skip(/\s/)
        let text = ''
        if (value[index] === '"') {
          index++
          while (index < value.length && value[index] !== '"') {
            if (value[index] === '\\' && index + 1 < value.length) {
              index++
            }
            text += value[index]
            index++
          }
          index++
        } else {
          const begin = index
          while (index < value.length && !/[\s,]/.test(value[index]!)) {
            index++
          }
          text = value.slice(begin, index)
        }
        current.params[token.toLowerCase()] = text
      } else if (value[index] === '=') {
        // A token68 or a parameter without a scheme: nothing to sign in with.
        skip(/[=]/)
      } else {
        current = { scheme: token.toLowerCase(), params: {} }
        challenges.push(current)
      }
    }
  }
  return challenges
}

const ALGORITHMS: Record<string, DigestChallenge['algorithm']> = {
  'md5': 'MD5',
  'md5-sess': 'MD5-sess',
  'sha-256': 'SHA-256',
  'sha-256-sess': 'SHA-256-sess',
}

/** The Digest challenge to answer, SHA-256 before MD5; undefined when there is none the plugin can answer. */
export function pickDigest(challenges: ReadonlyArray<Challenge>): DigestChallenge | undefined {
  const answerable: Array<DigestChallenge> = []
  for (const { scheme, params } of challenges) {
    if (scheme !== 'digest' || params.realm === undefined || !params.nonce) {
      continue
    }
    const algorithm = ALGORITHMS[(params.algorithm ?? 'MD5').toLowerCase()]
    const qops = params.qop?.split(',').map(qop => qop.trim().toLowerCase())
    // Only auth-int: the body would have to be signed, which no camera asks of a snapshot.
    if (!algorithm || (qops && !qops.includes('auth'))) {
      continue
    }
    answerable.push({
      realm: params.realm,
      nonce: params.nonce,
      algorithm,
      ...(params.opaque !== undefined && { opaque: params.opaque }),
      ...(qops && { qop: 'auth' as const }),
      ...(params.algorithm !== undefined && { algorithmAsGiven: params.algorithm }),
    })
  }
  return answerable.find(challenge => challenge.algorithm.startsWith('SHA-256')) ?? answerable[0]
}

function quoted(text: string): string {
  return `"${text.replace(/["\\]/g, '\\$&')}"`
}

function hash(algorithm: DigestChallenge['algorithm'], text: string): string {
  return createHash(algorithm.startsWith('SHA-256') ? 'sha256' : 'md5').update(text, 'utf8').digest('hex')
}

/** The Authorization header that answers a Digest challenge, for one request. */
export function digestAuthorization(challenge: DigestChallenge, signIn: SignIn, method: string, uri: string, count: number, cnonce = randomBytes(16).toString('hex')): string {
  const nc = count.toString(16).padStart(8, '0')
  let ha1 = hash(challenge.algorithm, `${signIn.username}:${challenge.realm}:${signIn.password}`)
  if (challenge.algorithm.endsWith('-sess')) {
    ha1 = hash(challenge.algorithm, `${ha1}:${challenge.nonce}:${cnonce}`)
  }
  const ha2 = hash(challenge.algorithm, `${method}:${uri}`)
  const response = challenge.qop
    ? hash(challenge.algorithm, `${ha1}:${challenge.nonce}:${nc}:${cnonce}:${challenge.qop}:${ha2}`)
    : hash(challenge.algorithm, `${ha1}:${challenge.nonce}:${ha2}`)
  // RFC 7616 names a user name that is not plain ASCII with username*.
  const username = /^[\x20-\x7E]*$/.test(signIn.username)
    ? `username=${quoted(signIn.username)}`
    : `username*=UTF-8''${encodeURIComponent(signIn.username)}`
  return [
    `Digest ${username}`,
    `realm=${quoted(challenge.realm)}`,
    `nonce=${quoted(challenge.nonce)}`,
    `uri=${quoted(uri)}`,
    ...(challenge.algorithmAsGiven !== undefined ? [`algorithm=${challenge.algorithmAsGiven}`] : []),
    `response=${quoted(response)}`,
    ...(challenge.opaque !== undefined ? [`opaque=${quoted(challenge.opaque)}`] : []),
    ...(challenge.qop ? [`qop=${challenge.qop}`, `nc=${nc}`, `cnonce=${quoted(cnonce)}`] : []),
  ].join(', ')
}

export function basicAuthorization(signIn: SignIn): string {
  return `Basic ${Buffer.from(`${signIn.username}:${signIn.password}`, 'utf8').toString('base64')}`
}

/** The address without user info, for messages and the log. */
export function plainAddress(url: URL): string {
  const copy = new URL(url.href)
  copy.username = ''
  copy.password = ''
  return copy.href
}

/** Whether a redirect keeps the sign-in: to the same host, and not from https to http. */
export function keepsSignIn(from: URL, to: URL): boolean {
  return to.hostname.toLowerCase() === from.hostname.toLowerCase() && !(from.protocol === 'https:' && to.protocol === 'http:')
}

const LOOPBACK = new BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8)
LOOPBACK.addSubnet('0.0.0.0', 8)
LOOPBACK.addAddress('::1', 'ipv6')
LOOPBACK.addAddress('::', 'ipv6')

/** Whether a host name or IP address, as a URL has it, is this computer's own loopback. */
export function isLoopback(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  const family = isIP(name)
  return family ? LOOPBACK.check(name, family === 6 ? 'ipv6' : 'ipv4') : name === 'localhost' || name.endsWith('.localhost')
}

function refusedLoopback(): SnapshotDownloadError {
  return new SnapshotDownloadError('refused-redirect', 'The snapshot address sent the request on to the computer Homebridge runs on; it is not followed there.')
}

/** Looks a host up, and refuses one whose name leads to this computer. */
const lookupElsewhere: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, options, (error, address, family) => {
    const found = (Array.isArray(address) ? address : [{ address }]) as Array<{ address: string }>
    if (!error && found.some(({ address }) => isLoopback(address))) {
      callback(refusedLoopback(), '', 0)
    } else {
      callback(error, address, family)
    }
  })
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${bytes / 1024 / 1024} MB` : `${bytes} bytes`
}

function originOf(url: URL): string {
  return `${url.protocol}//${url.host}`
}

/** What a response that is not a JPEG is, from its content type and first bytes. */
function notJpegKind(type: string, start: Buffer): NotJpeg {
  if (/^(?:multipart|video)\//i.test(type)) {
    return 'mjpeg'
  }
  if (/html/i.test(type) || /^\s*</.test(start.subarray(0, 64).toString('latin1'))) {
    return 'html'
  }
  return 'other'
}

const NOT_JPEG_TEXT: Record<NotJpeg, string> = {
  html: 'a web page',
  mjpeg: 'an MJPEG video stream',
  other: 'something that is not a JPEG',
  broken: 'a JPEG that is not whole',
}

const JPEG_FAULT_TEXT: Record<JpegFault, string> = {
  start: 'it does not start as one',
  frame: 'it has no frame header',
  scan: 'it has no picture data',
  end: 'it does not end where a JPEG ends',
}

function isCertificateError(code: string | undefined): boolean {
  return /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code ?? '')
}

interface Attempt {
  url: URL
  authorization?: string
  /** Sent there by another host: not when it is this computer. */
  elsewhere: boolean
}

interface Answer {
  response: IncomingMessage
  /** The first bytes of the body, read when the response is a 200. */
  body?: Buffer
}

/**
 * Downloads the JPEG at `address`. Rejects with a SnapshotDownloadError, which says why and never
 * holds a password or the Authorization header.
 */
export async function downloadSnapshot(address: string, options: DownloadOptions = {}): Promise<Downloaded> {
  const timeout = options.timeout ?? SNAPSHOT_TIMEOUT
  const maxBytes = options.maxBytes ?? MAX_SNAPSHOT_BYTES
  const session = options.session ?? {}
  const split = splitAddress(address)
  let url = split.url
  let signIn: SignIn | undefined = split.signIn ?? options.signIn
  // The camera's ONVIF sign-in, given beside the address, rather than the address's own.
  const onvifSignIn = !split.signIn && options.signIn !== undefined
  const asked = url.hostname.toLowerCase()
  const onThisComputer = isLoopback(asked)

  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  if (options.signal?.aborted) {
    controller.abort()
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  let timedOut = false
  // The bytes of the answer read so far, for a timeout to say whether the camera was still sending.
  let received = 0
  const deadline = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeout)
  deadline.unref?.()

  const request = (attempt: Attempt): Promise<IncomingMessage> => new Promise((resolve, reject) => {
    const client = attempt.url.protocol === 'https:' ? https : http
    const outgoing = client.request({
      protocol: attempt.url.protocol,
      hostname: attempt.url.hostname.replace(/^\[|\]$/g, ''),
      port: attempt.url.port || undefined,
      path: `${attempt.url.pathname}${attempt.url.search}`,
      method: 'GET',
      // A connection of its own: a camera that closes idle connections would otherwise reset a
      // reused one now and then.
      agent: false,
      headers: {
        Accept: 'image/jpeg, image/*;q=0.8',
        ...(attempt.authorization && { Authorization: attempt.authorization }),
      },
      ...(attempt.elsewhere && { lookup: lookupElsewhere }),
      signal: controller.signal,
    }, resolve)
    outgoing.on('error', reject)
    outgoing.end()
  })

  const fail = (error: unknown): never => {
    if (error instanceof SnapshotDownloadError) {
      throw error
    }
    if (timedOut) {
      throw new SnapshotDownloadError('timeout', `Fetching the snapshot did not finish within ${timeout / 1000} seconds.`, { received })
    }
    if (options.signal?.aborted) {
      throw new SnapshotDownloadError('aborted', 'Fetching the snapshot was stopped.')
    }
    const code = (error as NodeJS.ErrnoException).code
    if (isCertificateError(code)) {
      throw new SnapshotDownloadError('certificate', `The camera's certificate could not be verified (${(error as Error).message}).`, { code })
    }
    throw new SnapshotDownloadError('network', `HTTP snapshot error: ${(error as Error).message}`, { code })
  }

  /** The Authorization header for a request to `target`, from what the camera asked last time. */
  const authorizationFor = (target: URL): string | undefined => {
    if (!signIn || session.origin !== originOf(target)) {
      return undefined
    }
    if (session.scheme === 'basic') {
      return basicAuthorization(signIn)
    }
    if (session.scheme === 'digest' && session.challenge) {
      session.count = (session.count ?? 0) + 1
      return digestAuthorization(session.challenge, signIn, 'GET', `${target.pathname}${target.search}`, session.count)
    }
    return undefined
  }

  /**
   * Takes the camera's challenge into the session; false when there is none to answer. Throws for
   * Basic where the password must not go that way.
   */
  const takeChallenge = (response: IncomingMessage, target: URL): boolean => {
    const challenges = parseChallenges(response.headersDistinct['www-authenticate'] ?? [])
    const digest = pickDigest(challenges)
    const origin = originOf(target)
    if (digest) {
      if (!session.digestOrigins?.includes(origin)) {
        session.digestOrigins = [...(session.digestOrigins ?? []), origin]
      }
      Object.assign(session, { scheme: 'digest', challenge: digest, count: 0, origin })
      return true
    }
    if (challenges.some(challenge => challenge.scheme === 'basic')) {
      if (session.digestOrigins?.includes(origin)) {
        throw new SnapshotDownloadError('downgrade', 'The camera asked for a Basic sign-in for its snapshot where it asked for Digest before, which would send the password in clear; it is not sent until Homebridge restarts.', { status: response.statusCode })
      }
      if (onvifSignIn && target.protocol === 'http:') {
        throw new SnapshotDownloadError('clear-sign-in', 'The camera asks for a Basic sign-in for its snapshot over plain http, which would send the camera\'s ONVIF password in clear; it is not sent. With a user name and password in the address, the plugin signs in with those.', { status: response.statusCode })
      }
      Object.assign(session, { scheme: 'basic', challenge: undefined, count: 0, origin })
      return true
    }
    return false
  }

  const read = (response: IncomingMessage): Promise<Answer> => new Promise((resolve, reject) => {
    const type = String(response.headers['content-type'] ?? '')
    // A stream, such as MJPEG, is not read past its headers.
    if (/^(?:multipart|video)\//i.test(type)) {
      response.destroy()
      reject(new SnapshotDownloadError('not-jpeg', `The snapshot address answers with ${NOT_JPEG_TEXT.mjpeg}, not a JPEG.`, { notJpeg: 'mjpeg', contentType: type }))
      return
    }
    const chunks: Array<Buffer> = []
    let length = 0
    let checked = false
    response.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      length += chunk.length
      received = length
      if (length > maxBytes) {
        response.destroy()
        reject(new SnapshotDownloadError('too-large', `The snapshot is larger than ${sizeText(maxBytes)}.`))
        return
      }
      if (!checked && length >= 2) {
        checked = true
        const start = Buffer.concat(chunks)
        // Some cameras label their JPEG wrongly, and a label is no picture: the signature counts.
        if (!(start[0] === 0xFF && start[1] === 0xD8)) {
          response.destroy()
          const kind = notJpegKind(type, start)
          reject(new SnapshotDownloadError('not-jpeg', `The snapshot address answers with ${NOT_JPEG_TEXT[kind]} (Content-Type: ${type || 'none'}), not a JPEG.`, { notJpeg: kind, contentType: type }))
        }
      }
    })
    response.on('error', reject)
    response.on('end', () => {
      const body = Buffer.concat(chunks)
      if (body.length === 0) {
        reject(new SnapshotDownloadError('status', 'Failed to fetch snapshot: empty response', { status: response.statusCode }))
      } else if (body.length < 2) {
        reject(new SnapshotDownloadError('not-jpeg', `The snapshot address answers with ${NOT_JPEG_TEXT.other} (Content-Type: ${type || 'none'}), not a JPEG.`, { notJpeg: 'other', contentType: type }))
      } else if (jpegFault(body)) {
        // Sent to HomeKit as it came, so it must be a picture, not just start as one.
        reject(new SnapshotDownloadError('not-jpeg', `The snapshot address answers with ${NOT_JPEG_TEXT.broken} (${JPEG_FAULT_TEXT[jpegFault(body)!]}).`, { notJpeg: 'broken', contentType: type }))
      } else {
        resolve({ response, body })
      }
    })
  })

  try {
    let redirects = 0
    // Whether the session's challenge came in this download, so that a refusal of it is final.
    let fresh = false
    let staleRetried = false
    for (;;) {
      const authorization = authorizationFor(url)
      const response = await request({ url, authorization, elsewhere: !onThisComputer && url.hostname.toLowerCase() !== asked }).catch(fail)
      const status = response.statusCode ?? 0

      if (status === 401) {
        // Nothing of the body is needed, and agent: false means the connection is never reused:
        // closing it stops a body that never ends from keeping it open after the download.
        response.destroy()
        if (!signIn) {
          throw new SnapshotDownloadError('auth', split.signIn || options.signIn
            ? 'The snapshot address sent the request on to another host, which asks for a sign-in; the camera\'s is not sent there.'
            : 'The camera asks for a user name and password for its snapshot, and none is set.', { status })
        }
        if (!takeChallenge(response, url)) {
          throw new SnapshotDownloadError('auth', 'The camera asks for a sign-in the plugin cannot give for its snapshot (neither Digest nor Basic).', { status })
        }
        // The first answer to a challenge, or one from an earlier download whose nonce the camera
        // has since let go of, which many cameras do without saying stale=true.
        if (!authorization || !fresh) {
          fresh = true
          continue
        }
        const stale = parseChallenges(response.headersDistinct['www-authenticate'] ?? []).some(challenge => challenge.scheme === 'digest' && /^true$/i.test(challenge.params.stale ?? ''))
        if (stale && !staleRetried) {
          staleRetried = true
          continue
        }
        Object.assign(session, { scheme: undefined, challenge: undefined, count: 0, origin: undefined })
        throw new SnapshotDownloadError('auth', 'The camera refused the user name or password for its snapshot.', { status })
      }

      if (status >= 300 && status < 400 && response.headers.location) {
        response.destroy()
        if (++redirects > MAX_REDIRECTS) {
          throw new SnapshotDownloadError('redirects', `The snapshot address sent the request on more than ${MAX_REDIRECTS} times.`)
        }
        let next: URL
        try {
          next = new URL(response.headers.location, url)
        } catch {
          throw new SnapshotDownloadError('status', `The snapshot address sent the request on to an address that is not one (HTTP status: ${status}).`, { status })
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new SnapshotDownloadError('status', `The snapshot address sent the request on to ${next.protocol} (HTTP status: ${status}).`, { status })
        }
        if (next.hostname.toLowerCase() !== asked) {
          if (options.sameHost) {
            throw new SnapshotDownloadError('refused-redirect', 'The snapshot address sent the request on to another host; it is not followed there.', { status })
          }
          if (!onThisComputer && isLoopback(next.hostname)) {
            throw refusedLoopback()
          }
        }
        // The camera's credentials stay with the camera, and never go in clear after https.
        if (!keepsSignIn(url, next)) {
          signIn = undefined
        }
        next.username = ''
        next.password = ''
        next.hash = ''
        url = next
        continue
      }

      if (status !== 200) {
        response.destroy()
        throw new SnapshotDownloadError('status', `Failed to fetch snapshot, HTTP status: ${status}`, { status })
      }

      const { body } = await read(response).catch((error: unknown) => {
        if (error instanceof SnapshotDownloadError && error.kind === 'not-jpeg' && authorization) {
          error.details.signedIn = authorization.startsWith('Digest') ? 'digest' : 'basic'
        }
        return fail(error)
      })
      const type = String(response.headers['content-type'] ?? '')
      return {
        image: body!,
        type: JPEG_TYPES.test(type) ? type : 'image/jpeg',
        ...(authorization && { auth: authorization.startsWith('Digest') ? 'digest' as const : 'basic' as const }),
        address: plainAddress(url),
      }
    }
  } catch (error) {
    return fail(error)
  } finally {
    clearTimeout(deadline)
    options.signal?.removeEventListener('abort', onAbort)
  }
}
