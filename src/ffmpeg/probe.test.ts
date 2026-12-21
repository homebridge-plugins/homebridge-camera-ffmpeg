import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'

import { afterAll, describe, expect, it } from 'vitest'

import { parseEncoders, parseStreamReport, parseVersion, probeFfmpeg, ProgressReader, stripLogPrefix } from './probe.js'

// Real output of FFmpeg 8.0 from ffmpeg-for-homebridge, run with -loglevel level+info -nostats.
function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

describe('stream lines', () => {
  it('describe the input, the outputs and the encoders of a HomeKit live view', () => {
    const report = parseStreamReport(fixture('homekit-h264-aac.stderr.txt'))
    expect(report.inputFormats).toEqual(['mov,mp4,m4a,3gp,3g2,mj2'])
    expect(report.streams).toEqual([
      { direction: 'input', file: 0, stream: 0, kind: 'video', codec: 'h264', profile: 'High', width: 1920, height: 1080, fps: 25, bitrate: 4012 },
      { direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'aac', profile: 'LC', sampleRate: 16000, channels: 1, bitrate: 32 },
      { direction: 'output', file: 2, stream: 0, kind: 'audio', codec: 'pcm_s16le', sampleRate: 16000, channels: 1, bitrate: 256 },
      { direction: 'output', file: 1, stream: 0, kind: 'audio', codec: 'aac', profile: 'ELD', sampleRate: 16000, channels: 1, bitrate: 24 },
      { direction: 'output', file: 0, stream: 0, kind: 'video', codec: 'h264', width: 1280, height: 720, fps: 30, bitrate: 299 },
    ])
    expect(report.mappings).toEqual([
      { input: { file: 0, stream: 0 }, output: { file: 0, stream: 0 }, copy: false, encoder: 'libx264' },
      { input: { file: 0, stream: 1 }, output: { file: 1, stream: 0 }, copy: false, encoder: 'libfdk_aac' },
      { input: { file: 0, stream: 1 }, output: { file: 2, stream: 0 }, copy: false, encoder: 'pcm_s16le' },
    ])
  })

  it('describe a stream passed through, with Opus sound', () => {
    const report = parseStreamReport(fixture('camera-h264-opus.stderr.txt'))
    expect(report.streams.filter(stream => stream.direction === 'input')).toEqual([
      { direction: 'input', file: 0, stream: 0, kind: 'video', codec: 'h264', profile: 'Main', width: 640, height: 480, fps: 20 },
      { direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'opus', sampleRate: 48000, channels: 2 },
    ])
    expect(report.mappings.map(mapping => mapping.copy)).toEqual([true, true])
  })

  it('describe an H.265 camera with G.711 sound', () => {
    const report = parseStreamReport(fixture('camera-hevc-mulaw.stderr.txt'))
    expect(report.streams).toEqual([
      { direction: 'input', file: 0, stream: 0, kind: 'video', codec: 'hevc', profile: 'Main', width: 1280, height: 720, fps: 15 },
      { direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'pcm_mulaw', sampleRate: 8000, channels: 1, bitrate: 64 },
    ])
  })

  it('come with or without the log level and component in front', () => {
    expect(stripLogPrefix('[vist#0:0/h264 @ 0x7b32c1c480] [warning] Resumed reading')).toBe('Resumed reading')
    expect(stripLogPrefix('[info]   Stream #0:0: Video: h264')).toBe('  Stream #0:0: Video: h264')
    expect(stripLogPrefix('[rtsp @ 0x1] method DESCRIBE failed: 401 Unauthorized')).toBe('method DESCRIBE failed: 401 Unauthorized')
    const plain = parseStreamReport('Input #0, rtsp, from \'rtsp://camera/live\':\n  Stream #0:0: Video: h264 (Main), yuvj420p(pc, bt709, progressive), 2560x1440, 29.97 fps, 30 tbr, 90k tbn\n  Stream #0:1: Audio: pcm_alaw, 8000 Hz, 1 channels, s16, 64 kb/s')
    expect(plain.inputFormats).toEqual(['rtsp'])
    expect(plain.streams.map(stream => [stream.codec, stream.width, stream.fps, stream.channels])).toEqual([['h264', 2560, 29.97, undefined], ['pcm_alaw', undefined, undefined, 1]])
  })
})

describe('progress', () => {
  it('turns -progress output into blocks, the last one marked', () => {
    const reader = new ProgressReader()
    const blocks = fixture('progress.txt').split('\n').map(line => reader.line(line)).filter(block => block !== undefined)
    expect(blocks).toHaveLength(5)
    expect(blocks[0]).toMatchObject({ frame: expect.any(Number), continuing: true })
    expect(blocks.at(-1)).toEqual({ frame: 90, fps: expect.any(Number), bitrate: 322.6, totalSize: 120968, outTimeUs: 3000000, dupFrames: 15, dropFrames: 0, speed: 0.872, continuing: false })
  })

  it('leaves out what FFmpeg does not know yet', () => {
    const reader = new ProgressReader()
    for (const line of ['frame=0', 'fps=0.00', 'bitrate=N/A', 'total_size=N/A', 'out_time_us=N/A', 'speed=N/A']) {
      expect(reader.line(line)).toBeUndefined()
    }
    expect(reader.line('progress=continue')).toEqual({ frame: 0, fps: 0, continuing: true })
  })
})

describe('the FFmpeg itself', () => {
  it('has a version', () => {
    expect(parseVersion(fixture('version.txt'))).toBe('8.0-homebridge-darwin-arm64')
    expect(parseVersion('ffmpeg version n7.1 Copyright (c) 2000-2024 the FFmpeg developers')).toBe('n7.1')
    expect(parseVersion('something else')).toBeUndefined()
  })

  it('lists its video and audio encoders', () => {
    const encoders = parseEncoders(fixture('encoders.txt'))
    expect(encoders).toEqual(expect.arrayContaining(['libx264', 'h264_videotoolbox', 'hevc_videotoolbox', 'libfdk_aac', 'libopus', 'pcm_s16le', 'mjpeg']))
    // Subtitle encoders and the legend above the list are left out.
    expect(encoders).not.toContain('ass')
    expect(encoders).not.toContain('=')
    expect(parseEncoders('no list here')).toEqual([])
  })

  const dir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-probe-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('is asked for both', async () => {
    const fake = join(dir, 'ffmpeg')
    const version = JSON.stringify(fixture('version.txt'))
    const encoders = JSON.stringify(fixture('encoders.txt'))
    writeFileSync(fake, `#!${execPath}\nprocess.stdout.write(process.argv.includes('-version') ? ${version} : ${encoders})\n`)
    chmodSync(fake, 0o755)
    const facts = await probeFfmpeg(fake)
    expect(facts.version).toBe('8.0-homebridge-darwin-arm64')
    expect(facts.encoders).toContain('libx264')
  })

  it('is not there, which leaves both unknown', async () => {
    await expect(probeFfmpeg(join(dir, 'missing'))).resolves.toEqual({})
  })
})
