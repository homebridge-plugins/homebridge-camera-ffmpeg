import { describe, expect, it, vi } from 'vitest'

import { docConfigs } from './docSamples.test.helper.js'
import { checkCamera, checkCameras } from './validate.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/validate.ts loaded homebridge')
})

const codes = (camera: unknown): Array<string> => checkCamera(camera).map(issue => issue.code)

describe('checkCamera', () => {
  it('finds nothing wrong with a plain camera', () => {
    expect(checkCamera({ name: 'A', videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: 'http://camera/snap.jpg' } })).toEqual([])
    expect(codes({ name: 'A', videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: '-i http://camera/snap.jpg', acodec: 'libopus' } })).toEqual([])
  })

  it('says which problems leave the camera out of HomeKit', () => {
    expect(checkCamera({ name: 'A' })).toEqual([{ code: 'videoConfigMissing', skipsCamera: true }])
    expect(checkCamera({ name: 'A', videoConfig: {} })).toEqual([{ code: 'sourceMissing', skipsCamera: true }])
    expect(checkCamera({ name: 'A', videoConfig: { source: 'rtsp://camera/stream' } })).toEqual([{ code: 'sourceWithoutInput', skipsCamera: false }])
  })

  it('reports everything else as the plugin does at start-up', () => {
    expect(codes({ videoConfig: { source: '-i x', stillImageSource: 'rtsp://camera/snap' } })).toEqual(['stillImageWithoutInput'])
    expect(codes({ videoConfig: { source: '-i x', vcodec: 'copy', videoFilter: 'hflip' } })).toEqual(['videoFilterWithCopy'])
    expect(checkCamera({ videoConfig: { source: '-i x', acodec: 'copy' } })).toEqual([{ code: 'acodecUnsupported', skipsCamera: false, detail: 'copy' }])
    expect(codes({ videoConfig: { source: '-i x', recording: true } })).toEqual(['recordingWithoutTrigger'])
    expect(codes({ motion: true, videoConfig: { source: '-i x', recording: true } })).toEqual([])
    expect(codes({ doorbell: true, videoConfig: { source: '-i x', recording: true, prebuffer: true } })).toEqual([])
    expect(codes({ videoConfig: { source: '-i x', prebuffer: true } })).toEqual(['prebufferWithoutRecording'])
    expect(codes({ videoConfig: { source: 'x', stillImageSource: 'y', vcodec: 'copy', videoFilter: 'z', acodec: 'aac', recording: true, prebuffer: true } }))
      .toEqual(['sourceWithoutInput', 'stillImageWithoutInput', 'videoFilterWithCopy', 'acodecUnsupported', 'recordingWithoutTrigger'])
  })

  it('does not throw on settings of the wrong type', () => {
    for (const camera of [undefined, null, 'camera', 7, [], { videoConfig: 'x' }, { videoConfig: [] }, { videoConfig: { source: 554 } }, { videoConfig: { source: ['-i'], stillImageSource: 5, acodec: {}, videoFilter: 1 } }]) {
      expect(() => checkCameras([camera])).not.toThrow()
    }
    expect(codes({ videoConfig: { source: 554 } })).toEqual(['sourceMissing'])
    expect(codes(null)).toEqual(['videoConfigMissing'])
  })
})

describe('checkCameras', () => {
  it('names a camera without a name after its place among the cameras that work', () => {
    const checked = checkCameras([{ name: 'A', videoConfig: { source: '-i x' } }, { name: 'Broken' }, { videoConfig: { source: '-i y' } }])
    expect(checked.map(camera => camera.name)).toEqual(['A', 'Broken', 'Camera 2'])
    expect(checked[2].issues).toEqual([{ code: 'nameMissing', skipsCamera: false, detail: 'Camera 2' }])
  })

  it('uses only the first of two cameras with one name', () => {
    const checked = checkCameras([{ name: 'A', videoConfig: { source: '-i x' } }, { name: 'A', videoConfig: { source: '-i y' } }, { name: 'A' }])
    expect(checked.map(camera => camera.issues.map(issue => issue.code))).toEqual([[], ['nameDuplicate'], ['videoConfigMissing']])
    expect(checked[1].issues[0].skipsCamera).toBe(true)
  })

  it('reads every camera shared in docs/_configs', () => {
    for (const { block } of docConfigs().blocks) {
      expect(() => checkCameras(block.cameras as Array<unknown>)).not.toThrow()
    }
  })
})
