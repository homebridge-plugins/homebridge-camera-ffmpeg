import { describe, expect, it, vi } from 'vitest'

import { FfmpegInfoService } from './ffmpegInfo.js'

describe('/ffmpeg/info', () => {
  const facts = { version: '8.0-homebridge-darwin-arm64', encoders: ['libx264', 'libfdk_aac', 'libopus', 'h264_videotoolbox'] }

  it('asks the FFmpeg that comes with the plugin when the draft names none', async () => {
    const probe = vi.fn<(path: string) => Promise<typeof facts>>(async () => facts)
    const service = new FfmpegInfoService({ bundled: '/plugin/ffmpeg', probe })
    expect(await service.info({})).toEqual({ ok: true, path: '/plugin/ffmpeg', bundled: true, ...facts })
    expect(await service.info({ path: '  ' })).toMatchObject({ bundled: true })
    expect(await service.info(undefined)).toMatchObject({ bundled: true })
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledWith('/plugin/ffmpeg')
  })

  it('asks the draft\'s FFmpeg once, and one that did not answer again', async () => {
    const probe = vi.fn(async (path: string) => path === '/usr/local/bin/ffmpeg' ? facts : {})
    const service = new FfmpegInfoService({ bundled: '/plugin/ffmpeg', probe })
    expect(await service.info({ path: ' /usr/local/bin/ffmpeg ' })).toMatchObject({ ok: true, path: '/usr/local/bin/ffmpeg', bundled: false, version: facts.version })
    await service.info({ path: '/usr/local/bin/ffmpeg' })
    expect(await service.info({ path: '/opt/missing/ffmpeg' })).toEqual({ ok: false, path: '/opt/missing/ffmpeg', bundled: false })
    await service.info({ path: '/opt/missing/ffmpeg' })
    expect(probe.mock.calls.map(([path]) => path)).toEqual(['/usr/local/bin/ffmpeg', '/opt/missing/ffmpeg', '/opt/missing/ffmpeg'])
  })

  it('takes nothing but text of a sensible length for a path', async () => {
    const probe = vi.fn<(path: string) => Promise<typeof facts>>(async () => facts)
    const service = new FfmpegInfoService({ bundled: '/plugin/ffmpeg', probe })
    await service.info({ path: ['ffmpeg', '-i'] })
    await service.info({ path: 'x'.repeat(2000) })
    expect(probe.mock.calls.map(([path]) => path)).toEqual(['/plugin/ffmpeg'])
  })
})
