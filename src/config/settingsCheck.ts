/**
 * What in a camera's settings needs a look, although the plugin uses the camera: what the plugin
 * warns about at start-up (validate.ts), and settings that do nothing or cost more than they give,
 * as configs written for older versions and copied from others often have. It only reads: a note
 * may name keys to remove, for the settings page to offer.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { ConfigDraft, ConfigPath } from './patch.js'
import type { CameraIssue, CameraIssueCode } from './validate.js'

import { cameraLink, settingsDetails } from '../cameraDetails.js'
import { splitArgs } from '../ffmpeg/splitArgs.js'
import { stillAddress } from '../ffmpeg/stillAddress.js'
import { writtenVideoFilters } from '../ffmpeg/videoFilters.js'
import { isOn, valueIn } from './controls.js'
import { removeValue } from './patch.js'
import { checkCamera } from './validate.js'

/** The plugin's warnings about a camera it uses. The other problems keep the camera out of HomeKit, and the page says so elsewhere. */
export type WarningCode = Exclude<CameraIssueCode, 'videoConfigMissing' | 'sourceMissing' | 'nameDuplicate'>

export type SettingsNoteCode = WarningCode
  /** `stillImageSource` is the video's own address. */
  | 'stillRepeatsSource'
  /** Size, frame rate or bitrate limits with `vcodec: copy`. */
  | 'limitsWithCopy'
  /** `forceMax` with no limit it could force. */
  | 'forceMaxWithoutLimit'
  /** FFmpeg motion detection beside the camera's own motion events. */
  | 'analysisWithEvents'
  /** The settings hold the firmware version of a camera that reports it. */
  | 'firmwareFixed'

/** The tab of the camera's settings where a note can be put right. */
export type NoteTab = 'camera' | 'video' | 'sound' | 'motion' | 'recording' | 'snapshots'

export interface SettingsNote {
  code: SettingsNoteCode
  tab: NoteTab
  /** The value the note is about, where that helps. */
  detail?: string
  /** The keys to take out, where the plugin then does the same as with them, or more. */
  remove?: Array<ConfigPath>
}

const WARNING_TABS: Record<WarningCode, NoteTab> = {
  nameMissing: 'camera',
  sourceWithoutInput: 'camera',
  stillImageWithoutInput: 'snapshots',
  videoFilterWithCopy: 'video',
  acodecUnsupported: 'sound',
  recordingWithoutTrigger: 'motion',
  prebufferWithoutRecording: 'recording',
  recordingCopyWithoutRecording: 'recording',
  recordingCopyWithFilter: 'recording',
  onvifNotObject: 'camera',
  onvifAddressInvalid: 'camera',
  onvifEventsWithoutTrigger: 'motion',
  onvifMotionEndUnknown: 'motion',
  onvifMotionHoldInvalid: 'motion',
  onvifMotionJoinInvalid: 'motion',
  onvifTopicsInvalid: 'motion',
  talkbackIgnored: 'sound',
  talkbackTypeUnknown: 'sound',
  talkbackUnusable: 'sound',
}

/** The warnings whose setting the plugin does not use at all, and its key. */
const UNUSED: Partial<Record<WarningCode, ConfigPath>> = {
  acodecUnsupported: ['videoConfig', 'acodec'],
  prebufferWithoutRecording: ['videoConfig', 'prebuffer'],
  recordingCopyWithoutRecording: ['videoConfig', 'recordingCopy'],
  recordingCopyWithFilter: ['videoConfig', 'recordingCopy'],
}

const LIMITS = ['maxWidth', 'maxHeight', 'maxFPS', 'maxBitrate']

/** FFmpeg options that change nothing in one picture of a stream: how it is reached and read, and how many to take. */
const ONE_PICTURE = new Set(['-i', '-re', '-rtsp_transport', '-vframes', '-frames:v', '-r', '-update', '-updatefirst'])

/** The network address FFmpeg reads, for options with one input. */
function onlyAddress(args: ReadonlyArray<string>): string | undefined {
  const input = args.indexOf('-i')
  return input >= 0 && args.lastIndexOf('-i') === input && /^\w+:\/\//.test(args[input + 1] ?? '') ? args[input + 1] : undefined
}

/**
 * Whether the still pictures come from the video's own address, with no option that makes them
 * another picture, such as a filter or a later second. One http address is not such a case: the
 * plugin downloads it without FFmpeg first. Nor is a device, which often needs a moment to start.
 */
function stillIsVideo(source: string, still: string): boolean {
  const args = splitArgs(still)
  const address = onlyAddress(args)
  return address !== undefined && address === onlyAddress(splitArgs(source)) && !stillAddress(still)
    && args.every(part => !part.startsWith('-') || ONE_PICTURE.has(part))
}

/** Whether the plugin takes motion from the camera's own events: an empty list of rules takes none. */
function listensForMotion(camera: unknown): boolean {
  const topics = valueIn(camera, ['onvif', 'motion', 'topics'])
  return cameraLink(valueIn(camera, ['onvif'])) !== undefined
    && valueIn(camera, ['onvif', 'events']) === true
    && valueIn(camera, ['motion']) === true
    && !(Array.isArray(topics) && topics.length === 0)
}

/**
 * The notes on one camera, the plugin's own warnings first. `issues` are what validate.ts found,
 * for a caller that has them: a camera without a name is named there, by its place in the list.
 */
export function settingsNotes(camera: unknown, issues: ReadonlyArray<CameraIssue> = checkCamera(camera)): Array<SettingsNote> {
  const video = (key: string): unknown => valueIn(camera, ['videoConfig', key])
  const notes: Array<SettingsNote> = []
  for (const { code, skipsCamera, detail } of issues) {
    const filter = video('videoFilter')
    // 'none' alone crops, masks and turns nothing that live view could miss.
    if (skipsCamera || (code === 'videoFilterWithCopy' && typeof filter === 'string' && writtenVideoFilters(filter) === '')) {
      continue
    }
    const warning = code as WarningCode
    const unused = UNUSED[warning]
    notes.push({ code: warning, tab: WARNING_TABS[warning], ...(detail !== undefined && { detail }), ...(unused && { remove: [unused] }) })
  }

  const source = video('source')
  const still = video('stillImageSource')
  if (typeof source === 'string' && typeof still === 'string' && stillIsVideo(source, still)) {
    notes.push({ code: 'stillRepeatsSource', tab: 'snapshots', remove: [['videoConfig', 'stillImageSource']] })
  }

  const limits = LIMITS.filter(key => video(key) !== undefined)
  const force = isOn(camera, ['videoConfig', 'forceMax']) ? ['forceMax'] : []
  if (video('vcodec') === 'copy' && limits.length + force.length > 0) {
    notes.push({ code: 'limitsWithCopy', tab: 'video', remove: [...limits, ...force].map(key => ['videoConfig', key]) })
  } else if (limits.length === 0 && force.length > 0) {
    notes.push({ code: 'forceMaxWithoutLimit', tab: 'video', remove: [['videoConfig', 'forceMax']] })
  }

  // Without a small stream the analysis does not run, and the Motion & Doorbell tab says so.
  if (isOn(camera, ['ffmpegMotionDetection']) && video('subSource') && listensForMotion(camera)) {
    notes.push({ code: 'analysisWithEvents', tab: 'motion' })
  }

  // The other details of a camera stay what they are; this one changes with an update. Whether the
  // camera reports one is not known here, so the note leads to the Camera tab, which knows.
  const { firmwareRevision: firmware } = settingsDetails({ firmwareRevision: valueIn(camera, ['firmwareRevision']) })
  if (firmware !== undefined && cameraLink(valueIn(camera, ['onvif']))) {
    notes.push({ code: 'firmwareFixed', tab: 'camera', detail: firmware })
  }
  return notes
}

/** Takes the keys a note names out of the camera at `index` of the draft. */
export function applyNote(draft: ConfigDraft, index: number, note: SettingsNote): ConfigDraft {
  return (note.remove ?? []).reduce((next, path) => removeValue(next, ['cameras', index, ...path]), draft)
}
