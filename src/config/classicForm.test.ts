// The classic form's own changes stay out of the draft, and the user's go in.
import { describe, expect, it } from 'vitest'

import { adoptFormChanges, isFormDefault } from './classicForm.js'
import { cameraList, isChanged, loadConfig, removedCameras, setValue } from './patch.js'
import { schemaFile } from './schema.test.helper.js'

const LOADED = [{
  platform: 'Camera-ffmpeg',
  name: 'Camera FFmpeg',
  porthttp: 8080,
  myOwnKey: 'kept',
  cameras: [
    { name: 'Front Door', manufacturer: '', motion: true, unbridge: true, videoConfig: { source: '-i rtsp://192.168.1.21/stream1', maxFPS: '15', audio: 'true', mapvideo: '', extra: 1 } },
    { name: 'Driveway', onvif: { address: '192.168.1.22', motion: { topics: [] }, mine: { deep: [1] } }, videoConfig: { source: '-i rtsp://192.168.1.22/live', vcodec: 'copy' } },
    { name: 'Garage', videoConfig: { source: '-i rtsp://192.168.1.23/live' } },
  ],
}]

/** What the form of the Homebridge UI 5.31 makes of a camera as it opens, seen in a running one. */
function filled(camera: Record<string, any>, onvif: object = {}): Record<string, any> {
  return {
    motion: false,
    doorbell: false,
    switches: false,
    motionDoorbell: false,
    ffmpegMotionDetection: false,
    ...camera,
    videoConfig: { talkback: { https: false }, forceMax: false, acodec: 'libfdk_aac', audio: false, debug: false, debugReturn: false, recording: false, prebuffer: false, ...camera.videoConfig },
    onvif: { ignoreSnapshot: false, events: false, ...onvif },
  }
}
// No platform and none of the keys the schema does not have; text that is a number or a switch as one; no empty text.
const FILLED = [{
  name: 'Camera FFmpeg',
  porthttp: 8080,
  cameras: [
    filled({ name: 'Front Door', motion: true, videoConfig: { source: '-i rtsp://192.168.1.21/stream1', maxFPS: 15, audio: true } }),
    filled({ name: 'Driveway', videoConfig: { source: '-i rtsp://192.168.1.22/live', vcodec: 'copy' } }, { address: '192.168.1.22' }),
    filled({ name: 'Garage', videoConfig: { source: '-i rtsp://192.168.1.23/live' } }),
  ],
  tlsmqtt: false,
  localhttp: false,
}]

const draft = loadConfig(LOADED)
const base = { blocks: FILLED, origins: draft.cameraOrigins }
function form(change: (block: Record<string, any>) => void): unknown {
  const blocks = structuredClone(FILLED)
  change(blocks[0])
  return blocks
}
const text = (value: unknown): string => JSON.stringify(value)

describe('changes made in the classic form', () => {
  it('leaves the draft as it was when the user changed nothing', () => {
    expect(adoptFormChanges(draft, base, structuredClone(FILLED)).draft).toBe(draft)
  })

  it('takes over what the user changed, and nothing the form did by itself', () => {
    const { draft: next } = adoptFormChanges(draft, base, form((block) => {
      block.porthttp = 8081
      block.localhttp = true
      block.cameras[0].name = 'Porch'
      block.cameras[0].videoConfig.maxFPS = 20
      block.cameras[0].mqtt = { motionTopic: 'porch' }
      delete block.cameras[1].videoConfig.vcodec
      block.cameras[1].onvif.events = true
    }))
    const expected = structuredClone(LOADED) as Array<Record<string, any>>
    expected[0].porthttp = 8081
    expected[0].localhttp = true
    expected[0].cameras[0].name = 'Porch'
    expected[0].cameras[0].videoConfig.maxFPS = 20
    expected[0].cameras[0].mqtt = { motionTopic: 'porch' }
    delete expected[0].cameras[1].videoConfig.vcodec
    expected[0].cameras[1].onvif.events = true
    expect(next.blocks).toEqual(expected)
    expect(next.cameraOrigins).toEqual([0, 1, 2])
  })

  it('goes back to the config as loaded when a change is undone in the form', () => {
    const on = form((block) => {
      block.cameras[2].motion = true
      block.cameras[2].videoConfig.acodec = 'copy'
      block.cameras[0].videoConfig.maxFPS = 20
    })
    const first = adoptFormChanges(draft, base, on)
    expect(cameraList(first.draft)[2]).toEqual({ name: 'Garage', motion: true, videoConfig: { source: '-i rtsp://192.168.1.23/live', acodec: 'copy' } })
    const second = adoptFormChanges(first.draft, { blocks: on, origins: first.origins }, FILLED)
    expect(text(second.draft.blocks)).toBe(text(LOADED))
  })

  it('follows cameras that are added, removed and moved', () => {
    const added = form(block => block.cameras.push(filled({ name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.24/live', audio: true } })))
    const one = adoptFormChanges(draft, base, added)
    // A new camera gets none of the form's defaults either.
    expect(cameraList(one.draft)[3]).toEqual({ name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.24/live', audio: true } })
    expect(one.draft.cameraOrigins).toEqual([0, 1, 2, undefined])

    const moved = structuredClone(added) as typeof FILLED
    moved[0].cameras.unshift(moved[0].cameras.splice(2, 1)[0])
    const two = adoptFormChanges(one.draft, { blocks: added, origins: one.origins }, moved)
    expect(two.draft.cameraOrigins).toEqual([2, 0, 1, undefined])
    expect(cameraList(two.draft).map(camera => camera.name)).toEqual(['Garage', 'Front Door', 'Driveway', 'Porch'])
    expect(cameraList(two.draft)[1]).toEqual(LOADED[0].cameras[0])

    const removed = structuredClone(moved)
    removed[0].cameras.splice(1, 1)
    const three = adoptFormChanges(two.draft, { blocks: moved, origins: two.origins }, removed)
    expect(three.draft.cameraOrigins).toEqual([2, 1, undefined])
    expect(removedCameras(three.draft)).toEqual([0])
    expect(three.origins).toEqual([2, 1, undefined])
  })

  it('finds the camera a change belongs to when the form does not have the latest list', () => {
    // The page deleted the first camera, and has not handed that over because of a problem elsewhere.
    const here = { ...draft, blocks: [{ ...LOADED[0], cameras: LOADED[0].cameras.slice(1) }], cameraOrigins: [1, 2] }
    const changed = form((block) => {
      block.cameras[0].motion = false
      block.cameras[2].motion = true
    })
    const next = adoptFormChanges(here, base, changed)
    expect(cameraList(next.draft)).toEqual([LOADED[0].cameras[1], { ...LOADED[0].cameras[2], motion: true }])
    expect(next.origins).toEqual([0, 1, 2])
  })

  it('changes nothing for a config the page cannot read, and takes what the user made of it', () => {
    const odd = loadConfig([{ platform: 'Camera-ffmpeg', cameras: 'none' }])
    const seen = { blocks: [{ tlsmqtt: false }], origins: [] }
    expect(adoptFormChanges(odd, seen, [{ tlsmqtt: false }]).draft).toBe(odd)
    expect(cameraList(adoptFormChanges(odd, seen, FILLED).draft)).toHaveLength(3)
  })

  it('knows every value the form fills in', () => {
    const defaults: Array<string> = []
    const walk = (node: unknown, path: Array<string>): void => {
      if (typeof node !== 'object' || node === null) {
        return
      }
      const property = node as Record<string, unknown>
      if (property.type === 'boolean') {
        // The form shows a box, which is off until it is ticked.
        expect(property.default ?? false, path.join('.')).toBe(false)
      } else if ('default' in property) {
        defaults.push(path.filter(key => key !== 'properties' && key !== 'items').join('.'))
        expect(isFormDefault(path, property.default), path.join('.')).toBe(true)
      }
      Object.entries(property).forEach(([key, value]) => walk(value, [...path, key]))
    }
    walk(schemaFile.schema, [])
    expect(defaults).toEqual(['name', 'cameras.videoConfig.acodec'])
    expect(isFormDefault(['cameras', 0, 'name'], 'Camera FFmpeg')).toBe(false)
    expect(isChanged(setValue(draft, ['tlsmqtt'], false, { defaultValue: false }))).toBe(false)
  })
})
