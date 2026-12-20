import type { HAP } from 'homebridge'

import { createRequire } from 'node:module'

import * as hap24 from '@homebridge/hap-nodejs'
import { describe, expect, it } from 'vitest'

import { missingForModernCamera, modernHap } from './gate.js'

/** The HAP-NodeJS Homebridge brings, as Homebridge loads it. */
function homebridgeHap(): HAP {
  const require = createRequire(import.meta.url)
  return createRequire(require.resolve('homebridge'))('@homebridge/hap-nodejs')
}

describe('whether the running HAP-NodeJS has HomeKit\'s newer camera form', () => {
  it('has it with HAP-NodeJS 2.4, and gives the running library\'s own values', () => {
    const hap = hap24 as unknown as HAP
    expect(missingForModernCamera(hap)).toEqual([])
    const modern = modernHap(hap)!
    expect(modern.CameraController).toBe(hap24.CameraController)
    expect(modern.CameraSensorIntent).toBe(hap24.CameraSensorIntent)
  })

  it('has not with the HAP-NodeJS Homebridge 2.5 brings, and says what it lacks', () => {
    const hap = homebridgeHap()
    expect(hap.HAPLibraryVersion()).toMatch(/^2\.[0-3]\./)
    expect(modernHap(hap)).toBeUndefined()
    expect(missingForModernCamera(hap)).toEqual(['CameraSensorIntent', 'CameraVideoQuality', 'onCameraProblem', 'CameraController.latestKeyframe'])
  })

  it('has not with a library that has only some of it', () => {
    const withoutProblems = { ...hap24, onCameraProblem: undefined }
    expect(missingForModernCamera(withoutProblems as unknown as HAP)).toEqual(['onCameraProblem'])
    const olderController = { ...hap24, CameraController: class {} }
    expect(missingForModernCamera(olderController as unknown as HAP)).toEqual(['CameraController.latestKeyframe'])
    const partialQuality = { ...hap24, CameraVideoQuality: { HIGHEST: 1, HIGH: 2 } }
    expect(missingForModernCamera(partialQuality as unknown as HAP)).toEqual(['CameraVideoQuality'])
    expect(missingForModernCamera({} as HAP)).toHaveLength(5)
  })
})
