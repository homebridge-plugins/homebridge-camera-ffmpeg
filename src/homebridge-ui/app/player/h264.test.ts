import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { avcCodecString, joinBase64, nalTypes } from './h264.js'

const fixture = new Uint8Array(readFileSync(new URL('../../server/fixtures/testsrc-aud.h264', import.meta.url)))

describe('the player\'s H.264', () => {
  it('reads the codec string from the sequence parameter set', () => {
    // testsrc encoded by libx264, Constrained Baseline level 1.2.
    expect(avcCodecString(fixture)).toBe('avc1.42c00c')
    expect(avcCodecString(new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x1F, 0xAC]))).toBe('avc1.64001f')
  })

  it('has no codec string for a picture without one', () => {
    expect(avcCodecString(new Uint8Array([0, 0, 0, 1, 0x09, 0xF0, 0, 0, 1, 0x41, 0x9A]))).toBeUndefined()
    expect(avcCodecString(new Uint8Array())).toBeUndefined()
  })

  it('lists the NAL unit types of an access unit', () => {
    expect(nalTypes(fixture.subarray(0, 800)).slice(0, 4)).toEqual([9, 7, 8, 6])
    expect(nalTypes(new Uint8Array([0, 0, 1, 0x65, 0x88, 0, 0, 0, 1, 0x41]))).toEqual([5, 1])
  })

  it('joins the pieces of a picture', () => {
    const bytes = new Uint8Array(1000).map((_, i) => i % 251)
    const base64 = Buffer.from(bytes).toString('base64')
    expect(joinBase64([base64])).toEqual(bytes)
    expect(joinBase64([Buffer.from(bytes.subarray(0, 300)).toString('base64'), Buffer.from(bytes.subarray(300)).toString('base64')])).toEqual(bytes)
  })
})
