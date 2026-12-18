/**
 * Builds the camera catalogue from the configurations users shared in docs/_configs, the brands'
 * patterns in catalog/brands and the fixes in catalog/overrides. scripts/build-catalog.mjs runs it
 * and writes the result; a test runs it again and compares.
 *
 * A template keeps the facts about the camera and nothing about the person who shared it: every
 * host, user name, password and token becomes a placeholder, settings that belong to the computer
 * it ran on are left out, and a configuration that cannot be cleaned that way is skipped, with the
 * reason in the report. Before anything is returned, the result is searched for every address,
 * user name, password, serial number and token written anywhere in the shared pages; one found
 * stops the build.
 *
 * Pure: it is given the files' text and returns data. Not part of the settings page's bundle.
 */
import type { KeptReason, ParsedStillImage, SourceFields, UrlSource } from '../../../config/sourceParser.js'
import type { AddressPattern, Catalog, Kind, Template } from './types.js'

import { parseSource, parseStillImageSource, serializeSource } from '../../../config/sourceParser.js'
import { splitArgs } from '../../../ffmpeg/splitArgs.js'
import { expand, isPattern } from './expand.js'

export interface Page {
  /** The file name, such as Reolink-RLC-410W.md. */
  file: string
  text: string
}

/** How brands are written: by their spelling in lower case, the name the catalogue gives them. */
export interface Names {
  brands: Record<string, string | { brand: string, model: string }>
  /** Brands that are programs relaying other cameras rather than cameras. */
  bridges: Array<string>
}

/** A fix for one shared configuration, by its file name without `.md`. */
export interface Override {
  /** Leave the configuration out, for this reason. */
  skip?: string
  brand?: string
  model?: string
  aliases?: Array<string>
  kind?: Kind
  /**
   * Settings that replace the shared camera's before the build reads it, to repair a typo the
   * page has (null removes one). Written with placeholders such as camera.local.
   */
  videoConfig?: Record<string, string | null>
  /** Fields that replace what the build made of the configuration. */
  set?: Partial<Template>
}

export interface BuildInput {
  pages: Array<Page>
  names: Names
  /** Values the leak check collects that are ordinary words, such as `live` in an address's path. */
  notPrivate?: Array<string>
  patterns?: Array<{ file: string, template: Template }>
  overrides?: Record<string, Override>
}

export interface Skipped {
  file: string
  reason: string
}

export interface Report {
  pages: number
  cameras: number
  templates: number
  community: number
  patterns: number
  skipped: Array<Skipped>
  /** Parts of a configuration that became a template without them. */
  trimmed: Array<Skipped & { key: string }>
  /** Notes left out because they held something private or could not be cleaned. */
  notesLeft: Array<Skipped>
}

// Query and path parameters that hold a user name or a password: they become placeholders.
const USER_KEYS = new Set(['user', 'username', 'usr', 'u', 'http-user', 'loginuse', 'account', 'login', 'uid'])
const PASSWORD_KEYS = new Set(['password', 'pwd', 'pass', 'passwd', 'psw', 'pw', 'p', 'http-password', 'loginpas', 'passcode'])
// Parameters that hold a token or a key a placeholder cannot stand for: the address is left out.
const SECRET_KEYS = new Set(['token', 'access_token', 'auth', 'authbasic', 'apikey', 'api_key', 'key', 'sid', 'session', 'sessionid', 'secret', 'signature', 'sig'])
// A value that says how to read the stream, not who reads it: digits, short words, lists.
const PLAIN_VALUE = /^[\w.,:+[\]-]{0,24}$/
// A path part that looks like an opaque token, such as a recorder's stream id: letters of both
// cases and digits, and long.
const TOKEN_PART = /^(?=[a-z\d]*\d)(?=[a-z\d]*[a-z])(?=[a-z\d]*[A-Z])[a-z\d]{16,}$/i
// …or one with a device's UUID in it.
const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/
const IPV4_ALL = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
const MAC = /\b(?:[\da-f]{2}[:-]){5}[\da-f]{2}\b/i
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/
// Settings of the computer it ran on rather than the camera's, and what they used to be.
const MACHINE_ENCODERS = /^(?:h264_(?:omx|v4l2m2m|vaapi|qsv|videotoolbox|nvenc|mmal|rkmpp)|hevc_\w+)$/

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A name as an id part: lower case, words joined by hyphens. */
export function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z\d]+/g, '-').replace(/^-|-$/g, '')
}

class Skip extends Error {}

/** Each `key=value` of an address's path and query, rewritten, or the reason it cannot be. */
function rewriteParameters(rest: string): string {
  return rest.replace(/([a-z][\w-]*)=([^&;?#/]*)/gi, (whole, key: string, value: string) => {
    const name = key.toLowerCase()
    if (USER_KEYS.has(name)) {
      return `${key}={username}`
    }
    if (PASSWORD_KEYS.has(name)) {
      return `${key}={password}`
    }
    if (SECRET_KEYS.has(name)) {
      throw new Skip(`the address carries ${key}=, which a template cannot hold`)
    }
    // A snapshot cache-buster: any text does.
    if (name === 'rs') {
      return `${key}=snapshot`
    }
    if (!PLAIN_VALUE.test(value)) {
      throw new Skip(`the address has a ${key} value that may be private`)
    }
    return whole
  })
}

interface Normalized {
  pattern: string
  ports: Record<string, number>
  channel?: { value: string, digits?: number }
  /** Input options that belong to the computer it ran on, left out. */
  left: Array<string>
}

/** The input options without the decoders and hardware of the computer it ran on. */
function withoutMachine(fields: SourceFields): { fields: SourceFields, left: Array<string> } {
  const left: Array<string> = []
  const inputOptions = fields.inputOptions.filter(([option, value]) => {
    const machine = option.startsWith('-hwaccel') || (/^-(?:vcodec|c:v|codec:v)$/.test(option) && MACHINE_ENCODERS.test(value ?? ''))
    if (machine) {
      left.push(value ?? option)
    }
    return !machine
  })
  return { fields: { ...fields, inputOptions }, left }
}

/** The channel of the address patterns the catalogue knows, as `{channel}`. */
function channelOf(rest: string): { rest: string, channel?: { value: string, digits?: number } } {
  // Dahua, Amcrest and their relatives: /cam/realmonitor?channel=1&subtype=0
  let match = /^(\/cam\/realmonitor\?(?:[^#]*&)?channel=)(\d+)(\D.*)?$/i.exec(rest)
  if (match) {
    return { rest: `${match[1]}{channel}${match[3] ?? ''}`, channel: { value: match[2] } }
  }
  // Hikvision: /Streaming/Channels/101, the camera's number and then two digits for the stream.
  match = /^((?:\/ISAPI)?\/Streaming\/Channels\/)(\d{3,4})(\D.*)?$/i.exec(rest)
  if (match) {
    return { rest: `${match[1]}{channel}${match[2].slice(-2)}${match[3] ?? ''}`, channel: { value: match[2].slice(0, -2) } }
  }
  // Reolink: /h264Preview_01_main
  match = /^(\/h26[45]Preview_)(\d\d)(_(?:main|sub|ext)\b.*)$/i.exec(rest)
  if (match) {
    return { rest: `${match[1]}{channel}${match[3]}`, channel: { value: match[2], digits: 2 } }
  }
  return { rest }
}

/** A URL with placeholders for whatever names the person who shared it, or the reason it cannot be. */
function normalizeUrl(fields: UrlSource): { fields: UrlSource, ports: Record<string, number>, channel?: { value: string, digits?: number } } {
  if ((fields.username ?? '').includes('@') || (fields.password ?? '').includes('@')) {
    throw new Skip('the address has more than one @, so where the host starts is unclear')
  }
  const scheme = fields.scheme.toLowerCase()
  const ports: Record<string, number> = {}
  const next: UrlSource = { ...fields, host: '{host}' }
  if (fields.username !== undefined) {
    next.username = fields.username === '' && fields.password === undefined ? '' : '{username}'
  }
  if (fields.password !== undefined) {
    next.password = '{password}'
  }
  if (fields.port !== undefined) {
    if (/^\d+$/.test(fields.port) && Number(fields.port) > 0 && Number(fields.port) < 65536) {
      ports[scheme] = Number(fields.port)
      next.port = '{port}'
    } else if (fields.port === '') {
      delete next.port
    } else if (/^port$/i.test(fields.port) || isGeneric(fields.port)) {
      next.port = '{port}'
    } else {
      // rtsp://name:secret/… with no @: the user name and password were read as host and port.
      throw new Skip('the address has a port that is not a number')
    }
  }
  // //cam/realmonitor is /cam/realmonitor.
  let rest = fields.rest.replace(/^\/{2,}/, '/')
  if (/@/.test(rest) || IPV4.test(rest)) {
    throw new Skip('the address has an address or an @ after the host')
  }
  rest = rewriteParameters(rest)
  const found = channelOf(rest)
  next.rest = found.rest.replace(/^[^?#]*/, path => path.split('/').map(part => TOKEN_PART.test(part) || UUID.test(part) ? '{stream}' : part).join('/'))
  return { fields: next, ports, channel: found.channel }
}

// Device inputs a template can keep: nothing in them names a machine.
const PLAIN_DEVICE = /^(?:\/dev\/video\d+|\d+(?::\d+)?|default|hw:\d+(?:,\d+)?|:\d+(?:\.\d+)?(?:\+\d+,\d+)?|-|pipe:\d?)$/

// Why a source the settings page keeps as text cannot become a template.
const KEPT: Record<KeptReason['code'], string> = {
  notText: 'is not text',
  noInput: 'has no -i input',
  severalInputs: 'has more than one input, such as a separate one for sound',
  inputWithoutValue: 'ends with -i and no input',
  unknownOption: 'uses an FFmpeg option the settings page keeps as text',
  hostNotUnderstood: 'has an address whose host cannot be read',
  notExact: 'cannot be written back exactly as it was',
}

/** A source or snapshot input with placeholders; throws Skip with the reason when it cannot be. */
function normalize(value: string, key: 'source' | 'stillImageSource'): Normalized {
  const parsed: ParsedStillImage = key === 'stillImageSource' ? parseStillImageSource(value) : parseSource(value)
  if (parsed.address !== undefined) {
    const fields = parseSource(`-i ${parsed.address}`).fields
    if (fields?.kind !== 'url') {
      throw new Skip('the snapshot address cannot be read')
    }
    const done = normalizeUrl(fields)
    return { pattern: serializeSource(done.fields).replace(/^-i /, ''), ports: done.ports, channel: done.channel, left: [] }
  }
  if (parsed.kept) {
    throw new Skip(`the ${key} ${KEPT[parsed.kept.code]}`)
  }
  return normalizeFields(parsed.fields)
}

function normalizeFields(given: SourceFields): Normalized {
  // What follows the input is options, such as -vframes 1; anything else is part of an address
  // written with a space in it.
  const after = given.optionsAfterInput
  if ((after.length > 0 && !after[0].startsWith('-')) || after.some(arg => /[@<>[\]]|:\/\//.test(arg))) {
    throw new Skip('the address has a space in it')
  }
  const { fields, left } = withoutMachine(given)
  if (fields.kind === 'device') {
    if (!PLAIN_DEVICE.test(fields.input)) {
      throw new Skip('the input is a path on the computer it ran on')
    }
    return { pattern: serializeSource(fields), ports: {}, left }
  }
  const done = normalizeUrl(fields)
  return { pattern: serializeSource(done.fields), ports: done.ports, channel: done.channel, left }
}

/** Front matter and body of a page. */
function readPage(text: string): { meta: Record<string, string>, body: string } {
  const match = /^---\r?\n(.*?)\r?\n---\r?\n?(.*)$/s.exec(text)
  if (!match) {
    return { meta: {}, body: text }
  }
  const meta: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at > 0) {
      meta[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  return { meta, body: match[2] }
}

/** The cameras in a page's JSON blocks; whether one block did not parse. */
function camerasOf(body: string): { cameras: Array<Record<string, unknown>>, unreadable: number } {
  const cameras: Array<Record<string, unknown>> = []
  let unreadable = 0
  for (const match of body.matchAll(/```(?:json|JSON|js)?[^\S\n]*\n(.*?)```/gs)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(match[1])
    } catch {
      unreadable++
      continue
    }
    const found = isObject(parsed) && Array.isArray(parsed.platforms)
      ? parsed.platforms.filter(isObject).filter(block => Array.isArray(block.cameras))
      : [parsed]
    for (const block of found) {
      if (isObject(block) && Array.isArray(block.cameras)) {
        cameras.push(...block.cameras.filter(isObject))
      } else if (isObject(block) && 'videoConfig' in block) {
        cameras.push(block)
      }
    }
  }
  return { cameras, unreadable }
}

/** Brand and model from a page's title. */
export function brandAndModel(title: string, names: Names): { brand: string, model: string } {
  const lower = title.toLowerCase()
  const known = Object.keys(names.brands)
    .filter(spelling => lower.startsWith(spelling) && /^(?:$|[\s/-])/.test(lower.slice(spelling.length)))
    .sort((a, b) => b.length - a.length)[0]
  if (known !== undefined) {
    const named = names.brands[known]!
    const rest = title.slice(known.length).replace(/^[\s-]+/, '').trim()
    return typeof named === 'string'
      ? { brand: named, model: rest }
      : { brand: named.brand, model: [named.model, rest].filter(Boolean).join(' ') }
  }
  const [brand, ...rest] = title.trim().split(/\s+/)
  return { brand: brand ?? title, model: rest.join(' ').replace(/^-\s*/, '') }
}

/** Other names in a title that holds several models, such as "C8T / C8C" or "A and B". */
function aliasesOf(model: string): Array<string> {
  const parts = model.split(/\s*(?:\/|\band\b|,)\s*/i).map(part => part.trim()).filter(Boolean)
  return parts.length > 1 ? parts : []
}

/** What the person who shared it wrote, as plain text without code, pictures or addresses. */
export function cleanNotes(body: string, comment?: string): string {
  let text = body
    .replace(/```.*?```/gs, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, url => /@|(?:\d{1,3}\.){3}\d{1,3}/.test(url) ? '' : url)
    .replace(IPV4_ALL, 'x.x.x.x')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*(?:Homebridge Config|Additional Information|config\.json)\s*(?::\s*)?$/gim, '')
  text = text.split(/\r?\n/).map(line => line.trim().replace(/^[-*]\s+/, '- ')).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (comment) {
    text = text ? `${comment}.\n\n${text}` : comment
  }
  const LIMIT = 600
  if (text.length > LIMIT) {
    const cut = text.slice(0, LIMIT)
    text = `${cut.slice(0, Math.max(cut.lastIndexOf(' '), LIMIT - 40)).replace(/[\s,.;:-]+$/, '')}…`
  }
  return text
}

function urlsIn(text: string): Array<string> {
  return [...text.matchAll(/\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>`)\]]+/gi)].map(match => match[0])
}

/** Every address, user name, password, token and serial number written anywhere in the pages. */
export function privateLiterals(pages: ReadonlyArray<Page>): Set<string> {
  const found = new Set<string>()
  const add = (value: string | undefined): void => {
    const text = (value ?? '').trim()
    if (text.length >= 4 && !isGeneric(text)) {
      found.add(text)
    }
  }
  for (const { text } of pages) {
    // A link in the text, such as the maker's download page, is public; an address in a
    // configuration, or one with a user name in it, is someone's.
    const inCode = new Set(urlsIn([...text.matchAll(/```.*?```/gs)].map(match => match[0]).join('\n')))
    for (const url of urlsIn(text)) {
      const authority = /^[^:]+:\/\/([^/?#]*)/.exec(url)?.[1] ?? ''
      const at = authority.lastIndexOf('@')
      if (at >= 0) {
        const [user, ...password] = authority.slice(0, at).split(':')
        add(user)
        add(password.join(':'))
      }
      if (inCode.has(url) || at >= 0) {
        add(authority.slice(at + 1).replace(/:[^:\]]*$/, ''))
      }
      for (const [, key, value] of url.matchAll(/([a-z][\w-]*)=([^&;?#/]*)/gi)) {
        const name = key.toLowerCase()
        if (USER_KEYS.has(name) || PASSWORD_KEYS.has(name) || SECRET_KEYS.has(name) || name === 'rs') {
          add(value)
        }
      }
    }
    for (const [, , value] of text.matchAll(/"(\w*(?:serial|user|pass|token|secret|mac|host|address)\w*)"\s*:\s*"([^"]*)"/gi)) {
      add(value)
    }
    for (const [ip] of text.matchAll(IPV4_ALL)) {
      add(ip)
    }
  }
  return found
}

// Values too common to be anyone's: placeholders people wrote, and words any text may hold.
const COMMON_WORDS = /^(?:admin|administrator|user|username|password|passwd|pass|root|guest|camera|cameras|test|demo|default|none|null|true|false|localhost|onvif|homebridge|service|viewer|operator|supervisor)$/i
// Upper-case words such as PASSWORD or CAMERA_IP, addresses written with x, and <bracketed> words.
const UPPER_CASE_WORD = /^[A-Z_][A-Z_.:-]*$/
const WRITTEN_WITH_X = /^(?=.*x)[\dx.:]+$/i

function isGeneric(value: string): boolean {
  return COMMON_WORDS.test(value) || UPPER_CASE_WORD.test(value) || WRITTEN_WITH_X.test(value) || /^(?:[<{[]|\*+$)/.test(value)
}

/** Where the output still holds something private: the literal, or a kind of value. */
export function leaksIn(output: string, literals: ReadonlySet<string>): Array<string> {
  const found: Array<string> = []
  for (const literal of literals) {
    if (output.includes(literal)) {
      found.push(literal)
    }
  }
  for (const pattern of [IPV4, MAC, EMAIL, /serialNumber/i]) {
    const match = pattern.exec(output)
    if (match) {
      found.push(match[0])
    }
  }
  return found
}

function samePattern(a: AddressPattern, b: AddressPattern): boolean {
  return a.source === b.source && a.subSource === b.subSource && a.stillImageSource === b.stillImageSource
}

interface Draft {
  template: Template
  date: string
}

/** The template a shared camera gives, or the reason it gives none. */
function fromCamera(camera: Record<string, unknown>, stem: string, trimmed: Report['trimmed']): { pattern: AddressPattern, ports: Record<string, number>, channel?: { value: string, digits?: number }, extra: Partial<Template> } {
  const video = isObject(camera.videoConfig) ? camera.videoConfig : {}
  if (typeof video.source !== 'string') {
    throw new Skip('the camera has no source')
  }
  const main = normalize(video.source, 'source')
  const pattern: AddressPattern = { source: main.pattern }
  const ports = { ...main.ports }
  const left = new Set(main.left)
  for (const key of ['subSource', 'stillImageSource'] as const) {
    const value = video[key]
    if (typeof value !== 'string' || value.trim() === '') {
      continue
    }
    try {
      const done = key === 'subSource' ? normalize(value, 'source') : normalize(value, 'stillImageSource')
      // The same channel as the main stream's follows it; another stays as it was shared.
      pattern[key] = done.channel && done.channel.value !== main.channel?.value ? done.pattern.replace('{channel}', done.channel.value) : done.pattern
      done.left.forEach(option => left.add(option))
      for (const [scheme, port] of Object.entries(done.ports)) {
        if (ports[scheme] !== undefined && ports[scheme] !== port) {
          throw new Skip(`it uses two ports for ${scheme}`)
        }
        ports[scheme] = port
      }
    } catch (error) {
      if (!(error instanceof Skip)) {
        throw error
      }
      trimmed.push({ file: `${stem}.md`, key, reason: error.message })
    }
  }
  const extra: Partial<Template> = {}
  if (typeof video.audio === 'boolean') {
    extra.audio = video.audio
  }
  if (video.vcodec === 'copy') {
    extra.h264 = true
  }
  for (const key of ['mapvideo', 'mapaudio'] as const) {
    if (typeof video[key] === 'string' && /^[\d:a-z.]+$/i.test(video[key])) {
      extra[key] = video[key]
    }
  }
  const encoder = typeof video.vcodec === 'string' ? splitArgs(video.vcodec)[0] : undefined
  if (encoder && MACHINE_ENCODERS.test(encoder)) {
    left.add(encoder)
  }
  if (left.size > 0) {
    extra.left = [...left]
  }
  if (typeof video.returnAudioTarget === 'string') {
    trimmed.push({ file: `${stem}.md`, key: 'returnAudioTarget', reason: 'it sends to an address of its own, which a template cannot hold' })
  }
  return { pattern, ports, channel: main.channel, extra }
}

/** What a shared page is about, from its title: a page with two cameras is not a recorder. */
function kindOf(title: string, brand: string, names: Names): Kind {
  if (names.bridges.includes(brand)) {
    return 'bridge'
  }
  if (/door ?bell/i.test(title)) {
    return 'doorbell'
  }
  return /\b[nd]vr/i.test(title) ? 'nvr' : 'camera'
}

/** The community templates: one per brand and model, other shared patterns of it as variants. */
function communityTemplates(input: BuildInput, report: Report): Array<Template> {
  const drafts = new Map<string, Draft>()
  for (const page of input.pages) {
    const stem = page.file.replace(/\.md$/, '')
    const override = input.overrides?.[stem]
    if (override?.skip) {
      report.skipped.push({ file: page.file, reason: override.skip })
      continue
    }
    const { meta, body } = readPage(page.text)
    const { cameras, unreadable } = camerasOf(body)
    report.cameras += cameras.length
    if (cameras.length === 0) {
      report.skipped.push({ file: page.file, reason: unreadable > 0 ? 'its JSON does not parse' : 'it holds no camera' })
      continue
    }
    const named = brandAndModel(meta.title ?? stem, input.names)
    const brand = override?.brand ?? named.brand
    const model = override?.model ?? named.model
    const year = Number.parseInt(meta.date ?? '', 10)
    const patterns: Array<AddressPattern> = []
    let first: ReturnType<typeof fromCamera> | undefined
    let reason: string | undefined
    for (const camera of cameras) {
      if (override?.videoConfig && isObject(camera.videoConfig)) {
        const video: Record<string, unknown> = { ...camera.videoConfig }
        for (const [key, value] of Object.entries(override.videoConfig)) {
          if (value === null) {
            delete video[key]
          } else {
            video[key] = value
          }
        }
        camera.videoConfig = video
      }
      try {
        const made = fromCamera(camera, stem, report.trimmed)
        first ??= made
        if (!patterns.some(known => samePattern(known, made.pattern))) {
          patterns.push(made.pattern)
        }
      } catch (error) {
        if (!(error instanceof Skip)) {
          throw error
        }
        reason ??= error.message
      }
    }
    if (!first) {
      report.skipped.push({ file: page.file, reason: reason! })
      continue
    }
    const aliases = override?.aliases ?? aliasesOf(model)
    const template: Template = {
      id: `${slug(brand)}/${slug(model || brand)}`,
      brand,
      model,
      ...aliases.length > 0 && { aliases },
      kind: override?.kind ?? kindOf(meta.title ?? '', brand, input.names),
      trust: 'community',
      ...Number.isFinite(year) && { year },
      ...patterns[0],
      ...Object.keys(first.ports).length > 0 && { ports: first.ports },
      // The patterns the build knows number their channels from 1; Reolink's with two digits.
      ...first.channel && { channel: { default: first.channel.value, base: 1, ...first.channel.digits && { digits: first.channel.digits } } },
      ...patterns.length > 1 && { variants: patterns.slice(1) },
      ...first.extra,
      origin: stem,
    }
    const notes = cleanNotes(body, meta.comment)
    if (notes) {
      template.notes = notes
    }
    Object.assign(template, override?.set)
    const known = drafts.get(template.id)
    if (!known) {
      drafts.set(template.id, { template, date: meta.date ?? '' })
      continue
    }
    // The same model shared again: the newer one leads, the other's patterns become variants.
    const [lead, other] = (meta.date ?? '') > known.date ? [{ template, date: meta.date ?? '' }, known] : [known, { template, date: meta.date ?? '' }]
    const all = [lead.template, ...(lead.template.variants ?? []), other.template, ...(other.template.variants ?? [])]
    const variants = all.slice(1).filter((pattern, at, list) => !samePattern(pattern, lead.template) && list.findIndex(known => samePattern(known, pattern)) === at)
    lead.template.variants = variants.map(({ source, subSource, stillImageSource }) => ({ source, ...subSource && { subSource }, ...stillImageSource && { stillImageSource } }))
    if (lead.template.variants.length === 0) {
      delete lead.template.variants
    }
    const ports = { ...other.template.ports, ...lead.template.ports }
    if (Object.keys(ports).length > 0) {
      lead.template.ports = ports
    }
    lead.template.notes ??= other.template.notes
    drafts.set(template.id, lead)
  }
  return [...drafts.values()].map(draft => draft.template)
}

/** Every template's patterns expand with sample values into sources the page can show as fields. */
function checkExpands(template: Template): string | undefined {
  const values = { host: 'camera.example', username: 'viewer', password: 'pa55', port: undefined, channel: template.channel?.default ?? '1', stream: 'stream' }
  for (const pattern of [template, ...(template.variants ?? [])]) {
    for (const key of ['source', 'subSource', 'stillImageSource'] as const) {
      const value = pattern[key]
      if (!isPattern(value)) {
        continue
      }
      const expanded = expand(value, values, template)
      if (expanded === undefined || /[{}]/.test(expanded)) {
        return `${key} does not expand: ${value}`
      }
    }
  }
  return undefined
}

/** The catalogue and the report of what it left out. Throws when the result holds anything private. */
export function buildCatalog(input: BuildInput): { catalog: Catalog, report: Report } {
  const report: Report = { pages: input.pages.length, cameras: 0, templates: 0, community: 0, patterns: 0, skipped: [], trimmed: [], notesLeft: [] }
  const literals = privateLiterals(input.pages)
  for (const value of input.notPrivate ?? []) {
    literals.delete(value)
  }
  const community = communityTemplates(input, report).filter((template) => {
    const problem = checkExpands(template)
    if (problem) {
      report.skipped.push({ file: `${template.origin}.md`, reason: problem })
    }
    return !problem
  })
  for (const { file, template } of input.patterns ?? []) {
    const problem = checkExpands(template)
    if (problem || template.trust !== 'generic' || template.model !== '' || template.id !== `${slug(template.brand)}/generic`) {
      throw new Error(`catalog/brands/${file}: ${problem ?? 'a brand pattern is trusted as generic, has no model and the id <brand>/generic'}`)
    }
  }
  // Notes are free text: one that still holds a private value goes, the template stays.
  for (const template of community) {
    if (template.notes && leaksIn(template.notes, literals).length > 0) {
      report.notesLeft.push({ file: `${template.origin}.md`, reason: 'the notes name an address, a user name or a password' })
      delete template.notes
    }
  }
  const patterns = (input.patterns ?? []).map(entry => entry.template)
  const brands = new Map(patterns.map(pattern => [slug(pattern.brand), pattern.id]))
  for (const template of community) {
    const pattern = brands.get(slug(template.brand))
    if (pattern) {
      template.pattern = pattern
    }
  }
  const templates = [...patterns, ...community].sort((a, b) => a.brand.localeCompare(b.brand, 'en') || Number(a.model !== '') - Number(b.model !== '') || a.model.localeCompare(b.model, 'en'))
  report.templates = templates.length
  report.community = community.length
  report.patterns = patterns.length
  report.skipped.sort((a, b) => a.file.localeCompare(b.file, 'en'))
  const catalog: Catalog = { templates }
  const leaks = leaksIn(JSON.stringify(catalog), literals)
  if (leaks.length > 0) {
    throw new Error(`The catalogue would hold private values: ${leaks.length} found. Fix the build or add an override.`)
  }
  return { catalog, report }
}

/** The report as Markdown, for catalog/report.md. */
export function reportText(report: Report): string {
  const table = (rows: Array<Skipped & { key?: string }>, key: boolean): string => [
    key ? '| File | Setting | Why |' : '| File | Why |',
    key ? '|---|---|---|' : '|---|---|',
    ...rows.map(row => key ? `| ${row.file} | ${row.key} | ${row.reason} |` : `| ${row.file} | ${row.reason} |`),
  ].join('\n')
  return [
    '# Camera catalogue build report',
    '',
    'Written by `scripts/build-catalog.mjs`; do not edit.',
    '',
    `- Shared configurations read: ${report.pages}, with ${report.cameras} cameras`,
    `- Templates: ${report.templates} (${report.community} from shared configurations, ${report.patterns} brand patterns)`,
    `- Configurations left out: ${report.skipped.length}`,
    '',
    '## Configurations left out',
    '',
    table(report.skipped, false),
    '',
    '## Settings left out of a template',
    '',
    table(report.trimmed, true),
    '',
    '## Notes left out',
    '',
    report.notesLeft.length > 0 ? table(report.notesLeft, false) : 'None.',
    '',
  ].join('\n')
}
