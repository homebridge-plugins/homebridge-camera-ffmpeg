/**
 * From what an ONVIF camera says to the settings a camera gets: which profile is the main stream
 * and which the small one, the FFmpeg source of each, the snapshot address, and the camera as the
 * add flow puts it into the draft.
 *
 * Runs in the browser. Keep it free of Node and Homebridge imports.
 */
import type { UrlSource } from '../config/sourceParser.js'
import type { OnvifDeviceInfo, OnvifProfile } from './client.js'

import { parseSource, serializeSource, withTransport } from '../config/sourceParser.js'

export function isH264(profile: OnvifProfile): boolean {
  return profile.video?.codec === 'H264'
}

export function isH265(profile: OnvifProfile): boolean {
  return profile.video?.codec === 'H265' || profile.video?.codec === 'HEVC'
}

function pixels(profile: OnvifProfile): number {
  return (profile.video?.width ?? 0) * (profile.video?.height ?? 0)
}

/** The main stream: the largest H.264 profile, or the largest of any when there is no H.264. */
export function pickMain(profiles: ReadonlyArray<OnvifProfile>): string | undefined {
  const video = profiles.filter(profile => profile.video)
  const choices = video.some(isH264) ? video.filter(isH264) : video
  return [...choices].sort((a, b) => pixels(b) - pixels(a))[0]?.token
}

/** The small stream: the smallest profile other than the main one, H.264 first; none for a single profile. */
export function pickSmall(profiles: ReadonlyArray<OnvifProfile>, main: string | undefined): string | undefined {
  const others = profiles.filter(profile => profile.video && profile.token !== main)
  const choices = others.some(isH264) ? others.filter(isH264) : others
  return [...choices].sort((a, b) => pixels(a) - pixels(b))[0]?.token
}

/** Only H.265 is offered: HomeKit gets a converted stream, and the browser preview cannot show the camera's own. */
export function onlyH265(profiles: ReadonlyArray<OnvifProfile>): boolean {
  const video = profiles.filter(profile => profile.video)
  return video.length > 0 && video.every(isH265)
}

function hostOf(address: string): string | undefined {
  try {
    return new URL(address).hostname
  } catch {
    return undefined
  }
}

/** A host as two readers can compare it: without IPv6 brackets, in lowercase. */
function bareHost(host: string): string {
  return host.replace(/^\[|\]$/g, '').toLowerCase()
}

/**
 * Whether readers of an address may disagree on where its host ends: it has a backslash, which the
 * WHATWG parser takes as a slash in http and FFmpeg and the plugin's own readers do not, whitespace
 * or a control character.
 */
function ambiguous(uri: string): boolean {
  if (/[\\\s]/.test(uri)) {
    return true
  }
  for (let index = 0; index < uri.length; index++) {
    const code = uri.charCodeAt(index)
    if (code < 0x20 || code === 0x7F) {
      return true
    }
  }
  return false
}

/**
 * The address a camera gave, at the host it was reached at. A camera behind NAT, or one that does
 * not know its own address, gives a host that cannot be reached; `given` keeps the one it gave.
 *
 * Fails closed: undefined for an address with a backslash, whitespace or a control character,
 * one the WHATWG parser or the page's own reader cannot read, one they read as naming different
 * hosts, and for a device address with no host. The host comes from one parsed URL, and the text
 * written with the reached host in place, kept in the page's own form so that the addresses the
 * page wrote before still match, must read as that host to both again.
 */
export function atReachedHost(uri: string, deviceAddress: string): { uri: string, given?: string } | undefined {
  if (ambiguous(uri)) {
    return undefined
  }
  let url: URL
  const reached = hostOf(deviceAddress)
  try {
    url = new URL(uri)
  } catch {
    return undefined
  }
  const fields = parseSource(`-i ${uri}`).fields
  if (!reached || fields?.kind !== 'url' || bareHost(fields.host) !== bareHost(url.hostname)) {
    return undefined
  }
  if (bareHost(url.hostname) === bareHost(reached)) {
    return { uri }
  }
  const given = url.hostname
  url.hostname = reached
  if (bareHost(url.hostname) !== bareHost(reached)) {
    return undefined
  }
  // The WHATWG parser keeps the brackets of an IPv6 host, as the page's form of an address does.
  const rewritten = serializeSource({ ...fields, host: url.hostname }).replace(/^-i /, '')
  const again = parseSource(`-i ${rewritten}`).fields
  let check: URL
  try {
    check = new URL(rewritten)
  } catch {
    return undefined
  }
  if (again?.kind !== 'url' || bareHost(again.host) !== bareHost(reached) || bareHost(check.hostname) !== bareHost(reached)) {
    return undefined
  }
  return { uri: rewritten, given }
}

/**
 * The snapshot address a camera gives through ONVIF, as the plugin downloads it and signs in to it
 * with the camera's ONVIF user name and password: http or https only, at the host the camera was
 * reached at (see {@link atReachedHost}), without user info or a fragment, as one URL writes it.
 * Undefined for any other: it is not used, never passed on as it came.
 */
export function pinnedSnapshotAddress(uri: string, deviceAddress: string): string | undefined {
  const pinned = atReachedHost(uri, deviceAddress)
  if (!pinned) {
    return undefined
  }
  let url: URL
  try {
    url = new URL(pinned.uri)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return undefined
  }
  url.username = ''
  url.password = ''
  url.hash = ''
  const reached = hostOf(deviceAddress)
  // Whatever reads it, its authority is the host and port alone.
  const authority = /^https?:\/\/([^/?#]*)/i.exec(url.href)?.[1]
  return reached && bareHost(url.hostname) === bareHost(reached) && authority !== undefined && !authority.includes('@') ? url.href : undefined
}

function asFields(uri: string): UrlSource | undefined {
  const fields = parseSource(`-i ${uri}`).fields
  return fields?.kind === 'url' ? fields : undefined
}

/**
 * An address with the user name and password put in, as the page writes any stream address: as
 * typed, not encoded (the preview shows whether the camera takes it).
 */
export function withCredentials(uri: string, username?: string, password?: string): string {
  const fields = asFields(uri)
  if (!fields || !username) {
    return uri
  }
  return serializeSource({ ...fields, username, password: password || undefined }).replace(/^-i /, '')
}

/** A stream's FFmpeg source over RTSP and TCP, as the manual route writes a new camera's. */
export function streamSource(uri: string, username?: string, password?: string): string {
  const fields = asFields(withCredentials(uri, username, password))
  return fields ? serializeSource(withTransport(fields, 'tcp')) : `-i ${uri}`
}

/**
 * The camera's snapshot address as stillImageSource: plain, without a user name or password. The
 * plugin downloads it itself and, from 4.5.0, signs in with the camera's ONVIF user name and
 * password when the camera asks, with Digest or Basic, since the address is on the camera's host.
 */
export function snapshotSource(uri: string): string {
  return withoutUserInfo(uri)
}

/** An address without the user name and password a camera may have put in it. */
export function withoutUserInfo(uri: string): string {
  return uri.replace(/^([a-z][\w+.-]*:\/\/)[^/?#]*@/i, '$1')
}

/** Whether a topic list offers motion, as the usual RuleEngine/CellMotionDetector/Motion. */
export function offersMotion(topics: ReadonlyArray<string>): boolean {
  return topics.some(topic => /Motion(?:Alarm)?$/i.test(topic))
}

/** Whether a topic list offers a doorbell press, as Reolink's Visitor. */
export function offersDoorbell(topics: ReadonlyArray<string>): boolean {
  return topics.some(topic => /(?:^|\/)Visitor$/i.test(topic))
}

/** What the add flow knows by its last step. */
export interface OnvifChoice {
  name: string
  address: string
  username?: string
  password?: string
  deviceId?: string
  device: OnvifDeviceInfo
  main: { profile: string, uri: string }
  small?: { profile: string, uri: string }
  snapshot?: string
  /** Snapshots from the video, not the snapshot address the camera gives: the box left unticked. */
  ignoreSnapshot?: boolean
  sound: boolean
  motion: boolean
  doorbell: boolean
  recording: boolean
  /** The camera's event service is used for motion or the doorbell. */
  events: boolean
}

/**
 * The camera for the draft. Only what the user chose or the camera said is written; settings left
 * at the plugin's defaults get no key. Its stream is a plain FFmpeg source; the onvif block is
 * extra, so an older plugin still streams it.
 */
export function onvifCamera(choice: OnvifChoice): Record<string, unknown> {
  const identity = (['manufacturer', 'model', 'serialNumber', 'firmwareRevision'] as const)
    .map(key => [key, key === 'firmwareRevision' ? choice.device.firmwareVersion : choice.device[key]] as const)
    .filter(([, value]) => value !== '')
  return {
    name: choice.name.trim(),
    ...Object.fromEntries(identity),
    ...(choice.motion && { motion: true }),
    ...(choice.doorbell && { doorbell: true }),
    videoConfig: {
      source: streamSource(choice.main.uri, choice.username, choice.password),
      ...(choice.small && { subSource: streamSource(choice.small.uri, choice.username, choice.password) }),
      ...(choice.snapshot && { stillImageSource: snapshotSource(choice.snapshot) }),
      ...(choice.sound && { audio: true }),
      ...(choice.recording && { recording: true }),
    },
    onvif: {
      address: choice.address,
      ...(choice.username && { username: choice.username, password: choice.password ?? '' }),
      ...(choice.deviceId && { deviceId: choice.deviceId }),
      profile: choice.main.profile,
      ...(choice.small && { subProfile: choice.small.profile }),
      ...(choice.ignoreSnapshot && { ignoreSnapshot: true }),
      ...(choice.events && { events: true }),
    },
  }
}

function hostIn(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const fields = parseSource(value).fields
  return fields?.kind === 'url' ? fields.host.replace(/^\[|\]$/g, '').toLowerCase() : undefined
}

/** Whether a camera found on the network is already among the cameras: by its device ID, or by its host. */
export function isAdded(cameras: ReadonlyArray<unknown>, device: { id?: string, host: string }): boolean {
  const host = device.host.replace(/^\[|\]$/g, '').toLowerCase()
  return cameras.some((camera) => {
    if (typeof camera !== 'object' || camera === null) {
      return false
    }
    const { onvif, videoConfig } = camera as Record<string, unknown>
    const link = typeof onvif === 'object' && onvif !== null ? onvif as Record<string, unknown> : {}
    const video = typeof videoConfig === 'object' && videoConfig !== null ? videoConfig as Record<string, unknown> : {}
    return (device.id !== undefined && link.deviceId === device.id)
      || hostOf(String(link.address ?? ''))?.replace(/^\[|\]$/g, '').toLowerCase() === host
      || hostIn(video.source) === host
  })
}

/** A name for a new camera: its make and model, as the camera gives them. */
export function suggestedName(device: OnvifDeviceInfo, found?: { name?: string, hardware?: string }): string {
  const make = device.manufacturer.trim()
  const model = device.model.trim()
  const both = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`
  return both.trim() || found?.name?.trim() || found?.hardware?.trim() || ''
}

/** A camera's link to ONVIF, as its onvif block gives it; undefined for a camera that has none. */
export interface OnvifLink {
  address: string
  username?: string
  password?: string
  deviceId?: string
  profile?: string
  subProfile?: string
}

export function linkOf(camera: unknown): OnvifLink | undefined {
  const block = typeof camera === 'object' && camera !== null ? (camera as Record<string, unknown>).onvif : undefined
  if (typeof block !== 'object' || block === null || Array.isArray(block)) {
    return undefined
  }
  const entry = block as Record<string, unknown>
  const text = (key: string): string | undefined => typeof entry[key] === 'string' && entry[key] !== '' ? entry[key] : undefined
  const address = text('address')
  return address === undefined
    ? undefined
    : { address, username: text('username'), password: typeof entry.password === 'string' ? entry.password : undefined, deviceId: text('deviceId'), profile: text('profile'), subProfile: text('subProfile') }
}

/** The address of a stream, as the plugin reads it from a source: undefined when it is not one URL. */
function addressIn(source: unknown): UrlSource | undefined {
  const fields = parseSource(source).fields
  return fields?.kind === 'url' ? fields : undefined
}

/**
 * A source with the camera's stream address in it. FFmpeg options around the address stay, and so
 * does a user name and password written in it; one without them gets the link's.
 */
export function refreshedSource(current: unknown, uri: string, username?: string, password?: string): string {
  const now = addressIn(current)
  const given = asFields(uri)
  if (!now || !given) {
    return streamSource(uri, username, password)
  }
  const credentials = now.username !== undefined ? { username: now.username, password: now.password } : { username: username || undefined, password: username ? password || undefined : undefined }
  return serializeSource({ ...now, scheme: given.scheme, host: given.host, port: given.port, rest: given.rest, ...credentials })
}

/** Whether a source already reads the stream at this address, whatever user name and options it has. */
export function readsStream(current: unknown, uri: string): boolean {
  const now = addressIn(current)
  const given = asFields(uri)
  return now !== undefined && given !== undefined
    && now.scheme.toLowerCase() === given.scheme.toLowerCase()
    && now.host.toLowerCase() === given.host.toLowerCase()
    && (now.port ?? '') === (given.port ?? '')
    && now.rest === given.rest
}

/** Of the profiles' stream addresses, the one a source reads; undefined if none. */
export function profileOfSource(current: unknown, streams: Readonly<Record<string, string>>): string | undefined {
  return Object.entries(streams).find(([, uri]) => readsStream(current, uri))?.[0]
}

/**
 * A source or picture address with a new password in place of an old one, for the same user. Text
 * that does not hold the old password comes back as it is.
 */
export function withNewPassword(value: unknown, oldPassword: string | undefined, newPassword: string): unknown {
  if (typeof value !== 'string' || !oldPassword) {
    return value
  }
  const bare = !value.trim().startsWith('-')
  const fields = addressIn(bare ? `-i ${value.trim()}` : value)
  if (!fields || fields.password !== oldPassword) {
    return value
  }
  const next = serializeSource({ ...fields, password: newPassword || undefined })
  return bare ? next.replace(/^-i /, '') : next
}
