import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { crc32, programTables, TsMuxer } from './mpegts.js'

/** Bytes from hex, then zeros up to a whole 188-byte packet. */
function packet(hex: string): Buffer {
  const bytes = Buffer.alloc(188)
  Buffer.from(hex.replace(/\s/g, ''), 'hex').copy(bytes)
  return bytes
}

/** A PTS in its five bytes, written from the standard's bit layout: '0010', 3 bits, then 15 and 15, each with a marker. */
function ptsBytes(pts: number): Array<number> {
  const value = BigInt(pts)
  return [
    0x20 | Number(((value >> 30n) & 0x07n) << 1n) | 1,
    Number((value >> 22n) & 0xFFn),
    Number(((value >> 15n) & 0x7Fn) << 1n) | 1,
    Number((value >> 7n) & 0xFFn),
    Number((value & 0x7Fn) << 1n) | 1,
  ]
}

/** One TS packet that holds a whole short PES packet behind an adaptation field of zeros. */
function shortPacket(continuity: number, pts: number, frame: Buffer): Buffer {
  const pes = Buffer.concat([Buffer.from([0x00, 0x00, 0x01, 0xC0, 0x00, 8 + frame.length, 0x80, 0x80, 0x05, ...ptsBytes(pts)]), frame])
  const fill = 184 - 1 - pes.length
  return Buffer.concat([Buffer.from([0x47, 0x41, 0x00, 0x30 | continuity, fill]), Buffer.alloc(fill), pes])
}

const frame = (first: number): Buffer => Buffer.from(Array.from({ length: 160 }, (_, index) => (first + index) & 0xFF))

describe('the MPEG-2 CRC', () => {
  it('gives the standard check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0x0376E6E7)
  })
})

describe('the program tables', () => {
  it('are the two packets the cameras were tested with', () => {
    expect(programTables()).toEqual(Buffer.concat([
      // PAT: program 1 at PID 0x1000.
      packet('47 40 00 10 00  00 b0 0d 00 01 c1 00 00  00 01 f0 00  2a b1 04 b2'),
      // PMT: no PCR, one track of stream type 0x90 at PID 0x100.
      packet('47 50 00 10 00  02 b0 12 00 01 c1 00 00  ff ff f0 00  90 e1 00 f0 00  56 31 e8 cd'),
    ]))
  })
})

describe('the muxer', () => {
  it('puts a 20 ms frame in one packet, the PTS 1800 ticks on, before the first frame too', () => {
    const muxer = new TsMuxer()
    expect(muxer.mux(frame(0))).toEqual(shortPacket(0, 1800, frame(0)))
    expect(muxer.mux(frame(1))).toEqual(shortPacket(1, 3600, frame(1)))
  })

  it('matches the bytes of a frame as the cameras were sent them', () => {
    expect(new TsMuxer().mux(frame(0)).subarray(0, 30).toString('hex')).toBe('4741003009000000000000000000000001c000a88080052100010e110001')
  })

  it('counts continuity in four bits', () => {
    const muxer = new TsMuxer()
    const counters = Array.from({ length: 18 }, () => muxer.mux(frame(0))[3]! & 0x0F)
    expect(counters).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0, 1])
  })

  it('splits a longer frame over several packets, the payload start on the first', () => {
    const long = Buffer.alloc(400, 0xD5)
    const packets = new TsMuxer().mux(long)
    expect(packets).toHaveLength(3 * 188)
    const pes = Buffer.concat([Buffer.from([0x00, 0x00, 0x01, 0xC0, 0x01, 0x98, 0x80, 0x80, 0x05, ...ptsBytes(4500)]), long])
    expect(packets.subarray(0, 188)).toEqual(Buffer.concat([Buffer.from([0x47, 0x41, 0x00, 0x10]), pes.subarray(0, 184)]))
    expect(packets.subarray(188, 376)).toEqual(Buffer.concat([Buffer.from([0x47, 0x01, 0x00, 0x11]), pes.subarray(184, 368)]))
    const fill = 184 - 1 - 46
    expect(packets.subarray(376)).toEqual(Buffer.concat([Buffer.from([0x47, 0x01, 0x00, 0x32, fill]), Buffer.alloc(fill), pes.subarray(368)]))
  })
})
