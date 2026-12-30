/**
 * Reads the FFmpeg input a user wrote in `source`, `subSource` or `stillImageSource` into fields the
 * settings page can show, such as the address, the user name and the transport.
 *
 * It shows, it does not normalise: a string is only split into fields when the fields put back
 * together give exactly the arguments the plugin would run. Anything else is kept as the text it is,
 * with the reason. Nothing here throws, whatever the config holds.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import { splitArgs } from '../ffmpeg/splitArgs.js'

/** An FFmpeg option in front of `-i`: a flag, or an option and its value. */
export type InputOption = [flag: string] | [option: string, value: string]

interface CommonFields {
  /** The options in front of `-i`, in the order they were written, `-rtsp_transport` included. */
  inputOptions: Array<InputOption>
  /** Whatever follows the input, kept as it is. */
  optionsAfterInput: Array<string>
}

/** An input with a URL, such as rtsp://user:password@host:554/stream. */
export interface UrlSource extends CommonFields {
  kind: 'url'
  scheme: string
  /** Undefined when the URL has no user info at all. */
  username?: string
  /** Undefined when the user info has no colon. */
  password?: string
  /** A host name or address; IPv6 addresses keep their brackets. */
  host: string
  /** Kept as text. Undefined when the URL has no colon after the host. */
  port?: string
  /** The path, query and fragment, exactly as written. */
  rest: string
}

/** An input that is not a URL: a device such as /dev/video0, or a file. */
export interface DeviceSource extends CommonFields {
  kind: 'device'
  input: string
}

export type SourceFields = UrlSource | DeviceSource

/** Why a source is kept as text. */
export type KeptReason
  = | { code: 'notText' }
    | { code: 'noInput' }
    | { code: 'severalInputs' }
    | { code: 'inputWithoutValue' }
    | { code: 'unknownOption', option: string }
    | { code: 'hostNotUnderstood' }
    | { code: 'notExact' }

export type ParsedSource
  = | { fields: SourceFields, kept?: undefined }
    | { fields?: undefined, kept: KeptReason }

/** A still image source: an address the plugin downloads itself, or an FFmpeg input. */
export type ParsedStillImage
  = | { address: string, fields?: undefined, kept?: undefined }
    | { address?: undefined, fields: SourceFields, kept?: undefined }
    | { address?: undefined, fields?: undefined, kept: KeptReason }

// Input options that take no value.
const FLAGS = new Set(['-re', '-nostdin', '-hide_banner', '-y', '-an', '-vn', '-sn', '-dn', '-nostats'])

// Input options that take exactly one value. An option missing here keeps the source as text: the
// page does not guess whether an option it does not know takes a value.
const WITH_VALUE = new Set([
  '-rtsp_transport', '-rtsp_flags', '-allowed_media_types', '-reorder_queue_size', '-buffer_size',
  '-stimeout', '-timeout', '-rw_timeout', '-listen_timeout',
  '-f', '-analyzeduration', '-probesize', '-fpsprobesize', '-fflags', '-flags', '-avioflags', '-err_detect', '-strict',
  '-framerate', '-r', '-video_size', '-s', '-input_format', '-pixel_format',
  '-hwaccel', '-hwaccel_device', '-hwaccel_output_format', '-vaapi_device', '-qsv_device', '-init_hw_device', '-filter_hw_device',
  '-c:v', '-codec:v', '-vcodec', '-c:a', '-codec:a', '-acodec', '-ar', '-ac', '-channels', '-sample_rate',
  '-user_agent', '-headers', '-auth_type', '-tls_verify', '-protocol_whitelist',
  '-seekable', '-multiple_requests', '-reconnect', '-reconnect_streamed', '-reconnect_delay_max',
  '-max_delay', '-thread_queue_size', '-max_muxing_queue_size', '-use_wallclock_as_timestamps', '-threads',
  '-stream_loop', '-itsoffset', '-ss', '-t', '-async', '-vsync', '-loglevel',
])

const TRANSPORT = '-rtsp_transport'
const URL_PARTS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)((?:[/?#].*)?)$/is
const HOST_AND_PORT = /^(\[[^\]]+\]|[^:]*)(?::([^:]*))?$/
const NEGATIVE_NUMBER = /^-\d/
const PLAIN_HTTP_ADDRESS = /^https?:\/\/\S+$/

function sameTokens(a: Array<string>, b: Array<string>): boolean {
  return a.length === b.length && a.every((token, index) => token === b[index])
}

function readInputOptions(tokens: Array<string>): Array<InputOption> | KeptReason {
  const options: Array<InputOption> = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    const next = tokens[index + 1]
    if (FLAGS.has(token)) {
      options.push([token])
    } else if (WITH_VALUE.has(token) && next !== undefined && (!next.startsWith('-') || NEGATIVE_NUMBER.test(next))) {
      options.push([token, next])
      index++
    } else {
      return { code: 'unknownOption', option: token }
    }
  }
  return options
}

function readInput(input: string, common: CommonFields): SourceFields | KeptReason {
  const url = URL_PARTS.exec(input)
  if (!url) {
    return { kind: 'device', input, ...common }
  }
  const [, scheme, authority, rest] = url
  // Like FFmpeg, the last @ ends the user info, so a password may hold an @.
  const at = authority.lastIndexOf('@')
  const userInfo = at < 0 ? undefined : authority.slice(0, at)
  const hostAndPort = HOST_AND_PORT.exec(at < 0 ? authority : authority.slice(at + 1))
  if (!hostAndPort) {
    return { code: 'hostNotUnderstood' }
  }
  const fields: UrlSource = { kind: 'url', scheme, host: hostAndPort[1], rest, ...common }
  if (userInfo !== undefined) {
    const colon = userInfo.indexOf(':')
    fields.username = colon < 0 ? userInfo : userInfo.slice(0, colon)
    if (colon >= 0) {
      fields.password = userInfo.slice(colon + 1)
    }
  }
  if (hostAndPort[2] !== undefined) {
    fields.port = hostAndPort[2]
  }
  return fields
}

/** The address of a URL source, with or without the user name and password. */
export function sourceAddress(fields: UrlSource, withCredentials = true): string {
  let userInfo = ''
  if (withCredentials && fields.username !== undefined) {
    userInfo = `${fields.username}${fields.password === undefined ? '' : `:${fields.password}`}@`
  }
  return `${fields.scheme}://${userInfo}${fields.host}${fields.port === undefined ? '' : `:${fields.port}`}${fields.rest}`
}

/** Puts fields back together as the text for the config, with single spaces between arguments. */
export function serializeSource(fields: SourceFields): string {
  const input = fields.kind === 'url' ? sourceAddress(fields) : fields.input
  return [...fields.inputOptions.flat(), '-i', input, ...fields.optionsAfterInput].join(' ')
}

/** Reads an FFmpeg input, such as `-rtsp_transport tcp -i rtsp://camera/stream`. */
export function parseSource(source: unknown): ParsedSource {
  if (typeof source !== 'string') {
    return { kept: { code: 'notText' } }
  }
  const tokens = splitArgs(source)
  const inputs = tokens.filter(token => token === '-i').length
  if (inputs !== 1) {
    return { kept: { code: inputs === 0 ? 'noInput' : 'severalInputs' } }
  }
  const at = tokens.indexOf('-i')
  const input = tokens[at + 1]
  if (input === undefined) {
    return { kept: { code: 'inputWithoutValue' } }
  }
  const inputOptions = readInputOptions(tokens.slice(0, at))
  if (!Array.isArray(inputOptions)) {
    return { kept: inputOptions }
  }
  const fields = readInput(input, { inputOptions, optionsAfterInput: tokens.slice(at + 2) })
  if ('code' in fields) {
    return { kept: fields }
  }
  // The fields are only worth showing when they give back exactly what the plugin would run.
  if (!sameTokens(splitArgs(serializeSource(fields)), tokens)) {
    return { kept: { code: 'notExact' } }
  }
  return { fields }
}

/**
 * Reads `stillImageSource`. A plain http or https address is one the plugin downloads itself; the
 * check is the one the plugin makes when it takes a snapshot.
 */
export function parseStillImageSource(source: unknown): ParsedStillImage {
  if (typeof source === 'string' && PLAIN_HTTP_ADDRESS.test(source.trim())) {
    return { address: source.trim() }
  }
  return parseSource(source)
}

/** The value of `-rtsp_transport`, if the source sets one. */
export function transportOf(fields: SourceFields): string | undefined {
  return fields.inputOptions.find(option => option[0] === TRANSPORT)?.[1]
}

/**
 * Sets `-rtsp_transport`, or removes it with undefined. An option already there keeps its place; a
 * new one goes first.
 */
export function withTransport<T extends SourceFields>(fields: T, transport: string | undefined): T {
  const others = fields.inputOptions.filter(option => option[0] !== TRANSPORT)
  if (transport === undefined) {
    return { ...fields, inputOptions: others }
  }
  const place = fields.inputOptions.findIndex(option => option[0] === TRANSPORT)
  const inputOptions: Array<InputOption> = [...others]
  inputOptions.splice(Math.max(place, 0), 0, [TRANSPORT, transport])
  return { ...fields, inputOptions }
}

/** How many recordings and live views have to arrive broken before the plugin suggests TCP. */
export const BROKEN_RUNS = 3

/**
 * Whether a camera whose video arrives broken may do better over TCP: its RTSP stream comes over
 * UDP, FFmpeg's first choice, where a lost packet is not sent again.
 */
export function tcpMayHelp(source: unknown): boolean {
  const { fields } = parseSource(source)
  return fields?.kind === 'url' && /^rtsp:/i.test(sourceAddress(fields, false)) && [undefined, 'udp'].includes(transportOf(fields))
}
