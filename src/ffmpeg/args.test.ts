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

  it('gives an encoded live view a keyframe every 2 seconds unless encoderOptions are set', async () => {
    const args = await import('./args.js')
    const request = { width: 1280, height: 720, fps: 30, maxBitrate: 299 }
    const gop = (videoConfig: Record<string, unknown>, fps = 30): string | undefined => {
      const video = args.liveVideo({ source: '-i rtsp://camera/stream', ...videoConfig }, { ...request, fps })
      const index = video.args.indexOf('-g')
      expect(video.args.lastIndexOf('-g')).toBe(index)
      return index >= 0 ? video.args[index + 1] : undefined
    }
    expect(gop({})).toBe('60')
    expect(gop({}, 15)).toBe('30')
    expect(gop({ maxFPS: 10 })).toBe('20')
    expect(gop({ vcodec: 'h264_vaapi' })).toBe('60')
    expect(gop({ vcodec: 'h264_v4l2m2m' })).toBe('60')
    // The user's own options decide, and a copied stream keeps the camera's keyframes.
    expect(gop({ encoderOptions: '-preset veryfast' })).toBeUndefined()
    expect(gop({ vcodec: 'copy' })).toBeUndefined()
    // No frame rate, no interval in frames.
    expect(gop({ maxFPS: 0, forceMax: true })).toBeUndefined()
  })

  it('leaves empty filters out of a live view\'s videoFilter', async () => {
    const args = await import('./args.js')
    const request = { width: 1280, height: 720, fps: 30, maxBitrate: 299 }
    const scale = `scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`
    expect(args.resolution({ source: '-i rtsp://camera/stream', videoFilter: '' }, request, false).videoFilter).toBe(scale)
    expect(args.resolution({ source: '-i rtsp://camera/stream', videoFilter: 'hflip,' }, request, false).videoFilter).toBe(`hflip,${scale}`)
    expect(args.resolution({ source: '-i rtsp://camera/stream', videoFilter: 'hflip,,vflip' }, request, false).videoFilter).toBe(`hflip,vflip,${scale}`)
    expect(args.resolution({ source: '-i rtsp://camera/stream', videoFilter: '' }, request, false, 'vaapi').videoFilter).toMatch(/^format=nv12\|vaapi,/)
  })

  it('leaves blank filters out of videoFilter and takes none with spaces around it, keeping each filter as written', async () => {
    const args = await import('./args.js')
    const request = { width: 1280, height: 720 }
    const scale = `scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`
    const live = (videoFilter: string, hardware?: 'vaapi') => args.resolution({ source: '-i rtsp://camera/stream', videoFilter }, request, false, hardware)
    // FFmpeg ignores spaces around a filter but refuses a blank one, which it takes for a filter with no name.
    expect(live('hflip, vflip').videoFilter).toBe(`hflip, vflip,${scale}`)
    expect(live('hflip, ').videoFilter).toBe(`hflip,${scale}`)
    expect(live(' ').videoFilter).toBe(scale)
    expect(live('hflip, ,vflip').videoFilter).toBe(`hflip,vflip,${scale}`)
    // none leaves the size to the camera, however it is spaced and however often it is written.
    expect(live(' none').videoFilter).toBeUndefined()
    expect(live(' none', 'vaapi').videoFilter).toBeUndefined()
    expect(live('none, none').videoFilter).toBeUndefined()
    expect(live('hflip, none').videoFilter).toBe('hflip')
    // Snapshots and recordings follow the same rule.
    expect(live('hflip, none, ').snapFilter).toBe('hflip')
    expect(args.softwareVideoFilters(' none , ')).toBe('')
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
