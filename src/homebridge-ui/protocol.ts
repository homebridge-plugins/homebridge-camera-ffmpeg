/**
 * What the settings page and its server say to each other about a preview, a snapshot and ONVIF.
 * The page asks with requests (`homebridge.request(path, body)`); the server answers them and sends
 * the pictures, sound and figures as `preview` events (`pushEvent`), and the progress of an ONVIF
 * search or sign-in as `onvif` events. Both carry JSON only, so media is base64.
 *
 * Types and constants only: both sides import this file.
 */
import type { CameraStatus } from '../cameraStatusTypes.js'
import type { TalkbackSettings, TalkbackType } from '../config/talkback.js'
import type { Progress, StreamReport } from '../ffmpeg/probeTypes.js'
import type { DiscoveredDevice, OnvifFailureKind, OnvifSession, OnvifStep } from '../onvif/client.js'
import type { CameraEventMessage } from '../onvif/match.js'

/** What the preview runs: the whole HomeKit live view, or only a read of the camera's stream. */
export type PreviewMode = 'homekit' | 'camera'

/** The Apple devices a preview can stand in for. */
export type PreviewSimulation = 'phone' | 'away' | 'small' | 'watch'

/**
 * The Apple devices a preview can stand in for, with what they ask a live view for. The phone and
 * the away values come from HomeKit's requests in users' logs. The other two take the size HomeKit
 * offers for them and the away bitrate; they are still to be checked against a real device.
 */
export const PREVIEW_SIMULATIONS = {
  /** iPhone or iPad at home, on Wi-Fi. */
  phone: { width: 1920, height: 1080, fps: 30, maxBitrate: 802 },
  /** iPhone or iPad away from home, through a home hub. */
  away: { width: 1280, height: 720, fps: 30, maxBitrate: 299 },
  /** A small view, such as a camera tile or a notification. */
  small: { width: 640, height: 360, fps: 30, maxBitrate: 299 },
  /** Apple Watch. */
  watch: { width: 320, height: 240, fps: 15, maxBitrate: 299 },
} as const satisfies Record<PreviewSimulation, { width: number, height: number, fps: number, maxBitrate: number }>

/**
 * How the video reaches the browser. Each player asks for the one it plays: H.264 Annex B is what
 * WebCodecs decoders take, and H.265 Annex B the same for a camera whose H.265 video is passed
 * through; `fmp4` is the same video in fragmented MP4, one picture a fragment, for the Built-in
 * player's media element; `jpeg` is pictures FFmpeg makes from the video, ten a second, for the
 * Compatibility view, which needs no decoder in the browser. A player that needs another adds its
 * format here and its output in previewVideoOutput() in ffmpeg/preview.ts.
 */
export type PreviewStreamFormat = 'h264' | 'h265' | 'fmp4' | 'jpeg'

/** The name of the server's events about a preview. */
export const PREVIEW_EVENT = 'preview'

export const PREVIEW_PATHS = {
  start: '/preview/start',
  /** Every second while a preview runs: what the page has shown. It also keeps the preview alive. */
  ack: '/preview/ack',
  extend: '/preview/extend',
  stop: '/preview/stop',
} as const

/** How each camera is doing, as the running plugin last wrote it; no `status` when that is not known. */
export const CAMERA_STATUS_PATH = '/cameraStatus'

export interface CameraStatusAnswer {
  status?: { startedAt: string, cameras: Record<string, CameraStatus> }
}

/** Test Snapshot: the camera's snapshot, taken as the plugin takes it for HomeKit. */
export const SNAPSHOT_TEST_PATH = '/snapshot/test'

/** The version and encoders of an FFmpeg, for Plugin Settings. */
export const FFMPEG_INFO_PATH = '/ffmpeg/info'

export interface FfmpegInfoBody {
  /** The draft's videoProcessor; empty or missing for the FFmpeg that comes with the plugin. */
  path?: string
}

export type FfmpegInfoAnswer
  = | { ok: true, path: string, bundled: boolean, version?: string, encoders: Array<string> }
  /** Nothing answered at that path as FFmpeg would. */
    | { ok: false, path: string, bundled: boolean }

/** Test Connection: one connection to the MQTT broker, made as the plugin makes it. */
export const MQTT_TEST_PATH = '/mqtt/test'

/** The draft's MQTT settings, under the keys of the config. */
export interface MqttTestBody {
  mqtt?: string
  portmqtt?: number | string
  tlsmqtt?: boolean
  usermqtt?: string
  passmqtt?: string
}

/**
 * Why a connection failed: nothing listens there (`refused`), the name is unknown (`not-found`),
 * no answer in time (`timeout`), no route (`unreachable`), the broker refused the sign-in
 * (`auth`), TLS failed (`tls`), the broker hung up before it answered (`closed`), or other. Before
 * any connection: no broker address (`no-broker`), or a password without a user name (`no-username`).
 */
export type MqttFailureKind = 'no-broker' | 'no-username' | 'refused' | 'not-found' | 'timeout' | 'unreachable' | 'auth' | 'tls' | 'closed' | 'other'

export type MqttTestAnswer
  /** `host` is host:port, never a user name or password. */
  = | { ok: true, host: string }
    | { ok: false, host: string, kind: MqttFailureKind, message?: string }

/**
 * Send Test Motion, Ring Test Doorbell and Send to HomeKit: an event for the running plugin, sent the
 * way the saved config lets other devices send one. The page names only the camera and the event.
 */
export const TRIGGER_TEST_PATH = '/test/trigger'

export type TriggerKind = 'motion' | 'doorbell'

export interface TriggerTestBody {
  /** The camera's name as saved. */
  name: string
  kind: TriggerKind
}

/**
 * Why no event went: the saved config has no such camera (`no-camera`), neither Events over HTTP
 * nor an MQTT topic for this event (`no-channel`), or only an MQTT pattern, which says no message
 * (`pattern-only`); nothing answered on the HTTP port (`not-running`), not in time (`timeout`), the
 * plugin turned down the token (`token`) or the address (`forbidden`), the plugin answered with an
 * error (`plugin`, its message), the broker failed (`mqtt`), or other.
 */
export type TriggerFailureKind = 'no-camera' | 'no-channel' | 'pattern-only' | 'not-running' | 'timeout' | 'token' | 'forbidden' | 'plugin' | 'mqtt' | 'other'

export type TriggerTestAnswer
  /** The plugin's own answer, such as `Motion switched on.` */
  = | { ok: true, via: 'http', message: string }
  /** The broker took the message; whether the plugin got it, only HomeKit tells. */
    | { ok: true, via: 'mqtt', host: string, topic: string }
    | { ok: false, kind: Exclude<TriggerFailureKind, 'mqtt'>, port?: number, message?: string }
    | { ok: false, kind: 'mqtt', mqtt: MqttTestAnswer & { ok: false } }

/** Play Test Tone: a recorded voice through the draft's speaker output, as talking from the Home app sends sound. */
export const TEST_TONE_PATH = '/test/tone'

export interface TestToneBody {
  /** The draft's returnAudioTarget: FFmpeg output options. */
  returnAudioTarget?: string
  /**
   * The draft's talkback, for a camera the plugin talks to itself, with what its defaults come
   * from: the stream address in source, and the ONVIF link's sign-in.
   */
  talkback?: TalkbackSettings
  source?: string
  onvif?: { address?: string, username?: string, password?: string }
}

/**
 * Why no voice went out: no speaker output (`no-target`), another tone is playing (`busy`), FFmpeg could
 * not be started (`no-ffmpeg`), FFmpeg failed (`failed`, its last line), or it did not finish
 * (`timeout`). Through a camera the plugin talks to itself, which the answer's `speaker` names:
 * nothing answered (`unreachable`), the camera refused the sign-in (`auth`), it does not take
 * talk-back this way (`unsupported`), it did not answer in time (`timeout`), or the settings name
 * no camera to talk to (`no-speaker`, its message the TalkbackProblem). For `unreachable` and
 * `timeout`, the message is the host and port.
 */
export type TestToneFailureKind = 'no-target' | 'busy' | 'no-ffmpeg' | 'failed' | 'timeout' | 'unreachable' | 'auth' | 'unsupported' | 'no-speaker'

export type TestToneAnswer
  = | { ok: true }
    | { ok: false, kind: TestToneFailureKind, message?: string, speaker?: TalkbackType }

/**
 * How the snapshot came: downloaded from a picture address (`address`), by FFmpeg from
 * stillImageSource (`ffmpeg`), or as a frame of the video stream (`stream`).
 */
export type SnapshotFetchedBy = 'address' | 'onvif' | 'ffmpeg' | 'stream'

interface SnapshotTestCommon {
  /** From the start of the request to the last byte. */
  ms: number
  how: SnapshotFetchedBy
  /** Host and port, never a user name or password. */
  host?: string
  /** Why FFmpeg fetched a plain picture address: it is not the camera's snapshot, as the plugin then finds too. */
  handedOver?: string
  /** Why the camera's picture address, or the one it gives through ONVIF, was not used, for a frame of the video. */
  fellBack?: string
}

export type SnapshotTestAnswer
  = | SnapshotTestCommon & {
    ok: true
    /** How the camera was signed in to, when it asked. */
    auth?: 'basic' | 'digest'
    /** The picture, base64. */
    image: string
    type: string
    bytes: number
    width?: number
    height?: number
  }
  | SnapshotTestCommon & {
    ok: false
    error: string
    /** FFmpeg's last line, passwords hidden. */
    line?: string
  }

/** Sound the page can decode itself, from packets; the server sends PCM for anything else. */
export type SoundCodec = 'opus' | 'aac' | 'g711'

export interface PreviewStartBody {
  /** The camera's videoConfig as the page has it, saved or not. */
  videoConfig: Record<string, unknown>
  mode: PreviewMode
  simulate: PreviewSimulation
  /** The video format the page's player takes. */
  stream: PreviewStreamFormat
  sound: Array<SoundCodec>
}

export interface PreviewStarted {
  id: string
  /** How long the preview runs unless extended, and the most it can be extended to. */
  limitSeconds: number
  maxSeconds: number
  /** The video as the live view sends it; 0 means the camera's own value. */
  video: { vcodec: string, width: number, height: number, fps: number, bitrate: number }
}

export interface PreviewAckBody {
  id: string
  /** The number of the last picture the page showed. */
  shown: number
  /** The page cannot keep up: send only keyframes. */
  keyframesOnly?: boolean
}

export interface PreviewAckAnswer {
  /** False once the preview has ended, or for a preview that is not this server's. */
  running: boolean
  remainingSeconds: number
}

export interface PreviewIdBody {
  id: string
}

/**
 * Why a preview ended: the page asked (`stopped`), its time was up (`limit`), the page stopped
 * acknowledging pictures (`heartbeat`), another preview started in its place (`replaced`), FFmpeg
 * finished as at the end of a file (`finished`), or it failed.
 */
export type PreviewEndReason = 'stopped' | 'limit' | 'heartbeat' | 'replaced' | 'finished' | 'failed'

/**
 * Why a preview failed. `slow-browser`, `no-player` and `undecodable` are the page's own findings;
 * the server finds the others in FFmpeg's output.
 */
export type FailureKind
  = | 'ffmpeg-missing'
    | 'auth'
    | 'unreachable'
    | 'not-found'
    | 'busy'
    | 'encoder'
    | 'h265'
    | 'not-h264'
    | 'no-sound'
    | 'unreadable'
    | 'no-picture'
    | 'slow-browser'
    | 'no-player'
    | 'undecodable'
    | 'unknown'

export interface PreviewFailure {
  /** FFmpeg's exit, when it exited. */
  exit?: { code: number | null, signal: string | null, error?: string }
  /** No picture arrived in time; `connected` says whether FFmpeg had opened the camera's stream. */
  noPicture?: { connected: boolean, seconds: number }
  /** The last lines FFmpeg wrote, passwords hidden. */
  output: Array<string>
  kind?: FailureKind
  /** The line of FFmpeg's output that says it best. */
  line?: string
  /** The camera's address, as host:port, for `unreachable`. */
  host?: string
  /** The encoder FFmpeg lacks, for `encoder`. */
  encoder?: string
  /** What the camera sends instead of H.264, for `not-h264`. */
  codec?: string
  /** The FFmpeg that was not found, for `ffmpeg-missing`. */
  path?: string
}

/** How the sound arrives: as packets of a codec the page decodes, or as PCM. */
export type PreviewSoundFormat
  = | { codec: 'opus' | 'aac', config?: string, sampleRate?: number, channels?: number }
    | { codec: 'g711', law: 'mu' | 'a', sampleRate: number, channels: number }
    | { codec: 'pcm', sampleRate: number, channels: 1 }

export interface PreviewStats {
  progress?: Progress
  /** What FFmpeg found and made, once it says. */
  report?: StreamReport
  /** Milliseconds from the start to the first picture. */
  firstPictureMs?: number
  /** Pictures the server left out to catch up. */
  dropped: number
  /** Pictures sent. */
  sent: number
}

export type PreviewEvent
  /**
   * Part `i` of `of` of picture `n`: an H.264 or H.265 Annex B access unit, a fragment (moof and
   * mdat) for `fmp4`, the first with the init segment (ftyp and moov) before it, or a whole JPEG
   * for `jpeg`, where every picture is `key`. `at` is when the server sent it.
   */
  = | { id: string, t: 'video', n: number, key: boolean, i: number, of: number, at: number, data: string }
  /** The sound's format, before its first data. */
    | { id: string, t: 'sound-format', format: PreviewSoundFormat }
  /** Sound packets, each with its time in milliseconds. */
    | { id: string, t: 'sound', packets: Array<[number, string]> }
  /** 16-bit little-endian PCM. */
    | { id: string, t: 'pcm', data: string }
    | { id: string, t: 'stats', stats: PreviewStats }
    | { id: string, t: 'end', reason: PreviewEndReason, failure?: PreviewFailure }

// ONVIF: finding a camera, signing in, and reading its stream addresses. The server keeps nothing:
// each request carries what it needs from the page's draft, the password included, and no answer
// or event carries a password back.

export const ONVIF_PATHS = {
  /** Searches the network for four seconds; each camera also comes as an event as it answers. */
  search: '/onvif/search',
  stopSearch: '/onvif/search/stop',
  /** Checks a typed address. */
  check: '/onvif/check',
  /** Signs in and reads the camera's details and stream profiles; each step comes as an event. */
  connect: '/onvif/connect',
  /** Reads the stream and snapshot addresses of profiles. */
  addresses: '/onvif/addresses',
  /** Listens to a camera's events for the live event view; each batch comes as an event. */
  listen: '/onvif/events/listen',
  /** Keeps the listening going: without one for 15 seconds, it stops. */
  listenBeat: '/onvif/events/beat',
  /** Asks the camera to send its current states again. */
  listenSync: '/onvif/events/sync',
  listenStop: '/onvif/events/stop',
  /** Whether the running plugin found that a camera reports when motion stops. */
  motionEnd: '/onvif/events/motion-end',
  /** Takes that finding back, so the plugin starts over at the next motion. */
  motionEndReset: '/onvif/events/motion-end/reset',
} as const

/** The name of the server's events about ONVIF. */
export const ONVIF_EVENT = 'onvif'

export interface OnvifError {
  kind: OnvifFailureKind
  /** Says what went wrong in words the page can show; never holds a password. */
  message: string
}

export type OnvifAnswer<T> = ({ ok: true } & T) | { ok: false, error: OnvifError }

export interface OnvifSearchBody {
  /** Names this search in its events. */
  ticket: string
}

export type OnvifSearchAnswer = OnvifAnswer<{ devices: Array<DiscoveredDevice>, interfaces: number }>

export interface OnvifCheckBody {
  host: string
  port?: number
}

export type OnvifCheckAnswer = OnvifAnswer<{ address: string, clockOffsetMs?: number }>

/** Where a camera is and how to sign in to it. */
export interface OnvifTargetBody {
  /** The device service address. */
  address: string
  username?: string
  password?: string
}

export interface OnvifConnectBody extends OnvifTargetBody {
  /** Names this sign-in in its events. */
  ticket: string
}

export type OnvifConnectAnswer = OnvifAnswer<{
  session: OnvifSession
  /** The event topics the camera offers, without prefixes; empty without an event service. */
  eventTopics: Array<string>
}>

export interface OnvifAddressesBody extends OnvifTargetBody {
  /** The profiles whose stream addresses are wanted. */
  profiles: Array<string>
  /** The profile whose snapshot address is wanted, if any. */
  snapshot?: string
}

export type OnvifAddressesAnswer = OnvifAnswer<{
  /** Each profile's RTSP address, as the camera gives it: with no user name or password. */
  streams: Record<string, string>
  snapshot?: string
  /** The camera gave a snapshot address that is not on its host, as the plugin reads it: none is used. */
  unusableSnapshot?: boolean
}>

export interface OnvifListenBody extends OnvifTargetBody {
  ticket: string
  /** The saved config has the plugin listening to this camera's events. */
  pluginListens?: boolean
  /** Listen even though the camera may allow only one listener. */
  anyway?: boolean
}

export type OnvifListening
  = | { state: 'listening', topics: Array<string>, clockOffsetMs?: number }
    /** The camera says it allows fewer than two listeners at once, and the plugin is one. */
    | { state: 'confirm', maxPullPoints: number }
    | { state: 'no-events' }

export type OnvifListenAnswer = OnvifAnswer<OnvifListening>

export interface OnvifTicketBody {
  ticket: string
}

export interface OnvifMotionEndBody {
  /** The camera's name, as the plugin knows it. */
  name: string
}

/** Why listening ended. */
export type OnvifListenEnd = 'stopped' | 'limit' | 'heartbeat' | 'replaced' | 'failed'

/** An event that arrived, with the time it arrived at the server. */
export type ArrivedEvent = CameraEventMessage & { at: number }

export type OnvifEvent
  = | { ticket: string, t: 'found', device: DiscoveredDevice }
    | { ticket: string, t: 'step', step: OnvifStep }
    | { ticket: string, t: 'listening' }
    | { ticket: string, t: 'events', events: Array<ArrivedEvent> }
    /** The connection broke; the server tries again by itself. */
    | { ticket: string, t: 'lost', error: OnvifError }
    | { ticket: string, t: 'ended', reason: OnvifListenEnd, error?: OnvifError }
