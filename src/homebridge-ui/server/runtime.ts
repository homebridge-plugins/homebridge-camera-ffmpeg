import type { StoredDetails } from '../../cameraDetailsStore.js'
import type { RuntimeFacts } from '../../runtimeFacts.js'

import { readStoredDetails } from '../../cameraDetailsStore.js'
import { modernCameraOffered, readRuntimeFacts } from '../../runtimeFacts.js'

/** What the settings page is told about the plugin Homebridge is running. */
export interface RuntimeAnswer {
  /** The version of the plugin the settings page belongs to: the one installed now. */
  pluginVersion: string
  /** What the running plugin wrote when Homebridge started; absent when that is not known. */
  running?: RuntimeFacts
  /** The running plugin is not the installed one: Homebridge has not restarted since an update. */
  restartPending: boolean
  /** Whether the page may offer HomeKit's newer camera form. */
  modernCamera: boolean
  /** What each camera reported of itself through ONVIF to the running plugin, by camera name. */
  cameraDetails: Record<string, StoredDetails>
}

export async function runtimeAnswer(storagePath: string | undefined, pluginVersion: string): Promise<RuntimeAnswer> {
  const running = storagePath ? await readRuntimeFacts(storagePath) : undefined
  return {
    pluginVersion,
    ...(running ? { running } : {}),
    restartPending: running !== undefined && running.pluginVersion !== pluginVersion,
    modernCamera: modernCameraOffered(running, pluginVersion),
    cameraDetails: storagePath ? readStoredDetails(storagePath) : {},
  }
}
