/**
 * The OnvifClient on the `onvif` package. This is the one file that imports the package (a lint
 * rule keeps it so); everything else speaks client.ts, so the package can be replaced here alone.
 *
 * Each step is its own call rather than the package's connect(), which runs more probes than the
 * plugin needs and turns some failures into empty answers. No 'event' listener is ever added,
 * as that would start the package's own event subscription.
 */
import type { NotificationMessage, PullPointSubscription } from 'onvif'

import type { OnvifAuth, OnvifClient, OnvifConnection, OnvifDeviceInfo, OnvifEventCapabilities, OnvifProfile, OnvifServices, OnvifStep, OnvifSubscription, OnvifTarget } from './client.js'
import type { CameraEventMessage, EventItem } from './match.js'

import { isSenderNotAuthorizedFault, Onvif, OnvifAuthError, OnvifParseError, OnvifResponseError, OnvifSoapFaultError, OnvifTimeoutError, OnvifTransportError, Subscription } from 'onvif'

import { guardAnswers, UNREADABLE_ANSWER } from './answerGuard.js'
import { OnvifFailure } from './client.js'

/** Each call's time limit unless the caller sets one. */
const DEFAULT_TIMEOUT_MS = 8000

/**
 * The most of a camera's answer that is read. The longest is a recorder's list of profiles: 64
 * channels of 3 streams at up to 6 KB each are a little over 1 MB.
 */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

function deviceUrl(address: string): URL {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new OnvifFailure('unreachable', 'The camera\'s ONVIF address is not a web address.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OnvifFailure('unreachable', 'The camera\'s ONVIF address must start with http:// or https://.')
  }
  return url
}

function hostOf(url: URL): string {
  return url.port ? `${url.hostname}:${url.port}` : url.hostname
}

/** Text from the camera, cut to a few safe characters, for a message. */
function tidy(text: unknown): string {
  return typeof text === 'string' ? text.replace(/[^\w:/. -]/g, '').slice(0, 80) : ''
}

/**
 * The text of a SOAP fault the package took for a web page. onvif 1.1.1 looks for an Envelope or
 * a Fault under a prefix with no hyphen in it, so a fault under gSOAP's SOAP-ENV: (TP-Link cameras
 * and many others) sent with an HTTP error status is not SOAP to it.
 */
function unreadFault(error: unknown): string | undefined {
  return error instanceof OnvifResponseError && typeof error.xml === 'string' && /<\s*[\w.-]+:Fault[\s>]/.test(error.xml) ? error.xml : undefined
}

function isNotAuthorizedFault(error: unknown): boolean {
  return isSenderNotAuthorizedFault(error) || /NotAuthorized/i.test(unreadFault(error) ?? '')
}

function isAuthFailure(error: unknown): boolean {
  return error instanceof OnvifAuthError || isNotAuthorizedFault(error)
}

/**
 * The package's error as one of ours. Its message is built here, never copied: a package error
 * can carry the request it was about, and the camera's own words.
 */
function failure(error: unknown, url: URL, call: string): OnvifFailure {
  if (error instanceof OnvifFailure) {
    return error
  }
  const at = hostOf(url)
  if (isAuthFailure(error)) {
    return new OnvifFailure('auth', 'The camera refused the user name or password.')
  }
  if (error instanceof OnvifTimeoutError || (error instanceof Error && error.name === 'AbortError')) {
    return new OnvifFailure('timeout', `The camera did not answer at ${at}.`)
  }
  if (error instanceof OnvifTransportError) {
    const code = tidy((error as { code?: unknown }).code)
    if (code === UNREADABLE_ANSWER) {
      return new OnvifFailure('not-onvif', `${at} answered, but not as an ONVIF device.`)
    }
    return code === 'ETIMEDOUT'
      ? new OnvifFailure('timeout', `The camera did not answer at ${at}.`)
      : new OnvifFailure('unreachable', `Nothing answered at ${at}${code ? ` (${code})` : ''}.`)
  }
  const fault = unreadFault(error)
  if (fault !== undefined) {
    const why = tidy(/<[\w.-]+:Subcode>\s*<[\w.-]+:Value>([^<]*)</.exec(fault)?.[1])
    return new OnvifFailure('refused', `The camera refused ${call}${why ? ` (${why})` : ''}.`)
  }
  if (error instanceof OnvifParseError || error instanceof OnvifResponseError) {
    return new OnvifFailure('not-onvif', `${at} answered, but not as an ONVIF device.`)
  }
  if (error instanceof OnvifSoapFaultError) {
    const why = tidy(error.faultSubcode ?? error.faultCode)
    return new OnvifFailure('refused', `The camera refused ${call}${why ? ` (${why})` : ''}.`)
  }
  return new OnvifFailure('unknown', `${call} failed at ${at}.`)
}

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}

function numberOf(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

/** ONVIF gives sample rates in kHz; a camera that gives Hz is taken at its word. */
function hertz(value: unknown): number | undefined {
  const rate = numberOf(value)
  return rate === undefined ? undefined : rate < 1000 ? rate * 1000 : rate
}

type Raw = Record<string, any>

function media1Profile(profile: Raw): OnvifProfile {
  const video = profile.videoEncoderConfiguration as Raw | undefined
  const audio = profile.audioEncoderConfiguration as Raw | undefined
  return {
    token: text(profile.token),
    name: text(profile.name) || text(profile.token),
    ...(video && {
      video: {
        codec: text(video.encoding).toUpperCase(),
        width: numberOf(video.resolution?.width),
        height: numberOf(video.resolution?.height),
        fps: numberOf(video.rateControl?.frameRateLimit),
        kbps: numberOf(video.rateControl?.bitrateLimit),
      },
    }),
    ...(audio && { audio: { codec: text(audio.encoding).toUpperCase(), sampleRate: hertz(audio.sampleRate) } }),
  }
}

function media2Profile(profile: Raw): OnvifProfile {
  const video = profile.configurations?.videoEncoder as Raw | undefined
  const audio = profile.configurations?.audioEncoder as Raw | undefined
  return {
    token: text(profile.token),
    name: text(profile.name) || text(profile.token),
    ...(video && {
      video: {
        codec: text(video.encoding).toUpperCase(),
        width: numberOf(video.resolution?.width),
        height: numberOf(video.resolution?.height),
        fps: numberOf(video.rateControl?.frameRateLimit),
        kbps: numberOf(video.rateControl?.bitrateLimit),
      },
    }),
    ...(audio && { audio: { codec: text(audio.encoding).toUpperCase(), sampleRate: hertz(audio.sampleRate) } }),
  }
}

/** The topic paths in a GetEventProperties topic set: every branch that ends in a topic. */
function topicPaths(node: unknown, path: Array<string> = []): Array<string> {
  if (typeof node !== 'object' || node === null) {
    return []
  }
  const entries = Object.entries(node as Raw)
  const here = (node as Raw).topic === true || (node as Raw).topic === 'true' || 'messageDescription' in (node as Raw)
  const below = entries
    .filter(([key, value]) => key !== 'messageDescription' && key !== '$' && typeof value === 'object' && value !== null)
    // The package writes names with a small first letter; ONVIF's topics start with a capital.
    .flatMap(([key, value]) => topicPaths(value, [...path, key.replace(/^[^:]*:/, '').replace(/^./, first => first.toUpperCase())]))
  return here && path.length > 0 ? [path.join('/'), ...below] : below
}

function newOnvif(url: URL, target: OnvifTarget, wsSecurity: boolean): Onvif {
  const onvif = new Onvif({
    hostname: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
    path: `${url.pathname}${url.search}`,
    useSecure: url.protocol === 'https:',
    // Cameras that offer HTTPS do it with a certificate they made themselves.
    secureOptions: { rejectUnauthorized: false },
    username: target.username || undefined,
    password: target.username ? target.password ?? '' : undefined,
    timeout: target.timeout ?? DEFAULT_TIMEOUT_MS,
    maxResponseBytes: MAX_RESPONSE_BYTES,
    useWSSecurity: wsSecurity,
    autoConnect: false,
  })
  // The package keeps one agent for the events and one for the rest, until it is closed.
  for (const agent of [onvif.agent, onvif.events.agent]) {
    if (typeof agent === 'object') {
      guardAnswers(agent)
    }
  }
  return onvif
}

/**
 * Notes when the package answers an HTTP 401 with Digest, and from then on leaves the
 * WS-UsernameToken out: ONVIF's Core spec says a client should not sign in both ways at once.
 */
function watchDigest(onvif: Onvif, onDigest: () => void): void {
  onvif.on(Onvif.RAW_REQUEST, (_body, options) => {
    const headers = options.headers as Record<string, unknown> | ReadonlyArray<string> | undefined
    const authorization = headers && !Array.isArray(headers) ? (headers as Record<string, unknown>).authorization : undefined
    if (typeof authorization === 'string' && /^Digest\s/i.test(authorization)) {
      onvif.useWSSecurity = false
      onDigest()
    }
  })
}

/** The most an Unsubscribe may take: a camera that is gone must not hold up a stop. */
const UNSUBSCRIBE_MS = 5000

/** The milliseconds between two of the camera's times, as it gave them; undefined when it gave none. */
function between(from: unknown, to: unknown): number | undefined {
  const start = from instanceof Date ? from.getTime() : Date.parse(String(from))
  const end = to instanceof Date ? to.getTime() : Date.parse(String(to))
  return Number.isFinite(start) && Number.isFinite(end) ? end - start : undefined
}

/** The name/value pairs of an event's Source or Data. */
function items(list: unknown): Array<EventItem> {
  const simple = (list as Raw | undefined)?.simpleItem
  return (Array.isArray(simple) ? simple : simple === undefined ? [] : [simple])
    .map((item: Raw) => ({ name: text(item?.name ?? item?.$?.name ?? item?.$?.Name), value: text(item?.value ?? item?.$?.value ?? item?.$?.Value) }))
    .filter(item => item.name !== '')
}

/** An event as the plugin reads it. Times that are not times, as 0000-00-00T…, are left out. */
function eventMessage(notification: NotificationMessage): CameraEventMessage | undefined {
  const topic = text((notification.topic as Raw | undefined)?._ ?? notification.topic).trim()
  if (topic === '') {
    return undefined
  }
  const message = (notification.message as Raw | undefined)?.message as Raw | undefined
  const time = message?.utcTime instanceof Date && Number.isFinite(message.utcTime.getTime()) && message.utcTime.getUTCFullYear() > 1970 ? message.utcTime.toISOString() : undefined
  const operation = ['Initialized', 'Changed', 'Deleted'].includes(String(message?.propertyOperation)) ? message!.propertyOperation as CameraEventMessage['operation'] : undefined
  return { topic, ...(time && { time }), ...(operation && { operation }), source: items(message?.source), data: items(message?.data) }
}

/**
 * The address of a pull point at the camera the plugin signed in to, with the port and path it
 * gave. A camera behind NAT names a host that cannot be reached; and the signed-in requests go
 * to no other device, whatever the answer says.
 */
function atCamera(given: unknown, camera: URL): string {
  let address: URL
  try {
    address = new URL(text(given).trim())
  } catch {
    throw new OnvifFailure('refused', 'The camera gave no address for its events.')
  }
  if (address.protocol !== 'http:' && address.protocol !== 'https:') {
    throw new OnvifFailure('refused', 'The camera gave no web address for its events.')
  }
  address.hostname = camera.hostname
  address.username = ''
  address.password = ''
  return address.href
}

class AdapterSubscription implements OnvifSubscription {
  /** The package's pull point object, used only for its single calls: its own loop never starts. */
  private readonly puller: Subscription

  constructor(
    private readonly onvif: Onvif,
    private readonly url: URL,
    private readonly created: PullPointSubscription,
    readonly lifetimeMs: number,
  ) {
    this.puller = new Subscription(onvif)
    this.puller.subscription = created
  }

  async pull(timeoutMs: number, limit: number, signal?: AbortSignal): Promise<Array<CameraEventMessage>> {
    try {
      const answer = await this.puller.pullMessages({ timeout: `PT${Math.max(1, Math.round(timeoutMs / 1000))}S`, messageLimit: limit, signal })
      return answer.notificationMessage.map(eventMessage).filter((message): message is CameraEventMessage => message !== undefined)
    } catch (error) {
      throw failure(error, this.url, 'the events')
    }
  }

  async renew(lifetimeMs: number): Promise<number> {
    try {
      const answer = await this.onvif.events.renew(this.created, lifetimeMs)
      return between(answer.currentTime, answer.terminationTime) ?? lifetimeMs
    } catch (error) {
      throw failure(error, this.url, 'renewing the events')
    }
  }

  async synchronize(): Promise<void> {
    try {
      await this.puller.setSynchronizationPoint()
    } catch (error) {
      throw failure(error, this.url, 'the current states')
    }
  }

  async unsubscribe(): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      this.onvif.events.unsubscribe(this.created).catch(() => {}),
      new Promise<void>(resolve => (timer = setTimeout(resolve, UNSUBSCRIBE_MS))),
    ])
    clearTimeout(timer)
  }
}

class AdapterConnection implements OnvifConnection {
  constructor(
    private readonly onvif: Onvif,
    private readonly url: URL,
    readonly session: { clockOffsetMs?: number, auth: OnvifAuth, device: OnvifDeviceInfo, services: OnvifServices, profiles: Array<OnvifProfile> },
    /** The profiles only Media2 knows; the others are asked through Media1. */
    private readonly media2Only: ReadonlySet<string>,
  ) {}

  async streamUri(profile: string): Promise<string> {
    let uri: unknown
    try {
      uri = this.media2Only.has(profile) || !this.session.services.media
        ? await this.onvif.media2.getStreamUri({ profileToken: profile, protocol: 'RtspUnicast' })
        : (await this.onvif.media.getStreamUri({ profileToken: profile, protocol: 'RTSP', stream: 'RTP-Unicast' })).uri
    } catch (error) {
      throw failure(error, this.url, 'the stream address')
    }
    if (typeof uri !== 'string' || !/^rtsps?:\/\/\S+$/i.test(uri.trim())) {
      throw new OnvifFailure('refused', `The camera gave no RTSP address for ${tidy(profile)}.`)
    }
    return uri.trim()
  }

  async snapshotUri(profile: string): Promise<string | undefined> {
    try {
      const uri = this.media2Only.has(profile) || !this.session.services.media
        ? await this.onvif.media2.getSnapshotUri({ profileToken: profile })
        : (await this.onvif.media.getSnapshotUri({ profileToken: profile })).uri
      return typeof uri === 'string' && /^https?:\/\/\S+$/i.test(uri.trim()) ? uri.trim() : undefined
    } catch (error) {
      // Many cameras have no picture address; only a refused sign-in is worth telling.
      if (isAuthFailure(error)) {
        throw failure(error, this.url, 'the snapshot address')
      }
      return undefined
    }
  }

  async eventTopics(): Promise<Array<string>> {
    if (!this.session.services.events) {
      return []
    }
    try {
      return [...new Set(topicPaths((await this.onvif.events.getEventProperties()).topicSet))]
    } catch {
      return []
    }
  }

  async eventCapabilities(): Promise<OnvifEventCapabilities> {
    if (!this.session.services.events) {
      return {}
    }
    try {
      const capabilities = await this.onvif.events.getServiceCapabilities() as Raw
      const maxPullPoints = numberOf(capabilities?.maxPullPoints ?? capabilities?.$?.maxPullPoints ?? capabilities?.$?.MaxPullPoints)
      return maxPullPoints === undefined ? {} : { maxPullPoints }
    } catch {
      return {}
    }
  }

  async subscribe(lifetimeMs: number): Promise<OnvifSubscription> {
    if (!this.session.services.events) {
      throw new OnvifFailure('refused', 'The camera has no event service.')
    }
    try {
      const created = await this.onvif.events.createPullPointSubscription({ initialTerminationTime: lifetimeMs })
      const reference = created.subscriptionReference as { address?: unknown } | undefined
      created.subscriptionReference = { ...reference, address: atCamera(reference?.address, this.url) } as typeof created.subscriptionReference
      return new AdapterSubscription(this.onvif, this.url, created, between(created.currentTime, created.terminationTime) ?? lifetimeMs)
    } catch (error) {
      throw failure(error, this.url, 'an event subscription')
    }
  }

  async close(): Promise<void> {
    await this.onvif.close()
  }
}

/** Reads the profiles through Media1, and through Media2 too when the camera has it: only Media2 can say H.265. */
async function readProfiles(onvif: Onvif, services: OnvifServices, url: URL): Promise<{ profiles: Array<OnvifProfile>, media2Only: Set<string> }> {
  let profiles: Array<OnvifProfile> = []
  if (services.media) {
    try {
      profiles = (await onvif.media.getProfiles() as Array<Raw>).map(media1Profile)
    } catch (error) {
      if (!services.media2 || isAuthFailure(error)) {
        throw failure(error, url, 'the stream profiles')
      }
    }
  }
  const media2Only = new Set<string>()
  if (services.media2) {
    let second: Array<OnvifProfile> | undefined
    try {
      second = (await onvif.media2.getProfiles({ type: ['VideoEncoder', 'AudioEncoder'] }) as Array<Raw>).map(media2Profile)
    } catch (error) {
      if (profiles.length === 0) {
        throw failure(error, url, 'the stream profiles')
      }
    }
    for (const profile of second ?? []) {
      const known = profiles.find(entry => entry.token === profile.token)
      if (known) {
        // Media2 names the codec; the rest stays as Media1 has it.
        if (profile.video && known.video) {
          known.video.codec = profile.video.codec
        }
      } else {
        profiles.push(profile)
        media2Only.add(profile.token)
      }
    }
  }
  return { profiles: profiles.filter(profile => profile.token !== ''), media2Only }
}

async function readServices(onvif: Onvif): Promise<OnvifServices> {
  try {
    await onvif.device.getServices()
  } catch (error) {
    // Older cameras have only GetCapabilities; a refused sign-in or a broken line is not that.
    // onvif 1.1.1 also throws a TypeError for an answer that lists a single service.
    if (isAuthFailure(error) || error instanceof OnvifTransportError || error instanceof OnvifTimeoutError) {
      throw error
    }
    await onvif.device.getCapabilities()
  }
  return { media: onvif.uri.media !== undefined, media2: onvif.uri.media2 !== undefined, events: onvif.uri.events !== undefined }
}

async function connect(target: OnvifTarget, onStep?: (step: OnvifStep) => void): Promise<OnvifConnection> {
  const url = deviceUrl(target.address)
  let digest = false
  let onvif = newOnvif(url, target, true)
  watchDigest(onvif, () => (digest = true))
  let call = 'the time'
  try {
    // First, and without signing in where the camera allows: the clock, to date the sign-in token.
    let clockOffsetMs: number | undefined
    try {
      const time = await onvif.getSystemDateAndTime()
      clockOffsetMs = time.dateTime.getTime() - Date.now()
    } catch (error) {
      // The package asks again with the token when a camera refuses, unless it did not see the
      // refusal (see unreadFault). Either way the camera answered: sign in on this computer's clock.
      if (!target.username || !isAuthFailure(error)) {
        throw error
      }
    }
    onStep?.('reached')
    call = 'the device information'
    let info: Raw
    try {
      info = await onvif.device.getDeviceInformation()
    } catch (error) {
      if (!target.username || !isAuthFailure(error)) {
        throw error
      }
      // Some cameras that want HTTP Digest refuse a request that also carries the token, which is
      // how the package sends its first Digest answer. Ask once more with Digest alone.
      const timeShift = onvif.timeShift
      await onvif.close()
      onvif = newOnvif(url, target, false)
      onvif.timeShift = timeShift
      watchDigest(onvif, () => (digest = true))
      info = await onvif.device.getDeviceInformation()
    }
    const auth: OnvifAuth = !target.username ? 'none' : digest ? 'digest' : onvif.useWSSecurity ? 'ws-security' : 'none'
    onStep?.('signed-in')
    call = 'the services'
    const services = await readServices(onvif)
    const device: OnvifDeviceInfo = {
      manufacturer: text(info.manufacturer).trim(),
      model: text(info.model).trim(),
      firmwareVersion: text(info.firmwareVersion).trim(),
      serialNumber: text(info.serialNumber).trim(),
      hardwareId: text(info.hardwareId).trim(),
    }
    onStep?.('details')
    if (!services.media && !services.media2) {
      throw new OnvifFailure('no-video', 'This device has no video service.')
    }
    call = 'the stream profiles'
    const { profiles, media2Only } = await readProfiles(onvif, services, url)
    if (!profiles.some(profile => profile.video)) {
      throw new OnvifFailure('no-video', 'This device has no video stream.')
    }
    onStep?.('streams')
    return new AdapterConnection(onvif, url, { ...(clockOffsetMs !== undefined && { clockOffsetMs }), auth, device, services, profiles }, media2Only)
  } catch (error) {
    await onvif.close().catch(() => {})
    throw failure(error, url, call)
  }
}

async function check(address: string, timeout?: number): Promise<{ clockOffsetMs?: number }> {
  const url = deviceUrl(address)
  const onvif = newOnvif(url, { address, timeout }, false)
  try {
    const time = await onvif.getSystemDateAndTime()
    return { clockOffsetMs: time.dateTime.getTime() - Date.now() }
  } catch (error) {
    // A camera that wants a password even for its time is still an ONVIF camera: it refuses with
    // an ONVIF fault, or asks for HTTP Digest at its device service address. A web page that asks
    // for a password some other way is not.
    if (isNotAuthorizedFault(error) || (error instanceof OnvifAuthError && !/not found/i.test(error.message))) {
      return {}
    }
    throw failure(error, url, 'the time')
  } finally {
    await onvif.close().catch(() => {})
  }
}

/** The client the plugin and the settings page use. */
export const onvifClient: OnvifClient = { check, connect }
