/**
 * What the camera list of the settings page shows for each camera: its name, where its stream
 * comes from, and whether anything about it needs a look. All of it is read from the config; the
 * list never connects to a camera, and it never shows a user name or password.
 *
 * Runs in the browser and in Node. Keep it free of Node and Homebridge imports.
 */
import type { CameraState, ConfigDraft } from './patch.js'
import type { CameraIssue } from './validate.js'

import { cameraList, cameraState } from './patch.js'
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
  issues: Array<CameraIssue>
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
      issues,
    }
    const blocking = issues.find(issue => issue.skipsCamera)
    if (blocking) {
      row.blockedBy = blocking.code
    }
    return row
  })
}
