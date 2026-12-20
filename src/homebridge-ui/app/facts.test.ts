import { afterEach, describe, expect, it } from 'vitest'

import { checkedStream, forgetFacts, rememberBitrate, rememberReport } from './facts.js'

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
