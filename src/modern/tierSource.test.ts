import type { Mp4StreamConsumer, Mp4StreamSample, Mp4StreamTracks } from '@homebridge/hap-nodejs/dist/lib/camera/mp4/Mp4StreamReader.js'

import type { PlannedTier } from '../config/modernForm.js'
import type { Logger } from '../logger.js'
import type { TierCommand } from './tierSource.js'

import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'

import { Mp4StreamReader } from '@homebridge/hap-nodejs/dist/lib/camera/mp4/Mp4StreamReader.js'
import ffmpegForHomebridge from 'ffmpeg-for-homebridge'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { plannedTiers } from '../config/modernForm.js'
import { copyTierCommand, FfmpegTierSource } from './tierSource.js'

// The FFmpeg that comes with the plugin, which makes the tiers as it would in Homebridge.
const ffmpeg = ffmpegForHomebridge && existsSync(ffmpegForHomebridge) ? ffmpegForHomebridge : undefined

const home = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-tier-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

function logger(): Logger & Record<'debug' | 'info' | 'warn' | 'error', ReturnType<typeof vi.fn>> {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() } as any
}

/** A tier stream as HAP-NodeJS hands one over, recording what the source does with it. */
function tierStream(sound = true): { stream: any, written: Array<Buffer>, failed: Array<string>, end: () => void } {
  const deferred: Array<() => unknown> = []
  const written: Array<Buffer> = []
  const failed: Array<string> = []
  const stream = {
    tier: { sound },
    reason: 'view',
    write: (chunk: Buffer) => written.push(chunk),
    fail: (reason: string) => failed.push(reason),
    defer: (release: () => unknown) => deferred.push(release),
  }
  return { stream, written, failed, end: () => deferred.splice(0).forEach(release => release()) }
}

/** A stand-in for FFmpeg: writes `out`, then says `error` and exits with `code`, or runs until it is stopped. */
function fakeFfmpeg(name: string, script: string): string {
  const path = join(home, name)
  writeFileSync(path, `#!${execPath}\n${script}\n`)
  chmodSync(path, 0o755)
  return path
}

const TIER: PlannedTier = { id: 2, stream: 'subSource', production: 'copy', width: 640, height: 360, fps: 15, bitrate: 180, use: 'view', keepRunning: false, quality: 'low' }
const command: TierCommand = () => []

describe('a tier made by FFmpeg', () => {
  it('writes what FFmpeg writes, and stops FFmpeg when HomeKit no longer wants the tier, without failing it', async () => {
    const path = fakeFfmpeg('running', 'process.stdout.write(\'fragment\'); setInterval(() => {}, 1000); process.on(\'SIGTERM\', () => process.exit(255))')
    const log = logger()
    const { stream, written, failed, end } = tierStream()
    new FfmpegTierSource({ cameraName: 'Porch', log, videoProcessor: path, tier: TIER, command }).start(stream)
    await vi.waitFor(() => expect(written.length).toBeGreaterThan(0))
    expect(Buffer.concat(written).toString()).toBe('fragment')
    end()
    await vi.waitFor(() => expect(log.debug).toHaveBeenCalledWith('Tier 2 (640x360, live view) stopped.', 'Porch', undefined))
    expect(failed).toEqual([])
    expect(log.error).not.toHaveBeenCalled()
  })

  it('fails the tier with FFmpeg\'s last error when FFmpeg ends on its own, logging it once until the tier streams again', async () => {
    const failing = fakeFfmpeg('failing', 'process.stderr.write(\'[error] rtsp://admin:hunter2@192.0.2.10/sub: Connection refused\\n\'); process.exit(1)')
    const log = logger()
    const source = new FfmpegTierSource({ cameraName: 'Porch', log, videoProcessor: failing, tier: TIER, command })
    const first = tierStream()
    source.start(first.stream)
    await vi.waitFor(() => expect(first.failed).toHaveLength(1))
    expect(first.failed[0]).toBe('FFmpeg exited with code 1 and signal null: rtsp://admin:***@192.0.2.10/sub: Connection refused')
    expect(log.error).toHaveBeenLastCalledWith(expect.stringMatching(/^FFmpeg exited with code: 1 .*Tier 2 \(640x360, live view\) failed; HomeKit asks for it again\.$/), 'Porch')
    const errors = log.error.mock.calls.length

    const again = tierStream()
    source.start(again.stream)
    await vi.waitFor(() => expect(again.failed).toHaveLength(1))
    expect(log.error).toHaveBeenCalledTimes(errors)
    expect(log.debug).toHaveBeenLastCalledWith(expect.stringMatching(/^Tier 2 \(640x360, live view\) failed again\. FFmpeg exited with code 1/), 'Porch', undefined)

    // A tier that streamed and then fails is logged as an error again.
    const flaky = new FfmpegTierSource({ cameraName: 'Porch', log, videoProcessor: fakeFfmpeg('flaky', 'process.stdout.write(\'fragment\', () => process.exit(1))'), tier: TIER, command })
    ;(flaky as any).failing = true
    const third = tierStream()
    flaky.start(third.stream)
    await vi.waitFor(() => expect(third.failed).toHaveLength(1))
    expect(log.error.mock.calls.length).toBeGreaterThan(errors)
  })

  it('fails the tier when FFmpeg cannot be started', async () => {
    const log = logger()
    const { stream, failed } = tierStream()
    new FfmpegTierSource({ cameraName: 'Porch', log, videoProcessor: join(home, 'no-such-ffmpeg'), tier: TIER, command }).start(stream)
    await vi.waitFor(() => expect(failed).toHaveLength(1))
    expect(failed[0]).toMatch(/^FFmpeg could not be started: spawn .*ENOENT/)
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/^Tier 2 \(640x360, live view\) failed\. FFmpeg could not be started/), 'Porch')
  })
})

describe.skipIf(!ffmpeg)('a tier passed through from a camera that sends H.265, read by HAP-NodeJS', () => {
  // A camera's stream as the camera sends it: 640x360 H.265 at 15 frames a second, a keyframe each
  // second, with AAC sound, for three seconds.
  const camera = join(home, 'camera.mkv')
  const made = ffmpeg && spawnSync(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x360:r=15:d=3',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=16000:d=3',
    '-c:v',
    'libx265',
    '-preset',
    'ultrafast',
    '-x265-params',
    'keyint=15:min-keyint=15:scenecut=0:log-level=error',
    '-c:a',
    'aac',
    '-y',
    camera,
  ])

  async function read(videoConfig: Record<string, unknown>, sound: boolean): Promise<{ tracks?: Mp4StreamTracks, samples: Array<Mp4StreamSample>, failed: Array<string> }> {
    expect(made && made.status, made && made.stderr.toString()).toBe(0)
    const tier = plannedTiers({ videoConfig: { source: `-i ${camera}`, ...videoConfig, tiers: [{ stream: 'source', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180 }] } }).tiers[0]!
    const result: { tracks?: Mp4StreamTracks, samples: Array<Mp4StreamSample>, failed: Array<string> } = { samples: [], failed: [] }
    const consumer: Mp4StreamConsumer = {
      tracks: (tracks) => { result.tracks = tracks },
      sample: sample => result.samples.push(sample),
      fragmentEnd: () => {},
      fail: reason => result.failed.push(reason),
    }
    const reader = new Mp4StreamReader(consumer, { sound })
    const { stream, failed } = tierStream(sound)
    stream.write = (chunk: Buffer) => reader.write(chunk)
    const log = logger()
    new FfmpegTierSource({ cameraName: 'Porch', log, videoProcessor: ffmpeg!, tier, command: copyTierCommand({ source: `-i ${camera}`, ...videoConfig }, tier) }).start(stream)
    // FFmpeg ends at the end of the file, which for a camera would be a failure.
    await vi.waitFor(() => expect(failed).toHaveLength(1), { timeout: 10_000 })
    expect(failed[0]).toBe('FFmpeg exited with code 0 and signal null')
    return result
  }

  it('gives HomeKit the camera\'s pictures as they are, each fragment dated, and its sound as Opus', async () => {
    const { tracks, samples, failed } = await read({ audio: true }, true)
    expect(failed).toEqual([])
    expect(tracks?.video).toMatchObject({ width: 640, height: 360 })
    expect(tracks?.audio).toBeDefined()
    const pictures = samples.filter(sample => sample.track.medium === 'video')
    expect(pictures).toHaveLength(45)
    expect(pictures.filter(sample => sample.sync)).toHaveLength(3)
    expect(pictures.every(sample => typeof sample.wallClock === 'number')).toBe(true)
    expect(samples.filter(sample => sample.track.medium === 'audio').length).toBeGreaterThan(100)
  }, 20_000)

  it('gives no sound when the camera\'s sound is off, or the tier takes none', async () => {
    for (const [videoConfig, sound] of [[{ audio: false }, true], [{ audio: true }, false]] as const) {
      const { tracks, samples, failed } = await read(videoConfig, sound)
      expect(failed).toEqual([])
      expect(tracks?.audio).toBeUndefined()
      expect(samples.filter(sample => sample.track.medium === 'video')).toHaveLength(45)
    }
  }, 20_000)
})
