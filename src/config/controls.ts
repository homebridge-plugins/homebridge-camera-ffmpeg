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
import type { ConfigDraft, ConfigPath } from './patch.js'
import type { SourceFields, UrlSource } from './sourceParser.js'

import { splitArgs } from '../ffmpeg/splitArgs.js'
import { cameraList, originalAt, removeValue, setValue } from './patch.js'
import { parseSource, serializeSource, transportOf, withTransport } from './sourceParser.js'

export type Camera = Readonly<Record<string, unknown>>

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
 * Puts a key of a camera back the way it was loaded: there or not, with its type and place. A
 * section the camera did not have, such as videoConfig, goes again once it is empty.
 */
function restore(draft: ConfigDraft, index: number, path: ConfigPath): ConfigDraft {
  const original = originalAt(draft, ['cameras', index])
  if (hasIn(original, path)) {
    return setValue(draft, ['cameras', index, ...path], valueIn(original, path))
  }
  let next = removeValue(draft, ['cameras', index, ...path])
  for (let length = path.length - 1; length > 0; length--) {
    const section = path.slice(0, length)
    const value = valueIn(cameraList(next)[index], section)
    if (hasIn(original, section) || !isObject(value) || Object.keys(value).length > 0) {
      break
    }
    next = removeValue(next, ['cameras', index, ...section])
  }
  return next
}

/**
 * A control that has its keys to itself. A value the control showed for the camera as loaded puts
 * all of them back as they were loaded, whatever form they had.
 */
function owned<V>(control: Control<V>): Control<V> {
  return {
    ...control,
    write: (draft, index, value) => {
      const original = originalAt(draft, ['cameras', index])
      if (isObject(original) && control.usable(original) && same(control.read(original), value)) {
        return control.paths.reduce((next, path) => restore(next, index, path), draft)
      }
      return control.write(draft, index, value)
    },
  }
}

/** Text; empty text removes the key. */
function text(path: ConfigPath, sample = 'changed'): Control<string> {
  return owned({
    paths: [path],
    read: (camera) => {
      const value = valueIn(camera, path)
      return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
    },
    write: (draft, index, value) => setValue(draft, ['cameras', index, ...path], value === '' ? undefined : value),
    usable: camera => ['string', 'undefined'].includes(typeof valueIn(camera, path)) || valueIn(camera, path) === null,
    others: (camera) => {
      const value = valueIn(camera, path)
      return typeof value === 'string' && value !== '' ? [`${value} ${sample}`, ''] : [sample]
    },
  })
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
  'advanced.source': sourceText('source'),
  'advanced.subSource': sourceText('subSource'),
} satisfies Record<string, Control<string>>

export type ControlId = keyof typeof CONTROLS

/** The camera at a place of the draft's list. */
export function cameraAt(draft: ConfigDraft, index: number): Camera {
  return cameraList(draft)[index] ?? {}
}

/** The input options other than the transport, as the Camera tab lists them. */
export function extraInputOptions(fields: SourceFields): Array<string> {
  return fields.inputOptions.filter(option => option[0] !== '-rtsp_transport').map(option => option.join(' '))
}
