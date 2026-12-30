import type { Host } from './host.js'

import { afterEach, describe, expect, it } from 'vitest'

import { checkedStream, forgetFacts, loadRuntime, rememberBitrate, rememberDetails, rememberReport, reportedDetails } from './facts.js'

const MAIN = '-i rtsp://192.0.2.10/main'

function report(bitrate?: number): Parameters<typeof rememberReport>[1] {
  return {
    inputFormats: ['rtsp'],
    streams: [
      { direction: 'input', file: 0, stream: 0, kind: 'video', codec: 'hevc', width: 2560, height: 1440, fps: 20, ...(bitrate !== undefined && { bitrate }) },
      { direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'aac', sampleRate: 16000, channels: 1 },
    ],
    mappings: [],
  }
}

describe('what a preview found in a stream address', () => {
  afterEach(forgetFacts)

  it('is nothing until a preview read it', () => {
    expect(checkedStream(MAIN)).toBeUndefined()
    rememberBitrate(MAIN, 2900)
    expect(checkedStream(MAIN)).toBeUndefined()
    expect(checkedStream(undefined)).toBeUndefined()
  })

  it('is the video\'s codec, size and frame rate, with the bitrate measured while it was passed through', () => {
    rememberReport(MAIN, report())
    expect(checkedStream(MAIN)).toEqual({ codec: 'hevc', width: 2560, height: 1440, fps: 20 })
    rememberBitrate(MAIN, 2900)
    expect(checkedStream(MAIN)).toEqual({ codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900 })
    // Another address has its own.
    expect(checkedStream('-i rtsp://192.0.2.10/sub')).toBeUndefined()
  })

  it('takes FFmpeg\'s own figure for the stream before a measured one', () => {
    rememberReport(MAIN, report(1800))
    rememberBitrate(MAIN, 2900)
    expect(checkedStream(MAIN)?.bitrate).toBe(1800)
  })
})

describe('what a camera reports of itself, for the Home app\'s empty fields', () => {
  afterEach(forgetFacts)
  const address = 'http://192.168.1.21/onvif/device_service'
  const heard = { manufacturer: 'Acme', model: 'Cam 1000', firmwareRevision: '5.7.3' }
  async function running(cameraDetails: Record<string, unknown>): Promise<void> {
    loadRuntime({ request: async () => ({ pluginVersion: '4.5.0', restartPending: false, cameraDetails }) } as unknown as Host)
    await Promise.resolve()
    await Promise.resolve()
  }

  it('is what the running plugin heard at the same link, and only there', async () => {
    await running({ Porch: { address, deviceId: 'urn:uuid:1', details: heard } })
    expect(reportedDetails({ address, deviceId: 'urn:uuid:1', username: 'admin' })).toEqual(heard)
    // Another device at the address, another address, or no link: the plugin heard nothing of it.
    expect(reportedDetails({ address, deviceId: 'urn:uuid:2' })).toBeUndefined()
    expect(reportedDetails({ address })).toBeUndefined()
    expect(reportedDetails({ address: 'http://192.168.1.22/onvif/device_service', deviceId: 'urn:uuid:1' })).toBeUndefined()
    expect(reportedDetails({ events: false })).toBeUndefined()
    expect(reportedDetails(undefined)).toBeUndefined()
  })

  it('is what the page last read from the camera before what the plugin heard', async () => {
    await running({ Porch: { address, details: heard } })
    expect(reportedDetails({ address })).toEqual(heard)
    rememberDetails({ address }, { ...heard, firmwareRevision: '5.8.0' })
    expect(reportedDetails({ address: ` ${address} ` })?.firmwareRevision).toBe('5.8.0')
    rememberDetails({ events: false }, heard)
    expect(reportedDetails({ events: false })).toBeUndefined()
  })
})
