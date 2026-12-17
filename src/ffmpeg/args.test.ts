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
})
