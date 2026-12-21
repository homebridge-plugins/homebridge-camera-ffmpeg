import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { hevcCodecString } from './hevc.js'

describe('the H.265 codec string', () => {
  it('reads profile, tier and level past the emulation prevention bytes', () => {
    // libx265's Main profile at level 2: its SPS reads 60 00 00 03 00 90 00 00 03 00 00 03 00 3c.
    const stream = readFileSync(new URL('../../server/fixtures/testsrc-aud.hevc', import.meta.url))
    expect(hevcCodecString(stream)).toBe('hvc1.1.6.L60.90')
  })

  it('writes the profile space, high tier and every constraint byte up to the last that is not zero', () => {
    // Main 10 in profile space 1, high tier, level 5.1, the constraint bytes B0 00 00 00 00 01.
    const sps = [0x00, 0x00, 0x01, 0x42, 0x01, 0x01, 0x62, 0x20, 0x00, 0x00, 0x03, 0x00, 0xB0, 0x00, 0x00, 0x03, 0x00, 0x00, 0x01, 0x99]
    expect(hevcCodecString(Uint8Array.from(sps))).toBe('hvc1.A2.4.H153.B0.0.0.0.0.1')
  })

  it('is undefined for a picture without parameter sets', () => {
    expect(hevcCodecString(Uint8Array.from([0x00, 0x00, 0x01, 0x46, 0x01, 0x10, 0x00, 0x00, 0x01, 0x02, 0x01, 0xD0]))).toBeUndefined()
  })
})
