/**
 * Facts about the running plugin that only the plugin knows, written to a file for its settings
 * page. The page's server is a separate process started by the Homebridge UI; it cannot see which
 * Homebridge and HAP library actually loaded the plugin, so the plugin tells it.
 *
 * The file is `<Homebridge storage>/camera-ffmpeg/runtime.json`. The plugin writes it once
 * Homebridge has started. A missing, stale or unreadable file means "unknown", never an error.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'

export const RUNTIME_FACTS_SCHEMA = 1

export interface RuntimeFacts {
  schema: typeof RUNTIME_FACTS_SCHEMA
  /** When the plugin wrote the file, as an ISO 8601 time. */
  writtenAt: string
  pid: number
  pluginVersion: string
  homebridgeVersion?: string
  /** The version of the HAP library Homebridge loaded. */
  hapVersion?: string
  nodeVersion: string
  /**
   * Whether this Homebridge can publish a camera in HomeKit's newer camera form. The plugin decides
   * by looking for the API it needs, not by comparing version numbers.
   */
  modernCameraSupported: boolean
  ffmpeg: {
    /** The FFmpeg the plugin runs: `videoProcessor`, or the one it came with. */
    path: string
    /** As `ffmpeg -version` gives it; missing when FFmpeg did not answer. */
    version?: string
    /** Its video and audio encoders, by name; missing when FFmpeg did not answer. */
    encoders?: Array<string>
  }
}

/** Where the facts are kept for a Homebridge storage folder. */
export function runtimeFactsPath(storagePath: string): string {
  return join(storagePath, 'camera-ffmpeg', 'runtime.json')
}

/**
 * Writes the facts. The file is written beside its final place and renamed, so a reader never sees
 * half of it.
 */
export async function writeRuntimeFacts(storagePath: string, facts: RuntimeFacts): Promise<void> {
  const path = runtimeFactsPath(storagePath)
  const temporary = `${path}.${process.pid}.tmp`
  await mkdir(dirname(path), { recursive: true })
  try {
    await writeFile(temporary, `${JSON.stringify(facts, null, 2)}\n`)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

function isFacts(value: any): value is RuntimeFacts {
  return typeof value === 'object' && value !== null
    && value.schema === RUNTIME_FACTS_SCHEMA
    && typeof value.pluginVersion === 'string'
    && typeof value.modernCameraSupported === 'boolean'
    && typeof value.ffmpeg === 'object' && value.ffmpeg !== null
}

/** Reads the facts; undefined when there are none this version understands. */
export async function readRuntimeFacts(storagePath: string): Promise<RuntimeFacts | undefined> {
  try {
    const facts: unknown = JSON.parse(await readFile(runtimeFactsPath(storagePath), 'utf8'))
    return isFacts(facts) ? facts : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether the settings page may offer HomeKit's newer camera form. Only when the plugin that wrote
 * the facts is the version the page belongs to and said so itself; after an update and before the
 * restart the versions differ, and the answer is no.
 */
export function modernCameraOffered(facts: RuntimeFacts | undefined, pluginVersion: string): boolean {
  return facts !== undefined && facts.pluginVersion === pluginVersion && facts.modernCameraSupported === true
}
