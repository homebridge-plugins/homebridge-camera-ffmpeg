import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cameraLink } from './cameraDetails.js'
import { cameraDetailsPath, fileDetailsStore, memoryDetailsStore, readStoredDetails } from './cameraDetailsStore.js'

const address = 'http://192.0.2.40/onvif/device_service'

describe('the ONVIF link a camera\'s details belong to', () => {
  it('is the http or https address of its onvif block, and its device ID', () => {
    expect(cameraLink({ address: ` ${address} `, deviceId: ' urn:uuid:1 ' })).toEqual({ address, deviceId: 'urn:uuid:1' })
    expect(cameraLink({ address, deviceId: '' })).toEqual({ address })
    // A sign-in typed into the address is not copied into the file, and is no other link.
    expect(cameraLink({ address: address.replace('http://', 'http://admin:P@ss@') })).toEqual({ address })
  })

  it('is none without such an address, as the block the classic form writes', () => {
    for (const onvif of [undefined, { events: false }, { address: 'camera' }, address, { address: 'rtsp://192.0.2.40/live' }]) {
      expect(cameraLink(onvif)).toBeUndefined()
    }
  })
})

describe('the details kept in the storage folder', () => {
  let storage: string

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-details-'))
  })

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true })
  })

  it('are read back for the same link, and survive a new store', () => {
    fileDetailsStore(storage).write('Porch', { address }, { manufacturer: 'Acme', firmwareRevision: '5.7.3' })
    expect(fileDetailsStore(storage).read('Porch', { address })).toEqual({ manufacturer: 'Acme', firmwareRevision: '5.7.3' })
    expect(readStoredDetails(storage).Porch).toMatchObject({ address, details: { manufacturer: 'Acme' }, heardAt: expect.any(String) })
  })

  it('are not shown for another link: another address or another device ID', () => {
    const store = fileDetailsStore(storage)
    store.write('Porch', { address, deviceId: 'urn:uuid:1' }, { model: 'Cam 1000' })
    expect(store.read('Porch', { address: 'http://192.0.2.41/onvif/device_service', deviceId: 'urn:uuid:1' })).toBeUndefined()
    expect(store.read('Porch', { address, deviceId: 'urn:uuid:2' })).toBeUndefined()
    expect(store.read('Porch', { address })).toBeUndefined()
    expect(store.read('Garage', { address, deviceId: 'urn:uuid:1' })).toBeUndefined()
  })

  it('keep each camera\'s entry when another is written', () => {
    const store = fileDetailsStore(storage)
    store.write('Porch', { address }, { model: 'A' })
    store.write('Garage', { address: 'http://192.0.2.41/onvif/device_service' }, { model: 'B' })
    store.write('Porch', { address }, { model: 'C' })
    expect(Object.keys(readStoredDetails(storage))).toEqual(['Porch', 'Garage'])
    expect(store.read('Porch', { address })).toEqual({ model: 'C' })
  })

  it('hold nothing when the file cannot be read, and take only clean details from an edited one', () => {
    expect(fileDetailsStore(storage).read('Porch', { address })).toBeUndefined()
    const path = cameraDetailsPath(storage)
    fileDetailsStore(storage).write('Porch', { address }, {})
    writeFileSync(path, 'not json')
    expect(readStoredDetails(storage)).toEqual({})
    writeFileSync(path, JSON.stringify({ cameras: {
      Porch: { address, details: { manufacturer: 'Acme\u0000\n', model: 7, extra: 'x' } },
      Broken: { details: { model: 'A' } },
      Odd: 'text',
    } }))
    expect(readStoredDetails(storage)).toEqual({ Porch: { address, details: { manufacturer: 'Acme' }, heardAt: '' } })
  })

  it('say why when the file cannot be written, and change nothing', () => {
    writeFileSync(join(storage, 'camera-ffmpeg'), 'not a folder')
    const onError = vi.fn()
    fileDetailsStore(storage, onError).write('Porch', { address }, { model: 'A' })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(readFileSync(join(storage, 'camera-ffmpeg'), 'utf8')).toBe('not a folder')
  })
})

describe('the details kept in memory', () => {
  it('are read back only for the same link', () => {
    const store = memoryDetailsStore()
    store.write('Porch', { address }, { model: 'A' })
    expect(store.read('Porch', { address })).toEqual({ model: 'A' })
    expect(store.read('Porch', { address: 'https://192.0.2.40/onvif/device_service' })).toBeUndefined()
  })
})
