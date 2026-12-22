// RT-6: what the page writes passes config.schema.json, as the Homebridge UI's own form would check it.
import type { Control } from './controls.js'
import type { Schema } from './schema.test.helper.js'

import { describe, expect, it } from 'vitest'

import { blockOf, CONTROLS, PLUGIN_CONTROLS } from './controls.js'
import { controlBlocks, controlCameras } from './controls.test.helper.js'
import { addCamera, cameraList, exportConfig, loadConfig, removeCamera } from './patch.js'
import { saveProblems } from './saveCheck.js'
import { schemaErrors, schemaFile } from './schema.test.helper.js'

const file = schemaFile
const errors = schemaErrors()

describe('the schema as the tests read it', () => {
  it('requires a camera\'s name and source, and lets the form fill in what has a default', () => {
    expect(errors({ platform: file.pluginAlias, cameras: [{ name: 'A', videoConfig: { source: '-i x' } }] })).toEqual([])
    expect(errors({ platform: file.pluginAlias, cameras: [{ videoConfig: {} }] })).toHaveLength(2)
  })
})

describe('the onvif block', () => {
  const camera = (onvif: unknown): unknown => ({ platform: file.pluginAlias, cameras: [{ name: 'A', videoConfig: { source: '-i x' }, onvif }] })

  it('takes every key the plugin reads', () => {
    expect(errors(camera({
      address: 'http://192.168.1.21/onvif/device_service',
      username: 'admin',
      password: 'pw',
      deviceId: 'urn:uuid:1',
      profile: 'Profile_1',
      subProfile: 'Profile_2',
      events: true,
      motion: { topics: [{ topic: 'RuleEngine/CellMotionDetector/Motion', item: 'IsMotion', source: 'VideoSource_1', match: 'exact' }], end: 'auto', hold: 30 },
      doorbell: { topics: [{ topic: 'Visitor', match: 'contains' }] },
    }))).toEqual([])
    // An empty list: no event counts.
    expect(errors(camera({ motion: { topics: [] }, doorbell: { topics: [] } }))).toEqual([])
  })

  it('refuses what the plugin cannot use', () => {
    expect(errors(camera({ motion: { end: 'later' } }))).not.toEqual([])
    expect(errors(camera({ motion: { hold: 0 } }))).not.toEqual([])
    expect(errors(camera({ doorbell: { topics: [{ item: 'State' }] } }))).not.toEqual([])
    expect(errors(camera({ events: 'yes' }))).not.toEqual([])
  })

  it('gives the form no default to write and hides the password', () => {
    const onvif = (file.schema.cameras as Schema & { items: { properties: { onvif: Schema } } }).items.properties.onvif
    expect(JSON.stringify(onvif)).not.toContain('"default"')
    expect(onvif).toMatchObject({ properties: { password: { 'x-schema-form': { type: 'password' } } } })
  })
})

describe('the talkback block', () => {
  const camera = (talkback: unknown): unknown => ({ platform: file.pluginAlias, cameras: [{ name: 'A', videoConfig: { source: '-i x', talkback } }] })

  it('takes every key the plugin reads, and what the classic form writes', () => {
    expect(errors(camera({ type: 'hikvision', host: '192.0.2.10', port: 8080, username: 'admin', password: 'pw', channel: 2, https: true }))).toEqual([])
    for (const type of ['onvif', 'tplink', 'tplink-streamd', 'hikvision']) {
      expect(errors(camera({ type })), type).toEqual([])
    }
    expect(errors(camera({ https: false }))).toEqual([])
  })

  it('refuses what the plugin cannot use', () => {
    expect(errors(camera({ type: 'reolink' }))).not.toEqual([])
    expect(errors(camera({ type: 'tplink', port: 0 }))).not.toEqual([])
    expect(errors(camera({ type: 'hikvision', channel: 0 }))).not.toEqual([])
    expect(errors(camera('hikvision'))).not.toEqual([])
  })

  it('gives the form no default to write and hides the password', () => {
    const video = (file.schema.cameras as Schema & { items: { properties: { videoConfig: { properties: { talkback: Schema } } } } }).items.properties.videoConfig.properties.talkback
    expect(JSON.stringify(video)).not.toContain('"default"')
    expect(video).toMatchObject({ properties: { password: { 'x-schema-form': { type: 'password' } } } })
  })
})

describe('the keys of HomeKit\'s newer camera form', () => {
  const camera = (settings: Record<string, unknown>, tiers?: unknown): unknown => ({
    platform: file.pluginAlias,
    cameras: [{ name: 'A', ...settings, videoConfig: { source: '-i x', subSource: '-i y', ...(tiers === undefined ? {} : { tiers }) } }],
  })
  const tier = { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 30, bitrate: 1800 }

  it('takes either form, and tiers as the settings page writes them', () => {
    expect(errors(camera({ homekitForm: 'legacy' }))).toEqual([])
    expect(errors(camera({ homekitForm: 'modern' }, [
      { ...tier, peakBitrate: 2000, use: 'both' },
      { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180, use: 'view', keepRunning: true },
    ]))).toEqual([])
    expect(errors(camera({}, [{ ...tier, codec: 'h264', fps: 12.5 }]))).toEqual([])
  })

  it('refuses what the plugin cannot read', () => {
    expect(errors(camera({ homekitForm: 'auto' }))).not.toEqual([])
    expect(errors(camera({}, [{ ...tier, stream: 'stillImageSource' }]))).not.toEqual([])
    expect(errors(camera({}, [{ ...tier, codec: 'av1' }]))).not.toEqual([])
    expect(errors(camera({}, [{ ...tier, use: 'snapshot' }]))).not.toEqual([])
    expect(errors(camera({}, [{ ...tier, width: 0 }]))).not.toEqual([])
    expect(errors(camera({}, [{ ...tier, fps: 0 }]))).not.toEqual([])
    expect(errors(camera({}, [{ ...tier, width: undefined }]))).not.toEqual([])
    expect(errors(camera({}, [tier, tier, tier, tier]))).not.toEqual([])
  })

  it('gives the form no default to write', () => {
    const properties = (file.schema.cameras as Schema & { items: { properties: Record<string, Schema> & { videoConfig: { properties: { tiers: Schema } } } } }).items.properties
    expect(JSON.stringify(properties.homekitForm)).not.toContain('"default"')
    expect(JSON.stringify(properties.videoConfig.properties.tiers)).not.toContain('"default"')
  })
})

describe('the classic form', () => {
  const layout = (file as unknown as { layout: Array<unknown> }).layout

  /** The property of the schema a layout key names, such as cameras[].videoConfig.tiers[].fps; undefined when there is none. */
  function property(key: string): Schema | undefined {
    let node: Schema | undefined = { properties: file.schema }
    for (const part of key.split('.')) {
      const list = part.endsWith('[]')
      node = (node?.properties as Record<string, Schema> | undefined)?.[list ? part.slice(0, -2) : part]
      if (list) {
        node = node?.items as Schema | undefined
      }
    }
    return node
  }

  /** Every key the layout names, with the sections it is in. */
  function keys(items: Array<unknown>, sections: Array<Schema> = []): Array<{ key: string, sections: Array<Schema> }> {
    return items.flatMap((item) => {
      if (typeof item === 'string') {
        return [{ key: item, sections }]
      }
      const entry = item as Schema
      const inside = Array.isArray(entry.items) ? keys(entry.items, entry.type === 'section' ? [...sections, entry] : sections) : []
      return typeof entry.key === 'string' ? [{ key: entry.key, sections }, ...inside] : inside
    })
  }

  it('names only keys the schema has, as the Homebridge UI needs to draw it', () => {
    const named = keys(layout)
    expect(named.length).toBeGreaterThan(50)
    expect(named.filter(({ key }) => property(key) === undefined).map(({ key }) => key)).toEqual([])
  })

  it('shows the keys of HomeKit\'s newer form in a section of their own, closed until it is opened, with what each is for', () => {
    const named = keys(layout)
    for (const key of ['cameras[].homekitForm', 'cameras[].videoConfig.tiers', ...['stream', 'codec', 'width', 'height', 'fps', 'bitrate', 'peakBitrate', 'use', 'keepRunning'].map(name => `cameras[].videoConfig.tiers[].${name}`)]) {
      const found = named.find(entry => entry.key === key)
      expect(found, key).toBeDefined()
      expect(found!.sections.at(-1), key).toMatchObject({ title: 'HomeKit Camera Type (iOS 27)', expandable: true, expanded: false })
      expect(property(key)!.title, key).toBeTruthy()
    }
    for (const key of ['cameras[].homekitForm', 'cameras[].videoConfig.tiers', 'cameras[].videoConfig.tiers[].codec', 'cameras[].videoConfig.tiers[].bitrate']) {
      expect(property(key)!.description, key).toBeTruthy()
    }
  })

  it('draws Keep Running only for a tier with a stream, so the empty tier it shows a camera without tiers is not saved', () => {
    // The form shows every camera an empty tier, and writes false for each checkbox it draws: a
    // camera without tiers would get "tiers": [{ "keepRunning": false }] at each save.
    const entry = JSON.stringify(layout).match(/\{"key":"cameras\[\]\.videoConfig\.tiers\[\]\.keepRunning","condition":\{"functionBody":("(?:[^"\\]|\\.)*")\}\}/)
    expect(entry).not.toBeNull()
    // The Homebridge UI runs a condition as a function of the platform's config and the item's indexes.
    // eslint-disable-next-line no-new-func
    const shown = new Function('model', 'arrayIndices', JSON.parse(entry![1]!)) as (model: unknown, arrayIndices: Array<number>) => boolean
    const model = { cameras: [{ name: 'A', videoConfig: { source: '-i x' } }, { name: 'B', videoConfig: { source: '-i x', tiers: [{ stream: 'source' }, {}] } }] }
    expect(shown(model, [0, 0])).toBe(false)
    expect(shown(model, [1, 0])).toBe(true)
    expect(shown(model, [1, 1])).toBe(false)
    expect(shown({}, [0, 0])).toBe(false)
  })
})

describe('every control, over every camera shared in docs/_configs and a few more (RT-6)', () => {
  for (const [id, control] of Object.entries(CONTROLS) as Array<[string, Control<unknown>]>) {
    it(`${id}: a valid camera stays valid, and nothing new is wrong with any other`, () => {
      let tried = 0
      for (const { label, draft, index } of controlCameras()) {
        const camera = cameraList(draft)[index]!
        if (!control.usable(camera)) {
          continue
        }
        const block = (blocks: unknown): unknown => (blocks as Array<unknown>)[0]
        const before = new Set(errors(block(exportConfig(draft))))
        for (const value of control.others(camera)) {
          tried++
          const changed = control.write(draft, index, value)
          // A camera with no name or stream address keeps SAVE off, so the page never hands it
          // over: clearing the name, or a setting on a camera that has no source yet.
          if (saveProblems(changed).some(problem => problem.index === index)) {
            continue
          }
          const after = errors(block(exportConfig(changed)))
          expect(after.filter(error => !before.has(error)), `${id} ${label} → ${JSON.stringify(value)}`).toEqual([])
        }
      }
      expect(tried).toBeGreaterThan(0)
    })
  }

  it('a camera added through the add flow is valid, on a fresh install too', () => {
    const camera = { name: 'Porch', videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.30/live' } }
    const fresh = exportConfig(addCamera(loadConfig([]), camera)) as Array<Schema>
    // The Homebridge UI adds the platform name to the block it is handed.
    expect(errors({ platform: file.pluginAlias, ...fresh[0] })).toEqual([])
    const sample = loadConfig([{ platform: file.pluginAlias, cameras: [{ name: 'Front Door', videoConfig: { source: '-i x' } }] }])
    expect(errors((exportConfig(removeCamera(addCamera(sample, camera), 0)) as Array<unknown>)[0])).toEqual([])
  })
})

describe('the plugin\'s own settings, over the block of every shared config and a few more (RT-6)', () => {
  for (const [id, control] of Object.entries(PLUGIN_CONTROLS) as Array<[string, Control<unknown>]>) {
    it(`${id}: a valid block stays valid, and nothing new is wrong with any other`, () => {
      let tried = 0
      for (const { label, draft } of controlBlocks()) {
        const block = blockOf(draft)
        if (!control.usable(block)) {
          continue
        }
        // The Homebridge UI adds the platform name to the block it is handed.
        const first = (blocks: unknown): unknown => ({ platform: file.pluginAlias, ...(blocks as Array<Record<string, unknown>>)[0] })
        const before = new Set(draft.shape === 'empty' ? [] : errors(first(exportConfig(draft))))
        for (const value of control.others(block)) {
          tried++
          const after = errors(first(exportConfig(control.write(draft, 0, value))))
          expect(after.filter(error => !before.has(error)), `${id} ${label} → ${JSON.stringify(value)}`).toEqual([])
        }
      }
      expect(tried).toBeGreaterThan(0)
    })
  }
})
