import type { HAP } from 'homebridge'

import * as hap24 from '@homebridge/hap-nodejs'
import * as hap23 from 'hap-nodejs-2.3'
import { describe, expect, it } from 'vitest'

import { missingForModernCamera, modernHap } from './gate.js'

describe('whether the running HAP-NodeJS has HomeKit\'s newer camera form', () => {
  it('has it with HAP-NodeJS 2.4, and gives the running library\'s own values', () => {
    const hap = hap24 as unknown as HAP
    expect(missingForModernCamera(hap)).toEqual([])
    const modern = modernHap(hap)!
    expect(modern.CameraController).toBe(hap24.CameraController)
    expect(modern.CameraSensorIntent).toBe(hap24.CameraSensorIntent)
  })

  it('has not with the HAP-NodeJS Homebridge 2.5 brings, and says what it lacks', () => {
    const hap = hap23 as unknown as HAP
    expect(hap.HAPLibraryVersion()).toBe('2.3.1')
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
