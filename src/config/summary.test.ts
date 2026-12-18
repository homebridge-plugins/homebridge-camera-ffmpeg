import { describe, expect, it, vi } from 'vitest'

import { docConfigs } from './docSamples.test.helper.js'
import { oddConfigs } from './oddConfigs.test.helper.js'
import { addCamera, exportConfig, loadConfig, removeCamera, setValue } from './patch.js'
import { listCameras, unsavedChanges } from './summary.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/summary.ts loaded homebridge')
})

const text = (value: unknown): string => JSON.stringify(value)

function sample(): Array<unknown> {
  return [{
    platform: 'Camera-ffmpeg',
    cameras: [
      { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:s3cret@192.168.1.21:554/Streaming/Channels/101' } },
      { name: 'Driveway', videoConfig: { source: '-i rtsp://192.168.1.22/stream?user=admin&password=s3cret' } },
      { name: 'Garage', videoConfig: { source: '-i rtsp://viewer:s3cret@192.168.1.23/video -i rtsp://viewer:s3cret@192.168.1.23/audio' } },
    ],
  }]
}

describe('listCameras', () => {
  it('shows the cameras of the mock-up as name, address and state', () => {
    let draft = setValue(loadConfig(sample()), ['cameras', 0, 'motion'], true)
    draft = addCamera(draft, { name: 'Backyard', videoConfig: { source: '-i rtsp://admin:s3cret@192.168.1.24/h264Preview_01_main' } })
    const rows = listCameras(draft, ['Garage', 'Someone Else'])
    expect(rows.map(({ name, address, state, bridged }) => ({ name, address, state, bridged }))).toEqual([
      { name: 'Front Door', address: { kind: 'network', host: '192.168.1.21', protocol: 'RTSP' }, state: 'edited', bridged: false },
      { name: 'Driveway', address: { kind: 'network', host: '192.168.1.22', protocol: 'RTSP' }, state: undefined, bridged: false },
      { name: 'Garage', address: { kind: 'custom' }, state: undefined, bridged: true },
      { name: 'Backyard', address: { kind: 'network', host: '192.168.1.24', protocol: 'RTSP' }, state: 'new', bridged: false },
    ])
    expect(text(rows)).not.toMatch(/s3cret|admin|viewer/)
  })

  it('shows a device or file as it is, unless it could hold a password', () => {
    const address = (source: unknown): unknown => listCameras(loadConfig([{ cameras: [{ name: 'A', videoConfig: { source } }] }]))[0].address
    expect(address('-f v4l2 -i /dev/video0')).toEqual({ kind: 'device', input: '/dev/video0' })
    expect(address('-re -i video.mp4')).toEqual({ kind: 'device', input: 'video.mp4' })
    expect(address('-i admin:s3cret@camera/stream')).toEqual({ kind: 'custom' })
    expect(address('-i "rtsp://admin:s3cret@camera/stream"')).toEqual({ kind: 'custom' })
    expect(address('-i https://camera.local:8443/live.m3u8')).toEqual({ kind: 'network', host: 'camera.local', protocol: 'HTTPS' })
    expect(address('')).toEqual({ kind: 'none' })
    expect(address(554)).toEqual({ kind: 'none' })
  })

  it('says what keeps the plugin from using a camera', () => {
    const rows = listCameras(loadConfig([{ cameras: [{ name: 'A', videoConfig: { source: '-i x' } }, { name: 'A', videoConfig: { source: '-i y' } }, { name: 'B' }, { videoConfig: { source: 'rtsp://c' } }] }]))
    expect(rows.map(row => row.blockedBy)).toEqual([undefined, 'nameDuplicate', 'videoConfigMissing', undefined])
    expect(rows[3]).toMatchObject({ name: 'Camera 2', address: { kind: 'custom' } })
  })
})

describe('the page\'s way through the config model', () => {
  it('leaves every camera shared in docs/_configs as it was (RT-1)', () => {
    const { blocks, cameras } = docConfigs()
    let rows = 0
    for (const { file, block } of blocks) {
      const before = text([block])
      const draft = loadConfig([block])
      const list = listCameras(draft, ['Front Door'])
      rows += list.length
      expect(list.every(row => row.state === undefined), file).toBe(true)
      expect(text(exportConfig(draft)), file).toBe(before)
      expect(text([block]), file).toBe(before)
    }
    expect(rows).toBe(cameras)
    expect(rows).toBe(171)
  })

  it('never shows the password of a shared camera', () => {
    for (const { file, block } of docConfigs().blocks) {
      for (const row of listCameras(loadConfig([block]))) {
        expect(text(row.address), file).not.toMatch(/@|password|pwd=/i)
      }
    }
  })

  for (const [name, blocks] of Object.entries(oddConfigs())) {
    it(`leaves ${name} as it was (RT-2)`, () => {
      const before = text(blocks)
      const draft = loadConfig(blocks)
      expect(() => listCameras(draft, ['A'])).not.toThrow()
      expect(text(exportConfig(draft))).toBe(before)
      expect(text(blocks)).toBe(before)
    })
  }
})

describe('unsavedChanges', () => {
  it('counts the changes camera by camera, and the plugin\'s own', () => {
    expect(unsavedChanges(loadConfig(sample()))).toEqual({ cameras: [], plugin: 0 })
    let draft = setValue(loadConfig(sample()), ['cameras', 0, 'motion'], true)
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'source'], '-i rtsp://192.168.1.21/stream')
    draft = setValue(draft, ['cameras', 0, 'mqtt', 'motionTopic'], 'front/motion')
    draft = removeCamera(draft, 1)
    draft = addCamera(draft, { name: 'Backyard' })
    draft = setValue(draft, ['porthttp'], 8080)
    expect(unsavedChanges(draft)).toEqual({
      cameras: [
        { index: 0, name: 'Front Door', kind: 'edited', settings: 3 },
        { index: 2, name: 'Backyard', kind: 'new', settings: 0 },
        { name: 'Driveway', kind: 'deleted', settings: 0 },
      ],
      plugin: 1,
    })
  })

  it('takes an installation\'s first block for a new camera, not for plugin settings', () => {
    expect(unsavedChanges(addCamera(loadConfig([]), { name: 'Porch' }))).toEqual({ cameras: [{ index: 0, name: 'Porch', kind: 'new', settings: 0 }], plugin: 0 })
  })
})
