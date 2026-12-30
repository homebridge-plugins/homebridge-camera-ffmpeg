import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import ffmpegForHomebridge from 'ffmpeg-for-homebridge'
import { afterAll, describe, expect, it } from 'vitest'

import { readInitSegment, silenceForTrack, silenceFragment, silentAacFrame } from './recordingSilence.js'

// recording.mp4: a recording as the plugin has FFmpeg write it (libx264 and AAC-LC at 32 kHz mono
// and 24 kbit/s, a fragment every 4 seconds), made by the FFmpeg that comes with the plugin from
// 8.5 seconds of testsrc2 at 96 x 64 and 10 fps and a 440 Hz sine:
//   ffmpeg -f lavfi -i testsrc2=size=96x64:rate=10 -f lavfi -i sine=frequency=440:sample_rate=48000
//     -t 8.5 -f mp4 -map 0:v:0 -map 1:a:0 -acodec aac -profile:a aac_low -ar 32000 -b:a 24k -ac 1
//     -sn -dn -vcodec libx264 -pix_fmt yuv420p -profile:v baseline -level:v 3.1 -preset ultrafast
//     -tune zerolatency -b:v 16k -maxrate 19k -bufsize 32k -g 40 -sc_threshold 0
//     -force_key_frames 'expr:gte(t,n_forced*4)' -r 10 -fflags +bitexact -flags:v +bitexact
//     -flags:a +bitexact -movflags frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset recording.mp4
const recording = readFileSync(new URL('./ffmpeg/fixtures/recording.mp4', import.meta.url))

interface TopBox { type: string, data: Buffer }

function topBoxes(data: Buffer): Array<TopBox> {
  const found: Array<TopBox> = []
  for (let offset = 0; offset < data.length;) {
    const size = data.readUInt32BE(offset)
    found.push({ type: data.toString('latin1', offset + 4, offset + 8), data: data.subarray(offset, offset + size) })
    offset += size
  }
  return found
}

/** The recording as the plugin yields it: the init segment, then each moof with its mdat. */
function split(data: Buffer): { init: Buffer, fragments: Array<Buffer> } {
  const all = topBoxes(data)
  const moov = all.findIndex(box => box.type === 'moov')
  const fragments: Array<Buffer> = []
  for (let index = moov + 1; index < all.length; index++) {
    if (all[index]!.type === 'moof' && all[index + 1]?.type === 'mdat') {
      fragments.push(Buffer.concat([all[index]!.data, all[index + 1]!.data]))
    }
  }
  return { init: Buffer.concat(all.slice(0, moov + 1).map(box => box.data)), fragments }
}

/** A box's children, by path such as moof/traf. */
function children(box: Buffer, start = 8): Array<TopBox> {
  return topBoxes(box.subarray(start))
}

interface ReadRun { trackId: number, flags: number, dataOffset: number, sizes: Array<number>, durations: Array<number> }

/** Every trun of a fragment, read independently of the code under test. */
function runs(fragment: Buffer): Array<ReadRun> {
  const [moof] = topBoxes(fragment)
  const found: Array<ReadRun> = []
  for (const traf of children(moof!.data).filter(box => box.type === 'traf')) {
    const parts = children(traf.data)
    const tfhd = parts.find(box => box.type === 'tfhd')!.data
    const tfhdFlags = tfhd.readUInt32BE(8) & 0xFFFFFF
    const trackId = tfhd.readUInt32BE(12)
    let field = 16 + (tfhdFlags & 0x02 ? 4 : 0)
    const defaultDuration = tfhdFlags & 0x08 ? tfhd.readUInt32BE(field) : undefined
    field += tfhdFlags & 0x08 ? 4 : 0
    const defaultSize = tfhdFlags & 0x10 ? tfhd.readUInt32BE(field) : undefined
    for (const trun of parts.filter(box => box.type === 'trun').map(box => box.data)) {
      const flags = trun.readUInt32BE(8) & 0xFFFFFF
      const count = trun.readUInt32BE(12)
      let offset = 16
      const dataOffset = trun.readInt32BE(offset)
      offset += 4 + (flags & 0x04 ? 4 : 0)
      const run: ReadRun = { trackId, flags, dataOffset, sizes: [], durations: [] }
      for (let sample = 0; sample < count; sample++) {
        run.durations.push(flags & 0x100 ? trun.readUInt32BE(offset) : defaultDuration!)
        offset += flags & 0x100 ? 4 : 0
        run.sizes.push(flags & 0x200 ? trun.readUInt32BE(offset) : defaultSize!)
        offset += flags & 0x200 ? 4 : 0
        offset += (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0)
      }
      found.push(run)
    }
  }
  return found
}

function runBytes(fragment: Buffer, run: ReadRun): Buffer {
  const length = run.sizes.reduce((total, size) => total + size, 0)
  return fragment.subarray(run.dataOffset, run.dataOffset + length)
}

const ffmpeg = ffmpegForHomebridge && existsSync(ffmpegForHomebridge) ? ffmpegForHomebridge : undefined
const folder = mkdtempSync(join(tmpdir(), 'recording-silence-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** Decodes the sound of an MP4 or ADTS file with FFmpeg, which must find nothing wrong with it. */
function decode(name: string, data: Buffer): { samples: Int16Array } {
  const file = join(folder, name)
  writeFileSync(file, data)
  const result = spawnSync(ffmpeg!, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', file, '-map', '0:a:0', '-f', 's16le', '-'], { maxBuffer: 64 * 1024 * 1024 })
  expect(result.stderr.toString(), name).toBe('')
  expect(result.status, name).toBe(0)
  const pcm = result.stdout
  return { samples: new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2) }
}

function peak(samples: Int16Array): number {
  return samples.reduce((loudest, sample) => Math.max(loudest, Math.abs(sample)), 0)
}

describe('the silent AAC frame', () => {
  it('is what FFmpeg\'s AAC encoder writes for silence', () => {
    expect(silentAacFrame(1)!.toString('hex')).toBe('01182007')
    expect(silentAacFrame(2)!.toString('hex')).toBe('211004608c1c')
    expect(silentAacFrame(3)).toBeUndefined()
  })

  it.skipIf(!ffmpeg)('decodes to silence at every rate and channel count a recording may have', () => {
    for (const channels of [1, 2]) {
      for (const [index, rate] of [[3, 48000], [4, 44100], [5, 32000], [6, 24000], [8, 16000]] as const) {
        const frame = silentAacFrame(channels)!
        // Each frame in ADTS: AAC-LC, no CRC.
        const length = frame.length + 7
        const header = Buffer.from([0xFF, 0xF1, (1 << 6) | (index << 2) | (channels >> 2), ((channels & 3) << 6) | (length >> 11), (length >> 3) & 0xFF, ((length & 7) << 5) | 0x1F, 0xFC])
        const { samples } = decode(`silence-${channels}-${rate}.aac`, Buffer.concat(Array.from<Buffer>({ length: 20 }).fill(Buffer.concat([header, frame]))))
        expect(samples.length, `${channels} channels at ${rate} Hz`).toBe(20 * 1024 * channels)
        expect(peak(samples), `${channels} channels at ${rate} Hz`).toBe(0)
      }
    }
  })
})

describe('the sound track of a recording', () => {
  it('is read from the initialization segment', () => {
    const info = readInitSegment(split(recording).init)
    expect(info.audio).toEqual({ trackId: 2, format: 'mp4a', objectType: 2, sampleRate: 32000, channels: 1 })
    expect(silenceForTrack(info.audio!)).toEqual(silentAacFrame(1))
  })

  it('has no silence when it is not AAC-LC in one or two channels', () => {
    const track = { trackId: 2, format: 'mp4a', objectType: 2, sampleRate: 32000, channels: 1 }
    expect(silenceForTrack({ ...track, objectType: 39 })).toContain('object type 39')
    expect(silenceForTrack({ ...track, objectType: undefined })).toContain('not AAC-LC')
    expect(silenceForTrack({ ...track, format: 'Opus' })).toContain('Opus')
    expect(silenceForTrack({ ...track, channels: 6 })).toContain('6 channels')
  })

  it('cannot be read from what is not an initialization segment', () => {
    expect(() => readInitSegment(split(recording).fragments[0]!)).toThrow('no moov')
    expect(() => readInitSegment(recording.subarray(0, 100))).toThrow('does not fit')
  })
})

describe('a fragment with silence for its sound', () => {
  const { init, fragments } = split(recording)
  const info = readInitSegment(init)
  const frame = silentAacFrame(1)!

  it('keeps the video and the samples\' count and timing, with each sound sample the silent frame', () => {
    expect(fragments).toHaveLength(3)
    for (const fragment of fragments) {
      const silenced = silenceFragment(fragment, info, frame)
      const before = runs(fragment)
      const after = runs(silenced)
      expect(after.map(run => run.trackId)).toEqual([1, 2])
      for (const [index, run] of after.entries()) {
        expect(run.durations).toEqual(before[index]!.durations)
        expect(run.sizes).toHaveLength(before[index]!.sizes.length)
      }
      const [video, sound] = after as [ReadRun, ReadRun]
      expect(runBytes(silenced, video).equals(runBytes(fragment, before[0]!))).toBe(true)
      expect(video.sizes).toEqual(before[0]!.sizes)
      expect(sound.sizes.every(size => size === frame.length)).toBe(true)
      expect(runBytes(silenced, sound).equals(Buffer.concat(Array.from<Buffer>({ length: sound.sizes.length }).fill(frame)))).toBe(true)

      // The moof and mdat sizes add up, the mdat holds exactly the samples, after the moof.
      const [moof, mdat, ...rest] = topBoxes(silenced)
      expect([moof!.type, mdat!.type, rest.length]).toEqual(['moof', 'mdat', 0])
      expect(moof!.data.length + mdat!.data.length).toBe(silenced.length)
      expect(video.dataOffset).toBe(moof!.data.length + 8)
      expect(sound.dataOffset).toBe(video.dataOffset + video.sizes.reduce((a, b) => a + b, 0))
      expect(silenced.length).toBe(sound.dataOffset + sound.sizes.length * frame.length)
      // The sound was not silent before.
      expect(runBytes(fragment, before[1]!).equals(runBytes(silenced, sound))).toBe(false)
    }
  })

  it.skipIf(!ffmpeg)('decodes to silence, with the video as it was', () => {
    const original = decode('original.mp4', recording)
    expect(peak(original.samples)).toBeGreaterThan(1000)

    // Only the fragments that were silenced.
    const silenced = fragments.map(fragment => silenceFragment(fragment, info, frame))
    const quiet = decode('silenced.mp4', Buffer.concat([init, ...silenced]))
    expect(quiet.samples.length).toBe(original.samples.length)
    expect(peak(quiet.samples)).toBe(0)

    // The video, decoded, is the same picture by picture.
    const pictures = (name: string, data: Buffer): string => {
      const file = join(folder, name)
      writeFileSync(file, data)
      return execFileSync(ffmpeg!, ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-'], { encoding: 'utf8' })
    }
    expect(pictures('silenced-video.mp4', Buffer.concat([init, ...silenced]))).toBe(pictures('original-video.mp4', recording))
  })

  it.skipIf(!ffmpeg)('is silent from the fragment where Record Audio was turned off, after the sound before it', () => {
    const { samples } = decode('switched.mp4', Buffer.concat([init, fragments[0]!, ...fragments.slice(1).map(fragment => silenceFragment(fragment, info, frame))]))
    const firstFragmentSamples = runs(fragments[0]!)[1]!.sizes.length * 1024
    expect(peak(samples.subarray(0, firstFragmentSamples - 1024))).toBeGreaterThan(1000)
    // The decoder's overlap carries at most one frame of the sound into the silence.
    expect(peak(samples.subarray(firstFragmentSamples + 1024))).toBe(0)
  })
})

describe('a fragment laid out otherwise', () => {
  function box(type: string, ...parts: Array<Buffer>): Buffer {
    const header = Buffer.alloc(8)
    header.write(type, 4, 'latin1')
    const whole = Buffer.concat([header, ...parts])
    whole.writeUInt32BE(whole.length, 0)
    return whole
  }
  function words(...values: Array<number>): Buffer {
    const data = Buffer.alloc(values.length * 4)
    values.forEach((value, index) => data.writeUInt32BE(value >>> 0, index * 4))
    return data
  }

  it('silences sound before the video in the mdat, of one size for all samples, beside video in two runs', () => {
    const sound = Buffer.alloc(3 * 10, 0xAA)
    const video = [Buffer.alloc(100, 1), Buffer.alloc(50, 2), Buffer.alloc(70, 3)]
    const moofFor = (soundOffset: number, videoOffset: number): Buffer => box(
      'moof',
      box('mfhd', words(0, 1)),
      // Video: two runs, the second following the first, a data offset only on the first.
      box('traf', box('tfhd', words(0x020000, 1)), box('tfdt', words(0, 0)), box('trun', words(0x000201, 2, videoOffset, 100, 50)), box('trun', words(0x000200, 1, 70))),
      // Sound: the size of every sample from the tfhd, 1024 samples each.
      box('traf', box('tfhd', words(0x020018, 2, 1024, 10)), box('tfdt', words(0, 0)), box('trun', words(0x000001, 3, soundOffset))),
    )
    const moofLength = moofFor(0, 0).length
    const fragment = Buffer.concat([moofFor(moofLength + 8, moofLength + 8 + sound.length), box('mdat', sound, ...video)])

    const info = readInitSegment(split(recording).init)
    const frame = silentAacFrame(1)!
    const silenced = silenceFragment(fragment, info, frame)
    const [videoRun, secondVideoRun, soundRun] = runs(silenced) as [ReadRun, ReadRun, ReadRun]
    expect([videoRun.sizes, secondVideoRun.sizes, soundRun.sizes]).toEqual([[100, 50], [70], [4, 4, 4]])
    expect(soundRun.durations).toEqual([1024, 1024, 1024])
    // The mdat keeps its order: the sound first.
    const [moof] = topBoxes(silenced)
    expect(soundRun.dataOffset).toBe(moof!.data.length + 8)
    expect(runBytes(silenced, soundRun).equals(Buffer.concat([frame, frame, frame]))).toBe(true)
    expect(runBytes(silenced, videoRun).equals(Buffer.concat(video.slice(0, 2)))).toBe(true)
    expect(runBytes(silenced, secondVideoRun).equals(video[2]!)).toBe(true)
    expect(silenced.length).toBe(moof!.data.length + 8 + 3 * frame.length + 220)
  })

  it('is refused when a trun without a field for each sample states more samples than the fragment can carry', () => {
    const moof = box(
      'moof',
      box('mfhd', words(0, 1)),
      box('traf', box('tfhd', words(0x020018, 2, 1024, 0)), box('tfdt', words(0, 0)), box('trun', words(0x000001, 0xFFFFFFFF, 0))),
    )
    const fragment = Buffer.concat([moof, box('mdat', Buffer.alloc(16))])
    const info = readInitSegment(split(recording).init)
    expect(() => silenceFragment(fragment, info, silentAacFrame(1)!)).toThrow('more than its fragment can carry')
  })
})

describe('a fragment that cannot be silenced', () => {
  const { init, fragments } = split(recording)
  const info = readInitSegment(init)
  const frame = silentAacFrame(1)!
  const fragment = fragments[0]!

  /** The fragment with a box of the moof's first traf after the tfhd renamed, and so unknown. */
  function withTrafBox(type: string): Buffer {
    const copy = Buffer.from(fragment)
    const tfdt = copy.indexOf('tfdt', 0, 'latin1')
    copy.write(type, tfdt, 'latin1')
    return copy
  }

  it('is refused, never passed on', () => {
    expect(() => silenceFragment(fragment, { ...info, audio: undefined }, frame)).toThrow('no sound track')
    expect(() => silenceFragment(Buffer.concat([init.subarray(0, 28), fragment]), info, frame)).toThrow('not moof and mdat')
    expect(() => silenceFragment(fragment.subarray(0, fragment.length - 1), info, frame)).toThrow('does not fit')
    expect(() => silenceFragment(withTrafBox('saiz'), info, frame)).toThrow('saiz')

    // Data counted from elsewhere than the moof.
    const offsetFromFile = Buffer.from(fragment)
    const tfhd = offsetFromFile.indexOf('tfhd', 0, 'latin1')
    offsetFromFile.writeUInt32BE(offsetFromFile.readUInt32BE(tfhd + 4) & ~0x020000, tfhd + 4)
    expect(() => silenceFragment(offsetFromFile, info, frame)).toThrow('does not count its data from the moof')

    // Samples beyond the mdat.
    const [moof] = topBoxes(fragment)
    const shortMdat = Buffer.concat([moof!.data, Buffer.from([0, 0, 0, 16]), Buffer.from('mdat'), Buffer.alloc(8)])
    expect(() => silenceFragment(shortMdat, info, frame)).toThrow('not where the mdat is')
  })
})
