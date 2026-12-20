import type { PreviewStats } from '../protocol.js'

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { parseStreamReport } from '../../ffmpeg/probe.js'
import { copiedBitrate, statRows } from './previewStats.js'

function report(name: string): PreviewStats['report'] {
  return parseStreamReport(readFileSync(new URL(`../../ffmpeg/fixtures/${name}`, import.meta.url), 'utf8'))
}

function table(rows: ReturnType<typeof statRows>): Record<string, string> {
  return Object.fromEntries(rows.map(row => [row.label, row.value + (row.warning ? ` [${row.warning}]` : '')]))
}

describe('the preview\'s figures', () => {
  it('are dashes before a preview', () => {
    expect(table(statRows({ mode: 'homekit' }))).toEqual({
      'Input': '—',
      'Input sound': '—',
      'Output': '—',
      'Encoder': '—',
      'First picture': '—',
      'Dropped': '—',
      'Player': '—',
    })
  })

  it('say what HomeKit gets: what FFmpeg reads, makes and how fast', () => {
    const stats: PreviewStats = {
      report: report('homekit-h264-aac.stderr.txt'),
      progress: { fps: 30, bitrate: 301.4, speed: 1.02, dropFrames: 0, outTimeUs: 8_000_000, continuing: true },
      firstPictureMs: 1830,
      dropped: 0,
      sent: 240,
    }
    expect(table(statRows({ stats, mode: 'homekit', player: { label: 'Browser decoder', fps: 30 } }))).toEqual({
      'Input': 'H.264 High · 1920 × 1080 · 25 fps',
      'Input sound': 'AAC LC · 16 kHz · mono',
      'Output': 'H.264 · 1280 × 720 · 30 fps · 301 kbit/s',
      'Encoder': 'libx264 · 1.02× real time',
      'First picture': '1.8 s',
      'Dropped': '0 frames',
      'Player': 'Browser decoder · 30 fps',
    })
  })

  it('say how long a picture takes to the screen, and what the browser\'s own player left out', () => {
    const stats: PreviewStats = { report: report('homekit-h264-aac.stderr.txt'), progress: { dropFrames: 0, continuing: true }, dropped: 4, sent: 240 }
    const rows = table(statRows({ stats, mode: 'homekit', player: { label: 'Built-in player', fps: 30, delayMs: 61.4, browserDropped: 11 } }))
    expect(rows.Player).toBe('Built-in player · 30 fps · 61 ms delay')
    expect(rows.Dropped).toBe('0 frames · 4 left out to keep up · 11 not shown by the browser')
  })

  it('warn when FFmpeg cannot keep up, once it has had a few seconds', () => {
    const slow = (outTimeUs: number) => table(statRows({
      stats: { report: report('homekit-h264-aac.stderr.txt'), progress: { speed: 0.6, outTimeUs, continuing: true }, dropped: 3, sent: 10 },
      mode: 'homekit',
    }))
    expect(slow(2_000_000).Encoder).toBe('libx264 · 0.60× real time')
    expect(slow(6_000_000).Encoder).toBe('libx264 · 0.60× real time [This computer cannot convert the video fast enough (0.60×). Choose a smaller picture or pass the video through.]')
    expect(slow(6_000_000).Dropped).toBe('0 frames · 3 left out to keep up')
  })

  it('say when the camera\'s stream is passed through', () => {
    const stats: PreviewStats = { report: report('camera-h264-opus.stderr.txt'), dropped: 0, sent: 1 }
    const rows = table(statRows({ stats, mode: 'camera' }))
    expect(rows.Input).toBe('H.264 Main · 640 × 480 · 20 fps')
    expect(rows['Input sound']).toBe('Opus · 48 kHz · stereo')
    expect(rows.Output).toBe('Passed through · H.264 Main · 640 × 480 · 20 fps')
    expect(rows.Encoder).toBe('None · passed through')
  })

  it('say there is no sound when the camera sends none', () => {
    const stats: PreviewStats = { report: { inputFormats: ['rtsp'], streams: [], mappings: [] }, dropped: 0, sent: 0 }
    expect(table(statRows({ stats, mode: 'camera' }))['Input sound']).toBe('None')
    const mulaw = table(statRows({ stats: { report: report('camera-hevc-mulaw.stderr.txt'), dropped: 0, sent: 0 }, mode: 'camera' }))
    expect(mulaw['Input sound']).toBe('G.711 µ-law · 8 kHz · mono')
    expect(mulaw.Input).toBe('H.265 Main · 1280 × 720 · 15 fps')
  })
})

describe('the bitrate of a stream the preview passes through', () => {
  it('is FFmpeg\'s rate for the copied video once it has had a few seconds, in whole kbit/s', () => {
    const at = (outTimeUs: number, bitrate = 2873.2): number | undefined =>
      copiedBitrate({ report: report('camera-h264-opus.stderr.txt'), progress: { bitrate, outTimeUs, continuing: true }, dropped: 0, sent: 1 })
    expect(at(2_000_000)).toBeUndefined()
    expect(at(6_000_000)).toBe(2874)
    expect(at(6_000_000, 0)).toBeUndefined()
  })

  it('is not known while the video is converted, or before FFmpeg says', () => {
    const converted: PreviewStats = { report: report('homekit-h264-aac.stderr.txt'), progress: { bitrate: 301.4, outTimeUs: 8_000_000, continuing: true }, dropped: 0, sent: 1 }
    expect(copiedBitrate(converted)).toBeUndefined()
    expect(copiedBitrate({ progress: { bitrate: 301.4, outTimeUs: 8_000_000, continuing: true }, dropped: 0, sent: 1 })).toBeUndefined()
    expect(copiedBitrate(undefined)).toBeUndefined()
  })
})
