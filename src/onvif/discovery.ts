/**
 * Finding ONVIF cameras: a WS-Discovery search of the local network, and a check of an address the
 * user typed. Both run only when the user asks, in the settings page's server; nothing found is
 * kept anywhere.
 *
 * The search is our own, not the ONVIF library's: it sends both Probe types a camera may answer to
 * (Profile S lets a camera name only dn:NetworkVideoTransmitter), from every IPv4 interface, and
 * sends them twice, as UDP drops packets.
 */
import type { OnvifClient } from './client.js'

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'

import { deviceServiceAddress, OnvifFailure } from './client.js'

/** Where WS-Discovery Probes go (WS-Discovery 2005/04, section 2.4). */
export const DISCOVERY_TARGET = { address: '239.255.255.250', port: 3702 }

/** The Probe types: a camera answers to one or both. */
export const PROBE_TYPES = ['dn:NetworkVideoTransmitter', 'tds:Device'] as const

/** How long a search listens, and when it sends its Probes again. */
export const SEARCH_MS = 4000
export const RESEND_MS = 300

/** A ProbeMatch larger than this is not read. */
const MAX_MESSAGE_BYTES = 64 * 1024

/** The ports cameras put their device service on, for an address typed without one. */
export const USUAL_PORTS = [80, 8000, 8080, 2020]

export interface DiscoveredDevice {
  /** The camera's endpoint reference, such as urn:uuid:…, the same on every interface. */
  id: string
  /** The device service address to use: the one at the address that answered, if it gave several. */
  address: string
  /** Every device service address it gave. */
  addresses: Array<string>
  /** The IP address the answer came from. */
  host: string
  /** From its scopes: onvif://www.onvif.org/name/… and …/hardware/… */
  name?: string
  hardware?: string
}

export interface SearchOptions {
  /** Where the Probes go; the multicast address unless a test says otherwise. */
  target?: { address: string, port: number }
  /** The IPv4 addresses to search from; every one this computer has, other than loopback, unless given. */
  interfaces?: Array<string>
  duration?: number
  resendAfter?: number
  signal?: AbortSignal
  /** Called with each camera as it answers. */
  onDevice?: (device: DiscoveredDevice) => void
}

export interface SearchResult {
  devices: Array<DiscoveredDevice>
  /** The interfaces the search went out on. */
  interfaces: number
}

/** This computer's IPv4 addresses, other than loopback. */
export function ipv4Interfaces(): Array<string> {
  return Object.values(networkInterfaces())
    .flatMap(entries => entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal)
    .map(entry => entry.address)
}

/** A WS-Discovery Probe for one type. */
export function probeMessage(type: typeof PROBE_TYPES[number], messageId: string): string {
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" '
    + 'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl" xmlns:tds="http://www.onvif.org/ver10/device/wsdl">'
    + '<s:Header><a:Action s:mustUnderstand="1">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>'
    + `<a:MessageID>${messageId}</a:MessageID>`
    + '<a:ReplyTo><a:Address>http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:Address></a:ReplyTo>'
    + '<a:To s:mustUnderstand="1">urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To></s:Header>'
    + `<s:Body><d:Probe><d:Types>${type}</d:Types></d:Probe></s:Body></s:Envelope>`
}

function decodeEntities(text: string): string {
  return text.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, (entity, name: string) => {
    const named: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: '\'', amp: '&' }
    if (name.startsWith('#')) {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
      return Number.isInteger(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : entity
    }
    return named[name.toLowerCase()] ?? entity
  })
}

/** The text of each element with this local name, whatever its prefix. */
function texts(xml: string, name: string): Array<string> {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>`, 'g')
  return [...xml.matchAll(pattern)].map(match => decodeEntities(match[1]!.trim()))
}

function scopeValue(scopes: Array<string>, kind: string): string | undefined {
  const prefix = `onvif://www.onvif.org/${kind}/`
  const scope = scopes.find(entry => entry.toLowerCase().startsWith(prefix))
  if (!scope) {
    return undefined
  }
  const raw = scope.slice(prefix.length)
  let value: string
  try {
    value = decodeURIComponent(raw)
  } catch {
    value = raw
  }
  value = value.replace(/_/g, ' ').trim()
  return value === '' ? undefined : value
}

function hostnameOf(address: string): string | undefined {
  try {
    return new URL(address).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return undefined
  }
}

/**
 * The cameras in a ProbeMatches message, from the address it came from. Anything else, or a
 * message with a DTD, gives none.
 */
export function parseProbeMatches(xml: string, from: string): Array<DiscoveredDevice> {
  if (xml.length > MAX_MESSAGE_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml) || !/<(?:[\w.-]+:)?ProbeMatches[\s>]/.test(xml)) {
    return []
  }
  return texts(xml, 'ProbeMatch').flatMap((match) => {
    const id = texts(texts(match, 'EndpointReference')[0] ?? '', 'Address')[0] ?? ''
    const addresses = (texts(match, 'XAddrs')[0] ?? '').split(/\s+/).filter(address => /^https?:\/\/\S+$/i.test(address))
    if (addresses.length === 0) {
      return []
    }
    // Several addresses: the one at the address that answered, else the first IPv4 one.
    const address = addresses.find(entry => hostnameOf(entry) === from)
      ?? addresses.find(entry => /^\d+\.\d+\.\d+\.\d+$/.test(hostnameOf(entry) ?? ''))
      ?? addresses[0]!
    const scopes = (texts(match, 'Scopes')[0] ?? '').split(/\s+/).filter(Boolean)
    const name = scopeValue(scopes, 'name')
    const hardware = scopeValue(scopes, 'hardware')
    return [{ id: id || address, address, addresses, host: from, ...(name && { name }), ...(hardware && { hardware }) }]
  })
}

/** Searches the network for ONVIF cameras, listening for the given time. */
export async function searchNetwork(options: SearchOptions = {}): Promise<SearchResult> {
  const target = options.target ?? DISCOVERY_TARGET
  const interfaces = options.interfaces ?? ipv4Interfaces()
  const duration = options.duration ?? SEARCH_MS
  const resendAfter = options.resendAfter ?? RESEND_MS
  const found = new Map<string, DiscoveredDevice>()
  if (interfaces.length === 0 || options.signal?.aborted) {
    return { devices: [], interfaces: interfaces.length }
  }
  const messages = PROBE_TYPES.map(type => ({ type, id: `uuid:${randomUUID()}` }))
  const sockets = interfaces.map((local) => {
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    // A broken interface leaves the search to the others.
    socket.on('error', () => socket.close())
    socket.on('message', (message, from) => {
      if (message.length > MAX_MESSAGE_BYTES) {
        return
      }
      for (const device of parseProbeMatches(message.toString('utf8'), from.address)) {
        const known = found.get(device.id)
        if (known) {
          known.addresses = [...new Set([...known.addresses, ...device.addresses])]
          continue
        }
        found.set(device.id, device)
        options.onDevice?.(device)
      }
    })
    const send = (): void => {
      for (const { type, id } of messages) {
        try {
          socket.send(Buffer.from(probeMessage(type, id)), target.port, target.address, () => {})
        } catch {}
      }
    }
    socket.bind(0, local, () => {
      try {
        socket.setMulticastInterface(local)
        socket.setMulticastTTL(1)
      } catch {}
      send()
    })
    return { socket, send }
  })
  await new Promise<void>((resolve) => {
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const end = (): void => {
      timers.forEach(timer => clearTimeout(timer))
      options.signal?.removeEventListener('abort', end)
      resolve()
    }
    timers.push(setTimeout(() => sockets.forEach(({ send }) => send()), resendAfter), setTimeout(end, duration))
    options.signal?.addEventListener('abort', end)
  })
  for (const { socket } of sockets) {
    try {
      socket.close()
    } catch {}
  }
  return { devices: [...found.values()], interfaces: interfaces.length }
}

/** Whether a typed host can be an address: no scheme, no path, no spaces. */
export function isHost(host: string): boolean {
  return /^(?:[\w.-]+|\[[\da-f:.]+\]|[\da-f]*:[\da-f:.]+)$/i.test(host.trim())
}

/**
 * Checks a typed address for an ONVIF device service, at the given port or at each usual one, all
 * at once. The first port in order that answers wins; otherwise the most telling failure is thrown.
 */
export async function checkAddress(client: OnvifClient, host: string, port?: number, timeout = 3000): Promise<{ address: string, clockOffsetMs?: number }> {
  const bare = host.trim().replace(/^\[|\]$/g, '')
  if (!isHost(host)) {
    throw new OnvifFailure('unreachable', 'Enter an IP address or host name, such as 192.168.1.50.')
  }
  const addresses = (port === undefined ? USUAL_PORTS : [port]).map(entry => deviceServiceAddress(bare, entry))
  const answers = await Promise.allSettled(addresses.map(address => client.check(address, timeout)))
  for (const [index, answer] of answers.entries()) {
    if (answer.status === 'fulfilled') {
      return { address: addresses[index]!, ...answer.value }
    }
  }
  const failures = answers.map(answer => (answer as PromiseRejectedResult).reason)
  const order = ['not-onvif', 'refused', 'timeout', 'unreachable']
  const telling = failures
    .filter((failure): failure is OnvifFailure => failure instanceof OnvifFailure)
    .sort((a, b) => (order.indexOf(a.kind) + 1 || 9) - (order.indexOf(b.kind) + 1 || 9))[0]
  throw telling ?? new OnvifFailure('unknown', 'The address could not be checked.')
}
