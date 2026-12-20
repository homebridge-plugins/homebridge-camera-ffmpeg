/**
 * The page's requests to its server about ONVIF, for the add flow and for a linked camera: each
 * answers, and a server that is not running answers as a failure.
 */
import type { OnvifSession } from '../../onvif/client.js'
import type { OnvifLink } from '../../onvif/streams.js'
import type { OnvifAddressesAnswer, OnvifAnswer, OnvifConnectAnswer, OnvifError } from '../protocol.js'
import type { Host } from './host.js'

import { ONVIF_PATHS } from '../protocol.js'
import { onvifAddText as t } from './strings.js'

/** A name for this page's requests, so that their events find them. */
export function newTicket(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Asks the page's server; a server that is not running answers as a failure. */
export async function ask<T>(host: Host, path: string, body: unknown): Promise<OnvifAnswer<T>> {
  try {
    const answer = await host.request<OnvifAnswer<T>>(path, body)
    return typeof answer === 'object' && answer !== null && 'ok' in answer ? answer : { ok: false, error: { kind: 'unknown', message: t.noServer } }
  } catch {
    return { ok: false, error: { kind: 'unknown', message: t.noServer } }
  }
}

/** What went wrong, in the page's words where it has them. */
export function problemText(error: OnvifError, host: string): string {
  switch (error.kind) {
    case 'auth':
      return t.rejected
    case 'timeout':
    case 'unreachable':
      return t.noAnswer(host)
    case 'not-onvif':
      return t.notOnvif
    case 'no-video':
      return t.noVideo
    default:
      return error.message
  }
}

/** How a camera the search found is named: its scope name and hardware, as the camera gives them. */
export function foundName(device: { name?: string, hardware?: string }): string {
  const name = device.name?.trim() ?? ''
  const hardware = device.hardware?.trim() ?? ''
  if (!name) {
    return hardware || t.unnamed
  }
  return hardware && !name.toLowerCase().includes(hardware.toLowerCase()) ? `${name} ${hardware}` : name
}

/** What a linked camera says: its details and profiles, and the addresses it was asked for. */
export interface CameraRead {
  session: OnvifSession
  eventTopics: Array<string>
  streams: Record<string, string>
  snapshot?: string
  /** The camera gave a snapshot address that is not on its host: none is used. */
  unusableSnapshot?: boolean
}

/**
 * Signs in to a linked camera and reads its details; then the stream addresses of the profiles
 * `wanted` names for what the camera has, and a snapshot address, if any.
 */
export async function readCamera(
  host: Host,
  link: OnvifLink,
  wanted: (session: OnvifSession) => { profiles: Array<string>, snapshot?: string },
): Promise<OnvifAnswer<CameraRead>> {
  const credentials = link.username ? { username: link.username, password: link.password ?? '' } : {}
  const connected = await ask<Extract<OnvifConnectAnswer, { ok: true }>>(host, ONVIF_PATHS.connect, { ticket: newTicket(), address: link.address, ...credentials })
  if (!connected.ok) {
    return connected
  }
  const { profiles, snapshot } = wanted(connected.session)
  if (profiles.length === 0) {
    return { ok: true, session: connected.session, eventTopics: connected.eventTopics, streams: {} }
  }
  const read = await ask<Extract<OnvifAddressesAnswer, { ok: true }>>(host, ONVIF_PATHS.addresses, { address: link.address, ...credentials, profiles: profiles.slice(0, 8), ...(snapshot && { snapshot }) })
  if (!read.ok) {
    return read
  }
  return { ok: true, session: connected.session, eventTopics: connected.eventTopics, streams: read.streams, ...(read.snapshot && { snapshot: read.snapshot }), ...(read.unusableSnapshot && { unusableSnapshot: true }) }
}
