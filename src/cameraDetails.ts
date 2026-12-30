/**
 * The details the Home app shows for a camera: its manufacturer, model, serial number and firmware.
 * Each comes from the settings when the user filled it in, else from what the camera reports
 * through ONVIF, else from the plugin's default. A value in the settings is never replaced; one
 * left empty follows the camera, so a firmware update shows without editing anything.
 *
 * The plugin and the settings page share this module: it uses nothing of Node.js.
 */
import type { OnvifDeviceInfo } from './onvif/client.js'

export const DETAIL_KEYS = ['manufacturer', 'model', 'serialNumber', 'firmwareRevision'] as const
export type DetailKey = typeof DETAIL_KEYS[number]
export type CameraDetails = Partial<Record<DetailKey, string>>

/** Where a detail the Home app shows came from. */
export type DetailFrom = 'settings' | 'camera' | 'default'

export interface ShownDetail {
  value: string
  from: DetailFrom
}

/** The longest text HAP takes for these, in UTF-16 code units. */
export const DETAIL_MAX_LENGTH = 64

/** What the Home app shows for a detail nobody set and the camera does not report. */
export function defaultDetails(pluginVersion: string): Record<DetailKey, string> {
  return { manufacturer: 'Homebridge', model: 'Camera FFmpeg', serialNumber: 'SerialNumber', firmwareRevision: pluginVersion }
}

/**
 * One line of text a camera gave, as the Home app can show it: control characters taken out,
 * spaces run together, and cut to HAP's 64 code units without splitting a character. Undefined
 * when nothing is left.
 */
export function cleanDetail(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim()
  if (text === '') {
    return undefined
  }
  let kept = ''
  for (const character of text) {
    if (kept.length + character.length > DETAIL_MAX_LENGTH) {
      break
    }
    kept += character
  }
  return kept.trimEnd()
}

/**
 * The firmware version as HomeKit takes it, x[.y[.z]]: the first dotted number in what the camera
 * gives, such as 5.5.800 in "V5.5.800 build 210628", without leading zeros. Undefined when there is
 * no dotted number: a lone number in a firmware string is more often a build or a date.
 */
export function firmwareRevision(value: unknown): string | undefined {
  const match = cleanDetail(value)?.match(/\d+(?:\.\d+){1,2}/)
  return match ? match[0].split('.').map(part => part.replace(/^0+(?=\d)/, '')).join('.') : undefined
}

/** What a camera reports of itself through ONVIF, as the Home app can show it. */
export function detailsFromOnvif(device: Partial<OnvifDeviceInfo>): CameraDetails {
  const details: CameraDetails = {}
  const add = (key: DetailKey, value: string | undefined): void => {
    if (value !== undefined) {
      details[key] = value
    }
  }
  add('manufacturer', cleanDetail(device.manufacturer))
  add('model', cleanDetail(device.model))
  add('serialNumber', cleanDetail(device.serialNumber))
  add('firmwareRevision', firmwareRevision(device.firmwareVersion))
  return details
}

/** The details the settings fill in: those with text, as typed. */
export function settingsDetails(camera: Partial<Record<DetailKey, unknown>>): CameraDetails {
  const details: CameraDetails = {}
  for (const key of DETAIL_KEYS) {
    const value = camera[key]
    if (typeof value === 'string' && value.trim() !== '') {
      details[key] = value
    }
  }
  return details
}

/** Each detail as the Home app shows it: from the settings, else the camera, else the default. */
export function shownDetails(settings: CameraDetails, camera: CameraDetails | undefined, defaults: Record<DetailKey, string>): Record<DetailKey, ShownDetail> {
  const shown = {} as Record<DetailKey, ShownDetail>
  for (const key of DETAIL_KEYS) {
    const set = settings[key]
    const reported = camera?.[key]
    shown[key] = set !== undefined
      ? { value: set, from: 'settings' }
      : reported !== undefined
        ? { value: reported, from: 'camera' }
        : { value: defaults[key], from: 'default' }
  }
  return shown
}

/** The ONVIF link a camera's details were heard at. */
export interface CameraLink {
  address: string
  deviceId?: string
}

/**
 * The ONVIF link in a camera's `onvif` block: an http or https address, and its device ID. It is
 * kept in a file, so a user name and password typed into the address stay out of it.
 */
export function cameraLink(onvif: unknown): CameraLink | undefined {
  const block = typeof onvif === 'object' && onvif !== null && !Array.isArray(onvif) ? onvif as Record<string, unknown> : {}
  const address = typeof block.address === 'string' ? block.address.trim() : ''
  if (!/^https?:\/\/\S+$/i.test(address)) {
    return undefined
  }
  const deviceId = typeof block.deviceId === 'string' && block.deviceId.trim() !== '' ? block.deviceId.trim() : undefined
  return { address: address.replace(/^(https?:\/\/)[^/?#]*@/i, '$1'), ...(deviceId && { deviceId }) }
}

/** Whether two sets of details say the same. */
export function sameDetails(one: CameraDetails | undefined, other: CameraDetails | undefined): boolean {
  return DETAIL_KEYS.every(key => one?.[key] === other?.[key])
}
