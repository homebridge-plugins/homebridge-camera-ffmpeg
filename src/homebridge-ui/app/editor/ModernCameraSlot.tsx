import type { JSX } from 'preact'

import type { Host } from '../host.js'

import { useEffect } from 'preact/hooks'

import { loadRuntime, MODERN_CAMERA_FORM, modernCameraShown } from '../facts.js'

/**
 * The place kept for HomeKit's newer camera form (HKSV3), beside the camera's name and in the
 * Recording tab. The form comes in 4.5.0: in 4.4.0 the place stays empty whatever the running
 * plugin says, and a camera's `homekitForm` stays in the config exactly as it was found.
 */
export function ModernCameraSlot({ host, place }: { host: Host, place: 'title' | 'recording' }): JSX.Element | null {
  useEffect(() => {
    if (MODERN_CAMERA_FORM) {
      loadRuntime(host)
    }
  }, [])
  return modernCameraShown() ? <div class={`cf-modern-camera cf-modern-camera-${place}`} /> : null
}
