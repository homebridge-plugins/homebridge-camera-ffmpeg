import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { mp4MimeType } from './mp4.js'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../server/fixtures/${name}`, import.meta.url)))

describe('the type of fragmented MP4', () => {
  it('is H.264 with the profile and level of its avcC', () => {
    expect(mp4MimeType(fixture('testsrc.fmp4'))).toBe('video/mp4; codecs="avc1.42C00A"')
  })

  it('is H.265 with the profile, tier and level of its hvcC', () => {
    // FFmpeg's init segment for the H.265 fixture, Main profile at level 2.
    expect(mp4MimeType(fixture('testsrc-hevc-init.mp4'))).toBe('video/mp4; codecs="hvc1.1.6.L60.90"')
  })

  it('is unknown without an init segment', () => {
    const fragments = fixture('testsrc.fmp4')
    expect(mp4MimeType(fragments.subarray(733))).toBeUndefined()
  })
})
