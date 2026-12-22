/**
 * The camera's own snapshot: a JPEG the camera gives at an address of its own, downloaded by Node
 * (see snapshotDownload.ts), with no FFmpeg and no connection to the camera's video. One per
 * camera, held by its snapshot service, which asks it first.
 *
 * The address is `stillImageSource` when that is a plain http or https address, or else one the
 * camera gives through ONVIF (see onvif/snapshotLookup.ts), once a JPEG came from it. An address
 * without user info signs in with the camera's ONVIF user name and password when the camera asks:
 * one the camera gave through ONVIF always, a `stillImageSource` when it is on the host of the
 * camera's ONVIF address.
 *
 * A download that fails, or that was so slow that another picture answered in its place, counts
 * against the address; after CAMERA_SNAPSHOT_STRIKES in a row, it is left alone for CAMERA_SNAPSHOT_BACKOFF,
 * then tried once, each failure doubling the wait up to CAMERA_SNAPSHOT_MAX_BACKOFF. The log gets
 * one line when the camera's snapshot stops being used and one when it works again.
 *
 * An address that answers with something other than a JPEG, such as a web page or an MJPEG stream,
 * or over https with a certificate Node does not trust, is not the camera's snapshot. FFmpeg
 * fetches a `stillImageSource` like that from then on, as before 4.5.0, since FFmpeg decodes a
 * stream and does not check certificates; one from ONVIF is no longer used, nor is a
 * `stillImageSource` with an untrusted certificate that would sign in with the camera's ONVIF
 * password. The log says so once. All of this is for an address that has given no JPEG since
 * start-up: once it gave one, it is the camera's snapshot, and anything else it answers, such as a
 * picture cut off or a web page while the camera restarts, is a failure like any other. FFmpeg would
 * also answer a Basic challenge there, in clear, where the plugin has seen the camera ask for Digest.
 */
import type { Buffer } from 'node:buffer'

import type { Logger } from './logger.js'
import type { AuthSession, Downloaded, DownloadOptions, NotJpeg, SignIn } from './snapshotDownload.js'

import { withCredentials } from './onvif/streams.js'
import { downloadSnapshot, SnapshotDownloadError, splitAddress } from './snapshotDownload.js'

// How many failures in a row stop the camera's snapshot for a while.
export const CAMERA_SNAPSHOT_STRIKES = 3
// How long the camera's snapshot is left alone after that, and at most, as the wait doubles.
export const CAMERA_SNAPSHOT_BACKOFF = 60 * 1000
export const CAMERA_SNAPSHOT_MAX_BACKOFF = 10 * 60 * 1000
// How long a snapshot from the camera answers the requests that follow it, as for a fetched one.
export const CAMERA_SNAPSHOT_KEEP = 3 * 1000

export type CameraSnapshotOrigin = 'configured' | 'onvif'

/** The camera's ONVIF sign-in, and the host of its ONVIF address. */
export interface OnvifSignIn extends SignIn {
  host: string
}

function section(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function hostOf(address: string): string | undefined {
  try {
    return new URL(address).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  } catch {
    return undefined
  }
}

/** The host of the camera's ONVIF address, bare and in lowercase; undefined without one. */
export function onvifHost(onvif: unknown): string | undefined {
  const block = section(onvif)
  return typeof block.address === 'string' ? hostOf(block.address.trim()) : undefined
}

/** The camera's ONVIF sign-in, from its `onvif` block; undefined without an address or a user name. */
export function onvifSignIn(onvif: unknown): OnvifSignIn | undefined {
  const block = section(onvif)
  const host = onvifHost(onvif)
  const username = typeof block.username === 'string' && block.username !== '' ? block.username : undefined
  return host && username ? { host, username, password: typeof block.password === 'string' ? block.password : '' } : undefined
}

/**
 * Whether an address, as the download reads it, has no user info and names `host`, the camera's
 * ONVIF host: the only one the camera's ONVIF sign-in goes to.
 */
export function onHost(address: string, host: string | undefined): boolean {
  if (!host) {
    return false
  }
  try {
    const split = splitAddress(address)
    return !split.signIn && split.url.hostname.replace(/^\[|\]$/g, '').toLowerCase() === host
  } catch {
    return false
  }
}

/** The camera's ONVIF sign-in for an address on its ONVIF host without user info of its own; none for any other. */
function signInAt(address: string, camera: OnvifSignIn | undefined): SignIn | undefined {
  return camera && onHost(address, camera.host) ? { username: camera.username, password: camera.password } : undefined
}

/**
 * The sign-in for a configured snapshot address: none for one with user info, which signs in with
 * its own; the camera's ONVIF sign-in for one on the host of the camera's ONVIF address.
 */
export function addressSignIn(address: string, onvif: unknown): SignIn | undefined {
  return signInAt(address, onvifSignIn(onvif))
}

function isPlainHttp(address: string): boolean {
  return /^\s*http:/i.test(address)
}

/**
 * A snapshot address as FFmpeg fetches it once it is not the camera's snapshot: with the camera's
 * ONVIF sign-in put in when the plugin would have signed in with it, as FFmpeg signs in only with
 * user info in the address. Only for an https address that answered with something other than a
 * JPEG: one whose certificate Node did not trust is not handed to FFmpeg with the ONVIF sign-in, and
 * FFmpeg answers a Basic challenge as readily as Digest, so a plain http address gets none.
 */
export function ffmpegAddress(address: string, onvif: unknown): string {
  const signIn = isPlainHttp(address) ? undefined : addressSignIn(address, onvif)
  // Put in as written, as the settings page writes them: only when the address still reads as one,
  // and the log can hide the password in it.
  const fits = signIn && !/[\s:/?#@]/.test(signIn.username) && !/[\s/?#]/.test(signIn.password)
  return fits ? withCredentials(address, signIn.username, signIn.password) : address
}

/**
 * Whether a configured address that is not the camera's snapshot gives its snapshots to the video
 * rather than to FFmpeg, as FFmpeg would need the camera's ONVIF password where nothing protects
 * it: at a host whose certificate could not be checked, for a camera that asks for Basic over plain
 * http, and over plain http for one that asked for a sign-in, as FFmpeg answers Basic too.
 */
export function withholdsSignIn(failure: SnapshotDownloadError, address: string, signIn: SignIn | undefined): boolean {
  if (!signIn) {
    return false
  }
  return failure.kind === 'certificate' || failure.kind === 'clear-sign-in' || (failure.kind === 'not-jpeg' && failure.details.signedIn !== undefined && isPlainHttp(address))
}

/**
 * Whether FFmpeg fetches a configured snapshot address from now on, after this failure of the
 * plugin's own download. A plain address does when it is not the camera's snapshot: it answers
 * with something other than a JPEG, or has a certificate Node.js does not trust. One in FFmpeg's
 * form, which FFmpeg fetched before 4.5.0, does whenever the camera answered but gave Node.js no
 * picture, as FFmpeg may get one where Node.js does not: also for an HTTP status, an answer too
 * large or still coming at the timeout, as a video stream is, too many redirects, or a refused
 * user name and password from the address, which FFmpeg answers in its own way. Not when the
 * camera did not answer, nor asked for a user name and password the address does not have, nor sent
 * the request on to this computer, where FFmpeg would follow it.
 */
export function handsToFfmpeg(failure: SnapshotDownloadError, form: 'plain' | 'ffmpeg', address: string): boolean {
  if (failure.kind === 'not-jpeg' || failure.kind === 'certificate' || failure.kind === 'clear-sign-in') {
    return true
  }
  if (form === 'plain') {
    return false
  }
  switch (failure.kind) {
    case 'status':
    case 'too-large':
    case 'redirects':
      return true
    case 'timeout':
      return (failure.details.received ?? 0) > 0
    case 'auth':
      return hasOwnSignIn(address)
    default:
      return false
  }
}

function hasOwnSignIn(address: string): boolean {
  try {
    return splitAddress(address).signIn !== undefined
  } catch {
    return false
  }
}

/** A failure after which an address the camera gave through ONVIF is not its snapshot. */
function notSnapshot(failure: SnapshotDownloadError): boolean {
  return failure.kind === 'not-jpeg' || failure.kind === 'certificate' || failure.kind === 'clear-sign-in' || failure.kind === 'refused-redirect'
}

const NOT_JPEG: Record<NotJpeg, string> = {
  html: 'a web page',
  mjpeg: 'an MJPEG video stream',
  other: 'something that is not a JPEG',
  broken: 'a JPEG that is not whole',
}

function minutes(milliseconds: number): string {
  const count = Math.round(milliseconds / 60000)
  return count === 1 ? '1 minute' : `${count} minutes`
}

export interface CameraSnapshotOptions {
  log: Logger
  cameraName: string
  /** The camera's own snapshot address in `stillImageSource` (see ffmpeg/stillAddress.ts). */
  address?: string
  /**
   * How `stillImageSource` holds it: `plain` (the default), or `ffmpeg`, FFmpeg's form of it, which
   * signs in only with the user name and password in the address, and goes back to FFmpeg, as
   * written, whenever the camera answered Node.js but gave it no picture.
   */
  form?: 'plain' | 'ffmpeg'
  /** The camera's `onvif` block. */
  onvif?: unknown
  /** The camera's `debug`, which logs the debug lines without Homebridge's debug mode. */
  debug?: boolean
  /** What downloads; downloadSnapshot without it. */
  download?: (address: string, options: DownloadOptions) => Promise<Downloaded>
}

/** A download of the camera's snapshot, and whether this call started it. */
export interface CameraTake {
  image: Promise<Buffer>
  fresh: boolean
  /** Counts the download as a failure, once: it was so slow that another picture answered in its place. */
  replaced: () => void
}

export class CameraSnapshot {
  private readonly log: Logger
  private readonly cameraName: string
  private readonly debug?: boolean
  private readonly onvif?: OnvifSignIn
  private readonly onvifHost?: string
  private readonly download: (address: string, options: DownloadOptions) => Promise<Downloaded>
  /** Where the camera's snapshot is; undefined while it has none. */
  private current?: { address: string, origin: CameraSnapshotOrigin, signIn?: SignIn }
  /** `stillImageSource`, for FFmpeg to fetch once it turned out not to be the camera's snapshot. */
  private configuredForFfmpeg = false
  private readonly form: 'plain' | 'ffmpeg'
  private readonly session: AuthSession = {}
  private failures = 0
  /**
   * A download worked since start-up: the address is the camera's snapshot, and its certificate, if
   * any, was trusted. A failure after it is never a reason to hand the address to FFmpeg.
   */
  private verifiedOnce = false
  /** The log said the certificate changed, until a download works again. */
  private certificateWarned = false
  /** While the camera's snapshot is stopped: until when, and how long the next wait is. */
  private stoppedUntil?: number
  private backoff = CAMERA_SNAPSHOT_BACKOFF
  private pending?: Omit<CameraTake, 'fresh'>
  private readonly aborts = new AbortController()

  constructor(options: CameraSnapshotOptions) {
    this.log = options.log
    this.cameraName = options.cameraName
    this.debug = options.debug
    this.onvif = onvifSignIn(options.onvif)
    this.onvifHost = onvifHost(options.onvif)
    this.download = options.download ?? downloadSnapshot
    this.form = options.form ?? 'plain'
    if (options.address) {
      try {
        splitAddress(options.address)
      } catch {
        // An address Node cannot read goes to FFmpeg, as before.
        this.configuredForFfmpeg = true
        return
      }
      const signIn = this.form === 'plain' ? addressSignIn(options.address, options.onvif) : undefined
      this.current = { address: options.address, origin: 'configured', ...(signIn && { signIn }) }
    }
  }

  /** Where the snapshots come from: the configured address, one from ONVIF, or none. */
  get origin(): CameraSnapshotOrigin | undefined {
    return this.current?.origin
  }

  /** The address, as configured or found; it may hold user info. */
  get address(): string | undefined {
    return this.current?.address
  }

  /** Whether `stillImageSource` is a plain address that FFmpeg fetches, as before 4.5.0. */
  get handedToFfmpeg(): boolean {
    return this.configuredForFfmpeg
  }

  /** Whether the next snapshot request should ask the camera's snapshot first. */
  available(now = Date.now()): boolean {
    return this.current !== undefined && (this.stoppedUntil === undefined || now >= this.stoppedUntil)
  }

  /**
   * Uses an address the camera gave through ONVIF, once a JPEG came from it. A `stillImageSource`
   * always comes first: this changes nothing for a camera that has one. One that is not on the
   * camera's ONVIF host, as the download reads it, is not used.
   */
  useOnvif(address: string): boolean {
    if (this.current?.origin === 'configured' || this.configuredForFfmpeg || !onHost(address, this.onvifHost)) {
      return false
    }
    const signIn = signInAt(address, this.onvif)
    this.current = { address, origin: 'onvif', ...(signIn && { signIn }) }
    this.failures = 0
    this.stoppedUntil = undefined
    this.backoff = CAMERA_SNAPSHOT_BACKOFF
    this.log.info(`Taking snapshots from the camera's own snapshot address, which it gives through ONVIF: ${address}`, this.cameraName)
    return true
  }

  /**
   * Tries an address the camera gave through ONVIF, with the camera's ONVIF sign-in, and uses it
   * when a JPEG comes from it. One that answers with something else, or over https with a
   * certificate Node does not trust, is not the camera's snapshot, and the log says so once.
   */
  async tryOnvif(address: string): Promise<{ result: 'used' | 'not-snapshot' | 'refused' | 'failed' | 'configured', why?: string }> {
    if (this.current?.origin === 'configured' || this.configuredForFfmpeg) {
      return { result: 'configured' }
    }
    // The ONVIF lookup gives only an address on the camera's ONVIF host; anything else is not used.
    if (!onHost(address, this.onvifHost)) {
      this.log.info('The snapshot address the camera gives through ONVIF is not on the host of its ONVIF address: snapshots come from the video.', this.cameraName)
      return { result: 'not-snapshot' }
    }
    const signIn = signInAt(address, this.onvif)
    try {
      await this.download(address, {
        ...(signIn && { signIn }),
        sameHost: true,
        session: this.session,
        signal: this.aborts.signal,
      })
    } catch (error) {
      if (error instanceof SnapshotDownloadError && notSnapshot(error)) {
        this.notTheCameraSnapshot({ address, origin: 'onvif' }, error)
        return { result: 'not-snapshot' }
      }
      const why = (error as Error).message.replace(/\.$/, '')
      return { result: error instanceof SnapshotDownloadError && error.kind === 'auth' ? 'refused' : 'failed', why }
    }
    if (this.aborts.signal.aborted) {
      return { result: 'failed', why: 'Homebridge is shutting down' }
    }
    if (this.useOnvif(address)) {
      this.verifiedOnce = true
    }
    return { result: 'used' }
  }

  /**
   * The camera's snapshot. Requests within CAMERA_SNAPSHOT_KEEP of a download that worked, or while
   * one runs, share it.
   */
  take(): CameraTake {
    if (this.pending) {
      return { ...this.pending, fresh: false }
    }
    const current = this.current!
    const started = Date.now()
    // How it went is told once: a download that was replaced has failed, whatever comes of it.
    let judged = false
    const image = this.download(current.address, { signIn: current.signIn, sameHost: current.origin === 'onvif', session: this.session, signal: this.aborts.signal }).then((downloaded) => {
      if (this.current === current) {
        this.verifiedOnce = true
      }
      if (!judged) {
        judged = true
        this.worked()
      }
      return downloaded.image
    }, (error: unknown) => {
      this.failedWith(current, error, judged)
      judged = true
      throw error
    })
    const pending = {
      image,
      replaced: () => {
        if (!judged) {
          judged = true
          this.failed(current, `no picture after ${((Date.now() - started) / 1000).toFixed(1)} seconds`)
        }
      },
    }
    this.pending = pending
    const forget = (): void => {
      if (this.pending === pending) {
        this.pending = undefined
      }
    }
    image.then(() => setTimeout(forget, CAMERA_SNAPSHOT_KEEP).unref(), forget)
    return { ...pending, fresh: true }
  }

  /** Stops any download, when Homebridge shuts down. */
  stop(): void {
    this.aborts.abort()
  }

  private worked(): void {
    if (this.stoppedUntil !== undefined) {
      this.log.info('The camera\'s own snapshot works again.', this.cameraName)
    }
    this.failures = 0
    this.stoppedUntil = undefined
    this.backoff = CAMERA_SNAPSHOT_BACKOFF
    this.certificateWarned = false
  }

  /** What a failed download means for the address; `counted` when it counts against it already. */
  private failedWith(current: NonNullable<CameraSnapshot['current']>, error: unknown, counted: boolean): void {
    if (this.current !== current) {
      return
    }
    const failure = error instanceof SnapshotDownloadError ? error : undefined
    if (failure?.kind === 'aborted') {
      return
    }
    if (this.verifiedOnce) {
      // A changed certificate is worth a line of its own.
      if (failure?.kind === 'certificate' && !this.certificateWarned) {
        this.certificateWarned = true
        this.log.warn(`The camera's snapshot address now has a certificate Node.js does not trust, where it was trusted before: the certificate changed, or something else answers there. Snapshots come from the video until it is trusted again; the plugin keeps trying, less often.`, this.cameraName)
      }
    } else if (failure && (current.origin === 'configured' ? handsToFfmpeg(failure, this.form, current.address) : notSnapshot(failure))) {
      this.notTheCameraSnapshot(current, failure)
      return
    }
    if (!counted) {
      this.failed(current, (error as Error).message.replace(/\.$/, ''))
    }
  }

  /** Counts a failure, and stops the camera's snapshot for a while after too many. */
  private failed(current: NonNullable<CameraSnapshot['current']>, why: string): void {
    if (this.current !== current) {
      return
    }
    this.failures += 1
    const now = Date.now()
    if (this.stoppedUntil !== undefined) {
      // The one try after a wait failed: wait twice as long.
      this.backoff = Math.min(this.backoff * 2, CAMERA_SNAPSHOT_MAX_BACKOFF)
      this.stoppedUntil = now + this.backoff
      this.log.debug(`The camera's own snapshot failed again (${why}). Trying it again in ${minutes(this.backoff)}.`, this.cameraName, this.debug)
      return
    }
    if (this.failures >= CAMERA_SNAPSHOT_STRIKES) {
      this.stoppedUntil = now + this.backoff
      this.log.info(`The camera's own snapshot failed ${this.failures} times in a row (last: ${why}). Taking snapshots from the video for now, and trying the camera's again in ${minutes(this.backoff)}.`, this.cameraName)
    } else {
      this.log.debug(`The camera's own snapshot failed (${why}).`, this.cameraName, this.debug)
    }
  }

  private notTheCameraSnapshot(current: NonNullable<CameraSnapshot['current']>, failure: SnapshotDownloadError): void {
    this.current = undefined
    this.pending = undefined
    const what = failure.kind === 'certificate'
      ? `has a certificate Node.js does not trust (${failure.message.replace(/^The camera's certificate could not be verified \((.*)\)\.$/, '$1')})`
      : failure.kind === 'clear-sign-in'
        ? 'asks for a Basic sign-in over plain http'
        : failure.kind === 'not-jpeg'
          ? `answers with ${NOT_JPEG[failure.details.notJpeg ?? 'other']}${failure.details.notJpeg === 'broken' ? '' : ', not a JPEG'}`
          : failure.kind === 'refused-redirect'
            ? 'sends the request on to another host'
            : `gave Node.js no picture (${failure.message.replace(/\.$/, '')})`
    if (current.origin === 'configured' && withholdsSignIn(failure, current.address, current.signIn)) {
      // FFmpeg would have to send the camera's ONVIF password where nothing protects it.
      const why = failure.kind === 'certificate'
        ? 'to a host whose certificate could not be checked'
        : failure.kind === 'clear-sign-in' ? 'in clear' : 'over plain http, where FFmpeg answers a Basic sign-in in clear'
      this.log.info(`Still Image Source ${what}: snapshots come from the video, as the camera's ONVIF password is not sent ${why}. With the user name and password in the address, ${failure.kind === 'clear-sign-in' ? 'the plugin signs in with them' : 'FFmpeg fetches it'}.`, this.cameraName)
    } else if (current.origin === 'configured') {
      this.configuredForFfmpeg = true
      this.log.info(`Still Image Source ${what}: FFmpeg fetches it from now on${failure.kind === 'certificate' ? ', as FFmpeg does not check certificates' : ''}.`, this.cameraName)
    } else {
      this.log.info(`The snapshot address the camera gives through ONVIF ${what}: snapshots come from the video.`, this.cameraName)
    }
  }
}
