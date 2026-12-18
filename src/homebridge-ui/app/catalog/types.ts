/**
 * The camera catalogue: templates people can search by brand and model when they add a camera.
 * Each template holds only facts about the camera (its addresses, ports, sound, events), never
 * facts about the computer it was used with, and never anyone's address, user name or password:
 * those are placeholders the person adding the camera fills in.
 *
 * Plain data only: the settings page, the catalogue's build script and the tests import this file.
 */
import type { OnvifTopicRule } from '../../../onvif/topics.js'

/** The words in an address pattern that stand for what the person adding the camera types. */
export const PLACEHOLDERS = ['host', 'port', 'username', 'password', 'channel', 'stream'] as const
export type Placeholder = typeof PLACEHOLDERS[number]

/**
 * Where a template comes from: a configuration a user shared, a brand's usual pattern, or one a
 * maintainer checked on a real camera.
 */
export type Trust = 'community' | 'generic' | 'verified'

export type Kind = 'camera' | 'doorbell' | 'nvr' | 'bridge'

/**
 * How the camera's snapshot address takes a password: HTTP Digest or Basic, in the query string,
 * through a signed-in session, or not known.
 */
export type SnapshotAuth = 'digest' | 'basic' | 'query' | 'session' | 'unknown'

/** The stream addresses of a template: FFmpeg sources with placeholders. */
export interface AddressPattern {
  /** The main stream; `unknown` when the camera has no fixed address (see `howTo`, `onvif`). */
  source: string
  /** The smaller stream, when the camera has one at a known address. */
  subSource?: string
  /** The snapshot address: an FFmpeg source, a plain address, or `none`. */
  stillImageSource?: string
}

/** How the channel is numbered: from 0 or 1, and padded with zeros to a number of digits. */
export interface ChannelRule {
  default: string
  base: 0 | 1
  digits?: number
}

/** A maintainer's check on a real camera; only a maintainer adds it, in a pull request. */
export interface Verified {
  date: string
  pluginVersion: string
  firmware: string
}

export interface Template extends AddressPattern {
  /** Brand and model in lower case, such as `reolink/rlc-410w`; `generic` for a brand's pattern. */
  id: string
  brand: string
  /** Empty for a brand's pattern. */
  model: string
  /** Other names people search by, such as a second model in the same shared configuration. */
  aliases?: Array<string>
  kind: Kind
  trust: Trust
  /** The year a user shared it. */
  year?: number
  snapshotAuth?: SnapshotAuth
  /** The port each protocol uses, for `{port}`; the protocol's usual one when not listed. */
  ports?: Partial<Record<string, number>>
  channel?: ChannelRule
  /** Other address patterns for the same camera, to try when the first does not play. */
  variants?: Array<AddressPattern>
  /** Whether the stream has sound, as far as the template says. */
  audio?: boolean
  /** The stream was shared as H.264 that HomeKit took as it is. */
  h264?: boolean
  returnAudioTarget?: string
  mapvideo?: string
  mapaudio?: string
  /** What the camera's ONVIF service does not say for itself. */
  onvif?: {
    port?: number
    motion?: Array<OnvifTopicRule>
    doorbell?: Array<OnvifTopicRule>
  }
  /** How to find the address of a camera with no fixed one: a key of the page's texts. */
  howTo?: string
  /** Things to know about the brand: keys of the page's texts. */
  hints?: Array<string>
  /** Settings in the shared configuration that belong to the computer it ran on, left out. */
  left?: Array<string>
  /** What the person who shared it wrote, as plain text. */
  notes?: string
  /** The shared configuration's page, by its file name without `.md`. */
  origin?: string
  /** The id of the brand's pattern, to try when this one does not play. */
  pattern?: string
  verified?: Verified
}

export interface Catalog {
  templates: Array<Template>
}
