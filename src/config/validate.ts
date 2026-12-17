/**
 * What is wrong with a camera's settings, as the plugin sees it when Homebridge starts. The plugin
 * logs these and the settings page shows them, so both judge a config by the same rules.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import { splitArgs } from '../ffmpeg/splitArgs.js'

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
    | 'nameDuplicate'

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
  const { videoConfig, motion, doorbell } = section(camera)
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
