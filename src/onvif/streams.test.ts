import type { OnvifProfile } from './client.js'

import { describe, expect, it, vi } from 'vitest'

import { checkCamera } from '../config/validate.js'
import { atReachedHost, isAdded, linkOf, offersDoorbell, offersMotion, onlyH265, onvifCamera, pickMain, pickSmall, pinnedSnapshotAddress, profileOfSource, readsStream, refreshedSource, snapshotSource, streamSource, suggestedName, withCredentials, withNewPassword } from './streams.js'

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

  it('writes the snapshot address plain, for the plugin to sign in with the camera\'s ONVIF user name and password', () => {
    expect(snapshotSource('http://192.168.1.21/onvif-http/snapshot?Profile_1')).toBe('http://192.168.1.21/onvif-http/snapshot?Profile_1')
    expect(snapshotSource('http://admin:pw@192.168.1.21/snap.jpg')).toBe('http://192.168.1.21/snap.jpg')
  })

  it('makes an RTSP source over TCP, as the manual route does', () => {
    expect(streamSource('rtsp://192.168.1.21:554/live', 'admin', 'pw')).toBe('-rtsp_transport tcp -i rtsp://admin:pw@192.168.1.21:554/live')
    expect(streamSource('rtsp://192.168.1.21/live')).toBe('-rtsp_transport tcp -i rtsp://192.168.1.21/live')
  })

  it('uses the host the camera was reached at, and keeps the one it gave', () => {
    expect(atReachedHost('rtsp://0.0.0.0:554/live', 'http://192.168.1.21/onvif/device_service')).toEqual({ uri: 'rtsp://192.168.1.21:554/live', given: '0.0.0.0' })
    expect(atReachedHost('rtsp://10.0.0.5/live', 'http://203.0.113.7:8000/onvif/device_service')).toEqual({ uri: 'rtsp://203.0.113.7/live', given: '10.0.0.5' })
    expect(atReachedHost('rtsp://192.168.1.21/live', 'http://192.168.1.21/onvif/device_service')).toEqual({ uri: 'rtsp://192.168.1.21/live' })
    // An IPv6 host keeps one pair of brackets, given or reached.
    expect(atReachedHost('rtsp://10.0.0.5:554/live', 'http://[fd00::21]/onvif/device_service')).toEqual({ uri: 'rtsp://[fd00::21]:554/live', given: '10.0.0.5' })
    expect(atReachedHost('rtsp://[FD00::21]/live', 'http://[fd00::21]/onvif/device_service')).toEqual({ uri: 'rtsp://[FD00::21]/live' })
  })

  it('uses no address that its readers could take for another host, nor one they cannot read', () => {
    const device = 'http://192.168.1.21/onvif/device_service'
    for (const uri of [
      // A backslash: the WHATWG parser ends an http host there, FFmpeg and the plugin's readers do not.
      'http://192.168.1.21\\@evil.invalid/snap.jpg',
      'http://evil.invalid\\::@192.168.1.21/snap.jpg',
      'rtsp://192.168.1.21\\@evil.invalid/live',
      // Whitespace and control characters.
      'http://192.168.1.21 @evil.invalid/snap.jpg',
      'http://192.168.1.21\t@evil.invalid/snap.jpg',
      'http://192.168.1.21/snap.jpg\u0000',
      // Not an address at all.
      'http://',
      'http://[::1/snap.jpg',
      'snapshot.jpg',
    ]) {
      expect(atReachedHost(uri, device), uri).toBeUndefined()
      expect(pinnedSnapshotAddress(uri, device), uri).toBeUndefined()
    }
    // A device address with no host to put in.
    expect(atReachedHost('rtsp://10.0.0.5/live', 'not an address')).toBeUndefined()
  })
})

describe('the snapshot address a camera gives through ONVIF, as the plugin takes it', () => {
  const device = 'http://192.168.1.21:8000/onvif/device_service'

  it('is at the host the camera was reached at, with the port it gave, without user info or a fragment', () => {
    expect(pinnedSnapshotAddress('http://192.168.1.21/onvif-http/snapshot?Profile_1', device)).toBe('http://192.168.1.21/onvif-http/snapshot?Profile_1')
    expect(pinnedSnapshotAddress('http://10.0.0.5:8080/snap.jpg#x', device)).toBe('http://192.168.1.21:8080/snap.jpg')
    expect(pinnedSnapshotAddress('https://admin:pw@192.168.1.21/snap.jpg', device)).toBe('https://192.168.1.21/snap.jpg')
    // Mixed case, as one URL writes it.
    expect(pinnedSnapshotAddress('HTTP://Camera.LOCAL/Snap.jpg', device)).toBe('http://192.168.1.21/Snap.jpg')
    expect(pinnedSnapshotAddress('http://192.168.1.21/snap.jpg', 'HTTP://192.168.1.21/onvif/device_service')).toBe('http://192.168.1.21/snap.jpg')
    // IPv6, reached or given.
    expect(pinnedSnapshotAddress('http://10.0.0.5/snap.jpg', 'http://[fd00::21]/onvif/device_service')).toBe('http://[fd00::21]/snap.jpg')
    expect(pinnedSnapshotAddress('http://[fd00::99]:81/snap.jpg', device)).toBe('http://192.168.1.21:81/snap.jpg')
  })

  it('is at the camera\'s host whatever an @ in it says', () => {
    // User info naming the camera's host, before another.
    expect(pinnedSnapshotAddress('http://192.168.1.21@evil.invalid/snap.jpg', device)).toBe('http://192.168.1.21/snap.jpg')
    expect(pinnedSnapshotAddress('http://a@b@evil.invalid/snap.jpg', device)).toBe('http://192.168.1.21/snap.jpg')
    expect(pinnedSnapshotAddress('http://evil.invalid@192.168.1.21/snap.jpg', device)).toBe('http://192.168.1.21/snap.jpg')
    // An @ in the path or query is not user info.
    expect(pinnedSnapshotAddress('http://192.168.1.21/snap@evil.invalid?to=a@evil.invalid', device)).toBe('http://192.168.1.21/snap@evil.invalid?to=a@evil.invalid')
  })

  it('is http or https only', () => {
    for (const uri of ['rtsp://192.168.1.21/snap', 'ftp://192.168.1.21/snap.jpg', 'file:///etc/passwd', 'javascript:alert(1)', 'data:image/jpeg;base64,AA==']) {
      expect(pinnedSnapshotAddress(uri, device), uri).toBeUndefined()
    }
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
        stillImageSource: 'http://192.168.1.21/snap.jpg',
        audio: true,
      },
      onvif: { address: 'http://192.168.1.21/onvif/device_service', username: 'admin', password: 'pw', deviceId: 'urn:uuid:1', profile: 'Profile_1', subProfile: 'Profile_2', events: true },
    }))
    expect(checkCamera(onvifCamera(choice))).toEqual([])
  })

  it('takes snapshots from the video when the snapshot address was not wanted', () => {
    const camera = onvifCamera({ ...choice, snapshot: undefined, ignoreSnapshot: true }) as { videoConfig: object, onvif: object }
    expect(camera.videoConfig).not.toHaveProperty('stillImageSource')
    expect(Object.keys(camera.onvif)).toEqual(['address', 'username', 'password', 'deviceId', 'profile', 'subProfile', 'ignoreSnapshot', 'events'])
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
    { name: 'D', videoConfig: { source: '-f v4l2 -i /dev/video1' }, onvif: { events: false } },
  ]

  it('is known by its host, its ONVIF address or its device ID', () => {
    expect(isAdded(cameras, { host: '192.168.1.21' })).toBe(true)
    expect(isAdded(cameras, { host: '192.168.1.30' })).toBe(true)
    expect(isAdded(cameras, { id: 'urn:uuid:b', host: '192.168.1.99' })).toBe(true)
    expect(isAdded(cameras, { id: 'urn:uuid:c', host: '192.168.1.22' })).toBe(false)
    expect(isAdded(cameras, { host: '' })).toBe(false)
  })
})

describe('a camera linked to ONVIF', () => {
  it('reads the link from the onvif block, and none without an address', () => {
    expect(linkOf({ onvif: { address: 'http://192.168.1.21/onvif/device_service', username: 'admin', password: '', profile: 'Profile_1', events: true } }))
      .toEqual({ address: 'http://192.168.1.21/onvif/device_service', username: 'admin', password: '', profile: 'Profile_1' })
    // `events: false` is what the classic form writes into every camera's block.
    for (const camera of [{}, { onvif: {} }, { onvif: { events: false } }, { onvif: { address: '' } }, { onvif: 'x' }, { onvif: [] }, null, { onvif: { address: 5 } }]) {
      expect(linkOf(camera)).toBeUndefined()
    }
  })

  it('puts the camera\'s stream address into a source, keeping its options and its user name', () => {
    const uri = 'rtsp://192.168.1.21:554/Streaming/Channels/102'
    expect(refreshedSource('-rtsp_transport tcp -re -i rtsp://viewer:pw@192.168.1.20/old -an', uri, 'admin', 'x')).toBe('-rtsp_transport tcp -re -i rtsp://viewer:pw@192.168.1.21:554/Streaming/Channels/102 -an')
    expect(refreshedSource('-i rtsp://192.168.1.20/old', uri, 'admin', 'x')).toBe('-i rtsp://admin:x@192.168.1.21:554/Streaming/Channels/102')
    expect(refreshedSource(undefined, uri, 'admin', 'x')).toBe('-rtsp_transport tcp -i rtsp://admin:x@192.168.1.21:554/Streaming/Channels/102')
    expect(refreshedSource('-f lavfi -i testsrc', uri)).toBe('-rtsp_transport tcp -i rtsp://192.168.1.21:554/Streaming/Channels/102')
  })

  it('knows which profile a source reads', () => {
    const streams = { Profile_1: 'rtsp://192.168.1.21:554/main', Profile_2: 'rtsp://192.168.1.21:554/sub' }
    expect(profileOfSource('-rtsp_transport tcp -i rtsp://admin:pw@192.168.1.21:554/sub', streams)).toBe('Profile_2')
    expect(profileOfSource('-i rtsp://192.168.1.21/sub', streams)).toBeUndefined()
    expect(readsStream('-i rtsp://192.168.1.21:554/main', 'rtsp://192.168.1.21:554/main?x=1')).toBe(false)
  })

  it('changes a password where the old one is, and nowhere else', () => {
    expect(withNewPassword('-rtsp_transport tcp -i rtsp://admin:old@192.168.1.21/live', 'old', 'new')).toBe('-rtsp_transport tcp -i rtsp://admin:new@192.168.1.21/live')
    expect(withNewPassword('http://admin:old@192.168.1.21/snap.jpg', 'old', 'new')).toBe('http://admin:new@192.168.1.21/snap.jpg')
    expect(withNewPassword('-i rtsp://admin:other@192.168.1.21/live', 'old', 'new')).toBe('-i rtsp://admin:other@192.168.1.21/live')
    expect(withNewPassword('-i rtsp://192.168.1.21/live', 'old', 'new')).toBe('-i rtsp://192.168.1.21/live')
    expect(withNewPassword(undefined, 'old', 'new')).toBeUndefined()
    expect(withNewPassword('-i rtsp://admin:@192.168.1.21/live', '', 'new')).toBe('-i rtsp://admin:@192.168.1.21/live')
  })
})
