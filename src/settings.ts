import type { Buffer } from 'node:buffer'

import type { PlatformAccessory, PlatformIdentifier, PlatformName, SRTPCryptoSuites } from 'homebridge'
import type { Type } from 'pick-port'

import type { FfmpegRun } from './ffmpegRunner.js'

import { readFileSync } from 'node:fs'

import ffmpegForHomebridge from 'ffmpeg-for-homebridge'

export const PLUGIN_NAME = '@homebridge-plugins/homebridge-camera-ffmpeg'

export const PLATFORM_NAME = 'Camera-ffmpeg'

// The FFmpeg that ffmpeg-for-homebridge installed, or the one on the PATH where it has none.
export const ffmpegPathString: string = ffmpegForHomebridge || 'ffmpeg'

// Filters that need frames in GPU memory, which software decoding and encoding cannot give them.
const HARDWARE_FILTER = /hwupload|hwmap|hwdownload|_vaapi|_qsv|vpp_|_cuda|_npp|_opencl|_vulkan/

/**
 * The user's source with options for its first input placed before that input's -i. The source
 * stays at the start of the command line, because a videoProcessor script may read its first
 * argument, as the Raspberry Pi libcamera example does. A source without -i gets none of them.
 */
export function withInputOptions(sourceArgs: Array<string>, options: Array<string>): Array<string> {
  const input = sourceArgs.indexOf('-i')
  return input < 0 ? sourceArgs : [...sourceArgs.slice(0, input), ...options, ...sourceArgs.slice(input)]
}

/**
 * The user's videoFilter for a picture decoded and encoded in software, as for snapshots and
 * recordings: without 'none', and empty when it holds GPU filters, which would fail there.
 */
export function softwareVideoFilters(videoFilter?: string): string {
  const filters = (videoFilter ?? '').split(',').filter(filter => filter.length > 0 && filter !== 'none').join(',')
  return HARDWARE_FILTER.test(filters) ? '' : filters
}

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
}

export interface VideoConfig {
  source?: string
  subSource?: string
  stillImageSource?: string
  returnAudioTarget?: string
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
  prebuffer?: boolean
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
