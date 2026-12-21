import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { MatroskaSoundReader } from '../../server/bitstream.js'
import { decodeG711, decodeS16le, peakDb, SILENCE_DB, toMono } from './sound.js'

describe('sound as numbers', () => {
  it('decodes G.711 with the standard tables', () => {
    // ITU-T G.711: the code words for zero, and the loudest of each sign.
    expect([...decodeG711(new Uint8Array([0xFF, 0x7F, 0x80, 0x00]), 'mu')].map(sample => Math.round(sample * 32768))).toEqual([0, 0, 32124, -32124])
    expect([...decodeG711(new Uint8Array([0xD5, 0x55, 0xAA, 0x2A]), 'a')].map(sample => Math.round(sample * 32768))).toEqual([8, -8, 32256, -32256])
  })

  it('hears the fixture\'s sine in its mu-law packets', () => {
    const reader = new MatroskaSoundReader()
    const packets = reader.push(readFileSync(new URL('../../server/fixtures/sine-mulaw.mka', import.meta.url)))
    expect(reader.track?.codecId).toBe('A_MS/ACM')
    const samples = decodeG711(new Uint8Array(Buffer.concat(packets.map(packet => packet.data))), 'mu')
    // FFmpeg's sine source is at one eighth of full scale: -18 dB.
    expect(peakDb(samples)).toBeCloseTo(-18, 0)
    expect(samples).toHaveLength(4000)
    // 440 Hz over half a second at 8 kHz: 220 rising crossings.
    const rising = samples.reduce((count, sample, i) => count + (i > 0 && samples[i - 1]! < 0 && sample >= 0 ? 1 : 0), 0)
    expect(Math.abs(rising - 220)).toBeLessThanOrEqual(2)
  })

  it('reads 16-bit PCM and mixes channels to one', () => {
    expect([...decodeS16le(new Uint8Array([0x00, 0x40, 0x00, 0xC0, 0xFF, 0x7F]))]).toEqual([0.5, -0.5, 32767 / 32768])
    expect([...toMono(new Float32Array([0.5, -0.5, 1, 0]), 2)]).toEqual([0, 0.5])
    const mono = new Float32Array([0.25])
    expect(toMono(mono, 1)).toBe(mono)
  })

  it('measures the loudest sample in dB, down to silence', () => {
    expect(peakDb(new Float32Array([0.5, -1]))).toBe(0)
    expect(peakDb(new Float32Array([0.125]))).toBeCloseTo(-18.06, 2)
    expect(peakDb(new Float32Array([0, 0]))).toBe(SILENCE_DB)
    expect(peakDb(new Float32Array([1e-6]))).toBe(SILENCE_DB)
  })
})
