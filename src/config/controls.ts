/**
 * The settings page's controls, each tied to the keys it writes. A control reads its value from a
 * camera and writes a value back through the patch engine, so that:
 *
 * - a value at the control's default writes no key, while a key the user wrote stays as written;
 * - a value put back to what was loaded gives every key of the control back as it was loaded:
 *   there or not, its type and its place;
 * - nothing else in the camera changes.
 *
 * The tests run every control over every camera shared in docs/_configs against these promises.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { OnvifTopicRule } from '../onvif/topics.js'
import type { HomekitForm, TierSettings } from './modernForm.js'
import type { ConfigDraft, ConfigPath } from './patch.js'
import type { SourceFields, UrlSource } from './sourceParser.js'
import type { TalkbackSettings, TalkbackType } from './talkback.js'

import { splitArgs } from '../ffmpeg/splitArgs.js'
import { HOMEKIT_FORMS, homekitFormOf } from './modernForm.js'
import { cameraList, NEW_BLOCK, originalAt, platformBlock, removeValue, setValue, valueAt } from './patch.js'
import { parseSource, serializeSource, transportOf, withTransport } from './sourceParser.js'
import { TALKBACK_TYPES, talkbackSet } from './talkback.js'

export type Camera = Readonly<Record<string, unknown>>

/**
 * A control of a camera, or of the plugin's own settings: those take the platform block for the
 * camera and do not use the place in the list.
 */
export interface Control<V> {
  /** The keys the control may write, from the camera down. */
  paths: ReadonlyArray<ConfigPath>
  /** The value the control shows for a camera. */
  read: (camera: Camera) => V
  /** Writes a value into the camera at a place of the draft's list. */
  write: (draft: ConfigDraft, index: number, value: V) => ConfigDraft
  /** Whether the control can show this camera's value; otherwise it is set elsewhere. */
  usable: (camera: Camera) => boolean
  /** Values for the tests: ones the control can show, other than the camera's own. */
  others: (camera: Camera) => Array<V>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The value at a path of a camera; undefined when there is none. */
export function valueIn(camera: unknown, path: ConfigPath): unknown {
  let node = camera
  for (const key of path) {
    if (!isObject(node) || typeof key !== 'string' || !Object.hasOwn(node, key)) {
      return undefined
    }
    node = node[key]
  }
  return node
}

function hasIn(camera: unknown, path: ConfigPath): boolean {
  const parent = valueIn(camera, path.slice(0, -1))
  return isObject(parent) && Object.hasOwn(parent, path[path.length - 1] as string)
}

/**
 * Where a control's keys are: under a camera of the list, or in the platform block itself (Plugin
 * Settings, where the place in the list is not used).
 */
type Scope = (index: number) => ConfigPath

const inCamera: Scope = index => ['cameras', index]
const inBlock: Scope = () => []

/**
 * Puts a key of a camera back the way it was loaded: there or not, with its type and place. A
 * section the camera did not have, such as videoConfig, goes again once it is empty.
 */
function restore(draft: ConfigDraft, index: number, path: ConfigPath, scope: Scope = inCamera): ConfigDraft {
  const base = scope(index)
  const original = originalAt(draft, base)
  if (hasIn(original, path)) {
    return setValue(draft, [...base, ...path], valueIn(original, path))
  }
  let next = removeValue(draft, [...base, ...path])
  for (let length = path.length - 1; length > 0; length--) {
    const section = path.slice(0, length)
    const value = valueAt(next, [...base, ...section])
    if (hasIn(original, section) || !isObject(value) || Object.keys(value).length > 0) {
      break
    }
    next = removeValue(next, [...base, ...section])
  }
  return next
}

/**
 * A control that has its keys to itself. A value the control showed for the camera as loaded puts
 * all of them back as they were loaded, whatever form they had.
 */
function owned<V>(control: Control<V>, scope: Scope = inCamera): Control<V> {
  return {
    ...control,
    write: (draft, index, value) => {
      const original = originalAt(draft, scope(index))
      if (isObject(original) && control.usable(original) && same(control.read(original), value)) {
        return control.paths.reduce((next, path) => restore(next, index, path, scope), draft)
      }
      return control.write(draft, index, value)
    },
  }
}

/** A switch as most of the plugin reads it: any text that is not empty is on, also "false". */
export function isOn(camera: unknown, path: ConfigPath): boolean {
  return Boolean(valueIn(camera, path))
}

/**
 * A switch, off by default, as the plugin reads it: on for anything but false, 0, nothing and empty
 * text, or where the plugin is `strict` for true alone. Turned on it writes true, turned off no key.
 */
function flag(path: ConfigPath, scope: Scope = inCamera, strict = false): Control<boolean> {
  const read = (camera: unknown): boolean => strict ? valueIn(camera, path) === true : isOn(camera, path)
  return owned({
    paths: [path],
    read,
    write: (draft, index, value) => setValue(draft, [...scope(index), ...path], value || undefined),
    usable: (camera) => {
      const value = valueIn(camera, path)
      return value === null || typeof value !== 'object'
    },
    others: camera => [!read(camera)],
  }, scope)
}

/** A number as the plugin reads it: a number, or text that is one. */
export function numberIn(camera: unknown, path: ConfigPath): number | undefined {
  const value = valueIn(camera, path)
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

function numberUsable(camera: unknown, path: ConfigPath): boolean {
  const value = valueIn(camera, path)
  return value === undefined || numberIn(camera, path) !== undefined
}

/**
 * A number. Undefined, or the plugin's default when there is one, writes no key, so that the
 * plugin's default applies.
 */
function number(path: ConfigPath, samples: Array<number>, defaultValue?: number, scope: Scope = inCamera): Control<number | undefined> {
  return owned({
    paths: [path],
    read: camera => numberIn(camera, path) ?? defaultValue,
    write: (draft, index, value) => setValue(draft, [...scope(index), ...path], value === defaultValue ? undefined : value),
    usable: camera => numberUsable(camera, path),
    others: (camera) => {
      const current = numberIn(camera, path) ?? defaultValue
      return [...samples.filter(sample => sample !== current).slice(0, 1), ...(current === defaultValue ? [] : [defaultValue])]
    },
  }, scope)
}

/** Text; empty text removes the key. */
function text(path: ConfigPath, sample = 'changed', scope: Scope = inCamera): Control<string> {
  return owned({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
    },
    write: (draft, index, value) => setValue(draft, [...scope(index), ...path], value === '' ? undefined : value),
    usable: camera => ['string', 'undefined'].includes(typeof valueIn(camera, path)) || valueIn(camera, path) === null,
    others: (camera) => {
      const value = valueIn(camera, path)
      return typeof value === 'string' && value !== '' ? [`${value} ${sample}`, ''] : [sample]
    },
  }, scope)
}

// Stream addresses.

export type SourceKey = 'source' | 'subSource'
export type UrlPart = 'scheme' | 'host' | 'port' | 'rest' | 'username' | 'password'

/** The protocols the page offers, with the port each uses unless told otherwise. */
export const PROTOCOLS: Readonly<Record<string, string>> = { rtsp: '554', rtsps: '322', http: '80', https: '443', rtmp: '1935' }

const RTSP = new Set(['rtsp', 'rtsps'])

/** Whether FFmpeg reads the address with its RTSP reader, the only one that takes a transport. */
export function isRtsp(scheme: string): boolean {
  return RTSP.has(scheme.toLowerCase())
}

/** A camera's stream address as fields, if it is one address the page can show as fields. */
export function urlFields(camera: unknown, key: SourceKey): UrlSource | undefined {
  const { fields } = parseSource(valueIn(camera, ['videoConfig', key]))
  return fields?.kind === 'url' ? fields : undefined
}

/**
 * Writes FFmpeg input options as text. Text that gives the plugin the same arguments as the text
 * loaded is written as loaded, so that spaces the user had stay.
 */
export function writeSourceText(draft: ConfigDraft, index: number, key: SourceKey | 'stillImageSource', value: string | undefined): ConfigDraft {
  const original = originalAt(draft, ['cameras', index, 'videoConfig', key])
  if (typeof original === 'string' && value !== undefined && same(splitArgs(original), splitArgs(value))) {
    return restore(draft, index, ['videoConfig', key])
  }
  return value === '' || value === undefined ? removeValue(draft, ['cameras', index, 'videoConfig', key]) : setValue(draft, ['cameras', index, 'videoConfig', key], value)
}

/**
 * Whether two addresses say the same as fields, whatever the order of their input options and
 * whether an empty port is written.
 */
export function sameAddress(a: UrlSource, b: UrlSource): boolean {
  const parts: Array<UrlPart> = ['scheme', 'host', 'port', 'rest', 'username', 'password']
  const options = (fields: UrlSource): string => JSON.stringify(fields.inputOptions.map(option => option.join(' ')).sort())
  return parts.every(part => partOf(a, part) === partOf(b, part)) && options(a) === options(b) && same(a.optionsAfterInput, b.optionsAfterInput)
}

/** Writes an address given as fields; one that says what the loaded one said is written as loaded. */
export function writeAddress(draft: ConfigDraft, index: number, key: SourceKey, fields: UrlSource): ConfigDraft {
  const loaded = loadedFields(draft, index, key)
  return loaded && sameAddress(loaded, fields) ? restore(draft, index, ['videoConfig', key]) : writeSourceText(draft, index, key, serializeSource(fields))
}

/** Changes one part of an address. */
export function withPart(fields: UrlSource, part: UrlPart, value: string): UrlSource {
  const next: UrlSource = { ...fields }
  switch (part) {
    case 'port':
      next.port = value === '' ? undefined : value
      break
    case 'username':
      next.username = value === '' && !next.password ? undefined : value
      break
    case 'password':
      next.password = value === '' ? undefined : value
      if (next.password !== undefined && next.username === undefined) {
        next.username = ''
      } else if (next.password === undefined && next.username === '') {
        next.username = undefined
      }
      break
    case 'rest':
      next.rest = value === '' || /^[/?#]/.test(value) ? value : `/${value}`
      break
    default:
      next[part] = value
  }
  return next
}

/** A part of an address as the field shows it. */
export function partOf(fields: UrlSource, part: UrlPart): string {
  return fields[part] ?? ''
}

/**
 * A new protocol. Leaving RTSP takes the transport option away, as other readers refuse it.
 * Coming back gives the options the address had when it was loaded, or TCP to a new camera.
 * `loaded` is the address as loaded: undefined when it was not shown as fields, null for a camera
 * that is new.
 */
export function withScheme(fields: UrlSource, scheme: string, loaded: UrlSource | undefined | null): UrlSource {
  const next = { ...fields, scheme }
  if (!isRtsp(scheme)) {
    return withTransport(next, undefined)
  }
  if (isRtsp(fields.scheme) || transportOf(next) !== undefined) {
    return next
  }
  if (loaded === null) {
    return withTransport(next, 'tcp')
  }
  const others = (source: UrlSource): string => JSON.stringify(withTransport(source, undefined).inputOptions)
  return loaded && isRtsp(loaded.scheme) && others(loaded) === others(next) ? { ...next, inputOptions: loaded.inputOptions } : next
}

/** The address as loaded, for `withScheme`. */
export function loadedFields(draft: ConfigDraft, index: number, key: SourceKey): UrlSource | undefined | null {
  const original = originalAt(draft, ['cameras', index])
  return isObject(original) ? urlFields(original, key) : null
}

function sourcePart(key: SourceKey, part: UrlPart, samples: Array<string>): Control<string> {
  return {
    paths: [['videoConfig', key]],
    read: camera => partOf(urlFields(camera, key)!, part),
    write: (draft, index, value) => {
      const fields = urlFields(cameraList(draft)[index], key)
      if (!fields) {
        return draft
      }
      const next = part === 'scheme' ? withScheme(fields, value, loadedFields(draft, index, key)) : withPart(fields, part, value)
      return writeAddress(draft, index, key, next)
    },
    usable: camera => urlFields(camera, key) !== undefined,
    others: (camera) => {
      const current = partOf(urlFields(camera, key)!, part)
      return samples.filter(sample => sample !== current).slice(0, 2)
    },
  }
}

/** Connect over: TCP, UDP, HTTP tunnel, or what FFmpeg chooses (no option). */
export type Transport = 'tcp' | 'udp' | 'http' | 'auto' | string

function transport(key: SourceKey): Control<Transport> {
  return {
    paths: [['videoConfig', key]],
    read: camera => transportOf(urlFields(camera, key)!) ?? 'auto',
    write: (draft, index, value) => {
      const fields = urlFields(cameraList(draft)[index], key)
      if (!fields) {
        return draft
      }
      return writeAddress(draft, index, key, withTransport(fields, value === 'auto' ? undefined : value))
    },
    usable: (camera) => {
      const fields = urlFields(camera, key)
      return fields !== undefined && isRtsp(fields.scheme)
    },
    others: (camera) => {
      const current = transportOf(urlFields(camera, key)!) ?? 'auto'
      return ['tcp', 'udp', 'auto'].filter(value => value !== current)
    },
  }
}

/** FFmpeg input options as text, for the Advanced tab and for addresses the page cannot show as fields. */
function sourceText(key: SourceKey | 'stillImageSource'): Control<string> {
  return owned({
    paths: [['videoConfig', key]],
    read: (camera) => {
      const value = valueIn(camera, ['videoConfig', key])
      return typeof value === 'string' ? value : ''
    },
    write: (draft, index, value) => writeSourceText(draft, index, key, value),
    usable: camera => ['string', 'undefined'].includes(typeof valueIn(camera, ['videoConfig', key])),
    others: (camera) => {
      const value = valueIn(camera, ['videoConfig', key])
      return typeof value === 'string' && value !== '' ? [`${value} -an`, ''] : ['-i rtsp://192.0.2.1/x']
    },
  })
}

function urlControls(key: SourceKey, prefix: string): Record<string, Control<string>> {
  return {
    [`${prefix}.protocol`]: sourcePart(key, 'scheme', ['rtsp', 'http', 'rtsps']),
    [`${prefix}.host`]: sourcePart(key, 'host', ['192.0.2.7', 'camera.example']),
    [`${prefix}.port`]: sourcePart(key, 'port', ['8554', '']),
    [`${prefix}.path`]: sourcePart(key, 'rest', ['/live/ch01', '/other?channel=2']),
    [`${prefix}.username`]: sourcePart(key, 'username', ['viewer', '']),
    [`${prefix}.password`]: sourcePart(key, 'password', ['s3cret', '']),
  }
}

// Video.

/** The graphics chip encoders for H.264 the page offers, when this FFmpeg has them. */
export const HARDWARE_ENCODERS = ['h264_videotoolbox', 'h264_vaapi', 'h264_qsv', 'h264_v4l2m2m', 'h264_omx']

/**
 * The H.265 encoders the page names, graphics chips first and then libx265, in software, among
 * what the FFmpeg in use can do. The plugin converts no video to H.265: HomeKit's newer camera form
 * takes a camera's own H.265, passed through. The graphics chips are the families the plugin uses
 * for H.264. hevc_v4l2m2m is left out: FFmpeg's
 * Linux builds include it, but no Raspberry Pi has an H.265 encoder behind it.
 */
export const HEVC_ENCODERS = ['hevc_videotoolbox', 'hevc_vaapi', 'hevc_qsv', 'libx265']

/** The H.265 encoders of {@link HEVC_ENCODERS} an FFmpeg has, in that order; none is an empty list. */
export function hevcEncoders(encoders: ReadonlyArray<string>): Array<string> {
  return HEVC_ENCODERS.filter(encoder => encoders.includes(encoder))
}

/** How video reaches HomeKit: `copy`, `libx264` (the plugin's default), or a graphics chip encoder. */
function encoder(): Control<string> {
  const path: ConfigPath = ['videoConfig', 'vcodec']
  const known = new Set(['copy', 'libx264', ...HARDWARE_ENCODERS])
  return owned({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return typeof value === 'string' && value !== '' ? value : 'libx264'
    },
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value === 'libx264' ? undefined : value),
    usable: (camera) => {
      const value = valueIn(camera, path)
      return value === undefined || value === '' || (typeof value === 'string' && known.has(value))
    },
    others: (camera) => {
      const value = valueIn(camera, path)
      const current = typeof value === 'string' && value !== '' ? value : 'libx264'
      return ['copy', 'libx264', 'h264_vaapi'].filter(option => option !== current)
    },
  })
}

/** The options that give FFmpeg the graphics chip, as the README gives them. */
export const GPU_DEVICE_OPTIONS: Readonly<Record<'vaapi' | 'qsv', ReadonlyArray<[string, string]>>> = {
  vaapi: [['-vaapi_device', '/dev/dri/renderD128']],
  qsv: [['-init_hw_device', 'qsv=hw'], ['-filter_hw_device', 'hw']],
}
const GPU_OPTIONS = new Set(['-vaapi_device', '-qsv_device', '-init_hw_device', '-filter_hw_device'])

/** Whether the stream address gives FFmpeg the graphics chip. */
function gpuDevice(): Control<boolean> {
  const fieldsOf = (camera: unknown): SourceFields | undefined => parseSource(valueIn(camera, ['videoConfig', 'source'])).fields
  return owned({
    paths: [['videoConfig', 'source']],
    read: camera => fieldsOf(camera)!.inputOptions.some(([option]) => GPU_OPTIONS.has(option)),
    write: (draft, index, value) => {
      const camera = cameraList(draft)[index]
      const fields = fieldsOf(camera)
      if (!fields) {
        return draft
      }
      const kept = fields.inputOptions.filter(([option]) => !GPU_OPTIONS.has(option))
      const kind = valueIn(camera, ['videoConfig', 'vcodec']) === 'h264_qsv' ? 'qsv' : 'vaapi'
      const inputOptions = value ? [...GPU_DEVICE_OPTIONS[kind].map(option => [...option] as [string, string]), ...kept] : kept
      return writeSourceText(draft, index, 'source', serializeSource({ ...fields, inputOptions }))
    },
    usable: camera => fieldsOf(camera) !== undefined,
    others: camera => [!fieldsOf(camera)!.inputOptions.some(([option]) => GPU_OPTIONS.has(option))],
  })
}

/** The largest picture: both sides, or neither for whatever HomeKit asks for. 0 is the camera's own. */
export interface PictureSize {
  width?: number
  height?: number
}

function pictureSize(): Control<PictureSize> {
  const width: ConfigPath = ['videoConfig', 'maxWidth']
  const height: ConfigPath = ['videoConfig', 'maxHeight']
  return owned<PictureSize>({
    paths: [width, height],
    read: camera => ({ width: numberIn(camera, width), height: numberIn(camera, height) }),
    write: (draft, index, value) => setValue(
      setValue(draft, ['cameras', index, ...width], value.width),
      ['cameras', index, ...height],
      value.height,
    ),
    usable: camera => numberUsable(camera, width) && numberUsable(camera, height),
    others: (camera) => {
      const current = JSON.stringify({ width: numberIn(camera, width), height: numberIn(camera, height) })
      return ([{ width: 1280, height: 720 }, {}, { width: 0, height: 0 }] as Array<PictureSize>).filter(size => JSON.stringify(size) !== current).slice(0, 2)
    },
  })
}

/** Ways to turn the picture, as the filters FFmpeg takes for them. */
export const TURNS: Readonly<Record<string, string>> = {
  none: '',
  mirror: 'hflip',
  flip: 'vflip',
  rotate180: 'hflip,vflip',
  rotateRight: 'transpose=1',
  rotateLeft: 'transpose=2',
}

/** How the picture is turned: one of TURNS, or `custom` for other filters. */
export function turnOf(camera: unknown): string {
  const value = valueIn(camera, ['videoConfig', 'videoFilter'])
  if (value === undefined) {
    return 'none'
  }
  if (typeof value !== 'string') {
    return 'custom'
  }
  const filters = value.split(',').map(filter => filter.trim()).filter(filter => filter !== '' && filter !== 'none').sort().join(',')
  return Object.keys(TURNS).find(turn => TURNS[turn].split(',').filter(Boolean).sort().join(',') === filters) ?? 'custom'
}

function turn(): Control<string> {
  const path: ConfigPath = ['videoConfig', 'videoFilter']
  return owned({
    paths: [path],
    read: turnOf,
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], TURNS[value] || undefined),
    usable: camera => turnOf(camera) !== 'custom',
    others: camera => ['mirror', 'rotateRight', 'none'].filter(value => value !== turnOf(camera)).slice(0, 2),
  })
}

// Sound.

/** Live sound: AAC-ELD, the plugin's default, or Opus. */
export type SoundFormat = 'aac' | 'opus'

function soundFormat(): Control<SoundFormat> {
  const path: ConfigPath = ['videoConfig', 'acodec']
  const formatOf = (camera: unknown): SoundFormat | undefined => {
    const value = valueIn(camera, path)
    return value === undefined || value === 'libfdk_aac' ? 'aac' : value === 'libopus' || value === 'opus' ? 'opus' : undefined
  }
  return owned<SoundFormat>({
    paths: [path],
    read: camera => formatOf(camera)!,
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value === 'opus' ? 'libopus' : undefined),
    usable: camera => formatOf(camera) !== undefined,
    others: camera => [formatOf(camera) === 'opus' ? 'aac' : 'opus'],
  })
}

/** Ways to send sound to a camera's speaker, as FFmpeg output options; `{host}` is the camera's. */
export const TALKBACK_TEMPLATES: ReadonlyArray<{ id: string, options: string }> = [
  { id: 'rtpMulaw', options: '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://{host}:5656' },
  { id: 'rtpAlaw', options: '-acodec pcm_alaw -ar 8000 -ac 1 -f rtp rtp://{host}:5656' },
  { id: 'mobotix', options: '-ac 1 -ar 8000 -af volume=+6dB -acodec pcm_mulaw -f rtp rtp://239.168.100.100:5656' },
]

/** A template for this camera: its address in place of `{host}`. */
export function talkbackOptions(camera: unknown, template: string): string {
  return template.replace('{host}', urlFields(camera, 'source')?.host || 'CAMERA-IP')
}

const RETURN_AUDIO: ConfigPath = ['videoConfig', 'returnAudioTarget']
const TALKBACK: ConfigPath = ['videoConfig', 'talkback']

/** The camera speakers the page offers: the ones the plugin talks to itself, and FFmpeg output options. */
export const SPEAKERS = [...TALKBACK_TYPES, 'other'] as const
export type Speaker = typeof SPEAKERS[number]

/**
 * The speaker a camera talks back through: `other` for FFmpeg output options (returnAudioTarget,
 * which wins when both are set). Undefined when it does not talk back, or talkback names a type
 * the page does not know.
 */
export function speakerOf(camera: unknown): Speaker | undefined {
  if (valueIn(camera, RETURN_AUDIO) !== undefined) {
    return 'other'
  }
  const type = valueIn(camera, [...TALKBACK, 'type'])
  return talkbackSet(valueIn(camera, TALKBACK)) && (TALKBACK_TYPES as ReadonlyArray<unknown>).includes(type) ? type as TalkbackType : undefined
}

/**
 * Talks back through this speaker, and takes the other way away: the page writes one of the two.
 * A new type keeps the host and sign-in of its own, and drops the port, channel and https, which
 * mean something else to each type.
 */
function writeSpeaker(draft: ConfigDraft, index: number, speaker: Speaker): ConfigDraft {
  const camera = cameraList(draft)[index]
  const base: ConfigPath = ['cameras', index]
  if (speaker === 'other') {
    const next = removeValue(draft, [...base, ...TALKBACK])
    return valueIn(camera, RETURN_AUDIO) !== undefined ? next : setValue(next, [...base, ...RETURN_AUDIO], talkbackOptions(camera, TALKBACK_TEMPLATES[0].options))
  }
  let next = removeValue(draft, [...base, ...RETURN_AUDIO])
  const current = valueIn(camera, TALKBACK)
  if (!isObject(current)) {
    return setValue(next, [...base, ...TALKBACK], { type: speaker })
  }
  if (current.type === speaker) {
    return next
  }
  next = setValue(next, [...base, ...TALKBACK, 'type'], speaker)
  for (const key of ['port', 'channel', 'https']) {
    next = removeValue(next, [...base, ...TALKBACK, key])
  }
  return next
}

/**
 * Talking back through the camera: on while returnAudioTarget or a talkback type is set. On, it
 * talks the ONVIF way to a camera linked to ONVIF, and through FFmpeg output options otherwise.
 */
function talkback(): Control<boolean> {
  const read = (camera: Camera): boolean => valueIn(camera, RETURN_AUDIO) !== undefined || talkbackSet(valueIn(camera, TALKBACK))
  return owned({
    paths: [RETURN_AUDIO, TALKBACK],
    read,
    write: (draft, index, value) => value
      ? writeSpeaker(draft, index, isLinked(cameraList(draft)[index]) ? 'onvif' : 'other')
      : removeValue(removeValue(draft, ['cameras', index, ...RETURN_AUDIO]), ['cameras', index, ...TALKBACK]),
    usable: () => true,
    others: camera => [!read(camera)],
  })
}

/** The camera speaker, for a camera that talks back. */
function speaker(): Control<Speaker> {
  return owned<Speaker>({
    paths: [RETURN_AUDIO, TALKBACK],
    read: camera => speakerOf(camera)!,
    write: (draft, index, value) => writeSpeaker(draft, index, value),
    usable: camera => speakerOf(camera) !== undefined,
    others: camera => SPEAKERS.filter(entry => entry !== speakerOf(camera)),
  })
}

/** A setting of the talkback block, for a camera that talks back through one of these types. */
function speakerSetting<V>(control: Control<V>, types: ReadonlyArray<TalkbackType> = TALKBACK_TYPES): Control<V> {
  return {
    ...control,
    usable: (camera) => {
      const found = speakerOf(camera)
      return found !== undefined && found !== 'other' && types.includes(found) && control.usable(camera)
    },
  }
}

/**
 * Talks back the built-in way in place of a returnAudioTarget that a script turned into it, with
 * the settings talkbackFromTarget() found in it.
 */
export function useBuiltInTalkback(draft: ConfigDraft, index: number, settings: TalkbackSettings & { type: TalkbackType }): ConfigDraft {
  let next = writeSpeaker(draft, index, settings.type)
  for (const key of ['host', 'port', 'username', 'password', 'channel', 'https'] as const) {
    if (settings[key] !== undefined) {
      next = setValue(next, ['cameras', index, ...TALKBACK, key], settings[key])
    }
  }
  return next
}

// Motion and doorbell.

/** The MQTT keys of a camera, as the Motion & Doorbell tab groups them. */
export const MQTT_KEYS = {
  motion: ['motionTopic', 'motionMessage', 'motionMessageRegExp'],
  reset: ['motionResetTopic', 'motionResetMessage', 'motionResetMessageRegExp'],
  doorbell: ['doorbellTopic', 'doorbellMessage', 'doorbellMessageRegExp'],
  stream: ['streamTopic'],
} as const

function mqttControls(): Record<`motion.mqtt.${string}`, Control<string>> {
  return Object.fromEntries(Object.values(MQTT_KEYS).flat().map(key => [`motion.mqtt.${key}`, text(['mqtt', key], key.endsWith('RegExp') ? '^on$' : 'camera/1')]))
}

// ONVIF.

/** A camera's onvif block, as a whole; undefined for a camera not linked to ONVIF. */
export type OnvifBlock = Readonly<Record<string, unknown>> | undefined

/** Linking a camera to ONVIF, and unlinking it: the onvif block, written or taken away whole. */
function onvifLink(): Control<OnvifBlock> {
  const path: ConfigPath = ['onvif']
  return owned<OnvifBlock>({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return isObject(value) ? value : undefined
    },
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value),
    usable: camera => valueIn(camera, path) === undefined || isObject(valueIn(camera, path)),
    others: (camera) => {
      const value = valueIn(camera, path)
      return isObject(value)
        ? [undefined, { ...value, profile: 'Profile_9' }]
        : [{ address: 'http://192.0.2.10/onvif/device_service', username: 'admin', password: 's3cret', profile: 'Profile_1' }]
    },
  })
}

/** A setting of the onvif block, for a camera that has one. */
function onvifText(key: string, sample: string): Control<string> {
  const control = text(['onvif', key], sample)
  return { ...control, usable: camera => isObject(valueIn(camera, ['onvif'])) && control.usable(camera) }
}

/** Whether a camera is linked to ONVIF: an onvif block with an address. */
export function isLinked(camera: unknown): boolean {
  const address = valueIn(camera, ['onvif', 'address'])
  return typeof address === 'string' && address.trim() !== ''
}

/** A setting of the camera's ONVIF events, for a linked camera. */
function linkedOnly<V>(control: Control<V>): Control<V> {
  return { ...control, usable: camera => isLinked(camera) && control.usable(camera) }
}

/** The events that count for motion or the doorbell; undefined for the built-in rules. */
export type TopicRules = ReadonlyArray<OnvifTopicRule> | undefined

function isRule(value: unknown): boolean {
  return isObject(value) && typeof value.topic === 'string' && value.topic !== ''
    && ['item', 'source'].every(key => value[key] === undefined || typeof value[key] === 'string')
    && (value.match === undefined || value.match === 'exact' || value.match === 'contains')
}

/**
 * The topics of motion or the doorbell, written whole. Without the key the plugin uses its built-in
 * rules; an empty list means that no event counts.
 */
function topicRules(kind: 'motion' | 'doorbell'): Control<TopicRules> {
  const path: ConfigPath = ['onvif', kind, 'topics']
  return linkedOnly(owned<TopicRules>({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return Array.isArray(value) ? value as Array<OnvifTopicRule> : undefined
    },
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value),
    usable: (camera) => {
      const value = valueIn(camera, path)
      return value === undefined || (Array.isArray(value) && value.every(isRule))
    },
    others: camera => valueIn(camera, path) === undefined
      ? [[{ topic: kind === 'motion' ? 'VideoSource/MotionAlarm' : 'Device/Trigger/DigitalInput', item: kind === 'motion' ? 'State' : 'LogicalState' }], []]
      : [undefined, [{ topic: 'RuleEngine/MyRuleDetector/PeopleDetect' }], []],
  }))
}

export const MOTION_ENDS = ['auto', 'camera', 'timer'] as const
export type MotionEndChoice = typeof MOTION_ENDS[number]

/** What ends motion from the camera's own detection; auto by default. */
function motionEnd(): Control<MotionEndChoice> {
  const path: ConfigPath = ['onvif', 'motion', 'end']
  return linkedOnly(owned<MotionEndChoice>({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return MOTION_ENDS.includes(value as MotionEndChoice) ? value as MotionEndChoice : 'auto'
    },
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value === 'auto' ? undefined : value),
    usable: camera => valueIn(camera, path) === undefined || MOTION_ENDS.includes(valueIn(camera, path) as MotionEndChoice),
    others: (camera) => {
      const value = valueIn(camera, path) ?? 'auto'
      return MOTION_ENDS.filter(end => end !== value)
    },
  }))
}

/**
 * The form the camera takes in HomeKit: the standard one by default, which writes no key, or
 * HomeKit's newer form for iOS 27. A value the plugin does not know is kept as it was found.
 */
function homekitForm(): Control<HomekitForm> {
  const path: ConfigPath = ['homekitForm']
  return owned<HomekitForm>({
    paths: [path],
    read: homekitFormOf,
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value === 'legacy' ? undefined : value),
    usable: camera => valueIn(camera, path) === undefined || HOMEKIT_FORMS.includes(valueIn(camera, path) as HomekitForm),
    others: camera => HOMEKIT_FORMS.filter(form => form !== homekitFormOf(camera)),
  })
}

/**
 * The tiers of HomeKit's newer camera form, as a whole: the page writes them from the streams its
 * preview checked, never one by one. None writes no key.
 */
function tiers(): Control<Array<TierSettings> | undefined> {
  const path: ConfigPath = ['videoConfig', 'tiers']
  const sample: Array<TierSettings> = [{ stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900, use: 'both' }]
  return owned<Array<TierSettings> | undefined>({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return Array.isArray(value) ? value as Array<TierSettings> : undefined
    },
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value === undefined || value.length === 0 ? undefined : value),
    usable: camera => valueIn(camera, path) === undefined || Array.isArray(valueIn(camera, path)),
    others: camera => valueIn(camera, path) === undefined ? [sample] : [undefined, sample].filter(value => !same(value, valueIn(camera, path))),
  })
}

// Settings the page does not show.

/** The keys of a camera the plugin reads, by section, as config.schema.json lists them. */
const CAMERA_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  '': new Set(['name', 'manufacturer', 'model', 'serialNumber', 'firmwareRevision', 'motion', 'doorbell', 'switches', 'motionTimeout', 'motionDoorbell', 'ffmpegMotionDetection', 'ffmpegMotionSensitivity', 'videoConfig', 'mqtt', 'onvif', 'template', 'homekitForm']),
  'videoConfig': new Set(['source', 'subSource', 'stillImageSource', 'returnAudioTarget', 'talkback', 'maxStreams', 'maxWidth', 'maxHeight', 'maxFPS', 'maxBitrate', 'forceMax', 'vcodec', 'acodec', 'packetSize', 'videoFilter', 'encoderOptions', 'mapvideo', 'mapaudio', 'audio', 'debug', 'debugReturn', 'recording', 'prebuffer', 'recordingCopy', 'tiers']),
  'videoConfig.talkback': new Set(['type', 'host', 'port', 'username', 'password', 'channel', 'https']),
  'mqtt': new Set(Object.values(MQTT_KEYS).flat()),
  'onvif': new Set(['address', 'username', 'password', 'deviceId', 'profile', 'subProfile', 'ignoreSnapshot', 'events', 'motion', 'doorbell']),
  'onvif.motion': new Set(['topics', 'end', 'hold', 'join']),
  'onvif.doorbell': new Set(['topics']),
}

/**
 * The settings of a camera the page does not know, such as keys of other plugins or of a later
 * version, with where they are. They are kept as they are.
 */
export function unknownSettings(camera: unknown): Array<{ path: Array<string>, value: unknown }> {
  const found: Array<{ path: Array<string>, value: unknown }> = []
  for (const [section, keys] of Object.entries(CAMERA_KEYS)) {
    const path = section === '' ? [] : section.split('.')
    const node = section === '' ? camera : valueIn(camera, path)
    if (!isObject(node)) {
      continue
    }
    for (const [key, value] of Object.entries(node)) {
      if (!keys.has(key)) {
        found.push({ path: [...path, key], value })
      }
    }
  }
  return found
}

/** Every control of a camera, by `<tab>.<name>`. */
export const CONTROLS = {
  'camera.name': text(['name'], 'Camera'),
  ...urlControls('source', 'camera.source'),
  'camera.source.transport': transport('source'),
  ...urlControls('subSource', 'camera.small'),
  'camera.small.transport': transport('subSource'),
  'camera.manufacturer': text(['manufacturer']),
  'camera.model': text(['model']),
  'camera.serialNumber': text(['serialNumber']),
  'camera.firmwareRevision': text(['firmwareRevision']),
  // The camera model the camera was set up from; only the settings page reads it.
  'camera.template': text(['template'], 'reolink/rlc-410w'),
  'camera.onvif.link': onvifLink(),
  'camera.onvif.address': onvifText('address', 'http://192.0.2.11/onvif/device_service'),
  'camera.onvif.username': onvifText('username', 'onvif'),
  'camera.onvif.password': onvifText('password', 'n3w-pass'),
  'camera.onvif.profile': onvifText('profile', 'Profile_2'),
  'camera.onvif.subProfile': onvifText('subProfile', 'Profile_3'),
  'video.encoder': encoder(),
  'video.gpuDevice': gpuDevice(),
  'video.size': pictureSize(),
  'video.fps': number(['videoConfig', 'maxFPS'], [15, 30]),
  'video.bitrate': number(['videoConfig', 'maxBitrate'], [1024, 2048]),
  'video.forceMax': flag(['videoConfig', 'forceMax']),
  'video.maxStreams': number(['videoConfig', 'maxStreams'], [1, 3], 2),
  'video.turn': turn(),
  'video.encoderOptions': text(['videoConfig', 'encoderOptions'], '-bf 0'),
  'video.mapvideo': text(['videoConfig', 'mapvideo'], '0:0'),
  'video.packetSize': number(['videoConfig', 'packetSize'], [940, 1316], 1316),
  'sound.audio': flag(['videoConfig', 'audio']),
  'sound.format': soundFormat(),
  'sound.mapaudio': text(['videoConfig', 'mapaudio'], '0:1'),
  'sound.talkback': talkback(),
  'sound.speakerType': speaker(),
  'sound.speaker': text(['videoConfig', 'returnAudioTarget'], '-f rtp rtp://192.0.2.9:5656'),
  'sound.speakerHost': speakerSetting(text([...TALKBACK, 'host'], '192.0.2.77')),
  'sound.speakerPort': speakerSetting(number([...TALKBACK, 'port'], [8554, 10554])),
  'sound.speakerUsername': speakerSetting(text([...TALKBACK, 'username'], 'talker')),
  'sound.speakerPassword': speakerSetting(text([...TALKBACK, 'password'], 'talk-pass')),
  'sound.speakerChannel': speakerSetting(number([...TALKBACK, 'channel'], [2, 3], 1), ['hikvision']),
  'sound.speakerHttps': speakerSetting(flag([...TALKBACK, 'https'], inCamera, true), ['hikvision']),
  'motion.motion': flag(['motion']),
  'motion.doorbell': flag(['doorbell']),
  ...mqttControls(),
  'motion.analysis': flag(['ffmpegMotionDetection']),
  'motion.sensitivity': number(['ffmpegMotionSensitivity'], [0.05, 0.1], 0.03),
  'motion.switches': flag(['switches']),
  // No default here: 1 second and nothing differ for video analysis, which waits 15 seconds between two motions without it.
  'motion.timeout': number(['motionTimeout'], [0, 30]),
  'motion.motionDoorbell': flag(['motionDoorbell']),
  'motion.onvif.events': linkedOnly(flag(['onvif', 'events'], inCamera, true)),
  'motion.onvif.motionTopics': topicRules('motion'),
  'motion.onvif.doorbellTopics': topicRules('doorbell'),
  'motion.onvif.end': motionEnd(),
  'motion.onvif.hold': linkedOnly(number(['onvif', 'motion', 'hold'], [20, 60], 30)),
  'motion.onvif.join': linkedOnly(number(['onvif', 'motion', 'join'], [0, 20], 10)),
  'recording.recording': flag(['videoConfig', 'recording']),
  'recording.prebuffer': flag(['videoConfig', 'prebuffer']),
  'recording.recordingCopy': flag(['videoConfig', 'recordingCopy'], inCamera, true),
  'recording.homekitForm': homekitForm(),
  'recording.tiers': tiers(),
  'snapshots.still': sourceText('stillImageSource'),
  'snapshots.ignoreOnvif': linkedOnly(flag(['onvif', 'ignoreSnapshot'], inCamera, true)),
  'advanced.debug': flag(['videoConfig', 'debug']),
  'advanced.debugReturn': flag(['videoConfig', 'debugReturn']),
  'advanced.source': sourceText('source'),
  'advanced.subSource': sourceText('subSource'),
  'advanced.videoFilter': text(['videoConfig', 'videoFilter'], 'hflip'),
  'advanced.vcodec': text(['videoConfig', 'vcodec'], 'libx264'),
} satisfies Record<string, Control<string> | Control<boolean> | Control<number | undefined> | Control<PictureSize> | Control<SoundFormat> | Control<OnvifBlock> | Control<TopicRules> | Control<MotionEndChoice> | Control<Speaker> | Control<HomekitForm> | Control<Array<TierSettings> | undefined>>

export type ControlId = keyof typeof CONTROLS

// The plugin's own settings.

/** The port Events over HTTP gets when it is turned on. */
export const HTTP_PORT = 8080

/** The MQTT broker's port unless the settings say otherwise, as the plugin connects. */
export const MQTT_PORT = 1883

/** Events over HTTP: on while the block has a port, as the plugin reads it. Turning it on sets 8080. */
function eventsOverHttp(): Control<boolean> {
  const path: ConfigPath = ['porthttp']
  const on = (block: unknown): boolean => Boolean(valueIn(block, path))
  return owned({
    paths: [path],
    read: on,
    write: (draft, _index, value) => setValue(draft, path, value ? HTTP_PORT : undefined),
    usable: () => true,
    others: block => [!on(block)],
  }, inBlock)
}

/**
 * Whether the plugin runs on a child bridge that has no name: Homebridge then takes the package's,
 * which starts with an @, and HAP-NodeJS warns of it at each start.
 */
export function childBridgeUnnamed(block: unknown): boolean {
  const bridge = valueIn(block, ['_bridge'])
  return typeof bridge === 'object' && bridge !== null && !valueIn(block, ['_bridge', 'name']) && !valueIn(block, ['name'])
}

/**
 * The plugin's name in the Homebridge log; empty text writes no key, nor does the default, unless
 * it names a child bridge.
 */
function platformName(): Control<string> {
  const path: ConfigPath = ['name']
  const control = text(path, 'Cameras', inBlock)
  return owned({
    ...control,
    write: (draft, _index, value) => setValue(draft, path, value === '' ? undefined : value, childBridgeUnnamed(draft.blocks[0]) ? {} : { defaultValue: NEW_BLOCK.name }),
  }, inBlock)
}

/**
 * The settings of the platform block on Plugin Settings, by `settings.<name>`. They take the block
 * for the camera, and any place in the list: `PLUGIN_CONTROLS[id].write(draft, 0, value)`.
 */
export const PLUGIN_CONTROLS = {
  'settings.http': eventsOverHttp(),
  'settings.httpPort': number(['porthttp'], [8080, 18080], undefined, inBlock),
  'settings.localhttp': flag(['localhttp'], inBlock),
  'settings.token': text(['tokenhttp'], 'n3w-t0ken', inBlock),
  'settings.broker': text(['mqtt'], '192.0.2.5', inBlock),
  'settings.mqttPort': number(['portmqtt'], [1884, 8883], MQTT_PORT, inBlock),
  'settings.mqttTls': flag(['tlsmqtt'], inBlock),
  'settings.mqttUser': text(['usermqtt'], 'homebridge', inBlock),
  'settings.mqttPassword': text(['passmqtt'], 'n3w-pass', inBlock),
  'settings.videoProcessor': text(['videoProcessor'], '/usr/local/bin/ffmpeg', inBlock),
  'settings.name': platformName(),
} satisfies Record<string, Control<string> | Control<boolean> | Control<number | undefined>>

export type PluginControlId = keyof typeof PLUGIN_CONTROLS

/** The platform block, for the plugin's own settings; empty on an installation that has none yet. */
export function blockOf(draft: ConfigDraft): Camera {
  return platformBlock(draft) ?? {}
}

/** The camera at a place of the draft's list. */
export function cameraAt(draft: ConfigDraft, index: number): Camera {
  return cameraList(draft)[index] ?? {}
}

/** The input options other than the transport, as the Camera tab lists them. */
export function extraInputOptions(fields: SourceFields): Array<string> {
  return fields.inputOptions.filter(option => option[0] !== '-rtsp_transport').map(option => option.join(' '))
}
