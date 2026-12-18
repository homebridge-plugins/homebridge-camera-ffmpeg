/**
 * Signing in to a camera over RTSP or HTTP: reading its challenges (WWW-Authenticate), and HTTP
 * Basic and Digest (RFC 2617, MD5, with qop=auth or without) for the answer.
 *
 * Protocols that a camera maker bent build their own Authorization header from digestResponse()
 * and formatDigest(), so that this file's choices never change bytes a camera was tested with.
 */
import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'

/** One challenge: its scheme in lower case, and its parameters by lower-case name. */
export interface Challenge {
  scheme: string
  params: Record<string, string>
}

export function md5(text: string): string {
  return createHash('md5').update(text, 'utf8').digest('hex')
}

/** A random client nonce. */
export function newCnonce(): string {
  return randomBytes(16).toString('hex')
}

/** The challenges in WWW-Authenticate values; one value may hold several. */
export function parseChallenges(values: ReadonlyArray<string>): Array<Challenge> {
  const challenges: Array<Challenge> = []
  for (const value of values) {
    // A new challenge starts where a scheme name follows a comma.
    for (const part of value.split(/,\s*(?=(?:basic|digest)\s)/i)) {
      const trimmed = part.trim()
      const scheme = /^[\w-]+/.exec(trimmed)?.[0]
      if (!scheme) {
        continue
      }
      const params: Record<string, string> = {}
      for (const param of trimmed.slice(scheme.length).matchAll(/([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g)) {
        params[param[1]!.toLowerCase()] = (param[2] ?? param[3] ?? '').replace(/\\(.)/g, '$1')
      }
      challenges.push({ scheme: scheme.toLowerCase(), params })
    }
  }
  return challenges
}

/** Digest with MD5 if the camera offers it, otherwise Basic; nothing when it offers neither. */
export function pickChallenge(challenges: ReadonlyArray<Challenge>): Challenge | undefined {
  const digest = challenges.find(challenge => challenge.scheme === 'digest' && challenge.params.nonce !== undefined && /^(?:md5)?$/i.test(challenge.params.algorithm ?? ''))
  return digest ?? challenges.find(challenge => challenge.scheme === 'basic')
}

export function basicAuthorization(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
}

export interface DigestInput {
  username: string
  /** The secret that goes into HA1: the password, or what a camera maker makes of it. */
  password: string
  realm: string
  nonce: string
  method: string
  uri: string
  /** With qop=auth: the nonce count as eight hex digits, and the client nonce. */
  qop?: { nc: string, cnonce: string }
}

/** The response hash of RFC 2617 for MD5. */
export function digestResponse(input: DigestInput): string {
  const ha1 = md5(`${input.username}:${input.realm}:${input.password}`)
  const ha2 = md5(`${input.method}:${input.uri}`)
  return input.qop
    ? md5(`${ha1}:${input.nonce}:${input.qop.nc}:${input.qop.cnonce}:auth:${ha2}`)
    : md5(`${ha1}:${input.nonce}:${ha2}`)
}

function quoted(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`
}

/** `Digest name="value", …`; a field given `bare` goes without quotes, as qop, nc and algorithm do. */
export function formatDigest(fields: ReadonlyArray<[name: string, value: string, bare?: 'bare']>): string {
  return `Digest ${fields.map(([name, value, bare]) => `${name}=${bare ? value : quoted(value)}`).join(', ')}`
}

export interface Credentials {
  username: string
  password: string
}

/**
 * The Authorization header for a challenge from pickChallenge(). Digest uses qop=auth when the
 * camera offers it, and gives back its opaque and algorithm. `nc` counts the requests made with
 * this nonce, from 1.
 */
export function authorization(challenge: Challenge, credentials: Credentials, method: string, uri: string, nc = 1, cnonce = newCnonce()): string {
  if (challenge.scheme === 'basic') {
    return basicAuthorization(credentials.username, credentials.password)
  }
  const { realm = '', nonce = '', opaque, algorithm } = challenge.params
  const auth = (challenge.params.qop ?? '').split(',').map(option => option.trim().toLowerCase()).includes('auth')
  const qop = auth ? { nc: nc.toString(16).padStart(8, '0'), cnonce } : undefined
  const response = digestResponse({ ...credentials, realm, nonce, method, uri, qop })
  const fields: Array<[string, string, 'bare'?]> = [['username', credentials.username], ['realm', realm], ['nonce', nonce], ['uri', uri]]
  if (qop) {
    fields.push(['qop', 'auth', 'bare'], ['nc', qop.nc, 'bare'], ['cnonce', qop.cnonce])
  }
  fields.push(['response', response])
  if (opaque !== undefined) {
    fields.push(['opaque', opaque])
  }
  if (algorithm !== undefined) {
    fields.push(['algorithm', algorithm, 'bare'])
  }
  return formatDigest(fields)
}
