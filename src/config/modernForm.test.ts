import { describe, expect, it, vi } from 'vitest'

import { appleMaximumKbps, homekitFormOf, modernPlan, plannedTiers, tierAdvice, tiersDiffer, tiersFromStreams, WATCH_AWAY_KBPS } from './modernForm.js'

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
    expect(modernPlan(camera([MAIN], { motion: 'true' })).refusal).toBeUndefined()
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

const MAIN_STREAM = { codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900 }
const SMALL_STREAM = { codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180 }

describe('the tiers the settings page makes from the streams its preview checked', () => {
  it('passes each H.265 stream through as found, the best first, recorded, and the other viewed', () => {
    const { tiers, streams } = tiersFromStreams({ subSource: { ...SMALL_STREAM, fps: 12.5 }, source: MAIN_STREAM })
    expect(tiers).toEqual([
      { stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900, use: 'both' },
      { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 12.5, bitrate: 180, use: 'view' },
    ])
    expect(streams.source.tier).toMatchObject({ stream: 'source', width: 2560, bitrate: 2900 })
    // The plugin takes them as written: no tier left out, nothing changed, no encoder.
    const planned = modernPlan(camera(tiers))
    expect(planned.refusal).toBeUndefined()
    expect(planned.problems).toEqual([])
    expect(planned.tiers.map(({ stream, width, height, fps, bitrate, use }) => ({ stream, width, height, fps, bitrate, use })))
      .toEqual(tiers.map(({ stream, width, height, fps, bitrate, use }) => ({ stream, width, height, fps, bitrate, use })))
    for (const tier of tiers) {
      expect(Object.keys(tier)).not.toContain('encoder')
    }
  })

  it('makes no tier of H.264, nor of a stream not checked', () => {
    const mixed = tiersFromStreams({ source: { ...MAIN_STREAM, codec: 'h264' }, subSource: SMALL_STREAM })
    expect(mixed.tiers).toEqual([{ stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180, use: 'both' }])
    expect(mixed.streams.source).toEqual({ skipped: 'notHevc' })
    const h264 = tiersFromStreams({ source: { ...MAIN_STREAM, codec: 'h264' }, subSource: { ...SMALL_STREAM, codec: 'h264' } })
    expect(h264.tiers).toEqual([])
    expect(tiersFromStreams({ source: MAIN_STREAM }).streams.subSource).toEqual({ skipped: 'unchecked' })
    expect(tiersFromStreams({}).tiers).toEqual([])
  })

  it('waits for the size, a frame rate HomeKit takes, and the bitrate', () => {
    const skipped = (stream: Record<string, unknown>): unknown => tiersFromStreams({ source: { ...MAIN_STREAM, ...stream } }).streams.source.skipped
    expect(skipped({ width: undefined })).toBe('sizeUnknown')
    expect(skipped({ height: 0 })).toBe('sizeUnknown')
    expect(skipped({ fps: undefined })).toBe('fpsUnknown')
    expect(skipped({ fps: 0 })).toBe('fpsUnknown')
    expect(skipped({ fps: 90 })).toBe('fpsUnknown')
    expect(skipped({ bitrate: undefined })).toBe('bitrateUnknown')
    expect(skipped({ bitrate: 0 })).toBe('bitrateUnknown')
    // A measured rate goes up to whole kbit/s.
    expect(tiersFromStreams({ source: { ...MAIN_STREAM, bitrate: 2899.2 } }).tiers[0]!.bitrate).toBe(2900)
  })

  it('keeps keepRunning and a peakBitrate still above the bitrate from the camera\'s tier of the same stream, and nothing else', () => {
    const current = [
      { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 30, bitrate: 1800, peakBitrate: 2500, use: 'record', encoder: 'libx265' },
      { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 150, peakBitrate: 160, keepRunning: true },
    ]
    const { tiers } = tiersFromStreams({ source: MAIN_STREAM, subSource: SMALL_STREAM }, current)
    expect(tiers).toEqual([
      { stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900, use: 'both' },
      { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180, use: 'view', keepRunning: true },
    ])
    expect(tiersFromStreams({ source: { ...MAIN_STREAM, bitrate: 2400 } }, current).tiers[0]!.peakBitrate).toBe(2500)
  })
})

describe('the tier of a stream not checked', () => {
  const written = [
    { stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900, use: 'record' },
    { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180, use: 'view', keepRunning: false },
  ]

  it('stays as it is written, beside the ones made from the streams checked', () => {
    const { tiers, streams } = tiersFromStreams({ source: { ...MAIN_STREAM, bitrate: 2000 } }, written)
    expect(tiers).toEqual([{ stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2000, use: 'both' }, written[1]])
    expect(streams.subSource).toEqual({ skipped: 'unchecked' })
    expect(tiersFromStreams({ subSource: SMALL_STREAM }, written).tiers).toEqual([written[0], { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180, use: 'view' }])
    expect(tiersDiffer(tiersFromStreams({}, written).tiers, camera(written))).toBe(false)
  })

  it('goes with its stream, and when it is not one HomeKit can use or its stream turns out not to be H.265', () => {
    const made = (checked: Parameters<typeof tiersFromStreams>[0], current: unknown, configured?: Parameters<typeof tiersFromStreams>[2]): Array<string> =>
      tiersFromStreams(checked, current, configured).tiers.map(tier => tier.stream)
    expect(made({ source: MAIN_STREAM }, written, ['source'])).toEqual(['source'])
    expect(made({ source: MAIN_STREAM }, [written[0], { ...written[1]!, codec: 'h264' }])).toEqual(['source'])
    expect(made({ source: MAIN_STREAM }, [written[0], { stream: 'subSource', codec: 'hevc' }])).toEqual(['source'])
    expect(made({ source: MAIN_STREAM, subSource: { ...SMALL_STREAM, codec: 'h264' } }, written)).toEqual(['source'])
  })
})

describe('whether the checked streams say something else than the camera\'s tiers', () => {
  const written = tiersFromStreams({ source: MAIN_STREAM, subSource: SMALL_STREAM }).tiers
  const checked = (source: Record<string, unknown> = {}, subSource: Record<string, unknown> = {}): ReturnType<typeof tiersFromStreams>['tiers'] =>
    tiersFromStreams({ source: { ...MAIN_STREAM, ...source }, subSource: { ...SMALL_STREAM, ...subSource } }, written).tiers

  it('says so for another size, frame rate, stream or number of tiers, and for a bitrate well off', () => {
    expect(tiersDiffer(checked(), camera(written))).toBe(false)
    expect(tiersDiffer(checked({ width: 1920, height: 1080 }), camera(written))).toBe(true)
    expect(tiersDiffer(checked({ fps: 25 }), camera(written))).toBe(true)
    expect(tiersDiffer(checked({ bitrate: 2900 * 1.3 }), camera(written))).toBe(true)
    expect(tiersDiffer(checked({ bitrate: 2900 * 0.7 }), camera(written))).toBe(true)
    expect(tiersDiffer(checked().slice(0, 1), camera(written))).toBe(true)
    expect(tiersDiffer(checked(), camera(undefined))).toBe(true)
    expect(tiersDiffer(checked(), camera([written[0], 'text']))).toBe(true)
  })

  it('does not for a bitrate that moves with the picture, nor for the order the settings are written in', () => {
    expect(tiersDiffer(checked({ bitrate: 3012.4 }, { bitrate: 171.2 }), camera(written))).toBe(false)
    expect(tiersDiffer(checked(), camera(written.map(tier => Object.fromEntries(Object.entries(tier).reverse()))))).toBe(false)
  })

  it('says so for a bitrate nearby that settles what the page says about the tiers, and not for one that would start it', () => {
    const above = [written[0], { ...written[1]!, bitrate: 200 }]
    // Apple's highest at 640x360 is 190 kbit/s.
    expect(tiersDiffer(checked({}, { bitrate: 185 }), camera(above))).toBe(true)
    expect(tiersDiffer(checked({}, { bitrate: 195 }), camera(above))).toBe(false)
    expect(tiersDiffer(checked({}, { bitrate: 195 }), camera(written))).toBe(false)
  })
})

describe('what to know about a camera\'s tiers', () => {
  it('has Apple\'s highest bitrate for the sizes Apple lists, and none for the others', () => {
    expect(appleMaximumKbps(3840, 2160)).toBe(5000)
    expect(appleMaximumKbps(2560, 1440)).toBe(3000)
    expect(appleMaximumKbps(1920, 1080)).toBe(1800)
    expect(appleMaximumKbps(1280, 720)).toBe(800)
    expect(appleMaximumKbps(640, 360)).toBe(190)
    expect(appleMaximumKbps(2304, 1296)).toBeUndefined()
    expect(appleMaximumKbps(1080, 1920)).toBe(1800)
  })

  it('says when a tier states more than Apple\'s highest for its size, and when an Apple Watch away cannot play the lowest', () => {
    const MAIN_2K = { stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 5800, use: 'both' }
    const SMALL_256 = { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 256, use: 'view' }
    expect(tierAdvice(camera([MAIN_2K, SMALL_256]))).toEqual([
      { code: 'aboveApple', id: 1, stream: 'source', bitrate: 5800, maximum: 3000 },
      { code: 'aboveApple', id: 2, stream: 'subSource', bitrate: 256, maximum: 190 },
      { code: 'watchAway', id: 2, stream: 'subSource', bitrate: 256 },
    ])
    expect(tierAdvice(camera([{ ...MAIN_2K, bitrate: 3000 }, { ...SMALL_256, bitrate: 190 }]))).toEqual([])
    // Apple's highest for a size it does not list is unknown; the Apple Watch still plays the lowest tier up to 225.
    expect(tierAdvice(camera([{ ...MAIN_2K, bitrate: 3000 }, { ...SMALL_256, width: 480, height: 272, bitrate: WATCH_AWAY_KBPS }]))).toEqual([])
    // A size Apple does not list has no highest; a single tier is also the lowest.
    expect(tierAdvice(camera([{ ...MAIN_2K, width: 2304, height: 1296 }]))).toEqual([{ code: 'watchAway', id: 1, stream: 'source', bitrate: 5800 }])
    expect(tierAdvice(camera(undefined))).toEqual([])
  })
})
