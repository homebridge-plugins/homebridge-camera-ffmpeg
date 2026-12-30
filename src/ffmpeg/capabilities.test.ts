import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process, { execPath } from 'node:process'

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { killAllFfmpeg, stopAllFfmpeg } from '../ffmpegRunner.js'
import { snapshotFeed } from './args.js'
import { capabilitiesNotice, ffmpegCapabilities, forgetCapabilities, knownCapabilities, maxFrameRateOption, parseCapabilities, passthroughOption } from './capabilities.js'

// Real answers of FFmpeg 4.4 (ffmpeg-for-homebridge 0.0.10), 8.0 (2.2.2) and 9.1 (evermeet.cx) to
// `-hide_banner -h long` and `-hide_banner -h demuxer=sdp`; 9.1 answers the second as 8.0 does.
function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

const FFMPEG_4_4 = parseCapabilities(fixture('help-long-4.4.txt'), fixture('help-sdp-4.4.txt'))
const FFMPEG_8_0 = parseCapabilities(fixture('help-long-8.0.txt'), fixture('help-sdp-8.0.txt'))
const FFMPEG_9_1 = parseCapabilities(fixture('help-long-9.1.txt'), fixture('help-sdp-8.0.txt'))

describe('what an FFmpeg can do', () => {
  it('is read from its options', () => {
    expect(FFMPEG_4_4).toEqual({ fpsMode: false, vsync: true, fpsMax: true, sdpLocalAddress: false })
    expect(FFMPEG_8_0).toEqual({ fpsMode: true, vsync: true, fpsMax: true, sdpLocalAddress: true })
    expect(FFMPEG_9_1).toEqual({ fpsMode: true, vsync: false, fpsMax: true, sdpLocalAddress: true })
  })

  it('is unknown from an answer that is not FFmpeg\'s, and without the SDP input there is no voice to read', () => {
    expect(parseCapabilities('', '')).toEqual({})
    expect(parseCapabilities('usage: wrapper.sh camera', 'usage: wrapper.sh camera')).toEqual({})
    expect(parseCapabilities('', 'Unknown format \'sdp\'.\n')).toEqual({ sdpLocalAddress: false })
  })

  it('chooses the snapshot feed\'s option for one picture per keyframe, and says so only for an FFmpeg older than 5.1', () => {
    expect(passthroughOption(FFMPEG_4_4)).toBe('-vsync')
    expect(passthroughOption(FFMPEG_8_0)).toBe('-fps_mode')
    expect(passthroughOption(FFMPEG_9_1)).toBe('-fps_mode')
    // Unknown: as with the FFmpeg that comes with the plugin.
    expect(passthroughOption(undefined)).toBe('-fps_mode')
    expect(passthroughOption({})).toBe('-fps_mode')

    expect(capabilitiesNotice(FFMPEG_4_4)).toBe('The FFmpeg in use has no -fps_mode, which came with FFmpeg 5.1, so the snapshot feed for the Homebridge UI\'s camera tiles uses -vsync passthrough in its place.')
    expect(capabilitiesNotice(FFMPEG_8_0)).toBeUndefined()
    expect(capabilitiesNotice(FFMPEG_9_1)).toBeUndefined()
    expect(capabilitiesNotice({})).toBeUndefined()
  })

  it('holds a recording to a frame rate without repeating frames, where FFmpeg is known to have the option', () => {
    expect([FFMPEG_4_4, FFMPEG_8_0, FFMPEG_9_1].map(maxFrameRateOption)).toEqual(['-fpsmax', '-fpsmax', '-fpsmax'])
    // FFmpeg 4.3 and older, and one that has not answered.
    expect(maxFrameRateOption(parseCapabilities(fixture('help-long-4.4.txt').replace(/^-fpsmax.*\n/m, ''), ''))).toBe('-r')
    expect(maxFrameRateOption(undefined)).toBe('-r')
  })

  it('gives the snapshot feed -vsync in place of -fps_mode, and nothing else changes', () => {
    const modern = snapshotFeed('-i rtsp://camera/small', 'scale=640:360')
    const old = snapshotFeed('-i rtsp://camera/small', 'scale=640:360', '-vsync')
    expect(modern).toEqual(snapshotFeed('-i rtsp://camera/small', 'scale=640:360', '-fps_mode'))
    expect(old).toEqual(modern.map(arg => arg === '-fps_mode' ? '-vsync' : arg))
    expect(old.slice(old.indexOf('-vsync'), old.indexOf('-vsync') + 2)).toEqual(['-vsync', 'passthrough'])
  })
})

describe('asking FFmpeg what it can do', () => {
  const dir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-capabilities-'))
  afterEach(() => forgetCapabilities())
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  /** An FFmpeg 4.4 that counts how often it is asked. */
  function fake(): { path: string, asked: () => number } {
    const path = join(dir, `ffmpeg-${Math.random().toString(36).slice(2)}`)
    const count = `${path}.count`
    writeFileSync(count, '')
    const long = JSON.stringify(fixture('help-long-4.4.txt'))
    const sdp = JSON.stringify(fixture('help-sdp-4.4.txt'))
    writeFileSync(path, `#!${execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(count)}, 'x')\nprocess.stdout.write(process.argv.includes('long') ? ${long} : ${sdp})\n`)
    chmodSync(path, 0o755)
    return { path, asked: () => readFileSync(count, 'utf8').length }
  }

  it('asks each FFmpeg once, and gives every caller the same answer', async () => {
    const ffmpeg = fake()
    expect(knownCapabilities(ffmpeg.path)).toBeUndefined()
    const first = await ffmpegCapabilities(ffmpeg.path)
    expect(first).toEqual({ fpsMode: false, vsync: true, fpsMax: true, sdpLocalAddress: false })
    expect(await ffmpegCapabilities(ffmpeg.path)).toBe(first)
    expect(knownCapabilities(ffmpeg.path)).toBe(first)
    expect(ffmpeg.asked()).toBe(2)
  })

  /** A program that never answers, ignores SIGTERM, and writes its process id where the test reads it. */
  function silent(): { path: string, pid: () => number | undefined } {
    const path = join(dir, `silent-${Math.random().toString(36).slice(2)}`)
    const pids = `${path}.pid`
    writeFileSync(path, `#!${execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')\nprocess.on('SIGTERM', () => {})\nsetInterval(() => {}, 1000)\n`)
    chmodSync(path, 0o755)
    return { path, pid: () => existsSync(pids) ? Number(readFileSync(pids, 'utf8').split('\n')[0]) : undefined }
  }
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it('kills a program that does not answer in time, even one that ignores a request to stop', async () => {
    // Long enough for Node.js to start and write its process id on a busy computer.
    const program = silent()
    await expect(ffmpegCapabilities(program.path, 2000)).resolves.toEqual({})
    const pids = (): Array<number> => readFileSync(`${program.path}.pid`, 'utf8').trim().split('\n').map(Number)
    expect(pids()).toHaveLength(2)
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]))
  }, 15_000)

  it('kills a question still running when Homebridge shuts down or the process exits', async () => {
    const program = silent()
    const probe = ffmpegCapabilities(program.path, 60_000)
    await vi.waitFor(() => expect(program.pid()).toBeDefined(), { timeout: 5000 })
    const pid = program.pid()!
    expect(alive(pid)).toBe(true)
    killAllFfmpeg()
    await expect(probe).resolves.toEqual({})
    await vi.waitFor(() => expect(alive(pid)).toBe(false))
    forgetCapabilities()
    const again = silent()
    const second = ffmpegCapabilities(again.path, 60_000)
    await vi.waitFor(() => expect(again.pid()).toBeDefined(), { timeout: 5000 })
    stopAllFfmpeg()
    await expect(second).resolves.toEqual({})
    await vi.waitFor(() => expect(alive(again.pid()!)).toBe(false))
  }, 15_000)

  it('knows nothing of an FFmpeg that is not there, and never fails', async () => {
    const missing = join(dir, 'missing')
    await expect(ffmpegCapabilities(missing)).resolves.toEqual({})
  })
})
