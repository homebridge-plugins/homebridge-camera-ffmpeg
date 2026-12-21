import { describe, expect, it } from 'vitest'

import { cleanDetail, defaultDetails, detailsFromOnvif, firmwareRevision, sameDetails, settingsDetails, shownDetails } from './cameraDetails.js'

describe('a detail a camera reports, as the Home app shows it', () => {
  it('has no control characters, and its spaces run together', () => {
    expect(cleanDetail('  HIK\u0000VISION\r\n ')).toBe('HIK VISION')
    expect(cleanDetail('DS-2CD2143G2-I\t\t(B)')).toBe('DS-2CD2143G2-I (B)')
    expect(cleanDetail('\u0085\u007F')).toBeUndefined()
  })

  it('is nothing when empty or not text', () => {
    for (const value of ['', '   ', undefined, null, 7, {}]) {
      expect(cleanDetail(value)).toBeUndefined()
    }
  })

  it('is cut to HAP\'s 64 code units, without splitting a character', () => {
    expect(cleanDetail('A'.repeat(80))).toBe('A'.repeat(64))
    const cut = cleanDetail(`${'A'.repeat(63)}\u{1F4F7}B`)!
    expect(cut).toBe('A'.repeat(63))
    expect(cleanDetail(`${'A'.repeat(62)}\u{1F4F7}`)).toBe(`${'A'.repeat(62)}\u{1F4F7}`)
    expect(cleanDetail(`${'A'.repeat(63)} B`)).toBe('A'.repeat(63))
  })
})

describe('the firmware version a camera reports, as HomeKit takes it', () => {
  it('is the first dotted number, without leading zeros', () => {
    expect(firmwareRevision('V5.5.800 build 210628')).toBe('5.5.800')
    expect(firmwareRevision('v3.0.0.2356_23062000')).toBe('3.0.0')
    expect(firmwareRevision('2.800.0000000.25.R, Build Date 2021-09-16')).toBe('2.800.0')
    expect(firmwareRevision('1.3.10 Build 231115 Rel.66464n')).toBe('1.3.10')
    expect(firmwareRevision('IPC_Q1207-B0006P_V2.800')).toBe('2.800')
    expect(firmwareRevision('10.12.199')).toBe('10.12.199')
    expect(firmwareRevision('V2.0')).toBe('2.0')
  })

  it('is nothing without a dotted number, as a lone number is more often a build or a date', () => {
    expect(firmwareRevision('build 20210101')).toBeUndefined()
    expect(firmwareRevision('unknown')).toBeUndefined()
    expect(firmwareRevision('')).toBeUndefined()
  })
})

describe('what a camera reports of itself through ONVIF', () => {
  it('gives each detail it has, cleaned, and the firmware as HomeKit takes it', () => {
    expect(detailsFromOnvif({ manufacturer: ' HIKVISION ', model: 'DS-2CD2143G2-I', firmwareVersion: 'V5.5.800 build 210628', serialNumber: 'DS-2CD2143G2-I20210101AAWRF12345678', hardwareId: '88' })).toEqual({
      manufacturer: 'HIKVISION',
      model: 'DS-2CD2143G2-I',
      serialNumber: 'DS-2CD2143G2-I20210101AAWRF12345678',
      firmwareRevision: '5.5.800',
    })
  })

  it('leaves out what it does not say', () => {
    expect(detailsFromOnvif({ manufacturer: '', model: 'Cam', firmwareVersion: 'none', serialNumber: '  ' })).toEqual({ model: 'Cam' })
  })
})

describe('the details the Home app shows', () => {
  const defaults = defaultDetails('4.5.0')

  it('come from the settings, else from the camera, else the plugin\'s defaults', () => {
    const shown = shownDetails(settingsDetails({ model: 'Porch Cam', serialNumber: '' }), { manufacturer: 'Acme', model: 'Cam 1000', firmwareRevision: '5.7.3' }, defaults)
    expect(shown).toEqual({
      manufacturer: { value: 'Acme', from: 'camera' },
      model: { value: 'Porch Cam', from: 'settings' },
      serialNumber: { value: 'SerialNumber', from: 'default' },
      firmwareRevision: { value: '5.7.3', from: 'camera' },
    })
  })

  it('are the defaults with nothing set and nothing heard', () => {
    expect(shownDetails({}, undefined, defaults)).toEqual({
      manufacturer: { value: 'Homebridge', from: 'default' },
      model: { value: 'Camera FFmpeg', from: 'default' },
      serialNumber: { value: 'SerialNumber', from: 'default' },
      firmwareRevision: { value: '4.5.0', from: 'default' },
    })
  })

  it('take a setting as typed, and only text that is not blank', () => {
    expect(settingsDetails({ manufacturer: ' Acme ', model: '   ', serialNumber: 7, firmwareRevision: null })).toEqual({ manufacturer: ' Acme ' })
  })

  it('are the same when every detail is', () => {
    expect(sameDetails({ model: 'A' }, { model: 'A' })).toBe(true)
    expect(sameDetails({ model: 'A' }, { model: 'A', serialNumber: '1' })).toBe(false)
    expect(sameDetails(undefined, {})).toBe(true)
    expect(sameDetails(undefined, { model: 'A' })).toBe(false)
  })
})
