/**
 * What the plugin asks a camera linked to ONVIF once at start-up, in the background, with one
 * sign-in: its snapshot address, for a camera without `stillImageSource`, and its details for the
 * Home app (manufacturer, model, serial number, firmware; see cameraDetails.ts), for a camera whose
 * settings leave any of them empty.
 *
 * The snapshot address is asked of the profile the camera's `onvif` block names (or the main one),
 * and used as the camera's own snapshot once a JPEG came from it (see {@link CameraSnapshot}).
 * Nothing waits for it: snapshots come from the video until then. `stillImageSource` always comes
 * first, and `onvif.ignoreSnapshot` turns the address off for a camera whose own picture is wrong.
 *
 * A camera that cannot be reached, or whose picture could not be fetched, is asked again later,
 * waiting twice as long each time. A camera that gives no address, one whose address is not a
 * JPEG, and one that refuses the user name or password, is not asked again until Homebridge
 * restarts: a sign-in that keeps failing can lock the camera's account, which its stream uses too.
 * For the same reason, a camera that also listens to its ONVIF events is asked only after its event
 * source signed in, and not at all when that sign-in was refused; its event source hands over the
 * details, so it is not asked for those alone.
 */
import type { CameraSnapshot } from '../cameraSnapshot.js'
import type { OnvifClient, OnvifDeviceInfo } from './client.js'

import { hidePasswords } from '../config/secrets.js'
import { pickMain, pinnedSnapshotAddress } from './streams.js'

// Ask again after this long, then twice as long each time, up to the most.
export const LOOKUP_RETRY = 60 * 1000
export const LOOKUP_MAX_RETRY = 30 * 60 * 1000
// How long each call to the camera may take.
export const LOOKUP_CALL_TIMEOUT = 10 * 1000

export interface OnvifSnapshotCamera {
  name?: string
  videoConfig?: { stillImageSource?: unknown }
  onvif?: unknown
}

export interface SnapshotLookupLog {
  info: (message: string, device?: string) => void
  debug: (message: string, device?: string, alwaysLog?: boolean) => void
}

function section(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Whether the plugin asks a camera for its snapshot address through ONVIF: a link with an
 * address, no `stillImageSource`, and `onvif.ignoreSnapshot` not on.
 */
export function wantsOnvifSnapshot(camera: OnvifSnapshotCamera): boolean {
  const onvif = section(camera.onvif)
  const address = text(onvif.address)
  return address !== undefined && /^https?:\/\/\S+$/i.test(address) && onvif.ignoreSnapshot !== true && text(camera.videoConfig?.stillImageSource) === undefined
}

/**
 * A snapshot address the camera gave that the plugin does not use: not one http or https address
 * that reads as the host the camera was reached at, whatever reads it. Never retried, as the camera
 * gives the same one again.
 */
export class UnusableSnapshotAddress extends Error {
  constructor() {
    super('The camera gives a picture address through ONVIF that is not one http or https address the plugin can read as the camera\'s host, so it is not used.')
    this.name = 'UnusableSnapshotAddress'
  }
}

/** A message without the camera's password, whether in an address or on its own. */
function withoutPassword(message: string, password: string | undefined): string {
  return hidePasswords(password ? message.split(password).join('\u2022\u2022\u2022\u2022\u2022\u2022') : message, '\u2022\u2022\u2022\u2022\u2022\u2022')
}

function signIn(link: Record<string, unknown>, address: string): Parameters<OnvifClient['connect']>[0] {
  return {
    address,
    username: text(link.username),
    password: typeof link.password === 'string' ? link.password : undefined,
    timeout: LOOKUP_CALL_TIMEOUT,
  }
}

/**
 * The snapshot address a camera linked to ONVIF gives, for the profile its `onvif` block names or
 * its main stream, at the host the camera was reached at and without user info; undefined when it
 * gives none. Throws when the camera cannot be asked, and UnusableSnapshotAddress for an address
 * that cannot be pinned to that host (see pinnedSnapshotAddress). `onDevice` is told what the
 * camera says of itself as soon as it signed in.
 */
export async function findOnvifSnapshot(client: OnvifClient, onvif: unknown, onDevice?: (device: OnvifDeviceInfo) => void): Promise<string | undefined> {
  const link = section(onvif)
  const address = text(link.address)
  if (!address) {
    return undefined
  }
  const connection = await client.connect(signIn(link, address))
  try {
    onDevice?.(connection.session.device)
    const { profiles } = connection.session
    const named = text(link.profile)
    const profile = named && profiles.some(entry => entry.token === named) ? named : pickMain(profiles)
    const uri = profile ? await connection.snapshotUri(profile) : undefined
    if (!uri) {
      return undefined
    }
    const pinned = pinnedSnapshotAddress(uri, address)
    if (!pinned) {
      throw new UnusableSnapshotAddress()
    }
    return pinned
  } finally {
    await connection.close().catch(() => {})
  }
}

/** What a camera linked to ONVIF says of itself; undefined without a link. Throws when the camera cannot be asked. */
export async function readOnvifDevice(client: OnvifClient, onvif: unknown): Promise<OnvifDeviceInfo | undefined> {
  const link = section(onvif)
  const address = text(link.address)
  if (!address) {
    return undefined
  }
  const connection = await client.connect(signIn(link, address))
  await connection.close().catch(() => {})
  return connection.session.device
}

function minutes(milliseconds: number): string {
  const count = Math.round(milliseconds / 60000)
  return count === 1 ? '1 minute' : `${count} minutes`
}

/**
 * How the camera's ONVIF event source's first sign-in went: signed in; failed otherwise than by a
 * refused password, such as a camera that could not be reached; refused the password; or the source
 * stopped first.
 */
export type OnvifSignIn = 'signed-in' | 'failed' | 'refused' | 'stopped'

export interface OnvifStartupLookupOptions {
  camera: OnvifSnapshotCamera
  client: OnvifClient
  /** The camera's snapshots, to use the address it gives; absent when only its details are asked. */
  snapshot?: CameraSnapshot
  /** Told what the camera says of itself, each time it signed in; absent when its details are not wanted. */
  onDevice?: (device: OnvifDeviceInfo) => void
  log: SnapshotLookupLog
  debug?: boolean
  /**
   * For a camera that also listens to its ONVIF events: how the event source's first sign-in went.
   * The lookup waits for it, so that the camera is not signed in to twice at once, and does not
   * ask at all once it refused the password.
   */
  afterSignIn?: Promise<OnvifSignIn>
}

export class OnvifStartupLookup {
  private timer?: NodeJS.Timeout
  private stopped = false
  private retry = LOOKUP_RETRY
  private running?: Promise<void>

  constructor(private readonly options: OnvifStartupLookupOptions) {}

  /** Asks the camera, in the background; after the event source's first sign-in when there is one. */
  start(): void {
    const after = this.options.afterSignIn
    if (!after) {
      this.schedule(0)
      return
    }
    void after.then((signIn) => {
      if (signIn === 'refused') {
        this.refused('The camera refused the ONVIF user name or password, so its snapshot address is not asked for, and snapshots come from the video. The plugin asks again when Homebridge restarts.')
      } else if (signIn !== 'stopped') {
        this.schedule(0)
      }
    })
  }

  /** Asks no more, when Homebridge shuts down. */
  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.timer)
    await this.running
  }

  /** The lookup that runs, for tests to wait on. */
  get settled(): Promise<void> {
    return this.running ?? Promise.resolve()
  }

  private schedule(delay: number): void {
    if (this.stopped) {
      return
    }
    this.timer = setTimeout(() => {
      this.running = this.lookUp()
    }, delay)
    this.timer.unref()
  }

  private debug(message: string): void {
    this.options.log.debug(message, this.options.camera.name, this.options.debug)
  }

  private again(why: string): void {
    if (this.stopped) {
      return
    }
    const what = this.options.snapshot ? 'take the camera\'s snapshot address' : 'read the camera\'s details'
    this.debug(`Could not ${what} from ONVIF (${why}). Trying again in ${minutes(this.retry)}.`)
    this.schedule(this.retry)
    this.retry = Math.min(this.retry * 2, LOOKUP_MAX_RETRY)
  }

  /** Asks no more, for a camera that refused the sign-in: once more might lock its account. */
  private refused(message = 'The camera refused the ONVIF user name or password for its snapshot address, so snapshots come from the video. The plugin asks again when Homebridge restarts.'): void {
    if (!this.stopped) {
      this.options.log.info(message, this.options.camera.name)
    }
  }

  /** Hands what the camera says of itself on, unless the lookup stopped. */
  private heard(device: OnvifDeviceInfo): void {
    if (this.stopped) {
      return
    }
    try {
      this.options.onDevice?.(device)
    } catch {}
  }

  private async lookUp(): Promise<void> {
    const onvif = section(this.options.camera.onvif)
    const password = typeof onvif.password === 'string' ? onvif.password : undefined
    const snapshot = this.options.snapshot
    if (!snapshot) {
      try {
        const device = await readOnvifDevice(this.options.client, onvif)
        if (device) {
          this.heard(device)
        }
      } catch (error) {
        if ((error as { kind?: unknown }).kind === 'auth') {
          this.refused('The camera refused the ONVIF user name or password, so the Home app shows the details from the settings or the plugin\'s defaults. The plugin asks again when Homebridge restarts.')
          return
        }
        this.again(withoutPassword((error as Error).message.replace(/\.$/, ''), password))
      }
      return
    }
    let found: string | undefined
    try {
      found = await findOnvifSnapshot(this.options.client, onvif, device => this.heard(device))
    } catch (error) {
      if ((error as { kind?: unknown }).kind === 'auth') {
        this.refused()
        return
      }
      if (error instanceof UnusableSnapshotAddress) {
        this.options.log.info(`${error.message} Snapshots come from the video.`, this.options.camera.name)
        return
      }
      this.again(withoutPassword((error as Error).message.replace(/\.$/, ''), password))
      return
    }
    if (this.stopped) {
      return
    }
    if (!found) {
      this.debug('The camera gives no snapshot address through ONVIF: snapshots come from the video.')
      return
    }
    const tried = await snapshot.tryOnvif(found)
    if (tried.result === 'refused') {
      this.refused()
    } else if (tried.result === 'failed') {
      this.again(withoutPassword(tried.why ?? 'no picture', password))
    }
  }
}
