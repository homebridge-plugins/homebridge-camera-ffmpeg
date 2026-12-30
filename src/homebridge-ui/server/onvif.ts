/**
 * The settings page's ONVIF requests: search the network, check a typed address, sign in, read
 * stream addresses. Nothing is kept between requests and nothing is written anywhere; each request
 * brings what it needs from the page's draft. Answers, events and errors carry no password.
 */
import type { OnvifClient, OnvifTarget } from '../../onvif/client.js'
import type { SearchOptions, SearchResult } from '../../onvif/discovery.js'
import type { OnvifAddressesAnswer, OnvifCheckAnswer, OnvifConnectAnswer, OnvifError, OnvifEvent, OnvifSearchAnswer } from '../protocol.js'

import { hidePasswords } from '../../config/secrets.js'
import { OnvifFailure } from '../../onvif/client.js'
import { checkAddress, isHost } from '../../onvif/discovery.js'
import { pinnedSnapshotAddress, withoutUserInfo } from '../../onvif/streams.js'

export interface OnvifServiceOptions {
  client: OnvifClient
  search: (options: SearchOptions) => Promise<SearchResult>
  send: (event: OnvifEvent) => void
}

export class BadRequest extends Error {}

export function record(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequest('The request was not understood.')
  }
  return body as Record<string, unknown>
}

export function textIn(body: Record<string, unknown>, key: string, required = false): string | undefined {
  const value = body[key]
  if (value === undefined && !required) {
    return undefined
  }
  if (typeof value !== 'string' || (required && value.trim() === '')) {
    throw new BadRequest('The request was not understood.')
  }
  return value
}

export function target(body: Record<string, unknown>): OnvifTarget {
  const address = textIn(body, 'address', true)!
  if (!/^https?:\/\/\S+$/i.test(address)) {
    throw new BadRequest('The camera\'s ONVIF address must start with http:// or https://.')
  }
  return { address, username: textIn(body, 'username'), password: textIn(body, 'password') }
}

/**
 * An error as the page gets it. Our own failures say nothing secret, but a password the user typed
 * is taken out anyway, wherever it would show.
 */
export function asError(error: unknown, password?: string): OnvifError {
  const failure = error instanceof OnvifFailure
    ? error
    : error instanceof BadRequest
      ? new OnvifFailure('unknown', error.message)
      : new OnvifFailure('unknown', 'The camera could not be reached through ONVIF.')
  let message = hidePasswords(failure.message, '••••••')
  if (password) {
    message = message.split(password).join('••••••')
  }
  return { kind: failure.kind, message }
}

/** An address without the user name and password a camera may have put in it; the page puts in its own. */
export { withoutUserInfo }

export class OnvifService {
  private searching?: AbortController

  constructor(private readonly options: OnvifServiceOptions) {}

  /** Searches the network; a new search ends the one before. */
  async search(body: unknown): Promise<OnvifSearchAnswer> {
    try {
      const ticket = textIn(record(body), 'ticket', true)!
      this.searching?.abort()
      const controller = new AbortController()
      this.searching = controller
      const result = await this.options.search({
        signal: controller.signal,
        onDevice: device => this.options.send({ ticket, t: 'found', device }),
      })
      if (this.searching === controller) {
        this.searching = undefined
      }
      if (result.interfaces === 0) {
        return { ok: false, error: { kind: 'unreachable', message: 'Homebridge has no network interface to search on.' } }
      }
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, error: asError(error) }
    }
  }

  stopSearch(): { ok: true } {
    this.searching?.abort()
    this.searching = undefined
    return { ok: true }
  }

  async check(body: unknown): Promise<OnvifCheckAnswer> {
    try {
      const request = record(body)
      const host = textIn(request, 'host', true)!.trim()
      const port = request.port
      if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) {
        return { ok: false, error: { kind: 'unknown', message: 'The port is a number from 1 to 65535.' } }
      }
      if (!isHost(host)) {
        return { ok: false, error: { kind: 'unknown', message: 'Enter an IP address or host name, such as 192.168.1.50.' } }
      }
      return { ok: true, ...await checkAddress(this.options.client, host, port) }
    } catch (error) {
      return { ok: false, error: asError(error) }
    }
  }

  async connect(body: unknown): Promise<OnvifConnectAnswer> {
    let password: string | undefined
    try {
      const request = record(body)
      const ticket = textIn(request, 'ticket', true)!
      const camera = target(request)
      password = camera.password
      const connection = await this.options.client.connect(camera, step => this.options.send({ ticket, t: 'step', step }))
      try {
        return { ok: true, session: connection.session, eventTopics: await connection.eventTopics() }
      } finally {
        await connection.close()
      }
    } catch (error) {
      return { ok: false, error: asError(error, password) }
    }
  }

  async addresses(body: unknown): Promise<OnvifAddressesAnswer> {
    let password: string | undefined
    try {
      const request = record(body)
      const camera = target(request)
      password = camera.password
      const profiles = request.profiles
      if (!Array.isArray(profiles) || profiles.length === 0 || profiles.length > 8 || !profiles.every(profile => typeof profile === 'string' && profile !== '')) {
        throw new BadRequest('The request was not understood.')
      }
      const snapshot = textIn(request, 'snapshot')
      const connection = await this.options.client.connect(camera)
      try {
        const streams: Record<string, string> = {}
        for (const profile of new Set(profiles as Array<string>)) {
          streams[profile] = withoutUserInfo(await connection.streamUri(profile))
        }
        const found = snapshot ? await connection.snapshotUri(snapshot) : undefined
        // At the host the camera was reached at, as the plugin takes it, or not at all.
        const picture = found && pinnedSnapshotAddress(found, camera.address)
        return { ok: true, streams, ...(picture ? { snapshot: picture } : found ? { unusableSnapshot: true } : {}) }
      } finally {
        await connection.close()
      }
    } catch (error) {
      return { ok: false, error: asError(error, password) }
    }
  }

  /** Ends a search that is running, as the server stops. */
  close(): void {
    this.stopSearch()
  }
}
