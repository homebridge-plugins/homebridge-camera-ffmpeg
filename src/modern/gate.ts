import type * as Hap24 from '@homebridge/hap-nodejs'
import type { HAP } from 'homebridge'

/**
 * The parts of HAP-NodeJS that HomeKit's newer camera form needs, typed as HAP-NodeJS 2.4 has them.
 * Homebridge's own types are those of the HAP-NodeJS it brings, which may be older.
 */
export interface ModernHap {
  CameraController: typeof Hap24.CameraController
  DoorbellController: typeof Hap24.DoorbellController
  CameraSensorIntent: typeof Hap24.CameraSensorIntent
  CameraVideoQuality: typeof Hap24.CameraVideoQuality
  onCameraProblem: typeof Hap24.onCameraProblem
  uuid: typeof Hap24.uuid
}

/** What the running HAP-NodeJS lacks for the newer form; empty when it has it all. */
export function missingForModernCamera(hap: HAP): Array<string> {
  // Looked up, not compared by version: a Homebridge may bring a HAP-NodeJS of its own build.
  const library = hap as unknown as Partial<Record<keyof ModernHap, unknown>>
  const missing: Array<string> = []
  const intent = library.CameraSensorIntent as Partial<typeof Hap24.CameraSensorIntent> | undefined
  if (typeof intent?.MAIN !== 'number') {
    missing.push('CameraSensorIntent')
  }
  const quality = library.CameraVideoQuality as Partial<typeof Hap24.CameraVideoQuality> | undefined
  if (typeof quality?.HIGH !== 'number' || typeof quality.MEDIUM !== 'number' || typeof quality.LOW !== 'number') {
    missing.push('CameraVideoQuality')
  }
  if (typeof library.onCameraProblem !== 'function') {
    missing.push('onCameraProblem')
  }
  // The camera capabilities block came with the camera's keyframes; the constructor takes the block
  // only where they are.
  const controller = library.CameraController as { prototype?: Record<string, unknown> } | undefined
  if (typeof controller?.prototype?.latestKeyframe !== 'function') {
    missing.push('CameraController.latestKeyframe')
  }
  if (typeof library.DoorbellController !== 'function') {
    missing.push('DoorbellController')
  }
  return missing
}

/**
 * HAP-NodeJS as the newer camera form uses it, when the running one has the form; otherwise nothing.
 * Every value the form uses comes from the running HAP-NodeJS, never from the one the plugin was
 * built against.
 */
export function modernHap(hap: HAP): ModernHap | undefined {
  return missingForModernCamera(hap).length === 0 ? hap as unknown as ModernHap : undefined
}
