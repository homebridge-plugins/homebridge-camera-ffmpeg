/**
 * Adding a camera from a catalogue template: the fields it asks for, the addresses they make, and
 * the camera that goes into the draft. Plain functions, so the tests can check them without a page.
 */
import type { Values } from '../../catalog/expand.js'
import type { AddressPattern, Placeholder, Template } from '../../catalog/types.js'

import { expand, isPattern, placeholdersIn, schemeOf, USUAL_PORTS } from '../../catalog/expand.js'

export type StreamChoice = 'main' | 'small'

/** A template's address patterns, the first one first; a variant takes the template's snapshot when it has none. */
export function patternsOf(template: Template): Array<AddressPattern> {
  return [template, ...(template.variants ?? [])].map(({ source, subSource, stillImageSource }) => ({
    source,
    ...(subSource !== undefined && { subSource }),
    ...((stillImageSource ?? template.stillImageSource) !== undefined && { stillImageSource: stillImageSource ?? template.stillImageSource }),
  }))
}

/** The fields to fill in for a pattern: the placeholders it has, and a user name for a password. */
export function fieldsFor(template: Template, pattern: AddressPattern = template): Array<Placeholder> {
  const used = new Set(placeholdersIn(pattern.source, pattern.subSource, pattern.stillImageSource))
  // A port the protocol usually has is not asked for: the template's own port or the usual one goes in.
  const scheme = schemeOf(pattern.source)
  if (scheme !== undefined && (template.ports?.[scheme] ?? USUAL_PORTS[scheme]) === USUAL_PORTS[scheme]) {
    used.delete('port')
  }
  const asked = ['host', 'username', 'password', 'channel', 'port', 'stream'] as const
  return asked.filter(name => used.has(name) || (name === 'username' && used.has('password')))
}

/** The values as a pattern takes them: the channel padded as the brand writes it. */
export function valuesFor(template: Template, typed: Values): Values {
  const digits = template.channel?.digits
  const channel = (typed.channel ?? '').trim() || template.channel?.default || ''
  return {
    host: typed.host.trim(),
    username: typed.username,
    password: typed.password,
    channel: digits && /^\d+$/.test(channel) ? channel.padStart(digits, '0') : channel,
    ...(typed.port !== undefined && typed.port.trim() !== '' && { port: typed.port.trim() }),
    ...(typed.stream !== undefined && { stream: typed.stream.trim() }),
  }
}

/** The addresses a template's pattern makes with what was typed. */
export function addressesFor(template: Template, variant: number, stream: StreamChoice, typed: Values): AddressPattern & { source?: string } {
  const patterns = patternsOf(template)
  const pattern = patterns[variant] ?? patterns[0]
  const values = valuesFor(template, typed)
  const small = stream === 'small' && isPattern(pattern.subSource)
  const source = expand(small ? pattern.subSource : pattern.source, values, template)
  const subSource = !small && isPattern(pattern.subSource) ? expand(pattern.subSource, values, template) : undefined
  const stillImageSource = expand(pattern.stillImageSource, values, template)
  return {
    source: source!,
    ...(subSource !== undefined && { subSource }),
    ...(stillImageSource !== undefined && { stillImageSource }),
  }
}

export interface ModelChoice {
  name: string
  values: Values
  variant: number
  stream: StreamChoice
  sound: boolean
  motion: boolean
  doorbell: boolean
  recording: boolean
}

/**
 * The camera to add: its addresses, the brand and model for the Home app, and what was ticked.
 * Nothing at the plugin's default gets a key.
 */
export function modelCamera(template: Template, choice: ModelChoice): Record<string, unknown> {
  const { source, subSource, stillImageSource } = addressesFor(template, choice.variant, choice.stream, choice.values)
  const triggers = choice.motion || choice.doorbell
  return {
    name: choice.name.trim(),
    manufacturer: template.brand,
    ...(template.model !== '' && { model: template.model }),
    ...(choice.motion && { motion: true }),
    ...(choice.doorbell && { doorbell: true }),
    videoConfig: {
      source,
      ...(subSource !== undefined && { subSource }),
      ...(stillImageSource !== undefined && { stillImageSource }),
      ...(choice.sound && { audio: true }),
      ...(choice.recording && triggers && { recording: true }),
      ...(template.mapvideo !== undefined && { mapvideo: template.mapvideo }),
      ...(template.mapaudio !== undefined && { mapaudio: template.mapaudio }),
    },
    template: template.id,
  }
}

// A host name or address as typed: no scheme, path or spaces.
const HOST = /^(?:[\w.-]+|\[[\da-f:.]+\])$/i

/** What is wrong with what was typed, by field. */
export function valueProblems(fields: ReadonlyArray<Placeholder>, typed: Values, texts: { hostMissing: string, hostWrong: string, channelWrong: string, portWrong: string, streamIdMissing: string }): Partial<Record<Placeholder, string>> {
  const problems: Partial<Record<Placeholder, string>> = {}
  const host = typed.host.trim()
  if (fields.includes('host')) {
    if (host === '') {
      problems.host = texts.hostMissing
    } else if (!HOST.test(host)) {
      problems.host = texts.hostWrong
    }
  }
  if (fields.includes('channel') && typed.channel !== undefined && typed.channel.trim() !== '' && !/^\d{1,3}$/.test(typed.channel.trim())) {
    problems.channel = texts.channelWrong
  }
  const port = typed.port?.trim() ?? ''
  if (fields.includes('port') && port !== '' && !(/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    problems.port = texts.portWrong
  }
  if (fields.includes('stream') && !/^[^\s/?#]+$/.test(typed.stream?.trim() ?? '')) {
    problems.stream = texts.streamIdMissing
  }
  return problems
}

/** The protocol of a template's main stream, as the results list shows it, such as RTSP. */
export function protocolOf(template: Template): string | undefined {
  return schemeOf(template.source)?.toUpperCase()
}
