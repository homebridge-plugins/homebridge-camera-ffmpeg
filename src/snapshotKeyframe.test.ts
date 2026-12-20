import type { Buffer } from 'node:buffer'

import type { Logger } from './logger.js'

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { PassThrough } from 'node:stream'

import ffmpegForHomebridge from 'ffmpeg-for-homebridge'
import { describe, expect, it, vi } from 'vitest'

import { PreBuffer } from './prebuffer.js'
import { parseFragmentedMP4 } from './recordingDelegate.js'
import { SnapshotService } from './snapshotService.js'

// The FFmpeg that comes with the plugin, which decodes the keyframe as it would in Homebridge.
const ffmpeg = ffmpegForHomebridge && existsSync(ffmpegForHomebridge) ? ffmpegForHomebridge : undefined

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger

/**
 * Video as the prebuffer holds it, made by that FFmpeg as the prebuffer's would be: 320x180, a
 * keyframe each second, three seconds of red, then one of blue.
 */
function cameraVideo(): Buffer {
  const result = spawnSync(ffmpeg!, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x180:r=10:d=3',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:r=10:d=1',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1[v]',
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-g',
    '10',
    '-f',
    'mp4',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    'pipe:1',
  ], { maxBuffer: 16 * 1024 * 1024 })
  expect(result.stderr.toString()).toBe('')
  return result.stdout
}

/** The size of a JPEG, and the colour of its middle pixel. */
function look(jpeg: Buffer): { size: string, rgb: Array<number> } {
  const probe = spawnSync(ffmpeg!, ['-hide_banner', '-f', 'image2pipe', '-i', 'pipe:0'], { input: jpeg })
  const size = /, (\d+x\d+)/.exec(probe.stderr.toString())?.[1] ?? 'unknown'
  const pixel = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-i', 'pipe:0', '-vf', 'crop=2:2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-frames:v', '1', 'pipe:1'], { input: jpeg })
  return { size, rgb: [...pixel.stdout.subarray(0, 3)] }
}

describe('a snapshot from the prebuffer, with the FFmpeg that comes with the plugin', () => {
  it.skipIf(!ffmpeg)('is the newest keyframe, at the size asked', async () => {
    const preBuffer = new PreBuffer(log, '-i rtsp://camera', 'Cam', ffmpeg!)
    const now = Date.now()
    try {
      for await (const atom of parseFragmentedMP4(new PassThrough().end(cameraVideo()))) {
        if (!preBuffer.ftyp) {
          preBuffer.ftyp = atom
        } else if (!preBuffer.moov) {
          preBuffer.moov = atom
        } else {
          preBuffer.prebufferFmp4.push({ atom, time: now })
        }
      }
    } catch {
      // The end of the video.
    }
    expect(preBuffer.prebufferFmp4.filter(fragment => fragment.atom.type === 'moof')).toHaveLength(4)
    ;(preBuffer as any).prebufferSession = { process: { kill: () => {} } }
    preBuffer.idrInterval = 1000

    const snapshots = new SnapshotService({ log, cameraName: 'Cam', videoConfig: { source: '-i rtsp://camera' }, videoProcessor: ffmpeg!, keyframe: () => preBuffer.newestKeyframe() })
    const jpeg = await snapshots.handleRequest({ width: 160, height: 90 } as any)

    expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8')
    const { size, rgb: [red, green, blue] } = look(jpeg)
    expect(size).toBe('160x90')
    expect(blue).toBeGreaterThan(200)
    expect(red).toBeLessThan(50)
    expect(green).toBeLessThan(50)
  })
})
