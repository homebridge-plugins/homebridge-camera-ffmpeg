/**
 * The parts of an SDP (RFC 4566) that the ONVIF audio backchannel needs: each media section's
 * payload types, rtpmaps, direction and control. A camera with a backchannel lists it as an audio
 * section marked a=sendonly, from the client's side: the client sends and the camera receives.
 *
 * Plain text in, plain data out: no Node here.
 */
import type { TalkbackCodec } from '../talkback/sink.js'

export type SdpDirection = 'inactive' | 'recvonly' | 'sendonly' | 'sendrecv'

export interface SdpRtpmap {
  /** As the camera writes it, such as PCMU or G726-32. */
  encoding: string
  clockRate: number
  channels?: number
}

export interface SdpMedia {
  /** audio, video, application … */
  type: string
  /** The payload types of the m= line, in its order. */
  formats: Array<number>
  rtpmaps: Map<number, SdpRtpmap>
  /** Its own direction, or else the session's. */
  direction?: SdpDirection
  control?: string
}

export interface Sdp {
  /** The session's a=control: the address for PLAY and the rest. */
  control?: string
  media: Array<SdpMedia>
}

const DIRECTIONS = new Set<string>(['inactive', 'recvonly', 'sendonly', 'sendrecv'])

/** The static payload types of G.711 (RFC 3551), which need no rtpmap. */
const STATIC: Record<number, SdpRtpmap> = {
  0: { encoding: 'PCMU', clockRate: 8000 },
  8: { encoding: 'PCMA', clockRate: 8000 },
}

export function parseSdp(text: string): Sdp {
  const sdp: Sdp = { media: [] }
  let sessionDirection: SdpDirection | undefined
  let media: SdpMedia | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('m=')) {
      const [type = '', , , ...formats] = line.slice(2).split(/\s+/)
      media = { type: type.toLowerCase(), formats: formats.map(Number).filter(Number.isInteger), rtpmaps: new Map() }
      sdp.media.push(media)
      continue
    }
    if (!line.startsWith('a=')) {
      continue
    }
    const attribute = line.slice(2)
    const colon = attribute.indexOf(':')
    const name = (colon < 0 ? attribute : attribute.slice(0, colon)).trim().toLowerCase()
    const value = colon < 0 ? '' : attribute.slice(colon + 1).trim()
    if (DIRECTIONS.has(name)) {
      if (media) {
        media.direction = name as SdpDirection
      } else {
        sessionDirection = name as SdpDirection
      }
    } else if (name === 'control') {
      if (media) {
        media.control = value
      } else {
        sdp.control = value
      }
    } else if (name === 'rtpmap' && media) {
      const match = /^(\d+)\s+([^/\s]+)\/(\d+)(?:\/(\d+))?/.exec(value)
      if (match) {
        media.rtpmaps.set(Number(match[1]), { encoding: match[2]!, clockRate: Number(match[3]), channels: match[4] === undefined ? undefined : Number(match[4]) })
      }
    }
  }
  for (const section of sdp.media) {
    section.direction ??= sessionDirection
  }
  return sdp
}

/** The backchannel track to set up, in a codec the plugin sends. */
export interface BackchannelTrack {
  codec: TalkbackCodec
  payloadType: number
  sampleRate: 8000
  /** The track's a=control, as the camera wrote it. */
  control?: string
}

/**
 * Why a camera that answered the backchannel DESCRIBE still has no backchannel for the plugin:
 * - `no-sendonly-audio`: its SDP has no audio section that the client sends;
 * - `no-g711`: it takes audio back, but only in codecs other than G.711 at 8 kHz.
 */
export type NoBackchannel = 'no-g711' | 'no-sendonly-audio'

/** Each payload type of a section with its rtpmap, or the static one; those on the m= line first. */
function offers(media: SdpMedia): Array<[number, SdpRtpmap | undefined]> {
  const types = [...media.formats, ...[...media.rtpmaps.keys()].filter(type => !media.formats.includes(type))]
  return types.map(type => [type, media.rtpmaps.get(type) ?? STATIC[type]])
}

function g711(rtpmap: SdpRtpmap | undefined): TalkbackCodec | undefined {
  if (!rtpmap || rtpmap.clockRate !== 8000 || (rtpmap.channels ?? 1) !== 1) {
    return undefined
  }
  const encoding = rtpmap.encoding.toUpperCase()
  return encoding === 'PCMU' || encoding === 'PCMA' ? encoding : undefined
}

/**
 * The backchannel in a DESCRIBE's SDP: PCMU if any sendonly audio section offers it, else PCMA.
 * Otherwise why not, and the codecs it offers instead, as the camera names them.
 */
export function findBackchannel(sdp: Sdp): BackchannelTrack | { reason: NoBackchannel, codecs: Array<string> } {
  const sections = sdp.media.filter(media => media.type === 'audio' && media.direction === 'sendonly')
  if (sections.length === 0) {
    return { reason: 'no-sendonly-audio', codecs: [] }
  }
  for (const wanted of ['PCMU', 'PCMA'] satisfies Array<TalkbackCodec>) {
    for (const media of sections) {
      const offer = offers(media).find(([, rtpmap]) => g711(rtpmap) === wanted)
      if (offer) {
        return { codec: wanted, payloadType: offer[0], sampleRate: 8000, control: media.control }
      }
    }
  }
  // The camera's own words, cut to the characters a codec name has.
  const codecs = sections.flatMap(media => offers(media).map(([type, rtpmap]) => rtpmap ? `${rtpmap.encoding.replace(/[^\w.-]/g, '').slice(0, 24)}/${rtpmap.clockRate}` : `payload type ${type}`))
  return { reason: 'no-g711', codecs: [...new Set(codecs)] }
}
