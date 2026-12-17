/**
 * Every text the settings page shows, in one place, so the wording can be read as a whole and
 * translated later. The Homebridge UI shows button labels in capitals.
 */
import type { CameraAddress, CameraRow } from '../../config/summary.js'

export const text = {
  cameras: 'Cameras',
  openClassicForm: 'Open the Classic Form',
  closeClassicForm: 'Close the Classic Form',
  classicFormOpen: 'The classic form is open below. This list follows what you change there.',
  listInfo: 'Each camera is its own HomeKit accessory. Add it to the Home app with the setup code shown in the Homebridge log.',
  dismiss: 'Dismiss',
  loading: 'Reading the config…',
  noCameras: 'No cameras yet',
  noCamerasHint: 'Add your first camera in the classic form.',
  notLoaded: 'The config could not be read from the Homebridge UI.',
  notReadable: 'The config for this plugin is not in a form this page can show. Open the classic form, or the JSON config editor, to look at it.',
  customSource: 'Custom FFmpeg source',
  edited: 'Edited',
  added: 'New',
  bridged: 'Bridged (legacy)',
  bridgedHint: 'Published through the bridge by an older version. Remove its cached accessory to publish it on its own.',
  notInHomeKit: 'This camera is left out of HomeKit until that is put right.',
} as const

/** Why the plugin leaves a camera out of HomeKit, in the few words the list has room for. */
const BLOCKED: Partial<Record<NonNullable<CameraRow['blockedBy']>, string>> = {
  videoConfigMissing: 'No video settings',
  sourceMissing: 'No video source',
  nameDuplicate: 'Name used twice',
}

export function blockedText(code: NonNullable<CameraRow['blockedBy']>): string {
  return BLOCKED[code] ?? 'Not set up'
}

/**
 * Where a camera's stream comes from. Never holds a user name or a password. Empty for a camera
 * without a source: its state says so.
 */
export function addressText(address: CameraAddress): string {
  switch (address.kind) {
    case 'network':
      return address.host ? `${address.host} · ${address.protocol}` : address.protocol
    case 'device':
      return address.input
    case 'custom':
      return text.customSource
    default:
      return ''
  }
}
