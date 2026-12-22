/**
 * What the camera list of the settings page shows for each camera: its name, where its stream
 * comes from, and whether anything about it needs a look. All of it is read from the config; the
 * list never connects to a camera, and it never shows a user name or password.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { CameraState, ConfigDraft } from './patch.js'
import type { SettingsNote } from './settingsCheck.js'
import type { CameraIssue } from './validate.js'

import { changes } from './diff.js'
import { cameraList, cameraState, NEW_BLOCK, originalAt, removedCameras } from './patch.js'
import { settingsNotes } from './settingsCheck.js'
import { parseSource } from './sourceParser.js'
import { checkCameras } from './validate.js'

export type CameraAddress
  /** A stream on the network: its host and its protocol, such as RTSP. The host may be empty. */
  = | { kind: 'network', host: string, protocol: string }
  /** A device or a file on the computer that runs Homebridge. */
    | { kind: 'device', input: string }
  /** FFmpeg options the page does not show as fields. */
    | { kind: 'custom' }
    | { kind: 'none' }

export interface CameraRow {
  /** The camera's place in the draft's list. */
  index: number
  name: string
  address: CameraAddress
  /** Whether the camera is new or edited since the config was loaded. */
  state: CameraState
  /** The problem that keeps the plugin from using the camera, if there is one. */
  blockedBy?: CameraIssue['code']
  /** An older version of the plugin left an accessory for this camera on the bridge. */
  bridged: boolean
  /** The camera has something to put right before the user can save. */
  attention?: boolean
  /** What in its settings needs a look, although the plugin uses the camera. */
  notes: Array<SettingsNote>
}

// A device or file name that is safe to show. Anything else could be an address with a password
// in a form the parser does not know.
const PLAIN_INPUT = /^[\w./\\:-]+$/

function addressOf(camera: Readonly<Record<string, unknown>>): CameraAddress {
  const videoConfig = camera.videoConfig
  const source = typeof videoConfig === 'object' && videoConfig !== null ? (videoConfig as Record<string, unknown>).source : undefined
  if (!source || typeof source !== 'string') {
    return { kind: 'none' }
  }
  const { fields } = parseSource(source)
  if (fields?.kind === 'url') {
    return { kind: 'network', host: fields.host, protocol: fields.scheme.toUpperCase() }
  }
  if (fields?.kind === 'device' && PLAIN_INPUT.test(fields.input)) {
    return { kind: 'device', input: fields.input }
  }
  return { kind: 'custom' }
}

/**
 * The rows of the camera list, in the order of the config. `bridgedNames` are the display names of
 * the accessories Homebridge has cached for this plugin; the plugin publishes cameras on their own,
 * so a cached accessory with a camera's name is one an older version left on the bridge.
 */
export function listCameras(draft: ConfigDraft, bridgedNames: ReadonlyArray<string> = []): Array<CameraRow> {
  const cameras = cameraList(draft)
  const checked = checkCameras(cameras)
  return cameras.map((camera, index) => {
    const { name, issues } = checked[index]
    const row: CameraRow = {
      index,
      name: String(name),
      address: addressOf(camera),
      state: cameraState(draft, index),
      bridged: bridgedNames.includes(String(name)),
      notes: settingsNotes(camera, issues),
    }
    const blocking = issues.find(issue => issue.skipsCamera)
    if (blocking) {
      row.blockedBy = blocking.code
    }
    return row
  })
}

/** A camera with changes the user has not saved. */
export interface UnsavedCamera {
  /** The camera's place in the draft's list; undefined for one that is to be deleted. */
  index?: number
  name: string
  kind: 'new' | 'edited' | 'deleted'
  /** How many of its settings changed. */
  settings: number
}

function withoutCameras(block: unknown): unknown {
  if (typeof block !== 'object' || block === null || Array.isArray(block)) {
    return block
  }
  return Object.fromEntries(Object.entries(block).filter(([key]) => key !== 'cameras'))
}

/** The changes a SAVE would keep: camera by camera, and the number of the plugin's own settings. */
export function unsavedChanges(draft: ConfigDraft): { cameras: Array<UnsavedCamera>, plugin: number } {
  const cameras: Array<UnsavedCamera> = []
  cameraList(draft).forEach((camera, index) => {
    const state = cameraState(draft, index)
    if (state) {
      const name = typeof camera.name === 'string' ? camera.name : ''
      const before = state === 'edited' ? originalAt(draft, ['cameras', index]) : undefined
      cameras.push({ index, name, kind: state, settings: state === 'edited' ? changes(before, camera).length : 0 })
    }
  })
  for (const origin of removedCameras(draft)) {
    const before = Array.isArray(draft.original) ? draft.original[0] as Record<string, unknown> : undefined
    const camera = (before?.cameras as Array<Record<string, unknown>>)[origin]
    cameras.push({ name: typeof camera?.name === 'string' ? camera.name : '', kind: 'deleted', settings: 0 })
  }
  // An installation without a block gets one with its first camera; that is not a plugin setting.
  const original = Array.isArray(draft.original) ? draft.original[0] : undefined
  const plugin = draft.shape === 'ready' ? changes(withoutCameras(original ?? NEW_BLOCK), withoutCameras(draft.blocks[0])).length : 0
  return { cameras, plugin }
}
