import type { Control } from './controls.js'
import type { ConfigDraft } from './patch.js'

import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { CONTROLS, unknownSettings } from './controls.js'
import { changes } from './diff.js'
import { docConfigs } from './docSamples.test.helper.js'
import { addCamera, cameraList, exportConfig, loadConfig } from './patch.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/controls.ts loaded homebridge')
})

const text = (value: unknown): string => JSON.stringify(value)

/** JSON with every object's keys in order, to compare what does not depend on it. */
function sorted(value: unknown): string {
  return JSON.stringify(value, (_, entry: unknown) => typeof entry === 'object' && entry !== null && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
    : entry)
}

/** Cameras the page sees often and the shared ones miss, each in a block of its own. */
const HAND_MADE: Array<Record<string, unknown>> = [
  { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/Streaming/Channels/101' } },
  { name: 'Spaced', videoConfig: { source: '-re  -rtsp_transport   udp -i  rtsp://192.168.1.22/live', subSource: '-i rtsp://u:p@192.168.1.22/sub' } },
  { name: 'Late transport', videoConfig: { source: '-re -rtsp_transport tcp -i RTSP://192.168.1.23/a' } },
  { name: 'Plain', videoConfig: { source: '-i http://192.168.1.24/video.mjpg' } },
  { name: 'Odd values', manufacturer: 7, model: null, videoConfig: { source: '-i x' } },
  { name: 'No video settings' },
]

function cameras(): Array<{ label: string, draft: ConfigDraft, index: number }> {
  const found: Array<{ label: string, draft: ConfigDraft, index: number }> = []
  for (const { file, block } of docConfigs().blocks) {
    const draft = loadConfig([block])
    cameraList(draft).forEach((_, index) => found.push({ label: `${file} #${index}`, draft, index }))
  }
  HAND_MADE.forEach(camera => found.push({ label: String(camera.name), draft: loadConfig([{ platform: 'Camera-ffmpeg', cameras: [camera] }]), index: 0 }))
  // A camera added on this visit has nothing to go back to but itself.
  const added = addCamera(loadConfig([]), { name: 'New', videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.30/live' } })
  found.push({ label: 'new camera', draft: added, index: 0 })
  return found
}

/** RT-3 and RT-4 for one control over every camera; returns how many changes were tried. */
function check(id: string, control: Control<unknown>): number {
  let tried = 0
  const declared = control.paths.map(path => text(path))
  for (const { label, draft, index } of cameras()) {
    const camera = cameraList(draft)[index]!
    if (!control.usable(camera)) {
      continue
    }
    const before = text(exportConfig(draft))
    const own = control.read(camera)
    for (const value of control.others(camera)) {
      tried++
      const changed = control.write(draft, index, value)
      const where = `${id} ${label} → ${text(value)}`
      // RT-4: the change is the control's own keys, and only them.
      const paths = changes(cameraList(draft)[index], cameraList(changed)[index]).map(change => text(change.path))
      expect(paths.length, where).toBeGreaterThan(0)
      expect(paths.filter(path => !declared.includes(path)), where).toEqual([])
      expect(text(cameraList(changed).filter((_, at) => at !== index)), where).toBe(text(cameraList(draft).filter((_, at) => at !== index)))
      expect(control.read(cameraList(changed)[index]!), where).toEqual(value)
      // RT-3: putting the value back gives the camera back as it was. A camera added on this visit
      // has no loaded order to go back to: a key taken out and put back goes last.
      const back = exportConfig(control.write(changed, index, own))
      expect(label === 'new camera' ? sorted(back) : text(back), where).toBe(label === 'new camera' ? sorted(JSON.parse(before)) : before)
    }
  }
  return tried
}

describe('every control, over every camera shared in docs/_configs and a few more', () => {
  for (const [id, control] of Object.entries(CONTROLS)) {
    it(`${id}: changes only its own keys, and gives them back as loaded (RT-3, RT-4)`, () => {
      expect(check(id, control as Control<unknown>)).toBeGreaterThan(0)
    })
  }
})

describe('settings the page does not show', () => {
  it('are the ones config.schema.json does not list', () => {
    const schema = JSON.parse(readFileSync(new URL('../../config.schema.json', import.meta.url), 'utf8'))
    const properties = schema.schema.cameras.items.properties
    const camera = Object.fromEntries(Object.keys(properties).map(key => [key, {}]))
    camera.videoConfig = Object.fromEntries(Object.keys(properties.videoConfig.properties).map(key => [key, 1]))
    camera.mqtt = Object.fromEntries(Object.keys(properties.mqtt.properties).map(key => [key, 1]))
    expect(unknownSettings(camera)).toEqual([])
    expect(unknownSettings({ ...camera, unbridge: true }).map(entry => entry.path)).toEqual([['unbridge']])
  })
})
