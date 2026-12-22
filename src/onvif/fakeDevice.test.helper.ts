/**
 * A pretend ONVIF camera for the tests: an HTTP server that answers the SOAP calls the plugin
 * makes, checks WS-UsernameToken and HTTP Digest itself (so it does not trust the library it
 * tests), keeps a clock of its own, and records what it was sent. A WS-Discovery responder for
 * the network search is at the end.
 *
 * Test-only: the package leaves out every *.test.* file.
 */
import type { AddressInfo } from 'node:net'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'

export interface FakeProfile {
  token: string
  name: string
  encoding: 'H264' | 'H265' | 'JPEG'
  width: number
  height: number
  fps: number
  /** kbit/s. */
  bitrate: number
  /** Sample rate in kHz, as ONVIF gives it. */
  audio?: { encoding: 'AAC' | 'G711', sampleRate: number }
  /** The path of its stream address. */
  path: string
}

export type FakeAuth
  /** Answers anyone. */
  = | 'none'
  /** WS-UsernameToken in the SOAP header. */
    | 'ws'
  /** HTTP Digest; a WS-UsernameToken beside it is ignored. */
    | 'digest'
  /** HTTP Digest, and a request that also carries a WS-UsernameToken is refused. */
    | 'digest-strict'

export interface FakeDeviceOptions {
  username?: string
  password?: string
  auth?: FakeAuth
  /** The camera's clock is this far ahead of the computer's. */
  clockSkewMs?: number
  /** How far a token's Created time may be from the camera's clock. */
  tokenWindowMs?: number
  /** GetSystemDateAndTime needs a user name and password too, as on some cameras. */
  dateTimeNeedsAuth?: boolean
  info?: Partial<Record<'Manufacturer' | 'Model' | 'FirmwareVersion' | 'SerialNumber' | 'HardwareId', string>>
  profiles?: Array<FakeProfile>
  /** Advertise Media2 (the only way to tell H.265 from H.264 by the standard). */
  media2?: boolean
  /** Advertise Media1. */
  media1?: boolean
  /** No GetServices: only the older GetCapabilities. */
  noGetServices?: boolean
  /** Has an event service, with these topics. */
  events?: Array<string>
  snapshot?: boolean
  /** The host the camera puts in the addresses it gives, if not the one it was reached at. */
  reportedHost?: string
  /** Answer every request with a web page, as a router does. */
  notOnvif?: boolean
  /** Answer GetProfiles with nothing at all. */
  noVideo?: boolean
  /** Write SOAP as gSOAP does, under SOAP-ENV:, as TP-Link cameras do. */
  gsoap?: boolean
  /** The most pull points at once, which GetServiceCapabilities also says; more are refused. */
  maxPullPoints?: number
  /** Grants pull points this lifetime, whatever is asked. */
  grantedLifetimeMs?: number
  /** Cuts a waiting PullMessages connection after this long, as some cameras cut idle ones. */
  cutPullsAfterMs?: number
  /** Answers the head of a PullMessages at once, and the rest when there is an event, as some cameras do. */
  pullHeadFirst?: boolean
  /** The host the camera puts in the address of a pull point, if not the one it was reached at. */
  pullPointHost?: string
  /** The port of the device service; any free one by default. */
  port?: number
  /** The ports the stream and snapshot addresses name: 554 and 80 by default. */
  rtspPort?: number
  snapshotPort?: number
}

export interface FakeRequest {
  operation: string
  path: string
  wsSecurity: boolean
  digest: boolean
  /** Whether the request got an answer, rather than a 401 or a fault. */
  answered: boolean
}

export const MAIN_H264: FakeProfile = { token: 'Profile_1', name: 'mainStream', encoding: 'H264', width: 1920, height: 1080, fps: 25, bitrate: 4096, audio: { encoding: 'AAC', sampleRate: 16 }, path: '/Streaming/Channels/101' }
export const SUB_H264: FakeProfile = { token: 'Profile_2', name: 'subStream', encoding: 'H264', width: 640, height: 360, fps: 15, bitrate: 512, audio: { encoding: 'AAC', sampleRate: 16 }, path: '/Streaming/Channels/102' }
export const MAIN_H265: FakeProfile = { token: 'Profile_3', name: 'mainStreamHEVC', encoding: 'H265', width: 2560, height: 1440, fps: 25, bitrate: 6144, audio: { encoding: 'AAC', sampleRate: 16 }, path: '/Streaming/Channels/301' }
export const SUB_H265: FakeProfile = { token: 'Profile_4', name: 'subStreamHEVC', encoding: 'H265', width: 640, height: 360, fps: 15, bitrate: 512, path: '/Streaming/Channels/302' }

const NS = 'xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:wsnt="http://docs.oasis-open.org/wsn/b-2" xmlns:wsa="http://www.w3.org/2005/08/addressing" xmlns:wsrf-rw="http://docs.oasis-open.org/wsrf/rw-2" xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tr2="http://www.onvif.org/ver20/media/wsdl" xmlns:tev="http://www.onvif.org/ver10/events/wsdl" xmlns:wstop="http://docs.oasis-open.org/wsn/t-1" xmlns:tns1="http://www.onvif.org/ver10/topics" xmlns:ter="http://www.onvif.org/ver10/error"'

function envelope(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope ${NS}><s:Header/><s:Body>${body}</s:Body></s:Envelope>`
}

function fault(subcode: string, reason: string): string {
  return envelope(`<s:Fault><s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>${subcode}</s:Value></s:Subcode></s:Code><s:Reason><s:Text xml:lang="en">${reason}</s:Text></s:Reason></s:Fault>`)
}

/** The text of the first element with this local name, whatever its prefix. */
function element(xml: string, name: string): string | undefined {
  return new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:[\\w-]+:)?${name}>`).exec(xml)?.[1]
}

function md5(text: string): string {
  return createHash('md5').update(text).digest('hex')
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Parses a Digest Authorization header. */
function digestParts(header: string): Record<string, string> {
  const parts: Record<string, string> = {}
  for (const match of header.replace(/^Digest\s+/i, '').matchAll(/(\w+)=(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g)) {
    parts[match[1]!] = (match[2] ?? match[3] ?? '').replace(/\\(.)/g, '$1')
  }
  return parts
}

function videoEncoder1(profile: FakeProfile): string {
  // Media1 has no word for H.265; cameras that stick to the standard leave such a stream out.
  return `<tt:VideoEncoderConfiguration token="VE_${profile.token}"><tt:Name>VE_${profile.token}</tt:Name><tt:UseCount>1</tt:UseCount>`
    + `<tt:Encoding>${profile.encoding}</tt:Encoding><tt:Resolution><tt:Width>${profile.width}</tt:Width><tt:Height>${profile.height}</tt:Height></tt:Resolution>`
    + `<tt:Quality>3</tt:Quality><tt:RateControl><tt:FrameRateLimit>${profile.fps}</tt:FrameRateLimit><tt:EncodingInterval>1</tt:EncodingInterval><tt:BitrateLimit>${profile.bitrate}</tt:BitrateLimit></tt:RateControl>`
    + `<tt:H264><tt:GovLength>50</tt:GovLength><tt:H264Profile>Main</tt:H264Profile></tt:H264>`
    + `<tt:Multicast><tt:Address><tt:Type>IPv4</tt:Type><tt:IPv4Address>0.0.0.0</tt:IPv4Address></tt:Address><tt:Port>8860</tt:Port><tt:TTL>128</tt:TTL><tt:AutoStart>false</tt:AutoStart></tt:Multicast>`
    + `<tt:SessionTimeout>PT5S</tt:SessionTimeout></tt:VideoEncoderConfiguration>`
}

function audioEncoder1(profile: FakeProfile): string {
  if (!profile.audio) {
    return ''
  }
  return `<tt:AudioSourceConfiguration token="AS_1"><tt:Name>AudioSource</tt:Name><tt:UseCount>2</tt:UseCount><tt:SourceToken>AudioSource_1</tt:SourceToken></tt:AudioSourceConfiguration>`
    + `<tt:AudioEncoderConfiguration token="AE_${profile.token}"><tt:Name>AE</tt:Name><tt:UseCount>1</tt:UseCount><tt:Encoding>${profile.audio.encoding}</tt:Encoding>`
    + `<tt:Bitrate>64</tt:Bitrate><tt:SampleRate>${profile.audio.sampleRate}</tt:SampleRate>`
    + `<tt:Multicast><tt:Address><tt:Type>IPv4</tt:Type><tt:IPv4Address>0.0.0.0</tt:IPv4Address></tt:Address><tt:Port>8862</tt:Port><tt:TTL>128</tt:TTL><tt:AutoStart>false</tt:AutoStart></tt:Multicast>`
    + `<tt:SessionTimeout>PT5S</tt:SessionTimeout></tt:AudioEncoderConfiguration>`
}

function profile1(profile: FakeProfile): string {
  return `<trt:Profiles token="${profile.token}" fixed="true"><tt:Name>${profile.name}</tt:Name>`
    + `<tt:VideoSourceConfiguration token="VS_1"><tt:Name>VideoSource</tt:Name><tt:UseCount>4</tt:UseCount><tt:SourceToken>VideoSource_1</tt:SourceToken><tt:Bounds x="0" y="0" width="${profile.width}" height="${profile.height}"/></tt:VideoSourceConfiguration>`
    + `${audioEncoder1(profile)}${videoEncoder1(profile)}</trt:Profiles>`
}

function profile2(profile: FakeProfile): string {
  const audioEncoding = profile.audio?.encoding === 'AAC' ? 'MP4A-LATM' : 'PCMU'
  return `<tr2:Profiles token="${profile.token}" fixed="true"><tr2:Name>${profile.name}</tr2:Name><tr2:Configurations>`
    + `<tr2:VideoSource token="VS_1"><tt:Name>VideoSource</tt:Name><tt:UseCount>4</tt:UseCount><tt:SourceToken>VideoSource_1</tt:SourceToken><tt:Bounds x="0" y="0" width="${profile.width}" height="${profile.height}"/></tr2:VideoSource>`
    + `<tr2:VideoEncoder token="VE_${profile.token}" GovLength="50" Profile="Main"><tt:Name>VE_${profile.token}</tt:Name><tt:UseCount>1</tt:UseCount><tt:Encoding>${profile.encoding}</tt:Encoding>`
    + `<tt:Resolution><tt:Width>${profile.width}</tt:Width><tt:Height>${profile.height}</tt:Height></tt:Resolution>`
    + `<tt:RateControl ConstantBitRate="false"><tt:FrameRateLimit>${profile.fps}</tt:FrameRateLimit><tt:BitrateLimit>${profile.bitrate}</tt:BitrateLimit></tt:RateControl><tt:Quality>3</tt:Quality></tr2:VideoEncoder>${
      profile.audio
        ? `<tr2:AudioEncoder token="AE_${profile.token}"><tt:Name>AE</tt:Name><tt:UseCount>1</tt:UseCount><tt:Encoding>${audioEncoding}</tt:Encoding><tt:Bitrate>64</tt:Bitrate><tt:SampleRate>${profile.audio.sampleRate}</tt:SampleRate></tr2:AudioEncoder>`
        : ''
    }</tr2:Configurations></tr2:Profiles>`
}

/** An event as the fake camera sends it. */
export interface FakeEvent {
  /** Without a prefix, tns1: is put in front. */
  topic: string
  data?: Record<string, string>
  source?: Record<string, string>
  operation?: 'Initialized' | 'Changed' | 'Deleted'
}

export interface FakeDevice {
  /** The device service address, http://127.0.0.1:<port>/onvif/device_service. */
  address: string
  port: number
  requests: Array<FakeRequest>
  /** The camera's clock now. */
  now: () => Date
  /** Sends an event to every pull point, and keeps its state for SetSynchronizationPoint. */
  emit: (event: FakeEvent) => void
  /** The pull points open now. */
  pullPoints: () => number
  /** Forgets every pull point, as a camera does when it restarts. */
  restart: () => void
  close: () => Promise<void>
}

/** Milliseconds in an xs:duration such as PT1M or PT20S; undefined for anything else. */
function durationMs(text: string | undefined): number | undefined {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(text?.trim() ?? '')
  return match ? ((Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * 60 + Number(match[3] ?? 0)) * 1000 : undefined
}

function notification(event: FakeEvent, time: Date): string {
  const items = (list: Record<string, string> = {}): string => Object.entries(list).map(([name, value]) => `<tt:SimpleItem Name="${escapeXml(name)}" Value="${escapeXml(value)}"/>`).join('')
  const topic = event.topic.includes(':') ? event.topic : `tns1:${event.topic}`
  return `<wsnt:NotificationMessage><wsnt:Topic Dialect="http://www.onvif.org/ver10/tev/topicExpression/ConcreteSet">${escapeXml(topic)}</wsnt:Topic>`
    + `<wsnt:Message><tt:Message UtcTime="${time.toISOString()}" PropertyOperation="${event.operation ?? 'Changed'}"><tt:Source>${items(event.source ?? { VideoSourceConfigurationToken: 'VideoSource_1' })}</tt:Source>`
    + `<tt:Data>${items(event.data)}</tt:Data></tt:Message></wsnt:Message></wsnt:NotificationMessage>`
}

interface FakePullPoint {
  /** The camera's time at which it ends, in milliseconds. */
  ends: number
  queue: Array<FakeEvent & { time: Date }>
  /** Answers the PullMessages that waits, if one does. */
  wake?: () => void
}

/** Starts a pretend camera on 127.0.0.1. */
export async function startFakeDevice(options: FakeDeviceOptions = {}): Promise<FakeDevice> {
  const username = options.username ?? 'admin'
  const password = options.password ?? 'hunter2'
  const auth = options.auth ?? 'ws'
  const window = options.tokenWindowMs ?? 5 * 60_000
  const profiles = options.profiles ?? [MAIN_H264, SUB_H264]
  const media1 = options.media1 ?? true
  const requests: Array<FakeRequest> = []
  const nonces = new Set<string>()
  const now = (): Date => new Date(Date.now() + (options.clockSkewMs ?? 0))
  let port = 0
  const pullPoints = new Map<number, FakePullPoint>()
  let nextPullPoint = 1
  // The last event of each topic and source, for SetSynchronizationPoint.
  const states = new Map<string, FakeEvent>()
  const timers = new Set<NodeJS.Timeout>()
  const later = (ms: number, run: () => void): NodeJS.Timeout => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      run()
    }, ms)
    timers.add(timer)
    return timer
  }
  const pullPointOf = (path: string | undefined): FakePullPoint | undefined => {
    for (const [id, point] of pullPoints) {
      if (point.ends <= now().getTime()) {
        pullPoints.delete(id)
      }
    }
    return pullPoints.get(Number(/[?&]Idx=(\d+)/.exec(path ?? '')?.[1]))
  }
  const deliver = (point: FakePullPoint, event: FakeEvent): void => {
    point.queue.push({ ...event, time: now() })
    point.wake?.()
  }

  const wsValid = (xml: string): boolean => {
    const user = element(xml, 'Username')
    const digest = element(xml, 'Password')
    const nonce = element(xml, 'Nonce')
    const created = element(xml, 'Created')
    if (user !== username || !digest || !nonce || !created || !created.endsWith('Z')) {
      return false
    }
    if (Math.abs(Date.parse(created) - now().getTime()) > window) {
      return false
    }
    const expected = createHash('sha1').update(Buffer.concat([Buffer.from(nonce, 'base64'), Buffer.from(created), Buffer.from(password)])).digest('base64')
    return expected === digest
  }

  const digestValid = (header: string | undefined, method: string, uri: string): boolean => {
    if (!header || !/^Digest\s/i.test(header)) {
      return false
    }
    const parts = digestParts(header)
    if (parts.username !== username || !parts.nonce || !nonces.has(parts.nonce)) {
      return false
    }
    const ha1 = md5(`${username}:${parts.realm}:${password}`)
    const ha2 = md5(`${method}:${parts.uri ?? uri}`)
    const expected = parts.qop
      ? md5(`${ha1}:${parts.nonce}:${parts.nc}:${parts.cnonce}:${parts.qop}:${ha2}`)
      : md5(`${ha1}:${parts.nonce}:${ha2}`)
    return expected === parts.response
  }

  const host = (requestHost: string | undefined): string => options.reportedHost ?? (requestHost ?? `127.0.0.1:${port}`).replace(/:\d+$/, '')

  const answer = (operation: string, xml: string, requestHost: string | undefined, path?: string): string | undefined => {
    const base = `http://127.0.0.1:${port}`
    const find = (token: string | undefined): FakeProfile | undefined => profiles.find(profile => profile.token === token)
    const unknownPullPoint = fault('wsrf-rw:ResourceUnknownFault', 'No such subscription')
    switch (operation) {
      case 'GetServiceCapabilities': {
        if (!options.events || !/ver10\/events\/wsdl/.test(xml)) {
          return undefined
        }
        const max = options.maxPullPoints === undefined ? '' : ` MaxPullPoints="${options.maxPullPoints}"`
        return envelope(`<tev:GetServiceCapabilitiesResponse><tev:Capabilities WSSubscriptionPolicySupport="true" WSPullPointSupport="true" WSPausableSubscriptionManagerInterfaceSupport="false" MaxNotificationProducers="0"${max}/></tev:GetServiceCapabilitiesResponse>`)
      }
      case 'CreatePullPointSubscription': {
        if (!options.events) {
          return undefined
        }
        pullPointOf(undefined)
        if (options.maxPullPoints !== undefined && pullPoints.size >= options.maxPullPoints) {
          return fault('ter:TooManySubscriptions', 'Too many subscriptions')
        }
        const time = now()
        const id = nextPullPoint++
        const ends = time.getTime() + (options.grantedLifetimeMs ?? durationMs(element(xml, 'InitialTerminationTime')) ?? 60_000)
        pullPoints.set(id, { ends, queue: [] })
        return envelope(`<tev:CreatePullPointSubscriptionResponse><tev:SubscriptionReference><wsa:Address>${options.pullPointHost ? base.replace('127.0.0.1', options.pullPointHost) : base}/onvif/Subscription?Idx=${id}</wsa:Address></tev:SubscriptionReference>`
          + `<wsnt:CurrentTime>${time.toISOString()}</wsnt:CurrentTime><wsnt:TerminationTime>${new Date(ends).toISOString()}</wsnt:TerminationTime></tev:CreatePullPointSubscriptionResponse>`)
      }
      case 'Renew': {
        const point = pullPointOf(path)
        if (!point) {
          return unknownPullPoint
        }
        const time = now()
        point.ends = time.getTime() + (options.grantedLifetimeMs ?? durationMs(element(xml, 'TerminationTime')) ?? 60_000)
        return envelope(`<wsnt:RenewResponse><wsnt:TerminationTime>${new Date(point.ends).toISOString()}</wsnt:TerminationTime><wsnt:CurrentTime>${time.toISOString()}</wsnt:CurrentTime></wsnt:RenewResponse>`)
      }
      case 'Unsubscribe': {
        const id = Number(/[?&]Idx=(\d+)/.exec(path ?? '')?.[1])
        if (!pullPointOf(path)) {
          return unknownPullPoint
        }
        pullPoints.delete(id)
        return envelope('<wsnt:UnsubscribeResponse/>')
      }
      case 'SetSynchronizationPoint': {
        const point = pullPointOf(path)
        if (!point) {
          return unknownPullPoint
        }
        for (const state of states.values()) {
          deliver(point, { ...state, operation: 'Initialized' })
        }
        return envelope('<tev:SetSynchronizationPointResponse/>')
      }
      case 'GetSystemDateAndTime': {
        const time = now()
        return envelope(`<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:DateTimeType>NTP</tt:DateTimeType><tt:DaylightSavings>false</tt:DaylightSavings>`
          + `<tt:TimeZone><tt:TZ>UTC</tt:TZ></tt:TimeZone><tt:UTCDateTime><tt:Time><tt:Hour>${time.getUTCHours()}</tt:Hour><tt:Minute>${time.getUTCMinutes()}</tt:Minute><tt:Second>${time.getUTCSeconds()}</tt:Second></tt:Time>`
          + `<tt:Date><tt:Year>${time.getUTCFullYear()}</tt:Year><tt:Month>${time.getUTCMonth() + 1}</tt:Month><tt:Day>${time.getUTCDate()}</tt:Day></tt:Date></tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>`)
      }
      case 'GetDeviceInformation': {
        const info = { Manufacturer: 'Acme', Model: 'Cam 1000', FirmwareVersion: 'V5.7.3 build 230512', SerialNumber: 'ACME0001', HardwareId: '88', ...options.info }
        return envelope(`<tds:GetDeviceInformationResponse>${Object.entries(info).map(([key, value]) => `<tds:${key}>${escapeXml(value)}</tds:${key}>`).join('')}</tds:GetDeviceInformationResponse>`)
      }
      case 'GetServices': {
        if (options.noGetServices) {
          return undefined
        }
        const service = (namespace: string, path: string): string => `<tds:Service><tds:Namespace>${namespace}</tds:Namespace><tds:XAddr>${base}${path}</tds:XAddr><tds:Version><tt:Major>2</tt:Major><tt:Minor>60</tt:Minor></tds:Version></tds:Service>`
        return envelope(`<tds:GetServicesResponse>${[
          service('http://www.onvif.org/ver10/device/wsdl', '/onvif/device_service'),
          media1 ? service('http://www.onvif.org/ver10/media/wsdl', '/onvif/Media') : '',
          options.media2 ? service('http://www.onvif.org/ver20/media/wsdl', '/onvif/Media2') : '',
          options.events ? service('http://www.onvif.org/ver10/events/wsdl', '/onvif/Events') : '',
        ].join('')}</tds:GetServicesResponse>`)
      }
      case 'GetCapabilities':
        return envelope(`<tds:GetCapabilitiesResponse><tds:Capabilities><tt:Device><tt:XAddr>${base}/onvif/device_service</tt:XAddr></tt:Device>`
          + `${options.events ? `<tt:Events><tt:XAddr>${base}/onvif/Events</tt:XAddr><tt:WSSubscriptionPolicySupport>true</tt:WSSubscriptionPolicySupport><tt:WSPullPointSupport>true</tt:WSPullPointSupport><tt:WSPausableSubscriptionManagerInterfaceSupport>false</tt:WSPausableSubscriptionManagerInterfaceSupport></tt:Events>` : ''}`
          + `${media1 ? `<tt:Media><tt:XAddr>${base}/onvif/Media</tt:XAddr><tt:StreamingCapabilities><tt:RTPMulticast>false</tt:RTPMulticast><tt:RTP_TCP>true</tt:RTP_TCP><tt:RTP_RTSP_TCP>true</tt:RTP_RTSP_TCP></tt:StreamingCapabilities></tt:Media>` : ''}`
          + `</tds:Capabilities></tds:GetCapabilitiesResponse>`)
      case 'GetProfiles': {
        const list = options.noVideo ? [] : profiles
        if (/ver20\/media/.test(xml)) {
          return envelope(`<tr2:GetProfilesResponse>${list.map(profile2).join('')}</tr2:GetProfilesResponse>`)
        }
        // A camera on the standard's Media1 can only list what it can name.
        return envelope(`<trt:GetProfilesResponse>${list.filter(profile => profile.encoding !== 'H265').map(profile1).join('')}</trt:GetProfilesResponse>`)
      }
      case 'GetStreamUri': {
        const profile = find(element(xml, 'ProfileToken'))
        if (!profile) {
          return fault('ter:InvalidArgVal/ter:NoProfile', 'No such profile')
        }
        const uri = escapeXml(`rtsp://${host(requestHost)}:${options.rtspPort ?? 554}${profile.path}?transportmode=unicast&profile=${profile.token}`)
        if (/ver20\/media/.test(xml)) {
          return envelope(`<tr2:GetStreamUriResponse><tr2:Uri>${uri}</tr2:Uri></tr2:GetStreamUriResponse>`)
        }
        return envelope(`<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>${uri}</tt:Uri><tt:InvalidAfterConnect>false</tt:InvalidAfterConnect><tt:InvalidAfterReboot>false</tt:InvalidAfterReboot><tt:Timeout>PT60S</tt:Timeout></trt:MediaUri></trt:GetStreamUriResponse>`)
      }
      case 'GetSnapshotUri': {
        if (!options.snapshot) {
          return fault('ter:ActionNotSupported', 'No snapshot')
        }
        const profile = find(element(xml, 'ProfileToken'))
        const uri = `http://${host(requestHost)}${options.snapshotPort ? `:${options.snapshotPort}` : ''}/onvif/snapshot?channel=${profile?.token ?? ''}`
        if (/ver20\/media/.test(xml)) {
          return envelope(`<tr2:GetSnapshotUriResponse><tr2:Uri>${escapeXml(uri)}</tr2:Uri></tr2:GetSnapshotUriResponse>`)
        }
        return envelope(`<trt:GetSnapshotUriResponse><trt:MediaUri><tt:Uri>${escapeXml(uri)}</tt:Uri><tt:InvalidAfterConnect>false</tt:InvalidAfterConnect><tt:InvalidAfterReboot>false</tt:InvalidAfterReboot><tt:Timeout>PT60S</tt:Timeout></trt:MediaUri></trt:GetSnapshotUriResponse>`)
      }
      case 'GetEventProperties': {
        if (!options.events) {
          return undefined
        }
        // The topic set as a tree, one element per level, the way cameras send it.
        const tree = (topics: Array<Array<string>>): string => {
          const groups = new Map<string, Array<Array<string>>>()
          for (const [head, ...rest] of topics) {
            groups.set(head!, [...(groups.get(head!) ?? []), rest])
          }
          return [...groups].map(([name, rest]) => {
            const leaf = rest.every(parts => parts.length === 0)
            const prefix = name.startsWith('tns1:') ? '' : 'tns1:'
            const inner = leaf ? '<tt:MessageDescription IsProperty="true"><tt:Data><tt:SimpleItemDescription Name="State" Type="xs:boolean"/></tt:Data></tt:MessageDescription>' : tree(rest.filter(parts => parts.length > 0))
            return `<${prefix}${name}${leaf ? ' wstop:topic="true"' : ''}>${inner}</${prefix}${name}>`
          }).join('')
        }
        return envelope(`<tev:GetEventPropertiesResponse><tev:TopicNamespaceLocation>http://www.onvif.org/onvif/ver10/topics/topicns.xml</tev:TopicNamespaceLocation><wstop:FixedTopicSet>true</wstop:FixedTopicSet>`
          + `<wstop:TopicSet>${tree(options.events.map(topic => topic.split('/')))}</wstop:TopicSet><tev:TopicExpressionDialect>http://www.onvif.org/ver10/tev/topicExpression/ConcreteSet</tev:TopicExpressionDialect></tev:GetEventPropertiesResponse>`)
      }
      default:
        return undefined
    }
  }

  const server = createServer((request, response) => {
    const chunks: Array<Buffer> = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const xml = Buffer.concat(chunks).toString('utf8')
      const operation = /<(?:[\w-]+:)?Body[^>]*>\s*<(?:[\w-]+:)?(\w+)/.exec(xml)?.[1] ?? ''
      const wsSecurity = /<(?:[\w-]+:)?Security[\s>]/.test(xml)
      const authorization = request.headers.authorization
      const record: FakeRequest = { operation, path: request.url ?? '', wsSecurity, digest: /^Digest\s/i.test(authorization ?? ''), answered: false }
      requests.push(record)
      const send = (status: number, body: string, headers: Record<string, string> = {}): void => {
        if (!response.headersSent) {
          response.writeHead(status, { 'Content-Type': 'application/soap+xml; charset=utf-8', ...headers })
        }
        response.end(options.gsoap ? body.replace(/<(\/?)s:/g, '<$1SOAP-ENV:').replace(/xmlns:s=/g, 'xmlns:SOAP-ENV=').replace(/>s:Sender</g, '>SOAP-ENV:Sender<') : body)
      }
      if (options.notOnvif) {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.end('<!DOCTYPE html><html><body>Router login</body></html>')
        return
      }
      const open = operation === 'GetSystemDateAndTime' && !options.dateTimeNeedsAuth
      if (!open && auth !== 'none') {
        if (auth === 'ws') {
          if (!wsValid(xml)) {
            send(400, fault('ter:NotAuthorized', 'Sender not Authorized'))
            return
          }
        } else {
          const strictRefusal = auth === 'digest-strict' && wsSecurity
          if (strictRefusal || !digestValid(authorization, request.method ?? 'POST', request.url ?? '/')) {
            const nonce = randomBytes(12).toString('hex')
            nonces.add(nonce)
            response.writeHead(401, { 'WWW-Authenticate': `Digest realm="fake-camera", qop="auth", nonce="${nonce}", algorithm=MD5` })
            response.end()
            return
          }
        }
      }
      if (operation === 'PullMessages') {
        const point = pullPointOf(request.url)
        if (!point) {
          send(400, fault('wsrf-rw:ResourceUnknownFault', 'No such subscription'))
          return
        }
        const limit = Number(element(xml, 'MessageLimit')) || 100
        let waiting: NodeJS.Timeout | undefined
        let cut: NodeJS.Timeout | undefined
        const done = (): void => {
          clearTimeout(waiting)
          clearTimeout(cut)
          timers.delete(waiting!)
          timers.delete(cut!)
          point.wake = undefined
        }
        const reply = (): void => {
          done()
          const time = now()
          const batch = point.queue.splice(0, limit).map(event => notification(event, event.time)).join('')
          record.answered = true
          send(200, envelope(`<tev:PullMessagesResponse><tev:CurrentTime>${time.toISOString()}</tev:CurrentTime><tev:TerminationTime>${new Date(point.ends).toISOString()}</tev:TerminationTime>${batch}</tev:PullMessagesResponse>`))
        }
        if (point.queue.length > 0) {
          reply()
          return
        }
        if (options.pullHeadFirst) {
          response.writeHead(200, { 'Content-Type': 'application/soap+xml; charset=utf-8' })
          response.flushHeaders()
        }
        point.wake = reply
        waiting = later(durationMs(element(xml, 'Timeout')) ?? 10_000, reply)
        if (options.cutPullsAfterMs !== undefined) {
          cut = later(options.cutPullsAfterMs, () => {
            done()
            request.socket.destroy()
          })
        }
        response.on('close', done)
        return
      }
      const body = answer(operation, xml, request.headers.host, request.url)
      if (body === undefined) {
        send(400, fault('ter:ActionNotSupported', `${operation} is not supported`))
        return
      }
      record.answered = !body.includes('<s:Fault>')
      send(record.answered ? 200 : 400, body)
    })
  })
  await new Promise<void>(resolve => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  return {
    address: `http://127.0.0.1:${port}/onvif/device_service`,
    port,
    requests,
    now,
    emit: (event) => {
      states.set(`${event.topic} ${JSON.stringify(event.source ?? {})}`, event)
      pullPointOf(undefined)
      for (const point of pullPoints.values()) {
        deliver(point, event)
      }
    },
    pullPoints: () => {
      pullPointOf(undefined)
      return pullPoints.size
    },
    restart: () => pullPoints.clear(),
    close: () => new Promise<void>((resolve) => {
      for (const timer of timers) {
        clearTimeout(timer)
      }
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

export interface FakeResponder {
  port: number
  /** The Probes it was sent, as text. */
  probes: Array<string>
  close: () => Promise<void>
}

/**
 * Answers WS-Discovery Probes on 127.0.0.1 with a ProbeMatch per given reply, each a function of
 * the Probe's MessageID; a reply that returns undefined stays silent for that Probe.
 */
export async function startFakeResponder(replies: Array<(messageId: string, probe: string) => string | undefined>): Promise<FakeResponder> {
  const socket = createSocket('udp4')
  const probes: Array<string> = []
  socket.on('message', (message, from) => {
    const probe = message.toString('utf8')
    probes.push(probe)
    const messageId = element(probe, 'MessageID') ?? ''
    for (const reply of replies) {
      const text = reply(messageId, probe)
      if (text !== undefined) {
        socket.send(Buffer.from(text), from.port, from.address)
      }
    }
  })
  await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', resolve))
  return {
    port: socket.address().port,
    probes,
    close: () => new Promise<void>(resolve => socket.close(() => resolve())),
  }
}
