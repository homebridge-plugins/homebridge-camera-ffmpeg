import { describe, expect, it, vi } from 'vitest'

import { docConfigs } from './docSamples.test.helper.js'
import { addCamera, cameraList, cameraState, exportConfig, isChanged, loadConfig, originalAt, platformBlock, removeCamera, removedCameras, removeValue, restoreCamera, revertCamera, setValue, valueAt } from './patch.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/patch.ts loaded homebridge')
})

const text = (value: unknown): string => JSON.stringify(value)

function sample(): Array<unknown> {
  return [{
    name: 'Camera FFmpeg',
    porthttp: '8080',
    mqtt: 'broker.local',
    cameras: [
      {
        name: 'Front Door',
        motion: true,
        videoConfig: { source: '-i rtsp://front/stream', maxWidth: '1280', audio: true, maxFPS: 0 },
        mqtt: { motionTopic: 'front/motion' },
      },
      { name: 'Driveway', videoConfig: { source: '-i rtsp://drive/stream' } },
      { name: 'Garage', videoConfig: { source: '-i a -i b' }, unbridge: true },
    ],
    platform: 'Camera-ffmpeg',
  }]
}

describe('a draft nobody edited', () => {
  it('exports every camera shared in docs/_configs as it was loaded (RT-1)', () => {
    const { blocks, cameras } = docConfigs()
    expect(cameras).toBe(171)
    for (const { file, block } of blocks) {
      const before = text([block])
      const draft = loadConfig([block])
      expect(draft.shape, file).toBe('ready')
      expect(isChanged(draft), file).toBe(false)
      expect(text(exportConfig(draft)), file).toBe(before)
      expect(text([block]), file).toBe(before)
    }
  })

  it('does not share anything with the config it was loaded from', () => {
    const blocks = sample()
    const draft = loadConfig(blocks);
    (blocks[0] as any).cameras[0].name = 'Changed'
    expect(valueAt(draft, ['cameras', 0, 'name'])).toBe('Front Door');
    (exportConfig(draft) as any)[0].cameras[0].name = 'Changed'
    expect(valueAt(draft, ['cameras', 0, 'name'])).toBe('Front Door')
  })
})

describe('odd configs (RT-2)', () => {
  const cyclic: Record<string, unknown> = { name: 'Camera FFmpeg' }
  cyclic.cameras = [cyclic]
  const odd: Record<string, unknown> = {
    'no block at all': [],
    'two blocks': [{ platform: 'Camera-ffmpeg', cameras: [] }, { platform: 'Camera-ffmpeg', name: 'Second', cameras: [{ name: 'B' }] }],
    'a block without cameras': [{ platform: 'Camera-ffmpeg', name: 'Camera FFmpeg' }],
    'an empty camera list': [{ cameras: [], platform: 'Camera-ffmpeg' }],
    'unknown keys at every level': [{ zeta: 1, platform: 'Camera-ffmpeg', cameras: [{ beta: [1, { c: null }], name: 'A', videoConfig: { source: '-i x', alpha: { deep: true } }, mqtt: { extra: 'y' } }], alpha: 'z' }],
    'a child bridge': [{ name: 'Camera FFmpeg', cameras: [], _bridge: { username: '0E:11:22:33:44:55', port: 51999, name: '' }, platform: 'Camera-ffmpeg' }],
    'numbers written as text': [{ porthttp: '8080', portmqtt: '1883', cameras: [{ name: 'A', motionTimeout: '5', videoConfig: { source: '-i x', maxWidth: '1280', maxFPS: '15', packetSize: '188' } }] }],
    'null, false, zero and empty text': [{ mqtt: null, videoProcessor: '', cameras: [{ name: null, motion: null, motionTimeout: 0, videoConfig: { source: '', audio: false, maxBitrate: null, vcodec: '' }, mqtt: null }] }],
    'two cameras with one name': [{ cameras: [{ name: 'A', videoConfig: { source: '-i x' } }, { name: 'A', videoConfig: { source: '-i y' } }] }],
    'a camera without videoConfig': [{ cameras: [{ name: 'A' }, {}] }],
    'keys older versions used': [{ cameras: [{ name: 'A', unbridge: true, uploader: true, videoConfig: { source: '-i x', vflip: true, hflip: false, additionalCommandline: '-tune zerolatency', mapvideo: '0:0' } }] }],
    'keys later versions use': [{ cameras: [{ name: 'A', homekitForm: 'modern', template: 'reolink/rlc-410w', onvif: { address: 'http://camera/onvif/device_service', events: true, motion: { end: 'auto', hold: 30 } }, videoConfig: { source: '-i x' } }] }],
    'a source that is not text': [{ cameras: [{ name: 'A', videoConfig: { source: 554, stillImageSource: ['-i', 'x'], subSource: {} } }] }],
    'a videoConfig that is not a section': [{ cameras: [{ name: 'A', videoConfig: '-i x' }, { name: 'B', videoConfig: null }, { name: 'C', videoConfig: [] }] }],
    'a key named __proto__': JSON.parse('[{"cameras":[{"name":"A","__proto__":{"x":1},"videoConfig":{"__proto__":1,"source":"-i x"}}],"__proto__":null}]'),
    'empty sections': [{ cameras: [{ name: 'A', videoConfig: {}, mqtt: {} }] }],
    'cameras that is not a list': [{ platform: 'Camera-ffmpeg', cameras: { name: 'A' } }],
    'cameras that is text': [{ cameras: 'none' }],
    'a camera that is not a section': [{ cameras: [{ name: 'A' }, 'B', null, 7, ['C']] }],
    'a block that is not a section': ['Camera-ffmpeg'],
    'a block that is null': [null, { cameras: [] }],
    'something other than a list': { platform: 'Camera-ffmpeg', cameras: [] },
    'text': 'config',
    'nothing': undefined,
    'null': null,
  }

  for (const [name, blocks] of Object.entries(odd)) {
    it(`gives back ${name}`, () => {
      const before = text(blocks)
      const draft = loadConfig(blocks)
      expect(isChanged(draft)).toBe(false)
      expect(text(exportConfig(draft))).toBe(before)
      expect(text(blocks)).toBe(before)
    })

    it(`takes every kind of edit to ${name} without throwing`, () => {
      const draft = loadConfig(blocks)
      const edits = [
        () => setValue(draft, ['cameras', 0, 'videoConfig', 'source'], '-i rtsp://new/stream'),
        () => setValue(draft, ['cameras', 0, 'name'], undefined),
        () => setValue(draft, ['cameras', 5, 'name'], 'Sixth'),
        () => setValue(draft, ['cameras', 'first', 'name'], 'Text index'),
        () => setValue(draft, ['cameras', 0, 'videoConfig', 'source', 'deeper'], 1),
        () => setValue(draft, [], 1),
        () => setValue(draft, ['mqtt'], 'broker', { defaultValue: '' }),
        () => setValue(draft, ['name'], () => 'not a config value'),
        () => removeValue(draft, ['cameras', 0, 'videoConfig', 'source']),
        () => removeValue(draft, ['cameras', 0]),
        () => removeValue(draft, ['cameras']),
        () => removeValue(draft, []),
        () => addCamera(draft, { name: 'New' }),
        () => addCamera(draft, 'New' as any),
        () => removeCamera(draft, 0),
        () => removeCamera(draft, -1),
        () => restoreCamera(draft, 0),
        () => revertCamera(draft, 0),
        () => revertCamera(draft, 9),
      ]
      for (const change of edits) {
        const changed = change()
        expect(() => text(exportConfig(changed))).not.toThrow()
        cameraList(changed).forEach((_, index) => cameraState(changed, index))
        removedCameras(changed)
      }
      // None of them touched the draft they started from.
      expect(text(exportConfig(draft))).toBe(text(blocks))
    })
  }

  it('leaves alone a config it cannot read', () => {
    for (const name of ['cameras that is not a list', 'a camera that is not a section', 'a block that is not a section', 'text', 'nothing']) {
      const draft = loadConfig(odd[name])
      expect(draft.shape, name).toBe('unreadable')
      expect(setValue(draft, ['name'], 'Cameras')).toBe(draft)
      expect(addCamera(draft, { name: 'New' })).toBe(draft)
      expect(cameraList(draft)).toEqual([])
    }
    const draft = loadConfig([cyclic])
    expect(draft.shape).toBe('unreadable')
    expect(exportConfig(draft)).toBe(draft.original)
  })

  it('keeps a key named __proto__ a key', () => {
    const draft = setValue(loadConfig(odd['a key named __proto__']), ['cameras', 0, 'name'], 'B')
    expect(text(exportConfig(draft))).toBe('[{"cameras":[{"name":"B","__proto__":{"x":1},"videoConfig":{"__proto__":1,"source":"-i x"}}],"__proto__":null}]')
  })
})

describe('setValue', () => {
  it('changes one key and leaves the rest', () => {
    const draft = setValue(loadConfig(sample()), ['cameras', 1, 'videoConfig', 'source'], '-i rtsp://other/stream')
    const expected = sample();
    (expected[0] as any).cameras[1].videoConfig.source = '-i rtsp://other/stream'
    expect(text(exportConfig(draft))).toBe(text(expected))
    expect(isChanged(draft)).toBe(true)
    expect(originalAt(draft, ['cameras', 1, 'videoConfig', 'source'])).toBe('-i rtsp://drive/stream')
  })

  it('puts a new key last, and makes the section it needs last in the camera', () => {
    let draft = setValue(loadConfig(sample()), ['cameras', 0, 'videoConfig', 'vcodec'], 'copy')
    draft = setValue(draft, ['cameras', 1, 'mqtt', 'motionTopic'], 'drive/motion')
    draft = setValue(draft, ['cameras', 1, 'onvif', 'motion', 'hold'], 20)
    expect(Object.keys(valueAt(draft, ['cameras', 0, 'videoConfig']) as object)).toEqual(['source', 'maxWidth', 'audio', 'maxFPS', 'vcodec'])
    expect(text(valueAt(draft, ['cameras', 1]))).toBe('{"name":"Driveway","videoConfig":{"source":"-i rtsp://drive/stream"},"mqtt":{"motionTopic":"drive/motion"},"onvif":{"motion":{"hold":20}}}')
  })

  it('gives the config back when every value is put back (the heart of RT-3)', () => {
    let draft = loadConfig(sample())
    draft = setValue(draft, ['cameras', 0, 'name'], 'Porch')
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'maxWidth'], 1920)
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'vcodec'], 'copy')
    draft = removeValue(draft, ['cameras', 0, 'motion'])
    draft = removeValue(draft, ['cameras', 0, 'mqtt', 'motionTopic'])
    draft = removeValue(draft, ['cameras', 0, 'videoConfig', 'source'])
    draft = removeValue(draft, ['mqtt'])
    draft = setValue(draft, ['porthttp'], 8081)
    expect(isChanged(draft)).toBe(true)
    expect(cameraState(draft, 0)).toBe('edited')

    draft = setValue(draft, ['porthttp'], 8080)
    draft = setValue(draft, ['mqtt'], 'broker.local')
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'source'], '-i rtsp://front/stream')
    draft = setValue(draft, ['cameras', 0, 'mqtt', 'motionTopic'], 'front/motion')
    draft = setValue(draft, ['cameras', 0, 'motion'], true)
    draft = removeValue(draft, ['cameras', 0, 'videoConfig', 'vcodec'])
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'maxWidth'], 1280)
    draft = setValue(draft, ['cameras', 0, 'name'], 'Front Door')
    expect(text(exportConfig(draft))).toBe(text(sample()))
    expect(isChanged(draft)).toBe(false)
    expect(cameraState(draft, 0)).toBeUndefined()
  })

  it('keeps a number the config wrote as text as text, until it changes', () => {
    let draft = setValue(loadConfig(sample()), ['cameras', 0, 'videoConfig', 'maxWidth'], 1280)
    expect(valueAt(draft, ['cameras', 0, 'videoConfig', 'maxWidth'])).toBe('1280')
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'maxWidth'], 640)
    expect(valueAt(draft, ['cameras', 0, 'videoConfig', 'maxWidth'])).toBe(640)
  })

  it('does not write a default the config did not spell out, and keeps one it did', () => {
    let draft = setValue(loadConfig(sample()), ['cameras', 1, 'videoConfig', 'maxFPS'], 0, { defaultValue: 0 })
    expect(isChanged(draft)).toBe(false)
    draft = setValue(draft, ['cameras', 1, 'videoConfig', 'maxFPS'], 15, { defaultValue: 0 })
    draft = setValue(draft, ['cameras', 1, 'videoConfig', 'maxFPS'], 0, { defaultValue: 0 })
    expect(isChanged(draft)).toBe(false)
    // Front Door spelled out maxFPS: 0.
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'maxFPS'], 15, { defaultValue: 0 })
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'maxFPS'], 0, { defaultValue: 0 })
    expect(text(exportConfig(draft))).toBe(text(sample()))
  })

  it('returns the same draft for a change that changes nothing it can make', () => {
    const draft = loadConfig(sample())
    expect(removeValue(draft, ['cameras', 0, 'videoConfig', 'vcodec'])).toBe(draft)
    expect(setValue(draft, ['cameras', 7, 'name'], 'Eighth')).toBe(draft)
  })
})

describe('removeValue', () => {
  it('removes a section with its last key, but never videoConfig or the camera', () => {
    let draft = removeValue(loadConfig(sample()), ['cameras', 0, 'mqtt', 'motionTopic'])
    expect(valueAt(draft, ['cameras', 0, 'mqtt'])).toBeUndefined()
    draft = removeValue(draft, ['cameras', 1, 'videoConfig', 'source'])
    expect(valueAt(draft, ['cameras', 1])).toEqual({ name: 'Driveway', videoConfig: {} })
  })

  it('keeps a section the config had empty', () => {
    const blocks = [{ cameras: [{ name: 'A', mqtt: {}, videoConfig: { source: '-i x' } }] }]
    let draft = setValue(loadConfig(blocks), ['cameras', 0, 'mqtt', 'motionTopic'], 't')
    draft = removeValue(draft, ['cameras', 0, 'mqtt', 'motionTopic'])
    expect(text(exportConfig(draft))).toBe(text(blocks))
  })

  it('sends a removed top-level key as undefined, for the Homebridge UI to drop', () => {
    const exported = exportConfig(removeValue(loadConfig(sample()), ['mqtt'])) as Array<Record<string, unknown>>
    expect(Object.keys(exported[0])).toContain('mqtt')
    expect(exported[0].mqtt).toBeUndefined()
    expect(text(exported)).not.toContain('broker.local')
    // What the Homebridge UI does with the block.
    expect(Object.assign(sample()[0] as object, exported[0])).not.toHaveProperty('mqtt', 'broker.local')
  })
})

describe('cameras', () => {
  it('adds a camera last and marks it new', () => {
    const draft = addCamera(loadConfig(sample()), { name: 'Backyard', videoConfig: { source: '-i rtsp://back/stream' } })
    expect(cameraList(draft).map(camera => camera.name)).toEqual(['Front Door', 'Driveway', 'Garage', 'Backyard'])
    expect([0, 1, 2, 3].map(index => cameraState(draft, index))).toEqual([undefined, undefined, undefined, 'new'])
    expect(setValue(draft, ['cameras', 3, 'motion'], true).blocks).not.toEqual(draft.blocks)
  })

  it('removes a camera, and brings it back where it was', () => {
    let draft = addCamera(loadConfig(sample()), { name: 'Backyard' })
    draft = removeCamera(draft, 1)
    draft = removeCamera(draft, 0)
    expect(cameraList(draft).map(camera => camera.name)).toEqual(['Garage', 'Backyard'])
    expect(removedCameras(draft)).toEqual([0, 1])
    // Edits follow the camera to its new place.
    draft = setValue(draft, ['cameras', 0, 'unbridge'], false)
    expect(cameraState(draft, 0)).toBe('edited')
    expect(originalAt(draft, ['cameras', 0, 'unbridge'])).toBe(true)
    draft = setValue(draft, ['cameras', 0, 'unbridge'], true)

    draft = restoreCamera(draft, 1)
    draft = restoreCamera(draft, 0)
    expect(restoreCamera(draft, 0)).toBe(draft)
    expect(cameraList(draft).map(camera => camera.name)).toEqual(['Front Door', 'Driveway', 'Garage', 'Backyard'])
    expect(text(exportConfig(removeCamera(draft, 3)))).toBe(text(sample()))
  })

  it('reverts one camera and leaves the others edited', () => {
    let draft = setValue(loadConfig(sample()), ['cameras', 0, 'name'], 'Porch')
    draft = setValue(draft, ['cameras', 1, 'name'], 'Drive')
    draft = revertCamera(draft, 0)
    expect([0, 1].map(index => cameraState(draft, index))).toEqual([undefined, 'edited'])
  })

  it('makes the block an installation without one needs, and drops it when the change is undone', () => {
    let draft = addCamera(loadConfig([]), { name: 'First' })
    expect(exportConfig(draft)).toEqual([{ name: 'Camera FFmpeg', cameras: [{ name: 'First' }] }])
    expect(platformBlock(draft)).toBeDefined()
    draft = removeCamera(draft, 0)
    expect(exportConfig(draft)).toEqual([])
    expect(isChanged(draft)).toBe(false)
  })
})

describe('every setting of every shared camera', () => {
  it('comes back when it is changed and put back, and when it is removed and put back', () => {
    let settings = 0
    for (const { file, block } of docConfigs().blocks) {
      const before = text([block])
      let draft = loadConfig([block])
      const walk = (value: unknown, path: Array<string | number>): void => {
        if (Array.isArray(value)) {
          value.forEach((entry, index) => walk(entry, [...path, index]))
        } else if (typeof value === 'object' && value !== null) {
          for (const [key, entry] of Object.entries(value)) {
            walk(entry, [...path, key])
          }
        } else if (path.length > 0 && typeof path[path.length - 1] === 'string') {
          settings++
          draft = setValue(draft, path, `${String(value)} changed`)
          expect(isChanged(draft), `${file} ${path.join('.')}`).toBe(true)
          draft = setValue(draft, path, value)
          expect(text(exportConfig(draft)), `${file} ${path.join('.')}`).toBe(before)
          draft = setValue(removeValue(draft, path), path, value)
          expect(text(exportConfig(draft)), `${file} ${path.join('.')}`).toBe(before)
        }
      }
      walk(block, [])
    }
    expect(settings).toBeGreaterThan(1500)
  })
})
