import type { RuntimeFacts } from '../../runtimeFacts.js'

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fileDetailsStore } from '../../cameraDetailsStore.js'
import { CameraStatusKeeper } from '../../cameraStatus.js'
import { runtimeFactsPath, writeRuntimeFacts } from '../../runtimeFacts.js'
import { cachedAccessories } from './cachedAccessories.js'
import { cameraStatusAnswer } from './cameraStatus.js'
import { runtimeAnswer } from './runtime.js'

const PLUGIN = '@homebridge-plugins/homebridge-camera-ffmpeg'

function facts(pluginVersion: string, modernCameraSupported = false): RuntimeFacts {
  return {
    schema: 1,
    writtenAt: '2026-12-18T08:00:00.000Z',
    pid: 4242,
    pluginVersion,
    homebridgeVersion: '2.5.1',
    hapVersion: '2.1.6',
    nodeVersion: '24.11.0',
    modernCameraSupported,
    ffmpeg: { path: '/usr/local/bin/ffmpeg' },
  }
}

describe('the settings page\'s server', () => {
  let storage: string

  beforeEach(async () => {
    storage = await mkdtemp(join(tmpdir(), 'camera-ffmpeg-ui-'))
  })

  afterEach(async () => {
    await rm(storage, { recursive: true, force: true })
  })

  it('passes on how the cameras are doing, from a plugin that runs', async () => {
    expect(await cameraStatusAnswer(undefined)).toEqual({})
    expect(await cameraStatusAnswer(storage)).toEqual({})
    const keeper = new CameraStatusKeeper(storage)
    keeper.camera('Porch').broken()
    await vi.waitFor(async () => expect(await cameraStatusAnswer(storage)).toEqual({ status: { startedAt: expect.any(String), cameras: { Porch: { broken: { runs: 1, last: expect.any(String) } } } } }), { timeout: 3000 })
    keeper.stop()
    expect(await cameraStatusAnswer(storage)).toEqual({})
  })

  describe('/runtime', () => {
    it('passes on what the running plugin wrote', async () => {
      await writeRuntimeFacts(storage, facts('4.4.0'))
      expect(await runtimeAnswer(storage, '4.4.0')).toEqual({
        pluginVersion: '4.4.0',
        running: facts('4.4.0'),
        restartPending: false,
        modernCamera: false,
        cameraDetails: {},
      })
    })

    it('knows only its own version where the plugin wrote nothing', async () => {
      const unknown = { pluginVersion: '4.4.0', restartPending: false, modernCamera: false, cameraDetails: {} }
      expect(await runtimeAnswer(storage, '4.4.0')).toEqual(unknown)
      expect(await runtimeAnswer(undefined, '4.4.0')).toEqual(unknown)
      expect(await runtimeAnswer(join(storage, 'missing'), '4.4.0')).toEqual(unknown)

      await mkdir(join(storage, 'camera-ffmpeg'))
      await writeFile(runtimeFactsPath(storage), '{ "schema": 1, "pluginVersion"')
      expect(await runtimeAnswer(storage, '4.4.0')).toEqual(unknown)
      await writeFile(runtimeFactsPath(storage), JSON.stringify({ ...facts('4.4.0'), schema: 2 }))
      expect(await runtimeAnswer(storage, '4.4.0')).toEqual(unknown)
    })

    it('passes on what the cameras reported of themselves to the running plugin', async () => {
      const address = 'http://192.168.1.21/onvif/device_service'
      fileDetailsStore(storage).write('Porch', { address, deviceId: 'urn:uuid:1' }, { manufacturer: 'Acme', firmwareRevision: '5.7.3' })
      expect((await runtimeAnswer(storage, '4.5.0')).cameraDetails).toEqual({
        Porch: { address, deviceId: 'urn:uuid:1', details: { manufacturer: 'Acme', firmwareRevision: '5.7.3' }, heardAt: expect.any(String) },
      })
    })

    it('says a restart is pending while Homebridge still runs the version before an update', async () => {
      await writeRuntimeFacts(storage, facts('4.4.0', true))
      const answer = await runtimeAnswer(storage, '4.5.0')
      expect(answer.restartPending).toBe(true)
      // What the old version could do says nothing about the new one.
      expect(answer.modernCamera).toBe(false)
    })

    it('offers the newer camera form only on the word of the running plugin', async () => {
      await writeRuntimeFacts(storage, facts('4.5.0', true))
      expect((await runtimeAnswer(storage, '4.5.0')).modernCamera).toBe(true)
      await writeRuntimeFacts(storage, facts('4.5.0', false))
      expect((await runtimeAnswer(storage, '4.5.0')).modernCamera).toBe(false)
    })
  })

  describe('/cachedAccessories', () => {
    const cache = (file: string, accessories: unknown): Promise<void> =>
      writeFile(join(storage, 'accessories', file), typeof accessories === 'string' ? accessories : JSON.stringify(accessories))

    beforeEach(async () => {
      await mkdir(join(storage, 'accessories'))
    })

    it('names this plugin\'s accessories on the main bridge and on child bridges', async () => {
      await cache('cachedAccessories', [
        { plugin: PLUGIN, platform: 'Camera-ffmpeg', displayName: 'Garage', UUID: 'a' },
        { plugin: 'homebridge-lamps', platform: 'Lamps', displayName: 'Lamp', UUID: 'b' },
      ])
      await cache('cachedAccessories.0E1122334455', [{ plugin: PLUGIN, displayName: 'Shed' }])
      await cache('cachedAccessories.0E1122334455.bak', [{ plugin: PLUGIN, displayName: 'Old' }])
      await cache('cachedMatterAccessories', [{ plugin: PLUGIN, displayName: 'Other' }])
      expect(await cachedAccessories(storage, PLUGIN)).toEqual([{ displayName: 'Garage' }, { displayName: 'Shed' }])
    })

    it('finds nothing where the cache is missing or cannot be read', async () => {
      expect(await cachedAccessories(undefined, PLUGIN)).toEqual([])
      expect(await cachedAccessories(join(storage, 'missing'), PLUGIN)).toEqual([])
      expect(await cachedAccessories(storage, PLUGIN)).toEqual([])

      await cache('cachedAccessories', '[{ "plugin": ')
      await cache('cachedAccessories.0E1122334455', { plugin: PLUGIN, displayName: 'Not a list' })
      await cache('cachedAccessories.AABBCCDDEEFF', [null, 7, { plugin: PLUGIN }, { plugin: PLUGIN, displayName: 'Porch' }])
      expect(await cachedAccessories(storage, PLUGIN)).toEqual([{ displayName: 'Porch' }])
    })
  })
})
