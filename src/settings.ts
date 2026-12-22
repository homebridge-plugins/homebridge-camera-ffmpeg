import type { Buffer } from 'node:buffer'

import type { PlatformAccessory, PlatformIdentifier, PlatformName, SRTPCryptoSuites } from 'homebridge'
import type { Type } from 'pick-port'

import type { HomekitForm, TierSettings } from './config/modernForm.js'
import type { TalkbackSettings } from './config/talkback.js'
import type { FfmpegRun } from './ffmpegRunner.js'
import type { OnvifTopicRule } from './onvif/topics.js'

import { readFileSync } from 'node:fs'

import ffmpegForHomebridge from 'ffmpeg-for-homebridge'

export const PLUGIN_NAME = '@homebridge-plugins/homebridge-camera-ffmpeg'

export const PLATFORM_NAME = 'Camera-ffmpeg'

// The FFmpeg that ffmpeg-for-homebridge installed, or undefined when its install script did not
// download it, which npm 12 and later skip unless they are allowed to run it.
export const bundledFfmpeg: string | undefined = ffmpegForHomebridge || undefined

// The FFmpeg that ffmpeg-for-homebridge installed, or the one on the PATH where it has none.
export const ffmpegPathString: string = bundledFfmpeg || 'ffmpeg'

/**
 * What the log says at start-up when the plugin runs the FFmpeg on the PATH because the one that
 * comes with it is missing; nothing when another FFmpeg is set up (videoProcessor).
 */
export function missingBundledFfmpegNotice(bundled: string | undefined, videoProcessor: string | undefined): string | undefined {
  if (bundled || videoProcessor) {
    return undefined
  }
  return 'The FFmpeg that comes with the plugin (ffmpeg-for-homebridge) is not installed, so the ffmpeg on the PATH is used, '
    + 'which may lack the AAC-ELD encoder (libfdk_aac) that live audio uses by default. An install script downloads it, which npm 12 and later '
    + 'skip unless it is allowed: add "allowScripts": { "ffmpeg-for-homebridge": true } to the package.json in the Homebridge storage folder, '
    + 'then reinstall the plugin.'
}

// Kept here for the modules that import them from settings; they live in ffmpeg/args.ts.
export { softwareVideoFilters, withInputOptions } from './ffmpeg/args.js'

export const PREBUFFER_LENGTH = 4000
export const FRAGMENTS_LENGTH = 4000

export interface MqttAction {
  accessory: PlatformAccessory
  active: boolean
  doorbell: boolean
}
export interface AutomationReturn {
  error: boolean
  message: string
  cooldownActive?: boolean
}
export interface FfmpegPlatformConfig {
  platform: PlatformName | PlatformIdentifier
  name?: string
  videoProcessor?: string
  mqtt?: string
  portmqtt?: number
  tlsmqtt?: boolean
  usermqtt?: string
  passmqtt?: string
  porthttp?: number
  localhttp?: boolean
  tokenhttp?: string
  cameras?: Array<CameraConfig>
}

export interface CameraConfig {
  name?: string
  manufacturer?: string
  model?: string
  serialNumber?: string
  firmwareRevision?: string
  motion?: boolean
  doorbell?: boolean
  switches?: boolean
  motionTimeout?: number
  motionDoorbell?: boolean
  ffmpegMotionDetection?: boolean
  ffmpegMotionSensitivity?: number
  mqtt?: MqttCameraConfig
  videoConfig?: VideoConfig
  onvif?: OnvifCameraConfig
  /**
   * The form the camera takes in HomeKit: `legacy`, the standard one, which works with every Apple
   * device, or `modern`, HomeKit's newer form for iOS 27, from `videoConfig.tiers`. Without it, or
   * with any other value, the standard one.
   */
  homekitForm?: HomekitForm
}

/**
 * A camera's ONVIF link, written by the settings page. The plugin streams from `videoConfig` either
 * way; this lets it follow the camera's events and lets the page read the stream addresses again.
 * Without it the camera works as it did before ONVIF.
 */
export interface OnvifCameraConfig {
  /** The device service address, such as http://192.168.1.21/onvif/device_service. */
  address?: string
  username?: string
  password?: string
  /** The camera's endpoint ID from a network search, to find it again at another address. */
  deviceId?: string
  /** The profile tokens of the streams in `source` and `subSource`. */
  profile?: string
  subProfile?: string
  /**
   * Leaves out the snapshot address the camera gives through ONVIF, which a camera without
   * `stillImageSource` otherwise takes its snapshots from: for a camera whose own picture is wrong.
   */
  ignoreSnapshot?: boolean
  /** Trigger motion and the doorbell from the camera's events. */
  events?: boolean
  motion?: {
    /** The events that mean motion; without them, the built-in rules. */
    topics?: Array<OnvifTopicRule>
    /** What ends motion: `auto` (the default), the camera's own end events, or a timer. */
    end?: 'auto' | 'camera' | 'timer'
    /** Seconds motion stays on after the last motion event, when that ends it; 30 by default. */
    hold?: number
  }
  doorbell?: {
    /** The events that mean a press; without them, the built-in rules. */
    topics?: Array<OnvifTopicRule>
  }
}

export type { HomekitForm, TierSettings }
export type { OnvifTopicRule }
export type { TalkbackSettings }

export interface VideoConfig {
  source?: string
  subSource?: string
  stillImageSource?: string
  returnAudioTarget?: string
  /** Talking back through a kind of camera the plugin speaks to itself; returnAudioTarget wins over it. */
  talkback?: TalkbackSettings
  maxStreams?: number
  maxWidth?: number
  maxHeight?: number
  maxFPS?: number
  maxBitrate?: number
  forceMax?: boolean
  vcodec?: string
  acodec?: string
  packetSize?: number
  videoFilter?: string
  encoderOptions?: string
  mapvideo?: string
  mapaudio?: string
  audio?: boolean
  debug?: boolean
  debugReturn?: boolean
  recording?: boolean
  /** Records the camera's own H.264 without converting it, where it fits what HomeKit asks for. */
  recordingCopy?: boolean
  prebuffer?: boolean
  /** The tiers a camera in HomeKit's newer form offers, written by the settings page from its probe. */
  tiers?: Array<TierSettings>
}

export interface MqttCameraConfig {
  motionTopic?: string
  motionMessage?: string
  motionMessageRegExp?: string
  motionResetTopic?: string
  motionResetMessage?: string
  motionResetMessageRegExp?: string
  doorbellTopic?: string
  doorbellMessage?: string
  doorbellMessageRegExp?: string
  streamTopic?: string
}
export interface FfmpegProgress {
  frame: number
  fps: number
  stream_q: number
  bitrate: number
  total_size: number
  out_time_us: number
  out_time: string
  dup_frames: number
  drop_frames: number
  speed: number
  progress: string
}
export interface PrebufferFmp4 {
  atom: MP4Atom
  time: number
}

export interface Mp4Session {
  process: FfmpegRun
}

export interface SessionInfo {
  address: string // address of the HAP controller
  ipv6: boolean

  videoPort: number
  videoReturnPort: number
  videoCryptoSuite: SRTPCryptoSuites // should be saved if multiple suites are supported
  videoSRTP: Buffer // key and salt concatenated
  videoSSRC: number // rtp synchronisation source

  audioPort: number
  audioReturnPort: number
  audioCryptoSuite: SRTPCryptoSuites
  audioSRTP: Buffer
  audioSSRC: number
}

export interface ResolutionInfo {
  width: number
  height: number
  videoFilter?: string
  snapFilter?: string
  resizeFilter?: string
}

export interface MP4Atom {
  header: Buffer
  length: number
  type: string
  data: Buffer
}

export interface PickPortOptions {
  type: Type
  ip?: string
  minPort?: number
  maxPort?: number
  reserveTimeout?: number
}

export function getVersion() {
  const json = JSON.parse(
    readFileSync(
      new URL('../package.json', import.meta.url),
      'utf-8',
    ),
  )
  const version = json.version
  return version
}
