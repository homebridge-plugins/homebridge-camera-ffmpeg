/**
 * A camera's settings as a page for docs/_configs, for someone to share a configuration that
 * works. It is built from the settings as the page reads them, field by field: every host, user
 * name, password and stream id becomes a word such as CAMERA-IP, and what cannot be read that way
 * is left out, with the reason. The page shows the whole text; the person copies it and posts it.
 * Nothing is sent anywhere.
 */
import type { ParsedStillImage, SourceFields, UrlSource } from '../../../config/sourceParser.js'

import { parseSource, parseStillImageSource, serializeSource } from '../../../config/sourceParser.js'
import { EMAIL, IPV4, isGeneric, isStreamId, MAC, PARAMETER, PASSWORD_KEYS, PLAIN_DEVICE, PLAIN_VALUE, SECRET_KEYS, SHARE_WORDS, USER_KEYS } from '../catalog/rules.js'

/** Why a setting is left out of the text. */
export type LeftReason
  = | { code: 'unreadable' }
    | { code: 'secret', key: string }
    | { code: 'privateValue', key: string }
    | { code: 'addressInPath' }
    | { code: 'portNotNumber' }
    | { code: 'localFile' }
    | { code: 'private' }
    | { code: 'notShared' }

export interface Left {
  /** The setting, such as videoConfig.subSource. */
  key: string
  reason: LeftReason
}

export interface ShareInput {
  /** The page's title: the camera's brand and model. */
  title: string
  /** How it runs, such as Homebridge 1.8 on a Raspberry Pi 4. */
  comment?: string
  /** What works, and what to know. */
  notes?: string
  /** The day, as YYYY-MM-DD. */
  date: string
}

export type Shared
  = | { text: string, left: Array<Left> }
    | { refused: LeftReason, left: Array<Left> }

class Refuse extends Error {
  constructor(readonly reason: LeftReason) {
    super(reason.code)
  }
}

// Parameter names that may hold a key or a token.
const SECRET_NAME = /token|key|auth|secret|sess|sig|hash|cred/i

// The camera's settings the page shares as they are: they say how the camera streams, and nothing
// about whose it is.
const CAMERA_KEYS = ['motion', 'doorbell', 'switches', 'motionTimeout', 'motionDoorbell', 'ffmpegMotionDetection', 'ffmpegMotionSensitivity'] as const
const VIDEO_KEYS = ['maxStreams', 'maxWidth', 'maxHeight', 'maxFPS', 'maxBitrate', 'forceMax', 'vcodec', 'acodec', 'packetSize', 'videoFilter', 'encoderOptions', 'mapvideo', 'mapaudio', 'audio', 'recording', 'prebuffer', 'recordingCopy'] as const
// Settings that name the camera, the person or the computer, or say nothing to someone else.
const LEFT_CAMERA_KEYS = new Set(['name', 'manufacturer', 'model', 'serialNumber', 'firmwareRevision', 'mqtt', 'onvif', 'template', 'videoConfig'])
const LEFT_VIDEO_KEYS = new Set(['debug', 'debugReturn'])

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a text holds an address, a hardware address or an email address. */
function namesSomeone(text: string): boolean {
  return IPV4.test(text) || MAC.test(text) || EMAIL.test(text)
}

function shareParameters(rest: string): string {
  return rest.replace(PARAMETER, (whole, key: string, value: string) => {
    const name = key.toLowerCase()
    if (USER_KEYS.has(name)) {
      return `${key}=${SHARE_WORDS.username}`
    }
    if (PASSWORD_KEYS.has(name)) {
      return `${key}=${SHARE_WORDS.password}`
    }
    // Stricter than the catalogue: any name that may hold a key, such as apiToken or authKey.
    if (SECRET_KEYS.has(name) || SECRET_NAME.test(name)) {
      throw new Refuse({ code: 'secret', key })
    }
    // A snapshot cache-buster: any text does.
    if (name === 'rs') {
      return `${key}=snapshot`
    }
    if (!PLAIN_VALUE.test(value) || isStreamId(value)) {
      throw new Refuse({ code: 'privateValue', key })
    }
    return whole
  })
}

function shareUrl(fields: UrlSource): UrlSource {
  const next: UrlSource = { ...fields, host: SHARE_WORDS.host }
  if (fields.username !== undefined) {
    next.username = fields.username === '' && fields.password === undefined ? '' : SHARE_WORDS.username
  }
  if (fields.password !== undefined) {
    next.password = SHARE_WORDS.password
  }
  if (fields.port !== undefined && fields.port !== '' && !(/^\d+$/.test(fields.port) && Number(fields.port) > 0 && Number(fields.port) < 65536)) {
    throw new Refuse({ code: 'portNotNumber' })
  }
  const rest = fields.rest
  if (rest.includes('@') || namesSomeone(rest)) {
    throw new Refuse({ code: 'addressInPath' })
  }
  next.rest = shareParameters(rest).replace(/^[^?#]*/, path => path.split('/').map(part => isStreamId(part) ? SHARE_WORDS.stream : part).join('/'))
  return next
}

function shareFields(fields: SourceFields): string {
  if (fields.optionsAfterInput.some(arg => /[@<>[\]]|:\/\//.test(arg) || namesSomeone(arg))) {
    throw new Refuse({ code: 'addressInPath' })
  }
  if (fields.inputOptions.some(([, value]) => value !== undefined && namesSomeone(value))) {
    throw new Refuse({ code: 'private' })
  }
  if (fields.kind === 'device') {
    if (!PLAIN_DEVICE.test(fields.input)) {
      throw new Refuse({ code: 'localFile' })
    }
    return serializeSource(fields)
  }
  return serializeSource(shareUrl(fields))
}

/** A source or snapshot input with words for what names the person; throws Refuse when it cannot be. */
function shareAddress(value: unknown, key: 'source' | 'stillImageSource'): string {
  if (typeof value !== 'string') {
    throw new Refuse({ code: 'unreadable' })
  }
  const parsed: ParsedStillImage = key === 'stillImageSource' ? parseStillImageSource(value) : parseSource(value)
  if (parsed.address !== undefined) {
    const fields = parseSource(`-i ${parsed.address}`).fields
    if (fields?.kind !== 'url') {
      throw new Refuse({ code: 'unreadable' })
    }
    return serializeSource(shareUrl(fields)).replace(/^-i /, '')
  }
  if (!parsed.fields) {
    throw new Refuse({ code: 'unreadable' })
  }
  return shareFields(parsed.fields)
}

/** A text on one line. */
function flat(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** One line of front matter, quoted when YAML would read it otherwise. */
function line(text: string): string {
  return /^[-[{&*!|>'"%@`#]|:\s|\s#/.test(text) ? JSON.stringify(text) : text
}

/** The page for one camera, or why there is none. */
export function shareCamera(camera: unknown, input: ShareInput): Shared {
  const left: Array<Left> = []
  const given = isObject(camera) ? camera : {}
  const video = isObject(given.videoConfig) ? given.videoConfig : {}
  const title = flat(input.title) || 'Camera'
  const comment = flat(input.comment ?? '')
  const shared: Record<string, unknown> = { name: title }
  const own = privateValuesOf(camera)
  for (const key of CAMERA_KEYS) {
    if (given[key] !== undefined) {
      shared[key] = given[key]
    }
  }
  for (const key of Object.keys(given)) {
    if (!(CAMERA_KEYS as ReadonlyArray<string>).includes(key) && !LEFT_CAMERA_KEYS.has(key)) {
      left.push({ key, reason: { code: 'notShared' } })
    }
  }
  const videoConfig: Record<string, unknown> = {}
  for (const key of ['source', 'subSource', 'stillImageSource'] as const) {
    if (video[key] === undefined) {
      continue
    }
    try {
      videoConfig[key] = shareAddress(video[key], key === 'stillImageSource' ? key : 'source')
    } catch (error) {
      if (!(error instanceof Refuse)) {
        throw error
      }
      if (key === 'source') {
        return { refused: error.reason, left }
      }
      left.push({ key: `videoConfig.${key}`, reason: error.reason })
    }
  }
  if (videoConfig.source === undefined) {
    return { refused: { code: 'unreadable' }, left }
  }
  for (const key of VIDEO_KEYS) {
    const value = video[key]
    if (value === undefined) {
      continue
    }
    if (typeof value === 'string' && (namesSomeone(value) || /:\/\/|@/.test(value) || privateIn(value, own).length > 0)) {
      left.push({ key: `videoConfig.${key}`, reason: { code: 'private' } })
    } else {
      videoConfig[key] = value
    }
  }
  for (const key of Object.keys(video)) {
    if (key === 'returnAudioTarget' || key === 'talkback') {
      // Where the camera's speaker listens: an address with the camera's host and more in it, or
      // the host and sign-in it takes in place of the stream address's.
      left.push({ key: `videoConfig.${key}`, reason: { code: 'private' } })
    } else if (!['source', 'subSource', 'stillImageSource', ...VIDEO_KEYS].includes(key) && !LEFT_VIDEO_KEYS.has(key)) {
      left.push({ key: `videoConfig.${key}`, reason: { code: 'notShared' } })
    }
  }
  shared.videoConfig = videoConfig
  const meta = [
    '---',
    `title: ${line(title)}`,
    ...(comment ? [`comment: ${line(comment)}`] : []),
    `date: ${input.date}`,
    '---',
  ]
  const notes = (input.notes ?? '').trim().replace(/```/g, '\'\'\'')
  const json = JSON.stringify({ platform: 'Camera-ffmpeg', cameras: [shared] }, null, 2)
  const text = [...meta, ...(notes ? [notes, ''] : []), '```json', json, '```', ''].join('\n')
  return { text, left }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * The camera's own values that must not be in the shared text: its user names, passwords, hosts,
 * serial number and ONVIF link, also the ones it talks back with. Words anyone writes, such as admin, are not among them.
 */
export function privateValuesOf(camera: unknown): Set<string> {
  const found = new Set<string>()
  const add = (value: unknown): void => {
    if (typeof value === 'string' && value.length >= 3 && !isGeneric(value)) {
      found.add(value)
    }
  }
  const given = isObject(camera) ? camera : {}
  const video = isObject(given.videoConfig) ? given.videoConfig : {}
  for (const key of ['source', 'subSource', 'stillImageSource', 'returnAudioTarget']) {
    const value = video[key]
    if (typeof value !== 'string') {
      continue
    }
    for (const match of value.matchAll(/[a-z][\w+.-]*:\/\/([^\s/?#]*)/gi)) {
      // The host follows the last @; the user name and the password come before it.
      const authority = match[1]
      const at = authority.lastIndexOf('@')
      const userinfo = at < 0 ? '' : authority.slice(0, at)
      const colon = userinfo.indexOf(':')
      add(decoded(colon < 0 ? userinfo : userinfo.slice(0, colon)))
      add(colon < 0 ? undefined : decoded(userinfo.slice(colon + 1)))
      add(/^(\[[^\]]*\]|[^:]*)/.exec(authority.slice(at + 1))?.[1])
    }
    for (const match of value.matchAll(PARAMETER)) {
      const name = match[1].toLowerCase()
      if (USER_KEYS.has(name) || PASSWORD_KEYS.has(name) || SECRET_KEYS.has(name) || SECRET_NAME.test(name)) {
        add(match[2])
      }
    }
  }
  const talkback = isObject(video.talkback) ? video.talkback : {}
  add(talkback.host)
  add(talkback.username)
  add(talkback.password)
  add(given.serialNumber)
  const onvif = isObject(given.onvif) ? given.onvif : {}
  add(onvif.username)
  add(onvif.password)
  add(onvif.deviceId)
  if (typeof onvif.address === 'string') {
    add(/^[a-z]+:\/\/(\[[^\]]+\]|[^/:]+)/i.exec(onvif.address)?.[1])
  }
  return found
}

/** What in the text names the person: one of the camera's own values, an address, a hardware address or an email address. */
export function privateIn(text: string, values: ReadonlySet<string>): Array<string> {
  // A value counts on its own, not inside a longer word: a host named cam is not in "cameras".
  const found = [...values].filter(value => new RegExp(`(?<![A-Za-z\\d])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z\\d])`).test(text))
  for (const pattern of [IPV4, MAC, EMAIL]) {
    const match = pattern.exec(text)
    if (match) {
      found.push(match[0])
    }
  }
  return found
}
