import type { AccessUnit, SoundPacket } from './bitstream.js'

import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { AccessUnitSplitter, base64Chunks, MatroskaSoundReader, MAX_CHUNK_BYTES, Mp4FragmentSplitter, MultipartJpegSplitter, startsWithKeyframe } from './bitstream.js'

// Made by FFmpeg 8.0 as the preview makes them: 2 s of 320 x 240 at 10 fps with a keyframe every
// second, and sound written to a pipe, so with the sizes a live Matroska stream leaves unknown.
function fixture(name: string): Buffer {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
}

function nalTypes(unit: Buffer): Array<number> {
  const types: Array<number> = []
  for (let i = unit.indexOf(Buffer.from([0, 0, 1])); i >= 0; i = unit.indexOf(Buffer.from([0, 0, 1]), i + 3)) {
    types.push(unit[i + 3]! & 0x1F)
  }
  return types
}

/** Feeds data in pieces of the given sizes, over and over, as a pipe might deliver it. */
function feed(splitter: Pick<AccessUnitSplitter, 'push' | 'flush'>, data: Buffer, sizes: Array<number>): Array<AccessUnit> {
  const units: Array<AccessUnit> = []
  let n = 0
  for (let offset = 0; offset < data.length; n++) {
    const size = sizes[n % sizes.length]!
    units.push(...splitter.push(data.subarray(offset, offset + size)))
    offset += size
  }
  units.push(...splitter.flush())
  return units
}

describe('access units', () => {
  it('are split at the delimiters the preview inserts, whatever the pieces they arrive in', () => {
    const stream = fixture('testsrc-aud.h264')
    for (const sizes of [[stream.length], [4096], [1], [2, 3, 5, 7, 11, 13], [65536, 3]]) {
      const units = feed(new AccessUnitSplitter(), stream, sizes)
      expect(units).toHaveLength(20)
      expect(units.map(unit => unit.key)).toEqual(Array.from({ length: 20 }, (_, i) => i % 10 === 0))
      // Nothing lost, nothing added.
      expect(Buffer.concat(units.map(unit => unit.data)).equals(stream)).toBe(true)
      for (const unit of units) {
        expect(nalTypes(unit.data)[0]).toBe(9)
      }
    }
    // The first: delimiter, parameter sets, SEI, then the keyframe's slices.
    expect(nalTypes(feed(new AccessUnitSplitter(), stream, [stream.length])[0]!.data)).toEqual([9, 7, 8, 6, 5, 5, 5])
  })

  it('are split without delimiters, at a picture\'s first slice or its parameter sets', () => {
    const stream = fixture('testsrc-slices-no-aud.h264')
    const units = feed(new AccessUnitSplitter(), stream, [777])
    expect(units).toHaveLength(20)
    expect(units.map(unit => unit.key)).toEqual(Array.from({ length: 20 }, (_, i) => i % 10 === 0))
    // Each picture is in several slices, and they stay together.
    expect(units.map(unit => nalTypes(unit.data).filter(type => type === 1 || type === 5).length)).toEqual(Array.from({ length: 20 }).fill(3))
    expect(Buffer.concat(units.map(unit => unit.data)).equals(stream)).toBe(true)
  })

  it('drop what comes before the first picture, and a stream that is not H.264', () => {
    const stream = fixture('testsrc-aud.h264')
    const units = feed(new AccessUnitSplitter(), Buffer.concat([Buffer.from('noise'), stream]), [1000])
    expect(units).toHaveLength(20)
    expect(units[0]!.data.subarray(0, 4)).toEqual(Buffer.from([0, 0, 0, 1]))

    const splitter = new AccessUnitSplitter(1024)
    expect(splitter.push(Buffer.alloc(4096, 7))).toEqual([])
    expect(splitter.flush()).toEqual([])
  })
})

describe('access units of H.265', () => {
  function hevcTypes(unit: Buffer): Array<number> {
    const types: Array<number> = []
    for (let i = unit.indexOf(Buffer.from([0, 0, 1])); i >= 0; i = unit.indexOf(Buffer.from([0, 0, 1]), i + 3)) {
      types.push((unit[i + 3]! >> 1) & 0x3F)
    }
    return types
  }

  it('are split at the delimiters the preview inserts, whatever the pieces they arrive in', () => {
    // 10 pictures of 320 x 240 by libx265, an IDR picture every fifth.
    const stream = fixture('testsrc-aud.hevc')
    for (const sizes of [[stream.length], [4096], [1], [2, 3, 5, 7, 11, 13]]) {
      const units = feed(new AccessUnitSplitter(undefined, 'h265'), stream, sizes)
      expect(units.map(unit => unit.key)).toEqual(Array.from({ length: 10 }, (_, i) => i % 5 === 0))
      expect(Buffer.concat(units.map(unit => unit.data)).equals(stream)).toBe(true)
      expect(units.every(unit => hevcTypes(unit.data)[0] === 35)).toBe(true)
    }
    // Delimiter, VPS, SPS, PPS, SEI, then the IDR picture.
    expect(hevcTypes(feed(new AccessUnitSplitter(undefined, 'h265'), stream, [stream.length])[0]!.data)).toEqual([35, 32, 33, 34, 39, 20])
  })

  it('are split without delimiters, and start at a clean random access picture too', () => {
    // 6 pictures in two slices each, an IDR picture, then a CRA picture after the third.
    const stream = fixture('testsrc-slices-no-aud.hevc')
    const units = feed(new AccessUnitSplitter(undefined, 'h265'), stream, [777])
    expect(units.map(unit => unit.key)).toEqual([true, false, false, true, false, false])
    expect(units.map(unit => hevcTypes(unit.data).filter(type => type < 32).length)).toEqual([2, 2, 2, 2, 2, 2])
    expect(Buffer.concat(units.map(unit => unit.data)).equals(stream)).toBe(true)
  })
})

describe('fragmented MP4', () => {
  // 20 pictures of 160 x 120 by libx264, a keyframe every tenth, one fragment each, as the
  // preview's fmp4 format writes them; then the mfra box FFmpeg ends with.
  const stream = fixture('testsrc.fmp4')
  const types = (data: Buffer) => {
    const found: Array<string> = []
    for (let at = 0; at < data.length; at += data.readUInt32BE(at)) {
      found.push(data.toString('latin1', at + 4, at + 8))
    }
    return found
  }

  it('comes as fragments, the first with the init segment before it, whatever the pieces it arrives in', () => {
    for (const sizes of [[stream.length], [4096], [1], [2, 3, 5, 7, 11, 13]]) {
      const units = feed(new Mp4FragmentSplitter(), stream, sizes)
      expect(units.map(unit => unit.key)).toEqual(Array.from({ length: 20 }, (_, i) => i % 10 === 0))
      expect(types(units[0]!.data)).toEqual(['ftyp', 'moov', 'moof', 'mdat'])
      expect(units.slice(1).every(unit => types(unit.data).join() === 'moof,mdat')).toBe(true)
      // Everything but the mfra at the end.
      const joined = Buffer.concat(units.map(unit => unit.data))
      expect(joined.equals(stream.subarray(0, joined.length))).toBe(true)
      expect(types(stream.subarray(joined.length))).toEqual(['mfra'])
    }
  })

  it('reads a keyframe from the first sample\'s flags, or the fragment\'s default ones', () => {
    const units = feed(new Mp4FragmentSplitter(), stream, [stream.length])
    const moof = (unit: Buffer) => {
      const at = types(unit).indexOf('moof') === 0 ? 0 : unit.indexOf('moof') - 4
      return unit.subarray(at, at + unit.readUInt32BE(at))
    }
    expect(startsWithKeyframe(moof(units[10]!.data))).toBe(true)
    expect(startsWithKeyframe(moof(units[11]!.data))).toBe(false)
    expect(startsWithKeyframe(Buffer.from([0, 0, 0, 8, 0x6D, 0x6F, 0x6F, 0x66]))).toBe(false)
  })

  it('waits for the init segment and a keyframe, and drops a stream that lost its framing', () => {
    // Joined in the middle: nothing until a stream starts again.
    const units = feed(new Mp4FragmentSplitter(), stream.subarray(stream.indexOf('moof') - 4 + 104), [1000])
    expect(units).toEqual([])
    // A box that says it is 16 MB is not waited for; the stream after it is read.
    const splitter = new Mp4FragmentSplitter()
    expect(splitter.push(Buffer.from([0x01, 0x00, 0x00, 0x00, 0x6D, 0x64, 0x61, 0x74]))).toEqual([])
    expect(feed(splitter, stream, [stream.length])).toHaveLength(20)
  })
})

describe('multipart JPEG', () => {
  // Three pictures of 160 x 120, as the Compatibility view's second FFmpeg writes them.
  const stream = fixture('testsrc.mpjpeg')
  const isJpeg = (picture: Buffer) => picture[0] === 0xFF && picture[1] === 0xD8 && picture.at(-2) === 0xFF && picture.at(-1) === 0xD9

  it('is split into whole pictures, whatever the pieces it arrives in', () => {
    const whole = new MultipartJpegSplitter().push(stream)
    expect(whole).toHaveLength(3)
    expect(whole.every(isJpeg)).toBe(true)
    for (const size of [1, 7, 100, 4096]) {
      const splitter = new MultipartJpegSplitter()
      const pictures: Array<Buffer> = []
      for (let offset = 0; offset < stream.length; offset += size) {
        pictures.push(...splitter.push(stream.subarray(offset, offset + size)))
      }
      expect(pictures.map(picture => picture.toString('base64'))).toEqual(whole.map(picture => picture.toString('base64')))
    }
  })

  it('skips a part without a length, and drops one that never ends', () => {
    const odd = Buffer.from('--ffmpeg\r\nContent-type: text/plain\r\n\r\nhello\r\n')
    expect(new MultipartJpegSplitter().push(Buffer.concat([odd, stream]))).toHaveLength(3)
    const splitter = new MultipartJpegSplitter(1000)
    expect(splitter.push(Buffer.from('--ffmpeg\r\nContent-length: 5000\r\n\r\n'))).toEqual([])
    expect(splitter.push(Buffer.alloc(1200))).toEqual([])
    expect(splitter.push(stream)).toHaveLength(3)
  })
})

describe('chunks', () => {
  it('keep a message within the channel\'s limit, and lose nothing', () => {
    const keyframe = Buffer.alloc(MAX_CHUNK_BYTES * 2 + 5, 0xAB)
    const chunks = base64Chunks(keyframe)
    expect(chunks).toHaveLength(3)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(256 * 1024)
    }
    expect(Buffer.concat(chunks.map(chunk => Buffer.from(chunk, 'base64'))).equals(keyframe)).toBe(true)
    expect(base64Chunks(Buffer.from('abc'))).toEqual(['YWJj'])
    expect(base64Chunks(Buffer.alloc(0))).toEqual([''])
  })
})

describe('sound in Matroska', () => {
  function read(name: string, size: number) {
    const reader = new MatroskaSoundReader()
    const data = fixture(name)
    const packets: Array<SoundPacket> = []
    for (let offset = 0; offset < data.length; offset += size) {
      packets.push(...reader.push(data.subarray(offset, offset + size)))
    }
    return { track: reader.track, packets }
  }

  it('gives Opus packets with their times and the decoder\'s setup', () => {
    for (const size of [5203, 100, 1]) {
      const { track, packets } = read('sine-opus.mka', size)
      expect(track).toEqual({ codecId: 'A_OPUS', codecPrivate: expect.any(Buffer), sampleRate: 24000, channels: 1 })
      expect(track!.codecPrivate!.subarray(0, 8).toString()).toBe('OpusHead')
      expect(packets).toHaveLength(51)
      // 20 ms apart, in order.
      expect(packets[2]!.ms - packets[1]!.ms).toBe(20)
      expect(packets.every((packet, i) => i === 0 || packet.ms > packets[i - 1]!.ms)).toBe(true)
    }
  })

  it('gives AAC packets with their AudioSpecificConfig', () => {
    const { track, packets } = read('camera-aac.mka', 512)
    // AAC-LC, 16 kHz, mono, and the sync extension saying there is no SBR.
    expect(track).toEqual({ codecId: 'A_AAC', codecPrivate: Buffer.from([0x14, 0x08, 0x56, 0xE5, 0x00]), sampleRate: 16000, channels: 1 })
    expect(packets).toHaveLength(17)
  })

  it('gives G.711 as it came', () => {
    const { track, packets } = read('sine-mulaw.mka', 4096)
    expect(track).toMatchObject({ codecId: 'A_MS/ACM', sampleRate: 8000, channels: 1 })
    expect(packets).toHaveLength(4)
    expect(packets.reduce((total, packet) => total + packet.data.length, 0)).toBe(4000)
  })

  it('stops at data that is not Matroska', () => {
    const reader = new MatroskaSoundReader()
    expect(reader.push(Buffer.alloc(64, 0))).toEqual([])
    expect(reader.push(fixture('sine-opus.mka'))).toEqual([])
    expect(reader.track).toBeUndefined()
  })
})
