/**
 * What each camera last reported of itself through ONVIF, kept in
 * <storage>/camera-ffmpeg/camera-details.json so that the Home app shows it from the start: the
 * plugin publishes a camera before ONVIF answers, and Homebridge keeps no cache of a camera it
 * publishes on its own. The settings page reads the file too, to show these as the empty fields'
 * placeholders.
 *
 * Each camera's entry holds the ONVIF address (and device ID) it was heard at, and is used only
 * while the camera's link still names them: a link to another camera shows none of the first
 * one's details.
 */
import type { CameraDetails, CameraLink } from './cameraDetails.js'

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'

import { cameraLink, cleanDetail, DETAIL_KEYS } from './cameraDetails.js'

export interface StoredDetails extends CameraLink {
  details: CameraDetails
  heardAt: string
}

export interface DetailsStore {
  /** What the camera reported at this link; undefined for another link, or nothing heard. */
  read: (name: string, link: CameraLink) => CameraDetails | undefined
  write: (name: string, link: CameraLink, details: CameraDetails) => void
}

function section(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function sameLink(stored: CameraLink, link: CameraLink): boolean {
  return stored.address === link.address && stored.deviceId === link.deviceId
}

export function cameraDetailsPath(storagePath: string): string {
  return join(storagePath, 'camera-ffmpeg', 'camera-details.json')
}

/** One camera's entry as the file holds it; undefined for anything else. The details are cleaned again, as anyone can edit the file. */
function storedEntry(value: unknown): StoredDetails | undefined {
  const entry = section(value)
  const link = cameraLink(entry)
  if (!link) {
    return undefined
  }
  const details: CameraDetails = {}
  for (const key of DETAIL_KEYS) {
    const text = cleanDetail(section(entry.details)[key])
    if (text !== undefined) {
      details[key] = text
    }
  }
  return { ...link, details, heardAt: typeof entry.heardAt === 'string' ? entry.heardAt : '' }
}

/** Every camera's entry in the file; empty when there is no file or it cannot be read. */
export function readStoredDetails(storagePath: string): Record<string, StoredDetails> {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(cameraDetailsPath(storagePath), 'utf8'))
  } catch {
    return {}
  }
  const stored: Record<string, StoredDetails> = {}
  for (const [name, value] of Object.entries(section(section(parsed).cameras))) {
    const entry = storedEntry(value)
    if (entry) {
      stored[name] = entry
    }
  }
  return stored
}

/** Writes beside the file and renames, so that a reader never sees half of it. */
function writeStored(path: string, cameras: Record<string, StoredDetails>): void {
  const temporary = `${path}.${process.pid}.tmp`
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(temporary, `${JSON.stringify({ cameras }, null, 2)}\n`)
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** The details in the plugin's storage folder. A file that cannot be read holds nothing. */
export function fileDetailsStore(storagePath: string, onError?: (error: Error) => void): DetailsStore {
  return {
    read: (name, link) => {
      const entry = readStoredDetails(storagePath)[name]
      return entry && sameLink(entry, link) ? entry.details : undefined
    },
    write: (name, link, details) => {
      try {
        const cameras = readStoredDetails(storagePath)
        cameras[name] = { ...link, details, heardAt: new Date().toISOString() }
        writeStored(cameraDetailsPath(storagePath), cameras)
      } catch (error) {
        onError?.(error as Error)
      }
    },
  }
}

/** The details in memory, for a Homebridge without a storage folder. */
export function memoryDetailsStore(): DetailsStore {
  const cameras = new Map<string, StoredDetails>()
  return {
    read: (name, link) => {
      const entry = cameras.get(name)
      return entry && sameLink(entry, link) ? entry.details : undefined
    },
    write: (name, link, details) => void cameras.set(name, { ...link, details, heardAt: new Date().toISOString() }),
  }
}
