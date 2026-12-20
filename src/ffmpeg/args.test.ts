import { describe, expect, it, vi } from 'vitest'

// The settings UI's server builds its preview commands with this module, without Homebridge.
vi.mock('homebridge', () => {
  throw new Error('ffmpeg/args.ts loaded homebridge')
})
vi.mock('ffmpeg-for-homebridge', () => {
  throw new Error('ffmpeg/args.ts loaded ffmpeg-for-homebridge')
})

describe('ffmpeg/args', () => {
  it('loads without Homebridge', async () => {
    const args = await import('./args.js')
    const video = args.liveVideo({ source: '-i rtsp://camera/stream', maxWidth: 640 }, { width: 1280, height: 720, fps: 30, maxBitrate: 299 })
    expect(video).toMatchObject({ vcodec: 'libx264', width: 640, height: 720, fps: 30, bitrate: 299 })
    expect(video.args.slice(0, 2)).toEqual(['-i', 'rtsp://camera/stream'])
  })

  it('leaves size, rate and filters to the camera when copying', async () => {
    const args = await import('./args.js')
    const video = args.liveVideo({ source: '-i rtsp://camera/stream', vcodec: 'copy', maxWidth: 640, maxFPS: 15, videoFilter: 'hflip' }, { width: 1280, height: 720, fps: 30, maxBitrate: 299 })
    expect(video).toMatchObject({ width: 0, height: 0, fps: 0, bitrate: 0 })
    expect(video.args).not.toContain('-filter:v')
  })

  it('keeps video packets within the MTU HomeKit asks for', async () => {
    const args = await import('./args.js')
    // The Home app over IPv4, over IPv6, and the Homebridge UI's live view.
    expect(args.videoPacketSize(undefined, 1378)).toBe(1316)
    expect(args.videoPacketSize(undefined, 1228)).toBe(1228)
    expect(args.videoPacketSize(undefined, 1200)).toBe(1200)
    expect(args.videoPacketSize(564, 1378)).toBe(564)
    expect(args.videoPacketSize(1504, 1378)).toBe(1378)
    // A request without a usable MTU keeps the camera's packet size.
    for (const mtu of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(args.videoPacketSize(undefined, mtu)).toBe(1316)
      expect(args.videoPacketSize(940, mtu)).toBe(940)
    }
  })
})
