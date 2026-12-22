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
    expect(codes({ videoConfig: { source: '-i x', recordingCopy: true } })).toEqual(['recordingCopyWithoutRecording'])
    expect(codes({ motion: true, videoConfig: { source: '-i x', recording: true, recordingCopy: true, videoFilter: 'hflip' } })).toEqual(['recordingCopyWithFilter'])
    expect(codes({ motion: true, videoConfig: { source: '-i x', recording: true, recordingCopy: true, videoFilter: 'none' } })).toEqual([])
    // HomeKit's newer form takes the camera's own video whatever this says, without the filter.
    expect(codes({ motion: true, homekitForm: 'modern', videoConfig: { source: '-i x', recording: true, recordingCopy: true, videoFilter: 'hflip' } })).toEqual([])
    expect(codes({ videoConfig: { source: 'x', stillImageSource: 'y', vcodec: 'copy', videoFilter: 'z', acodec: 'aac', recording: true, prebuffer: true } }))
      .toEqual(['sourceWithoutInput', 'stillImageWithoutInput', 'videoFilterWithCopy', 'acodecUnsupported', 'recordingWithoutTrigger'])
  })

  it('checks the ONVIF link, and never leaves the camera out for it', () => {
    const source = { source: '-i rtsp://camera/stream' }
    const address = 'http://192.168.1.21/onvif/device_service'
    const full = {
      address,
      username: 'admin',
      password: 'pw',
      deviceId: 'urn:uuid:1',
      profile: 'Profile_1',
      subProfile: 'Profile_2',
      events: true,
      motion: { topics: [{ topic: 'RuleEngine/CellMotionDetector/Motion', item: 'IsMotion' }], end: 'camera', hold: 20, join: 0 },
      doorbell: { topics: [{ topic: 'Visitor', match: 'contains' }] },
    }
    expect(codes({ motion: true, videoConfig: source, onvif: full })).toEqual([])
    expect(codes({ videoConfig: source, onvif: { address } })).toEqual([])
    expect(codes({ videoConfig: source, onvif: 'yes' })).toEqual(['onvifNotObject'])
    // What the classic form leaves in every camera's block links nothing.
    expect(codes({ videoConfig: source, onvif: {} })).toEqual([])
    expect(codes({ videoConfig: source, onvif: { events: false } })).toEqual([])
    expect(codes({ motion: true, videoConfig: source, onvif: { events: true } })).toEqual(['onvifAddressInvalid'])
    expect(codes({ videoConfig: source, onvif: { address: 5 } })).toEqual(['onvifAddressInvalid'])
    expect(codes({ videoConfig: source, onvif: { address: 'rtsp://192.168.1.21/' } })).toEqual(['onvifAddressInvalid'])
    expect(codes({ videoConfig: source, onvif: { address, events: true } })).toEqual(['onvifEventsWithoutTrigger'])
    expect(checkCamera({ doorbell: true, videoConfig: source, onvif: { address, events: true, motion: { end: 'later', hold: 0, join: -1 }, doorbell: { topics: [{}] } } })).toEqual([
      { code: 'onvifMotionEndUnknown', skipsCamera: false, detail: 'later' },
      { code: 'onvifMotionHoldInvalid', skipsCamera: false, detail: '0' },
      { code: 'onvifMotionJoinInvalid', skipsCamera: false, detail: '-1' },
      { code: 'onvifTopicsInvalid', skipsCamera: false, detail: 'onvif.doorbell.topics' },
    ])
    expect(codes({ videoConfig: source, onvif: { address, motion: { topics: 'Motion' } } })).toEqual(['onvifTopicsInvalid'])
    expect(checkCameras([{ name: 'A', videoConfig: source, onvif: 7 }])[0]!.issues.every(issue => !issue.skipsCamera)).toBe(true)
  })

  it('checks how the camera talks back, and never leaves the camera out for it', () => {
    const source = '-i rtsp://admin:pw@192.0.2.10/live'
    const returnAudioTarget = '-f rtp rtp://192.0.2.10:5656'
    expect(codes({ videoConfig: { source, talkback: { type: 'hikvision', channel: 2 } } })).toEqual([])
    expect(codes({ videoConfig: { source, returnAudioTarget } })).toEqual([])
    // What the classic form writes into every camera is off, and nothing to warn about.
    for (const talkback of [{}, { https: false }, false, null, '']) {
      expect(codes({ videoConfig: { source, talkback } }), JSON.stringify(talkback)).toEqual([])
      expect(codes({ videoConfig: { source, returnAudioTarget, talkback } }), JSON.stringify(talkback)).toEqual([])
    }
    expect(checkCamera({ videoConfig: { source, returnAudioTarget, talkback: { type: 'tplink' } } })).toEqual([{ code: 'talkbackIgnored', skipsCamera: false }])
    expect(checkCamera({ videoConfig: { source, talkback: { type: 'reolink' } } })).toEqual([{ code: 'talkbackTypeUnknown', skipsCamera: false, detail: 'reolink' }])
    expect(checkCamera({ videoConfig: { source, talkback: 'hikvision' } })).toEqual([{ code: 'talkbackUnusable', skipsCamera: false, detail: 'not-object' }])
    expect(checkCamera({ videoConfig: { source: '-f v4l2 -i /dev/video0', talkback: { type: 'tplink' } } })).toEqual([{ code: 'talkbackUnusable', skipsCamera: false, detail: 'no-host' }])
    expect(checkCamera({ videoConfig: { source: '-i http://192.0.2.10/video', talkback: { type: 'onvif' } } })).toEqual([{ code: 'talkbackUnusable', skipsCamera: false, detail: 'not-rtsp' }])
  })

  it('does not throw on settings of the wrong type', () => {
    for (const camera of [undefined, null, 'camera', 7, [], { videoConfig: 'x' }, { videoConfig: [] }, { videoConfig: { source: 554 } }, { videoConfig: { source: ['-i'], stillImageSource: 5, acodec: {}, videoFilter: 1 } }, { videoConfig: {}, onvif: { motion: 'x', doorbell: [null] } }, { videoConfig: {}, onvif: { motion: { topics: [null, 5] } } }, { videoConfig: { talkback: { type: 5, host: [], port: {} } } }, { videoConfig: { source: 5, talkback: { type: 'onvif' } } }]) {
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
