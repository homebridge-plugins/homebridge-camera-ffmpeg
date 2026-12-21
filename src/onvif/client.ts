/**
 * What the plugin asks of an ONVIF camera, in its own words. The library that does the talking is
 * behind this interface, in adapter.ts, the one file that imports it, so that it can be swapped.
 *
 * Types and plain data only, apart from the error class: the settings page imports this file too.
 */

import type { CameraEventMessage } from './match.js'

/** The camera's clock is this far off before the page says so. */
export const CLOCK_NOTICE_MS = 5 * 60_000

/** The usual address of a camera's device service, at a host and port. */
export function deviceServiceAddress(host: string, port?: number | string): string {
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `http://${bracketed}${port === undefined || port === '' || Number(port) === 80 ? '' : `:${port}`}/onvif/device_service`
}

/**
 * Why a call failed, in the terms the page explains:
 * - `unreachable`: nothing answered at the address, or the connection broke;
 * - `timeout`: the camera took too long;
 * - `not-onvif`: something answered, but not as an ONVIF device;
 * - `auth`: the camera refused the user name or password;
 * - `no-video`: the device has no media service or no stream, as an I/O module;
 * - `refused`: the camera answered the call with a SOAP fault other than a refused sign-in;
 * - `unknown`: anything else.
 */
export type OnvifFailureKind = 'unreachable' | 'timeout' | 'not-onvif' | 'auth' | 'no-video' | 'refused' | 'unknown'

/** A failed call. Its message never holds a password or what the camera sent. */
export class OnvifFailure extends Error {
  constructor(readonly kind: OnvifFailureKind, message: string) {
    super(message)
    this.name = 'OnvifFailure'
  }
}

/** A camera that answered a network search. */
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

export interface OnvifTarget {
  /** The device service address, such as http://192.168.1.21/onvif/device_service. */
  address: string
  username?: string
  password?: string
  /** Milliseconds each call may take. */
  timeout?: number
}

export interface OnvifDeviceInfo {
  manufacturer: string
  model: string
  firmwareVersion: string
  serialNumber: string
  hardwareId: string
}

export interface OnvifProfile {
  token: string
  name: string
  /** `codec` as the camera names it: H264, H265, JPEG, MPEG4. */
  video?: { codec: string, width?: number, height?: number, fps?: number, kbps?: number }
  /** `codec` as the camera names it: AAC, G711, PCMU, MP4A-LATM, …; `sampleRate` in Hz. */
  audio?: { codec: string, sampleRate?: number }
}

export interface OnvifServices {
  media: boolean
  media2: boolean
  events: boolean
}

/** How the camera took the user name and password. */
export type OnvifAuth = 'none' | 'ws-security' | 'digest'

/** What signing in found. */
export interface OnvifSession {
  /** The camera's clock minus this computer's, in milliseconds; unknown when it would not say. */
  clockOffsetMs?: number
  auth: OnvifAuth
  device: OnvifDeviceInfo
  services: OnvifServices
  profiles: Array<OnvifProfile>
}

/**
 * The steps of signing in, as the page ticks them off: the camera answered, it took the user
 * name and password, its details and services were read, its streams were read.
 */
export type OnvifStep = 'reached' | 'signed-in' | 'details' | 'streams'

/** What the camera says of its event service. */
export interface OnvifEventCapabilities {
  /** How many pull points it allows at once, when it says. Cameras are known to say it wrong. */
  maxPullPoints?: number
}

/**
 * A pull point on the camera: a subscription to its events that the plugin asks for news. The
 * camera keeps it for a lifetime that each renewal starts again; it ends it at the end of one.
 */
export interface OnvifSubscription {
  /** Milliseconds the camera granted when it made the pull point. */
  readonly lifetimeMs: number
  /**
   * Waits up to `timeoutMs` for events, and returns at most `limit` of them; none when the wait
   * ran out. `signal` stops the wait. A camera that does not know the pull point any more, as
   * after it restarted, refuses (`refused`).
   */
  pull: (timeoutMs: number, limit: number, signal?: AbortSignal) => Promise<Array<CameraEventMessage>>
  /** Extends the lifetime; resolves to the milliseconds the camera granted. */
  renew: (lifetimeMs: number) => Promise<number>
  /** Asks the camera to send the current state of each of its states again, as Initialized. */
  synchronize: () => Promise<void>
  /** Ends the pull point. Waits at most a few seconds, and never rejects. */
  unsubscribe: () => Promise<void>
}

export interface OnvifConnection {
  readonly session: OnvifSession
  /** The RTSP address of a profile's stream, as the camera gives it: with no user name or password. */
  streamUri: (profile: string) => Promise<string>
  /** The address of a profile's still picture; undefined when the camera has none. */
  snapshotUri: (profile: string) => Promise<string | undefined>
  /**
   * The event topics the camera offers, as paths such as RuleEngine/CellMotionDetector/Motion
   * without namespace prefixes. Empty when it has no event service or will not say.
   */
  eventTopics: () => Promise<Array<string>>
  /** What the event service says of itself; nothing for a camera that will not say. */
  eventCapabilities: () => Promise<OnvifEventCapabilities>
  /** Makes a pull point for all of the camera's events, kept for about `lifetimeMs`. */
  subscribe: (lifetimeMs: number) => Promise<OnvifSubscription>
  close: () => Promise<void>
}

export interface OnvifClient {
  /**
   * Asks the address for its time without signing in: whether an ONVIF device answers there. The
   * clock is unknown for a camera that wants a password even for that.
   */
  check: (address: string, timeout?: number) => Promise<{ clockOffsetMs?: number }>
  /** Signs in and reads the device, its services and its stream profiles. */
  connect: (target: OnvifTarget, onStep?: (step: OnvifStep) => void) => Promise<OnvifConnection>
}
