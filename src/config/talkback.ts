/**
 * Where a camera's talk-back goes: the Home app's microphone, out through the camera's speaker.
 * There are two ways to set it, and this decides between them for the plugin, the settings page
 * and Play Test Tone alike:
 *
 * - `videoConfig.returnAudioTarget`: FFmpeg output options, as before;
 * - `videoConfig.talkback`: a kind of camera the plugin talks to itself, `{ "type": "hikvision" }`.
 *
 * When both are set, returnAudioTarget is used. A talkback block without a known type is off, as
 * the Homebridge UI's classic form may write `{ "https": false }` into every camera.
 *
 * The camera's address and sign-in come from the stream address in `source`, so a talkback block
 * stores no password of its own unless it is told to: `host`, `port`, `username` and `password`
 * replace what the stream address says, for a stream that comes through a recorder or a relay.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import { splitArgs } from '../ffmpeg/splitArgs.js'

/**
 * The cameras the plugin talks to itself:
 * - `onvif`: the ONVIF audio backchannel, over the stream's own RTSP address;
 * - `tplink`: TP-Link's MULTITRANS, on the RTSP port;
 * - `tplink-streamd`: TP-Link's older firmware, on port 8800;
 * - `hikvision`: Hikvision's ISAPI two-way audio, on the web port.
 */
export const TALKBACK_TYPES = ['onvif', 'tplink', 'tplink-streamd', 'hikvision'] as const

export type TalkbackType = typeof TALKBACK_TYPES[number]

/** `videoConfig.talkback` as a config holds it. */
export interface TalkbackSettings {
  type?: TalkbackType
  /** In place of the stream address's host. */
  host?: string
  /** In place of the port the type uses. */
  port?: number
  /** In place of the stream address's user name. */
  username?: string
  /** In place of the stream address's password. */
  password?: string
  /** Hikvision: the two-way audio channel; 1 by default. */
  channel?: number
  /** Hikvision: over https; false by default. */
  https?: boolean
}

/** The port each type talks on when neither `port` nor, for the RTSP ones, the stream address gives one. */
export function defaultPort(type: TalkbackType, https = false): number {
  switch (type) {
    case 'tplink-streamd':
      return 8800
    case 'hikvision':
      return https ? 443 : 80
    default:
      return 554
  }
}

/** Where the user name and password come from. */
export type SignInFrom = 'source' | 'onvif' | 'override' | 'none'

/** Where a built-in talk-back connects, and with which sign-in. */
export interface TalkbackTarget {
  type: TalkbackType
  /** A host name or address; an IPv6 address without its brackets. */
  host: string
  port: number
  username?: string
  password?: string
  /** onvif: the stream's RTSP address, at the host and port above, without a user name or password. */
  url?: string
  /** hikvision */
  channel?: number
  https?: boolean
  hostFrom: 'source' | 'override'
  portFrom: 'source' | 'override' | 'default'
  signInFrom: SignInFrom
}

/**
 * Why a talkback block cannot be used:
 * - `not-object`: talkback is set, but not as an object;
 * - `unknown-type`: its type is none of TALKBACK_TYPES;
 * - `no-host`: neither `host` nor the stream address names the camera;
 * - `not-rtsp`: onvif, whose stream address does not start with rtsp://.
 */
export type TalkbackProblem = 'not-object' | 'unknown-type' | 'no-host' | 'not-rtsp'

export type TalkbackRoute
  /** No talking back. */
  = | { way: 'off' }
  /** FFmpeg output options; `ignored` when a talkback block with a type is set too. */
    | { way: 'ffmpeg', options: string, ignored: boolean }
    | { way: 'built-in', target: TalkbackTarget }
    | { way: 'unusable', problem: TalkbackProblem, type?: string }

/** The parts of a stream address talking back uses. */
export interface StreamAddress {
  scheme: string
  /** Without the brackets of an IPv6 address. */
  host: string
  port?: number
  /** Percent-decoded; undefined when the address has no user info. */
  username?: string
  password?: string
  /** The path, query and fragment, as written. */
  rest: string
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** A whole number from min to max, as a number or as text that is one. */
function whole(value: unknown, min: number, max: number): number | undefined {
  const number = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number >= min && number <= max ? number : undefined
}

const URL_PARTS = /^([a-z][a-z\d+.-]*):\/\/([^/?#]*)((?:[/?#].*)?)$/is
const HOST_AND_PORT = /^(\[[^\]]+\]|[^:]*)(?::(\d*))?$/

/**
 * The first input of FFmpeg options that is an address, such as the rtsp://user:pass@host:554/…
 * after `-i`. Like FFmpeg, the last @ ends the user info, so a password may hold an @.
 */
export function streamAddress(source: unknown): StreamAddress | undefined {
  if (typeof source !== 'string') {
    return undefined
  }
  const tokens = splitArgs(source)
  for (let index = 0; index < tokens.length - 1; index++) {
    const url = tokens[index] === '-i' ? URL_PARTS.exec(tokens[index + 1]!) : null
    if (!url) {
      continue
    }
    const [, scheme, authority, rest] = url
    const at = authority!.lastIndexOf('@')
    const parts = HOST_AND_PORT.exec(at < 0 ? authority! : authority!.slice(at + 1))
    const host = parts?.[1]?.replace(/^\[(.*)\]$/, '$1')
    if (!host) {
      continue
    }
    const address: StreamAddress = { scheme: scheme!.toLowerCase(), host, rest: rest! }
    const port = whole(parts![2], 1, 65535)
    if (port !== undefined) {
      address.port = port
    }
    if (at >= 0) {
      const userInfo = authority!.slice(0, at)
      const colon = userInfo.indexOf(':')
      address.username = decoded(colon < 0 ? userInfo : userInfo.slice(0, colon))
      address.password = colon < 0 ? undefined : decoded(userInfo.slice(colon + 1))
    }
    return address
  }
  return undefined
}

/** Whether `videoConfig.talkback` asks for talking back: an object with a type. */
export function talkbackSet(value: unknown): boolean {
  return isObject(value) && text(value.type) !== undefined
}

/** Whether returnAudioTarget is set, as the plugin uses it. */
export function returnAudioTargetSet(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** The address for an RTSP request: an IPv6 host goes in brackets. */
function urlHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host
}

/** Where the built-in talk-back of a camera goes, from its talkback block, `source` and ONVIF link. */
function builtIn(camera: Record<string, unknown>, settings: Record<string, unknown>, type: TalkbackType): TalkbackRoute {
  const video = isObject(camera.videoConfig) ? camera.videoConfig : {}
  const source = streamAddress(video.source)
  const hostOverride = text(settings.host)?.trim().replace(/^\[(.*)\]$/, '$1')
  const host = hostOverride ?? source?.host
  if (!host) {
    return { way: 'unusable', problem: 'no-host', type }
  }
  if (type === 'onvif' && source?.scheme !== 'rtsp') {
    return { way: 'unusable', problem: 'not-rtsp', type }
  }
  const https = type === 'hikvision' && settings.https === true
  const portOverride = whole(settings.port, 1, 65535)
  // The RTSP ones talk where the stream comes from; the others on a port of their own.
  const sourcePort = (type === 'onvif' || type === 'tplink') && source?.scheme === 'rtsp' && hostOverride === undefined ? source.port : undefined
  const port = portOverride ?? sourcePort ?? defaultPort(type, https)
  const target: TalkbackTarget = {
    type,
    host,
    port,
    hostFrom: hostOverride === undefined ? 'source' : 'override',
    portFrom: portOverride !== undefined ? 'override' : sourcePort !== undefined ? 'source' : 'default',
    signInFrom: 'none',
  }
  // The sign-in: the stream address's, or the ONVIF link's when the address has none. Each
  // override replaces its own part.
  const onvif = isObject(camera.onvif) ? camera.onvif : {}
  const linked = text(onvif.address) !== undefined
  if (source?.username !== undefined) {
    target.username = source.username
    target.password = source.password ?? ''
    target.signInFrom = 'source'
  } else if (linked && text(onvif.username) !== undefined) {
    target.username = onvif.username as string
    target.password = typeof onvif.password === 'string' ? onvif.password : ''
    target.signInFrom = 'onvif'
  }
  const username = text(settings.username)
  const password = typeof settings.password === 'string' && settings.password !== '' ? settings.password : undefined
  if (username !== undefined || password !== undefined) {
    target.username = username ?? target.username ?? ''
    target.password = password ?? target.password ?? ''
    target.signInFrom = 'override'
  }
  if (type === 'onvif') {
    target.url = `rtsp://${urlHost(host)}${portOverride === undefined && source!.port === undefined ? '' : `:${port}`}${source!.rest}`
  }
  if (type === 'hikvision') {
    target.channel = whole(settings.channel, 1, 999) ?? 1
    target.https = https
  }
  return { way: 'built-in', target }
}

/** How a camera talks back, as the plugin does it. */
export function talkbackRoute(camera: unknown): TalkbackRoute {
  const given = isObject(camera) ? camera : {}
  const video = isObject(given.videoConfig) ? given.videoConfig : {}
  const settings = video.talkback
  if (returnAudioTargetSet(video.returnAudioTarget)) {
    return { way: 'ffmpeg', options: video.returnAudioTarget, ignored: talkbackSet(settings) }
  }
  // What the classic form writes for a camera that does not talk back.
  if (settings === undefined || settings === null || settings === false || settings === '') {
    return { way: 'off' }
  }
  if (!isObject(settings)) {
    return { way: 'unusable', problem: 'not-object' }
  }
  const type = text(settings.type)
  if (type === undefined) {
    return { way: 'off' }
  }
  if (!(TALKBACK_TYPES as ReadonlyArray<string>).includes(type)) {
    return { way: 'unusable', problem: 'unknown-type', type }
  }
  return builtIn(given, settings, type as TalkbackType)
}

/** Where a target talks, as the settings page says it: host and port, an IPv6 host in brackets. */
export function targetAddress(target: TalkbackTarget): string {
  return `${urlHost(target.host)}:${target.port}`
}

/** The ISAPI address Hikvision takes two-way audio at, with its channel. */
const ISAPI_AUDIO = /^\/ISAPI\/System\/TwoWayAudio\/channels\/(\d+)\/audioData\b/i

/**
 * The talkback block for a returnAudioTarget that sends to a camera the plugin can now talk to
 * itself, as a wrapper script around FFmpeg did: a `multitrans://` or `streamd://` address for
 * TP-Link, or Hikvision's ISAPI audioData address. It holds only what differs from what the stream
 * address gives: a host, port, user name or password of its own, and Hikvision's channel and https.
 */
export function talkbackFromTarget(camera: unknown): TalkbackSettings | undefined {
  const given = isObject(camera) ? camera : {}
  const video = isObject(given.videoConfig) ? given.videoConfig : {}
  if (typeof video.returnAudioTarget !== 'string') {
    return undefined
  }
  for (const token of splitArgs(video.returnAudioTarget)) {
    const address = streamAddress(`-i ${token}`)
    if (!address) {
      continue
    }
    const scheme = address.scheme
    const channel = /^https?$/.test(scheme) ? ISAPI_AUDIO.exec(address.rest)?.[1] : undefined
    const type: TalkbackType | undefined = scheme === 'multitrans' ? 'tplink' : scheme === 'streamd' ? 'tplink-streamd' : channel !== undefined ? 'hikvision' : undefined
    if (type === undefined) {
      continue
    }
    const https = scheme === 'https'
    const settings: TalkbackSettings = { type }
    const extra: TalkbackSettings = {}
    if (type === 'hikvision') {
      if (Number(channel) !== 1) {
        extra.channel = Number(channel)
      }
      if (https) {
        extra.https = true
      }
    }
    const resolve = (): TalkbackRoute => talkbackRoute({ ...given, videoConfig: { ...video, returnAudioTarget: undefined, talkback: { ...settings, ...extra } } })
    let route = resolve()
    if (route.way !== 'built-in' || route.target.host !== address.host) {
      settings.host = address.host
      route = resolve()
    }
    const port = address.port ?? defaultPort(type, https)
    if (route.way === 'built-in' && route.target.port !== port) {
      settings.port = port
    }
    if (route.way === 'built-in' && address.username !== undefined) {
      if (route.target.username !== address.username) {
        settings.username = address.username
      }
      if (address.password !== undefined && address.password !== '' && route.target.password !== address.password) {
        settings.password = address.password
      }
    }
    return { ...settings, ...extra }
  }
  return undefined
}
