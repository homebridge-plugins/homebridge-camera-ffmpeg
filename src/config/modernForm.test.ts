import { describe, expect, it, vi } from 'vitest'

import { homekitFormOf, modernPlan, plannedTiers } from './modernForm.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/modernForm.ts loaded homebridge')
})

const MAIN = { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 30, bitrate: 1800 }
const SMALL = { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180 }

function camera(tiers: unknown, settings: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Porch', motion: true, homekitForm: 'modern', ...settings, videoConfig: { source: '-i rtsp://192.0.2.10/main', subSource: '-i rtsp://192.0.2.10/sub', tiers } }
}

describe('the form a camera takes', () => {
  it('is modern only when the camera says exactly that', () => {
    expect(homekitFormOf({ homekitForm: 'modern' })).toBe('modern')
    for (const value of [undefined, 'legacy', 'Modern', 'auto', true, null]) {
      expect(homekitFormOf({ homekitForm: value }), String(value)).toBe('legacy')
    }
    expect(homekitFormOf(undefined)).toBe('legacy')
  })
})

describe('the tiers of a camera', () => {
  it('passes the camera\'s H.265 streams through, numbered as listed, the best recorded and the others for live view', () => {
    expect(plannedTiers(camera([SMALL, MAIN]))).toEqual({
      tiers: [
        { id: 1, stream: 'subSource', production: 'copy', width: 640, height: 360, fps: 15, bitrate: 180, use: 'view', keepRunning: false, quality: 'low' },
        { id: 2, stream: 'source', production: 'copy', width: 1920, height: 1080, fps: 30, bitrate: 1800, use: 'both', keepRunning: false, quality: 'high' },
      ],
      problems: [],
    })
  })

  it('keeps the uses the config gives, and records the best when none records, even one said to be for live view', () => {
    const recordedSmall = plannedTiers(camera([MAIN, { ...SMALL, use: 'both' }]))
    expect(recordedSmall.tiers.map(tier => tier.use)).toEqual(['view', 'both'])
    const viewOnly = plannedTiers(camera([{ ...MAIN, use: 'view' }, { ...SMALL, use: 'view' }]))
    expect(viewOnly.tiers.map(tier => tier.use)).toEqual(['both', 'view'])
    expect(viewOnly.problems).toEqual([{ index: 0, code: 'viewOnly', dropped: false }])
  })

  it('gives one tier high, and two high and low, by size and then by bitrate', () => {
    expect(plannedTiers(camera([MAIN])).tiers.map(tier => tier.quality)).toEqual(['high'])
    expect(plannedTiers(camera([SMALL, MAIN])).tiers.map(tier => tier.quality)).toEqual(['low', 'high'])
    const sameSize = plannedTiers(camera([{ ...MAIN, bitrate: 900 }, { ...MAIN, stream: 'subSource', bitrate: 1200 }]))
    expect(sameSize.tiers.map(tier => [tier.quality, tier.use])).toEqual([['low', 'view'], ['high', 'both']])
  })

  it('reads numbers written as text, as the plugin reads the rest of the config', () => {
    expect(plannedTiers(camera([{ ...MAIN, width: '1920', fps: '25', bitrate: ' 1500 ' }])).tiers[0]).toMatchObject({ width: 1920, fps: 25, bitrate: 1500 })
  })

  it('leaves out each tier it cannot produce, saying why', () => {
    const { tiers, problems } = plannedTiers(camera([
      'main',
      { ...MAIN, stream: 'stillImageSource' },
      { ...MAIN, codec: 'h264' },
      { ...SMALL, codec: 'h264' },
      { ...MAIN, codec: undefined },
      { ...MAIN, width: 0 },
      { ...MAIN, height: 'tall' },
      { ...MAIN, fps: 0 },
      { ...MAIN, fps: 120 },
      { ...MAIN, bitrate: 1.5 },
      MAIN,
      { ...MAIN, width: 2560, height: 1440 },
      SMALL,
    ]))
    expect(tiers.map(tier => tier.id)).toEqual([11, 13])
    expect(problems.map(problem => [problem.index, problem.code, problem.detail, problem.dropped])).toEqual([
      [0, 'notObject', undefined, true],
      [1, 'streamUnknown', 'stillImageSource', true],
      [2, 'notHevc', 'h264', true],
      [3, 'notHevc', 'h264', true],
      [4, 'codecUnknown', 'undefined', true],
      [5, 'sizeInvalid', '0x1080', true],
      [6, 'sizeInvalid', '1920xtall', true],
      [7, 'fpsInvalid', '0', true],
      [8, 'fpsInvalid', '120', true],
      [9, 'bitrateInvalid', '1.5', true],
      [11, 'streamTwice', 'source', true],
    ])
  })

  it('leaves out a tier of a stream the camera does not have, and those past three', () => {
    const missing = plannedTiers({ videoConfig: { source: '-i x', tiers: [SMALL] } })
    expect(missing.problems).toEqual([{ index: 0, code: 'streamMissing', detail: 'subSource', dropped: true }])
    const many = plannedTiers(camera([MAIN, SMALL, { ...MAIN, stream: 'subSource' }, MAIN]))
    expect(many.problems.map(problem => problem.code)).toEqual(['streamTwice', 'streamTwice'])
    const four = { videoConfig: { source: '-i a', subSource: '-i b', tiers: [MAIN, SMALL, MAIN, MAIN, SMALL] } }
    expect(plannedTiers(four).tiers).toHaveLength(2)
  })

  it('ignores a setting it cannot use and keeps the tier', () => {
    const { tiers, problems } = plannedTiers(camera([
      { ...MAIN, peakBitrate: 1000, use: 'sometimes' },
      { ...SMALL, use: 'record', keepRunning: true, peakBitrate: 190 },
    ]))
    expect(tiers.map(({ id, use, keepRunning, peakBitrate }) => ({ id, use, keepRunning, peakBitrate }))).toEqual([
      { id: 1, use: 'view', keepRunning: false, peakBitrate: undefined },
      { id: 2, use: 'record', keepRunning: false, peakBitrate: 190 },
    ])
    expect(problems.map(problem => [problem.index, problem.code, problem.dropped])).toEqual([
      [0, 'peakBitrateInvalid', false],
      [0, 'useUnknown', false],
      [1, 'keepRunningRecorded', false],
    ])
  })
})

describe('whether a camera can take the newer form, by its config', () => {
  it('can with a tier to offer and a motion sensor or a doorbell', () => {
    expect(modernPlan(camera([MAIN])).refusal).toBeUndefined()
    expect(modernPlan(camera([MAIN], { motion: false, doorbell: true })).refusal).toBeUndefined()
  })

  it('cannot without tiers, with only H.264, without one it can produce, or without a motion sensor or a doorbell', () => {
    expect(modernPlan(camera(undefined)).refusal).toBe('tiersMissing')
    expect(modernPlan(camera([])).refusal).toBe('tiersMissing')
    expect(modernPlan(camera([{ ...MAIN, codec: 'h264' }, { ...SMALL, codec: 'h264' }])).refusal).toBe('needsHevc')
    expect(modernPlan(camera([{ ...MAIN, codec: 'h264' }, { ...SMALL, codec: 'h264', fps: 0 }])).refusal).toBe('needsHevc')
    // An H.265 tier written wrong is its own problem, not the H.264 beside it.
    expect(modernPlan(camera([{ ...MAIN, fps: 0 }, { ...SMALL, codec: 'h264' }])).refusal).toBe('noUsableTier')
    expect(modernPlan(camera([{ ...MAIN, width: 0 }])).refusal).toBe('noUsableTier')
    // A camera that sends H.265 on one stream offers that stream alone.
    expect(modernPlan(camera([MAIN, { ...SMALL, codec: 'h264' }])).tiers.map(tier => tier.stream)).toEqual(['source'])
    expect(modernPlan(camera([MAIN], { motion: false })).refusal).toBe('noTrigger')
  })
})
