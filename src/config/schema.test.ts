// RT-6: what the page writes passes config.schema.json, as the Homebridge UI's own form would check it.
import type { Control } from './controls.js'

import { readFileSync } from 'node:fs'

import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'

import { blockOf, CONTROLS, PLUGIN_CONTROLS } from './controls.js'
import { controlBlocks, controlCameras } from './controls.test.helper.js'
import { addCamera, cameraList, exportConfig, loadConfig, removeCamera } from './patch.js'
import { saveProblems } from './saveCheck.js'

type Schema = Record<string, unknown>

/**
 * The plugin's schema as JSON Schema. Homebridge marks a required property with `required: true`
 * on the property itself; JSON Schema lists them on the object. A required property with a
 * default is filled in by the form, so it counts as there.
 */
export function asJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(asJsonSchema)
  }
  if (typeof node !== 'object' || node === null) {
    return node
  }
  const result: Schema = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'required' && typeof value === 'boolean') {
      continue
    }
    result[key] = key === 'properties' && typeof value === 'object' && value !== null
      ? Object.fromEntries(Object.entries(value).map(([name, property]) => [name, asJsonSchema(property)]))
      : asJsonSchema(value)
  }
  const properties = (node as Schema).properties as Record<string, Schema> | undefined
  if (properties) {
    const required = Object.entries(properties).filter(([, property]) => property.required === true && !('default' in property)).map(([name]) => name)
    if (required.length > 0) {
      result.required = required
    }
  }
  return result
}

const file = JSON.parse(readFileSync(new URL('../../config.schema.json', import.meta.url), 'utf8')) as { pluginAlias: string, schema: Schema }
const blockSchema = asJsonSchema({ type: 'object', properties: { platform: { type: 'string' }, ...file.schema } })
const validate = new Ajv({ strict: false, allErrors: true }).compile(blockSchema as Schema)

/** What the schema finds wrong with a block, as paths and keywords. */
function errors(block: unknown): Array<string> {
  validate(block)
  return (validate.errors ?? []).map(error => `${error.instancePath} ${error.keyword} ${JSON.stringify(error.params)}`)
}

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
