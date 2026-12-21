/**
 * Puts what the person adding a camera typed into a template's address pattern, and reads the
 * placeholders a pattern asks for. The address is put back together as fields, the way the page
 * writes any stream address: user name and password as typed, not encoded.
 *
 * Plain functions only: the settings page, the catalogue's build script and the tests import this
 * file.
 */
import type { SourceFields } from '../../../config/sourceParser.js'
import type { Placeholder, Template } from './types.js'

import { parseSource, parseStillImageSource, serializeSource } from '../../../config/sourceParser.js'

/** The port each protocol uses unless a template or the person says otherwise. */
export const USUAL_PORTS: Readonly<Record<string, number>> = { rtsp: 554, rtsps: 322, http: 80, https: 443, rtmp: 1935 }

export interface Values {
  host: string
  username: string
  password: string
  /** The port of the main stream's protocol; the template's (or the usual one) when undefined. */
  port?: string
  channel?: string
  stream?: string
}

const TOKEN = /\{(host|port|username|password|channel|stream)\}/g

/** A pattern that is an address: not `unknown` (no fixed one) and not `none`. */
export function isPattern(pattern: string | undefined): pattern is string {
  return pattern !== undefined && pattern !== 'unknown' && pattern !== 'none' && pattern.trim() !== ''
}

/** The placeholders in a pattern, each once, in the order of PLACEHOLDERS. */
export function placeholdersIn(...patterns: Array<string | undefined>): Array<Placeholder> {
  const found = new Set<string>()
  for (const pattern of patterns) {
    for (const match of (pattern ?? '').matchAll(TOKEN)) {
      found.add(match[1])
    }
  }
  return (['host', 'port', 'username', 'password', 'channel', 'stream'] as const).filter(name => found.has(name))
}

/** The scheme of a pattern's address, in lower case; undefined for a device. */
export function schemeOf(pattern: string | undefined): string | undefined {
  if (!isPattern(pattern)) {
    return undefined
  }
  const parsed = parseStillImageSource(pattern)
  if (parsed.address !== undefined) {
    return parsed.address.slice(0, parsed.address.indexOf(':')).toLowerCase()
  }
  return parsed.fields?.kind === 'url' ? parsed.fields.scheme.toLowerCase() : undefined
}

/** The port `{port}` stands for in an address of this scheme. */
export function portFor(template: Pick<Template, 'ports' | 'source'>, scheme: string, values: Pick<Values, 'port'>): string {
  if (values.port !== undefined && values.port !== '' && scheme === schemeOf(template.source)) {
    return values.port
  }
  return String(template.ports?.[scheme] ?? USUAL_PORTS[scheme] ?? '')
}

function fill(text: string, values: Values, port: string): string {
  // One pass with a function: a `$` or a brace in what the person typed stays as typed.
  return text.replace(TOKEN, (_, name: Placeholder) => name === 'port' ? port : values[name] ?? '')
}

function fillFields(fields: SourceFields, values: Values, template: Pick<Template, 'ports' | 'source'>): SourceFields {
  if (fields.kind === 'device') {
    return fields
  }
  const scheme = fields.scheme.toLowerCase()
  const port = portFor(template, scheme, values)
  const filled = { ...fields, host: fill(fields.host, values, port), rest: fill(fields.rest, values, port) }
  if (fields.port !== undefined) {
    filled.port = fill(fields.port, values, port)
  }
  // No user name: no user info at all. A user name with an empty password keeps the colon, which
  // some cameras want.
  if (fields.username !== undefined) {
    const username = fill(fields.username, values, port)
    if (username === '') {
      delete filled.username
      delete filled.password
    } else {
      filled.username = username
      if (fields.password !== undefined) {
        filled.password = fill(fields.password, values, port)
      }
    }
  }
  return filled
}

/**
 * A pattern with the values put in: an FFmpeg source (or, for a snapshot, a plain address when the
 * pattern is one). Undefined for `unknown` and `none`, and for a pattern the page cannot read as
 * fields.
 */
export function expand(pattern: string | undefined, values: Values, template: Pick<Template, 'ports' | 'source'>): string | undefined {
  if (!isPattern(pattern)) {
    return undefined
  }
  const parsed = parseStillImageSource(pattern)
  if (parsed.address !== undefined) {
    const fields = parseSource(`-i ${parsed.address}`).fields
    return fields ? serializeSource(fillFields(fields, values, template)).replace(/^-i /, '') : undefined
  }
  return parsed.fields ? serializeSource(fillFields(parsed.fields, values, template)) : undefined
}
