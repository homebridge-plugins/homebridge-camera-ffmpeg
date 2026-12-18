import type { OnvifProfile } from './client.js'

import { describe, expect, it, vi } from 'vitest'

import { checkCamera } from '../config/validate.js'
import { atReachedHost, isAdded, offersDoorbell, offersMotion, onlyH265, onvifCamera, pickMain, pickSmall, snapshotSource, streamSource, suggestedName, withCredentials } from './streams.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('onvif/streams.ts loaded homebridge')
})

const profile = (token: string, codec: string, width: number, height: number): OnvifProfile => ({ token, name: token, video: { codec, width, height, fps: 25, kbps: 1024 } })

describe('choosing the streams', () => {
  const h264Main = profile('Profile_1', 'H264', 1920, 1080)
  const h264Sub = profile('Profile_2', 'H264', 640, 360)
  const h265Big = profile('Profile_3', 'H265', 2560, 1440)
  const h265Sub = profile('Profile_4', 'H265', 640, 360)
  const third = profile('Profile_5', 'H264', 1280, 720)

  it('takes the largest H.264 stream as the main one, even beside a larger H.265 one', () => {
    expect(pickMain([h264Sub, h265Big, h264Main])).toBe('Profile_1')
    expect(pickMain([h265Sub, h265Big])).toBe('Profile_3')
    expect(pickMain([])).toBeUndefined()
    expect(pickMain([{ token: 'audio', name: 'audio' }])).toBeUndefined()
  })

  it('takes the smallest other stream as the small one, and none when there is one', () => {
    expect(pickSmall([h264Main, third, h264Sub, h265Big], 'Profile_1')).toBe('Profile_2')
    expect(pickSmall([h265Big, h265Sub], 'Profile_3')).toBe('Profile_4')
    expect(pickSmall([h264Main], 'Profile_1')).toBeUndefined()
  })

  it('knows a camera that offers H.265 only', () => {
    expect(onlyH265([h265Big, h265Sub])).toBe(true)
    expect(onlyH265([h265Big, h264Sub])).toBe(false)
    expect(onlyH265([])).toBe(false)
  })
})

describe('addresses', () => {
  it('puts the user name and password in as typed', () => {
    expect(withCredentials('rtsp://192.168.1.21:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1', 'admin', 'pw')).toBe('rtsp://admin:pw@192.168.1.21:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1')
    expect(withCredentials('http://192.168.1.21/snap.jpg', 'admin', 'p@ss')).toBe('http://admin:p@ss@192.168.1.21/snap.jpg')
    expect(withCredentials('http://192.168.1.21/snap.jpg')).toBe('http://192.168.1.21/snap.jpg')
  })

  it('fetches a snapshot that needs a password through FFmpeg, which answers Digest', () => {
    expect(snapshotSource('http://192.168.1.21/onvif-http/snapshot?Profile_1', 'admin', 'pw')).toBe('-i http://admin:pw@192.168.1.21/onvif-http/snapshot?Profile_1')
    expect(snapshotSource('http://192.168.1.21/snap.jpg')).toBe('http://192.168.1.21/snap.jpg')
  })

  it('makes an RTSP source over TCP, as the manual route does', () => {
    expect(streamSource('rtsp://192.168.1.21:554/live', 'admin', 'pw')).toBe('-rtsp_transport tcp -i rtsp://admin:pw@192.168.1.21:554/live')
    expect(streamSource('rtsp://192.168.1.21/live')).toBe('-rtsp_transport tcp -i rtsp://192.168.1.21/live')
  })

  it('uses the host the camera was reached at, and keeps the one it gave', () => {
    expect(atReachedHost('rtsp://0.0.0.0:554/live', 'http://192.168.1.21/onvif/device_service')).toEqual({ uri: 'rtsp://192.168.1.21:554/live', given: '0.0.0.0' })
    expect(atReachedHost('rtsp://10.0.0.5/live', 'http://203.0.113.7:8000/onvif/device_service')).toEqual({ uri: 'rtsp://203.0.113.7/live', given: '10.0.0.5' })
    expect(atReachedHost('rtsp://192.168.1.21/live', 'http://192.168.1.21/onvif/device_service')).toEqual({ uri: 'rtsp://192.168.1.21/live' })
  })
})

describe('the camera the add flow puts into the draft', () => {
  const choice = {
    name: ' Porch ',
    address: 'http://192.168.1.21/onvif/device_service',
    username: 'admin',
    password: 'pw',
    deviceId: 'urn:uuid:1',
    device: { manufacturer: 'Acme', model: 'Cam 1000', firmwareVersion: '5.7', serialNumber: '', hardwareId: '88' },
    main: { profile: 'Profile_1', uri: 'rtsp://192.168.1.21:554/main' },
    small: { profile: 'Profile_2', uri: 'rtsp://192.168.1.21:554/sub' },
    snapshot: 'http://192.168.1.21/snap.jpg',
    sound: true,
    motion: true,
    doorbell: false,
    recording: false,
    events: true,
  }

  it('writes what was chosen and what the camera said, in the schema\'s order, and nothing at its default', () => {
    expect(JSON.stringify(onvifCamera(choice))).toBe(JSON.stringify({
      name: 'Porch',
      manufacturer: 'Acme',
      model: 'Cam 1000',
      firmwareRevision: '5.7',
      motion: true,
      videoConfig: {
        source: '-rtsp_transport tcp -i rtsp://admin:pw@192.168.1.21:554/main',
        subSource: '-rtsp_transport tcp -i rtsp://admin:pw@192.168.1.21:554/sub',
        stillImageSource: '-i http://admin:pw@192.168.1.21/snap.jpg',
        audio: true,
      },
      onvif: { address: 'http://192.168.1.21/onvif/device_service', username: 'admin', password: 'pw', deviceId: 'urn:uuid:1', profile: 'Profile_1', subProfile: 'Profile_2', events: true },
    }))
    expect(checkCamera(onvifCamera(choice))).toEqual([])
  })

  it('writes the least for a camera with no password, one stream and nothing turned on', () => {
    const plain = onvifCamera({ ...choice, username: undefined, password: undefined, deviceId: undefined, small: undefined, snapshot: undefined, sound: false, motion: false, events: false, device: { manufacturer: '', model: '', firmwareVersion: '', serialNumber: '', hardwareId: '' } })
    expect(plain).toEqual({ name: 'Porch', videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.21:554/main' }, onvif: { address: 'http://192.168.1.21/onvif/device_service', profile: 'Profile_1' } })
  })

  it('finds motion and a doorbell among the topics', () => {
    expect(offersDoorbell(['RuleEngine/CellMotionDetector/Motion', 'RuleEngine/MyRuleDetector/Visitor'])).toBe(true)
    expect(offersDoorbell(['RuleEngine/CellMotionDetector/Motion', 'Device/Trigger/DigitalInput'])).toBe(false)
    expect(offersMotion(['RuleEngine/CellMotionDetector/Motion'])).toBe(true)
    expect(offersMotion(['VideoSource/MotionAlarm'])).toBe(true)
    expect(offersMotion(['Device/Trigger/DigitalInput', 'VideoSource/MotionAlarmSensitivity'])).toBe(false)
  })

  it('names it after its make and model', () => {
    const device = { manufacturer: 'Reolink', model: 'RLC-410W', firmwareVersion: '', serialNumber: '', hardwareId: '' }
    expect(suggestedName(device)).toBe('Reolink RLC-410W')
    expect(suggestedName({ ...device, manufacturer: 'HIKVISION', model: 'HIKVISION DS-2CD3955FWD' })).toBe('HIKVISION DS-2CD3955FWD')
    expect(suggestedName({ ...device, manufacturer: '', model: '' }, { hardware: 'TP-IPC' })).toBe('TP-IPC')
    expect(suggestedName({ ...device, manufacturer: '', model: '' })).toBe('')
  })
})

describe('a camera that is already added', () => {
  const cameras = [
    { name: 'A', videoConfig: { source: '-i rtsp://admin:pw@192.168.1.21:554/live' } },
    { name: 'B', videoConfig: { source: '-i rtsp://nvr/1' }, onvif: { address: 'http://192.168.1.30:8000/onvif/device_service', deviceId: 'urn:uuid:b' } },
    'not a camera',
    { name: 'C', videoConfig: { source: '-f v4l2 -i /dev/video0' } },
  ]

  it('is known by its host, its ONVIF address or its device ID', () => {
    expect(isAdded(cameras, { host: '192.168.1.21' })).toBe(true)
    expect(isAdded(cameras, { host: '192.168.1.30' })).toBe(true)
    expect(isAdded(cameras, { id: 'urn:uuid:b', host: '192.168.1.99' })).toBe(true)
    expect(isAdded(cameras, { id: 'urn:uuid:c', host: '192.168.1.22' })).toBe(false)
  })
})
