import type { HAP, PlatformAccessory, Service } from 'homebridge'

import type { CameraConfig } from './settings.js'

import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { fileDetailsStore } from './cameraDetailsStore.js'
import { Logger } from './logger.js'
import { FfmpegPlatform } from './platform.js'
import { StreamingDelegate } from './streamingDelegate.js'

// The services of a camera's accessory, set up by the platform on a real accessory of HAP-NodeJS
// 2.4 and of the HAP-NodeJS Homebridge brings, as Homebridge hands it over: new, or from its cache.

// The prebuffer would start FFmpeg; nothing here records.
vi.mock('./prebuffer.js', () => ({
  // A function, not an arrow: the code calls it with `new`.
  // eslint-disable-next-line prefer-arrow-callback
  PreBuffer: vi.fn(function () {
    return { running: false, startPreBuffer: vi.fn(async () => {}), stop: vi.fn() }
  }),
}))

interface Library {
  hap: HAP
  /** HAP-NodeJS's identifier cache, which numbers services as a publish does. */
  IdentifierCache: new (username: string) => unknown
}

async function library(entry: string): Promise<Library> {
  const hap = await import(pathToFileURL(entry).href)
  const { IdentifierCache } = await import(pathToFileURL(join(dirname(entry), 'lib', 'model', 'IdentifierCache.js')).href)
  return { hap, IdentifierCache }
}

const require = createRequire(import.meta.url)
const libraries: Array<[string, () => Promise<Library>]> = [
  ['HAP-NodeJS 2.4', () => library(require.resolve('@homebridge/hap-nodejs'))],
  ['the HAP-NodeJS Homebridge brings', () => library(createRequire(require.resolve('homebridge')).resolve('@homebridge/hap-nodejs'))],
]

const USERNAME = 'AA:BB:CC:DD:EE:01'

function camera(settings: Partial<CameraConfig> = {}): CameraConfig {
  return { name: 'Porch', motion: true, ...settings, videoConfig: { source: '-i rtsp://192.0.2.10/stream', recording: true, ...settings.videoConfig } }
}

function platformFor(hap: HAP, cameraConfig: CameraConfig, storagePath?: string): FfmpegPlatform {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }
  const api = { hap, on: vi.fn(), user: { storagePath: () => storagePath } }
  return new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [cameraConfig] } as any, api as any)
}

interface Cached {
  accessory: PlatformAccessory
  /** The instance IDs of the motion sensor and its Motion Detected as 4.4.0 published them. */
  iids: { service?: number, motion?: number }
}

/**
 * The camera's accessory as 4.4.0 left it in Homebridge's cache, its motion sensor added after the
 * controller and not linked, numbered as its publish numbered it.
 */
function cachedFrom440({ hap, IdentifierCache }: Library, cameraConfig: CameraConfig, cache: unknown): Cached {
  const accessory = new (hap as any).Accessory(cameraConfig.name, hap.uuid.generate(cameraConfig.name!))
  const log = new Logger({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() } as any)
  const delegate = new StreamingDelegate(log, structuredClone(cameraConfig), { on: vi.fn() } as any, hap, accessory)
  accessory.configureController(delegate.controller)
  const sensor = accessory.addService(new hap.Service.MotionSensor(cameraConfig.name))
  sensor.updateCharacteristic(hap.Characteristic.MotionDetected, true)
  accessory._assignIDs(cache ?? new IdentifierCache(USERNAME))
  return {
    accessory: (hap as any).Accessory.deserialize(JSON.parse(JSON.stringify((hap as any).Accessory.serialize(accessory)))),
    iids: { service: sensor.iid, motion: sensor.getCharacteristic(hap.Characteristic.MotionDetected).iid },
  }
}

function recordingLinks(hap: HAP, accessory: PlatformAccessory): Array<Service> {
  return accessory.getService(hap.Service.CameraRecordingManagement)?.linkedServices ?? []
}

describe.each(libraries)('the motion sensor with %s', (_name, load) => {
  it('is on a new camera\'s accessory, linked to recording, and reports motion', async () => {
    const { hap } = await load()
    const config = camera()
    const platform = platformFor(hap, config)
    const accessory = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch')) as PlatformAccessory

    platform.setupAccessory(accessory, config)

    const sensors = accessory.services.filter(service => service.UUID === hap.Service.MotionSensor.UUID)
    expect(sensors).toHaveLength(1)
    expect(sensors[0].subtype).toBeUndefined()
    expect(sensors[0].displayName).toBe('Porch')
    expect(recordingLinks(hap, accessory)).toContain(sensors[0])
    expect(sensors[0].testCharacteristic(hap.Characteristic.StatusActive)).toBe(true)

    platform.cameraEvents(accessory).reportMotion(true)
    expect(sensors[0].getCharacteristic(hap.Characteristic.MotionDetected).value).toBe(true)
  })

  it('stays the same service on a camera from Homebridge\'s cache, now linked to recording', async () => {
    const lib = await load()
    const { hap, IdentifierCache } = lib
    const config = camera()
    const cache = new IdentifierCache(USERNAME)
    const { accessory, iids } = cachedFrom440(lib, config, cache)
    const cached = accessory.getService(hap.Service.MotionSensor)!
    expect(iids.service).toBeGreaterThan(0)

    platformFor(hap, config).setupAccessory(accessory, config)
    ;(accessory as any)._assignIDs(cache)

    const sensors = accessory.services.filter(service => service.UUID === hap.Service.MotionSensor.UUID)
    expect(sensors).toEqual([cached])
    expect(sensors[0].subtype).toBeUndefined()
    expect({ service: sensors[0].iid, motion: sensors[0].getCharacteristic(hap.Characteristic.MotionDetected).iid }).toEqual(iids)
    expect(recordingLinks(hap, accessory)).toContain(cached)
    // Motion from before the restart is over, as it was with the sensor 4.4.0 made anew.
    expect(cached.getCharacteristic(hap.Characteristic.MotionDetected).value).toBe(false)
  })

  it('stays the same service on a camera this version put in Homebridge\'s cache, from one restart to the next', async () => {
    const { hap, IdentifierCache } = await load()
    const config = camera()
    const cache = new IdentifierCache(USERNAME)
    const first = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch'))
    platformFor(hap, config).setupAccessory(first, config)
    first._assignIDs(cache)
    const published = first.getService(hap.Service.MotionSensor)!
    const iids = { service: published.iid, motion: published.getCharacteristic(hap.Characteristic.MotionDetected).iid }
    const restart = (accessory: PlatformAccessory): PlatformAccessory => (hap as any).Accessory.deserialize(JSON.parse(JSON.stringify((hap as any).Accessory.serialize(accessory))))

    const again = restart(first)
    platformFor(hap, config).setupAccessory(again, config)
    ;(again as any)._assignIDs(cache)
    const sensors = again.services.filter(service => service.UUID === hap.Service.MotionSensor.UUID)
    expect(sensors).toHaveLength(1)
    expect({ service: sensors[0].iid, motion: sensors[0].getCharacteristic(hap.Characteristic.MotionDetected).iid }).toEqual(iids)
    expect(recordingLinks(hap, again).filter(service => service.UUID === hap.Service.MotionSensor.UUID)).toEqual([sensors[0]])

    const off = camera({ motion: false })
    const without = restart(again)
    expect(() => platformFor(hap, off).setupAccessory(without, off)).not.toThrow()
    expect(without.getService(hap.Service.MotionSensor)).toBeUndefined()
    expect(recordingLinks(hap, without).filter(service => service.UUID === hap.Service.MotionSensor.UUID)).toEqual([])
  })

  it('is on a camera that does not record too', async () => {
    const { hap } = await load()
    const config = camera({ videoConfig: { recording: false } })
    const accessory = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch')) as PlatformAccessory

    platformFor(hap, config).setupAccessory(accessory, config)

    expect(accessory.getService(hap.Service.MotionSensor)).toBeDefined()
    expect(accessory.getService(hap.Service.CameraRecordingManagement)).toBeUndefined()
  })

  it('leaves a camera whose motion is turned off', async () => {
    const lib = await load()
    const { hap } = lib
    const { accessory } = cachedFrom440(lib, camera(), undefined)
    const config = camera({ motion: false })

    platformFor(hap, config).setupAccessory(accessory, config)

    expect(accessory.getService(hap.Service.MotionSensor)).toBeUndefined()
    expect(recordingLinks(hap, accessory).filter(service => service.UUID === hap.Service.MotionSensor.UUID)).toEqual([])
  })
})

describe.each(libraries)('the details in the Home app with %s', (_name, load) => {
  const address = 'http://192.0.2.10/onvif/device_service'

  function storage(): string {
    const path = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-details-'))
    onTestFinished(() => rmSync(path, { recursive: true, force: true }))
    return path
  }

  function shown(hap: HAP, accessory: PlatformAccessory): Record<string, unknown> {
    const info = accessory.getService(hap.Service.AccessoryInformation)!
    return Object.fromEntries((['Manufacturer', 'Model', 'SerialNumber', 'FirmwareRevision'] as const).map(name => [name, info.getCharacteristic(hap.Characteristic[name]).value]))
  }

  it('are the plugin\'s defaults for a camera that sets none and was never heard', async () => {
    const { hap } = await load()
    const config = camera()
    const accessory = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch')) as PlatformAccessory
    platformFor(hap, config, storage()).setupAccessory(accessory, config)
    expect(shown(hap, accessory)).toMatchObject({ Manufacturer: 'Homebridge', Model: 'Camera FFmpeg', SerialNumber: 'SerialNumber', FirmwareRevision: expect.stringMatching(/^\d+\.\d+\.\d+/) })
  })

  it('are what the camera said at the last start, from the start, where the settings leave them empty', async () => {
    const { hap } = await load()
    const path = storage()
    fileDetailsStore(path).write('Porch', { address }, { manufacturer: 'Acme', model: 'Cam 1000', serialNumber: 'ACME0001', firmwareRevision: '5.7.3' })
    const config = camera({ model: 'Porch Cam', onvif: { address } } as Partial<CameraConfig>)
    const accessory = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch')) as PlatformAccessory
    platformFor(hap, config, path).setupAccessory(accessory, config)
    expect(shown(hap, accessory)).toEqual({ Manufacturer: 'Acme', Model: 'Porch Cam', SerialNumber: 'ACME0001', FirmwareRevision: '5.7.3' })
  })

  it('are not what another camera said: the link changed, or is gone', async () => {
    const { hap } = await load()
    const path = storage()
    fileDetailsStore(path).write('Porch', { address }, { manufacturer: 'Acme' })
    for (const onvif of [{ address: 'http://192.0.2.11/onvif/device_service' }, undefined]) {
      const config = camera({ onvif } as Partial<CameraConfig>)
      const accessory = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch')) as PlatformAccessory
      platformFor(hap, config, path).setupAccessory(accessory, config)
      expect(shown(hap, accessory).Manufacturer).toBe('Homebridge')
    }
  })
})
