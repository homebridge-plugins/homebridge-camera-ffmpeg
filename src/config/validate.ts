/**
 * What is wrong with a camera's settings, as the plugin sees it when Homebridge starts. The plugin
 * logs these and the settings page shows them, so both judge a config by the same rules.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import { splitArgs } from '../ffmpeg/splitArgs.js'
import { softwareVideoFilters } from '../ffmpeg/videoFilters.js'
import { talkbackRoute } from './talkback.js'

export type CameraIssueCode
  = | 'nameMissing'
    | 'videoConfigMissing'
    | 'sourceMissing'
    | 'sourceWithoutInput'
    | 'stillImageWithoutInput'
    | 'videoFilterWithCopy'
    | 'acodecUnsupported'
    | 'recordingWithoutTrigger'
    | 'prebufferWithoutRecording'
    | 'recordingCopyWithoutRecording'
    | 'recordingCopyWithFilter'
    | 'nameDuplicate'
    | 'onvifNotObject'
    | 'onvifAddressInvalid'
    | 'onvifEventsWithoutTrigger'
    | 'onvifMotionEndUnknown'
    | 'onvifMotionHoldInvalid'
    | 'onvifMotionJoinInvalid'
    | 'onvifTopicsInvalid'
    | 'talkbackIgnored'
    | 'talkbackTypeUnknown'
    | 'talkbackUnusable'

export interface CameraIssue {
  code: CameraIssueCode
  /** The plugin leaves a camera with this issue out of HomeKit. */
  skipsCamera: boolean
  /** The value the issue is about, where that helps. */
  detail?: string
}

export interface CheckedCamera {
  /** The name the plugin uses: the camera's own, or the one it gives a camera without a name. */
  name: string
  issues: Array<CameraIssue>
}

/** The audio codecs the plugin can send to HomeKit. */
export const LIVE_AUDIO_CODECS = ['libfdk_aac', 'libopus', 'opus']

const PLAIN_HTTP_ADDRESS = /^https?:\/\/\S+$/

/** What ends ONVIF motion. */
export const ONVIF_MOTION_ENDS = ['auto', 'camera', 'timer']

function section(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function hasInput(source: unknown): boolean {
  return typeof source === 'string' && splitArgs(source).includes('-i')
}

/** Checks one camera's own settings. Names are checked across cameras, in `checkCameras`. */
export function checkCamera(camera: unknown): Array<CameraIssue> {
  const issues: Array<CameraIssue> = []
  const warn = (code: CameraIssueCode, detail?: string): void => {
    issues.push(detail === undefined ? { code, skipsCamera: false } : { code, skipsCamera: false, detail })
  }
  const { videoConfig, motion, doorbell, homekitForm } = section(camera)
  if (!videoConfig) {
    return [{ code: 'videoConfigMissing', skipsCamera: true }]
  }
  const video = section(videoConfig)
  if (!video.source || typeof video.source !== 'string') {
    issues.push({ code: 'sourceMissing', skipsCamera: true })
  } else if (!hasInput(video.source)) {
    warn('sourceWithoutInput')
  }
  if (video.stillImageSource) {
    // A plain http or https address is downloaded as it is and needs no -i.
    const plainAddress = typeof video.stillImageSource === 'string' && PLAIN_HTTP_ADDRESS.test(video.stillImageSource.trim())
    if (!plainAddress && !hasInput(video.stillImageSource)) {
      warn('stillImageWithoutInput')
    }
  }
  if (video.vcodec === 'copy' && video.videoFilter) {
    warn('videoFilterWithCopy')
  }
  if (video.acodec && !LIVE_AUDIO_CODECS.includes(video.acodec as string)) {
    warn('acodecUnsupported', String(video.acodec))
  }
  if (video.recording && !motion && !doorbell) {
    warn('recordingWithoutTrigger')
  }
  if (video.prebuffer && !video.recording) {
    warn('prebufferWithoutRecording')
  }
  if (video.recordingCopy === true && !video.recording) {
    warn('recordingCopyWithoutRecording')
  } else if (video.recordingCopy === true && homekitForm !== 'modern' && typeof video.videoFilter === 'string' && softwareVideoFilters(video.videoFilter)) {
    warn('recordingCopyWithFilter')
  }
  issues.push(...checkOnvif(camera))
  issues.push(...checkTalkback(camera))
  return issues
}

/**
 * Checks how the camera talks back. Neither keeps the camera from streaming: talking back is off
 * when its settings cannot be used.
 */
function checkTalkback(camera: unknown): Array<CameraIssue> {
  const route = talkbackRoute(camera)
  if (route.way === 'ffmpeg' && route.ignored) {
    return [{ code: 'talkbackIgnored', skipsCamera: false }]
  }
  if (route.way !== 'unusable') {
    return []
  }
  return route.problem === 'unknown-type'
    ? [{ code: 'talkbackTypeUnknown', skipsCamera: false, detail: route.type }]
    : [{ code: 'talkbackUnusable', skipsCamera: false, detail: route.problem }]
}

function isTopicList(value: unknown): boolean {
  return Array.isArray(value) && value.every(rule => typeof rule === 'object' && rule !== null && typeof (rule as Record<string, unknown>).topic === 'string' && (rule as Record<string, unknown>).topic !== '')
}

/**
 * Checks a camera's ONVIF link. None of it keeps the camera from streaming, which needs only
 * videoConfig: a link that cannot work leaves the camera as it would be without one.
 */
function checkOnvif(camera: unknown): Array<CameraIssue> {
  const { onvif, motion, doorbell } = section(camera)
  if (onvif === undefined) {
    return []
  }
  if (typeof onvif !== 'object' || onvif === null || Array.isArray(onvif)) {
    return [{ code: 'onvifNotObject', skipsCamera: false }]
  }
  const issues: Array<CameraIssue> = []
  const link = onvif as Record<string, unknown>
  // The Homebridge UI's classic form writes `events: false` into the block of every camera. A
  // block without an address that asks for no events links nothing, and is nothing to warn about.
  if (link.address === undefined || link.address === '') {
    if (link.events === true) {
      issues.push({ code: 'onvifAddressInvalid', skipsCamera: false })
    }
  } else if (typeof link.address !== 'string' || !PLAIN_HTTP_ADDRESS.test(link.address.trim())) {
    issues.push({ code: 'onvifAddressInvalid', skipsCamera: false })
  }
  if (link.events === true && !motion && !doorbell) {
    issues.push({ code: 'onvifEventsWithoutTrigger', skipsCamera: false })
  }
  const onvifMotion = section(link.motion)
  if (onvifMotion.end !== undefined && !ONVIF_MOTION_ENDS.includes(onvifMotion.end as string)) {
    issues.push({ code: 'onvifMotionEndUnknown', skipsCamera: false, detail: String(onvifMotion.end) })
  }
  if (onvifMotion.hold !== undefined && !(typeof onvifMotion.hold === 'number' && Number.isFinite(onvifMotion.hold) && onvifMotion.hold > 0)) {
    issues.push({ code: 'onvifMotionHoldInvalid', skipsCamera: false, detail: String(onvifMotion.hold) })
  }
  if (onvifMotion.join !== undefined && !(typeof onvifMotion.join === 'number' && Number.isFinite(onvifMotion.join) && onvifMotion.join >= 0)) {
    issues.push({ code: 'onvifMotionJoinInvalid', skipsCamera: false, detail: String(onvifMotion.join) })
  }
  for (const kind of ['motion', 'doorbell']) {
    const topics = section(link[kind]).topics
    if (topics !== undefined && !isTopicList(topics)) {
      issues.push({ code: 'onvifTopicsInvalid', skipsCamera: false, detail: `onvif.${kind}.topics` })
    }
  }
  return issues
}

/**
 * Checks the camera list in the order of the config, as the plugin does at start-up: a camera
 * without a name is named after its place among the cameras that work, and of two cameras with
 * one name only the first is used, because HomeKit tells cameras apart by name.
 */
export function checkCameras(cameras: ReadonlyArray<unknown>): Array<CheckedCamera> {
  const used = new Set<string>()
  return cameras.map((camera) => {
    const issues: Array<CameraIssue> = []
    let name = section(camera).name as string
    if (!name) {
      name = `Camera ${used.size + 1}`
      issues.push({ code: 'nameMissing', skipsCamera: false, detail: name })
    }
    issues.push(...checkCamera(camera))
    if (!issues.some(issue => issue.skipsCamera)) {
      if (used.has(String(name))) {
        issues.push({ code: 'nameDuplicate', skipsCamera: true })
      } else {
        used.add(String(name))
      }
    }
    return { name, issues }
  })
}
