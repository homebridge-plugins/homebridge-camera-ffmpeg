/**
 * Silence in place of the camera's sound in a HomeKit Secure Video recording, from the moment
 * Record Audio is turned off in the Home app while the recording runs.
 *
 * The recording's audio track is fixed in its initialization segment, so it stays. Each of its
 * samples in a fragment is replaced with a silent AAC frame of the same duration: the fragment's
 * `trun` boxes get the new sample sizes, its `mdat` the new bytes, and every run its new data
 * offset. The recording stays continuous and its structure valid, and FFmpeg is not needed for it.
 *
 * Anything this does not understand is an error, never a fragment passed on with its sound: the
 * caller ends the recording instead.
 */
import { Buffer } from 'node:buffer'

/** The audio track of a fragmented MP4, from its initialization segment. */
export interface Mp4AudioTrack {
  trackId: number
  /** The sample entry's type, such as `mp4a`. */
  format: string
  /** The MPEG-4 audio object type, from the decoder configuration: 2 is AAC-LC. */
  objectType?: number
  sampleRate: number
  channels: number
}

/** What rewriting a fragment needs to know from the initialization segment. */
export interface Mp4InitInfo {
  /** The first sound track, if there is one. */
  audio?: Mp4AudioTrack
  /** Each track's default sample size from its `trex`, for fragments that state none. */
  defaultSampleSizes: Map<number, number>
}

export interface Box {
  type: string
  start: number
  end: number
  /** Where the box's contents start, after its size and type. */
  body: number
}

/** The boxes in data between start and end. 64-bit and open-ended sizes are not expected here. */
export function boxes(data: Buffer, start = 0, end = data.length): Array<Box> {
  const found: Array<Box> = []
  let offset = start
  while (offset < end) {
    if (end - offset < 8) {
      throw new Error(`${end - offset} bytes left over after the last box`)
    }
    const size = data.readUInt32BE(offset)
    const type = data.toString('latin1', offset + 4, offset + 8)
    if (size < 8 || offset + size > end) {
      throw new Error(`the ${type} box has a size of ${size} bytes, which does not fit`)
    }
    found.push({ type, start: offset, end: offset + size, body: offset + 8 })
    offset += size
  }
  return found
}

/** The first box of a type directly in another. */
export function only(data: Buffer, parent: Box, type: string): Box | undefined {
  return boxes(data, parent.body, parent.end).find(box => box.type === type)
}

/** An MPEG-4 descriptor's length: up to four bytes of seven bits each. */
function descriptorLength(data: Buffer, offset: number): { length: number, next: number } {
  let length = 0
  for (let index = 0; index < 4; index++) {
    const byte = data[offset + index]
    if (byte === undefined) {
      break
    }
    length = (length << 7) | (byte & 0x7F)
    if ((byte & 0x80) === 0) {
      return { length, next: offset + index + 1 }
    }
  }
  throw new Error('an esds descriptor has a bad length')
}

/** The audio object type and channel configuration of an `esds` box's AudioSpecificConfig. */
function audioSpecificConfig(data: Buffer, esds: Box): { objectType: number, channels: number } | undefined {
  let offset = esds.body + 4 // version and flags
  if (data[offset] !== 0x03) {
    return undefined
  }
  let { next } = descriptorLength(data, offset + 1)
  const flags = data[next + 2]!
  offset = next + 3
  if (flags & 0x80) {
    offset += 2
  }
  if (flags & 0x40) {
    offset += 1 + data[offset]!
  }
  if (flags & 0x20) {
    offset += 2
  }
  if (data[offset] !== 0x04) {
    return undefined
  }
  ;({ next } = descriptorLength(data, offset + 1))
  // MPEG-4 audio, then the stream type and sizes before the decoder specific info.
  if (data[next] !== 0x40 || data[next + 13] !== 0x05) {
    return undefined
  }
  ;({ next } = descriptorLength(data, next + 14))
  // The object type in 5 bits, or 6 more after 31; the sample rate index in 4 bits, or 24 more
  // after 15; then the channel configuration in 4 bits.
  let bit = next * 8
  const read = (count: number): number => {
    let value = 0
    for (let index = 0; index < count; index++, bit++) {
      const byte = data[bit >> 3]
      if (byte === undefined || bit >= esds.end * 8) {
        throw new Error('the AudioSpecificConfig is cut short')
      }
      value = (value << 1) | ((byte >> (7 - (bit & 7))) & 1)
    }
    return value
  }
  let objectType = read(5)
  if (objectType === 31) {
    objectType = 32 + read(6)
  }
  if (read(4) === 15) {
    read(24)
  }
  return { objectType, channels: read(4) }
}

/**
 * Reads the initialization segment (ftyp and moov) of a fragmented MP4: its first sound track,
 * and the default sample size of each track. Throws when it cannot be read.
 */
export function readInitSegment(init: Buffer): Mp4InitInfo {
  const moov = boxes(init).find(box => box.type === 'moov')
  if (!moov) {
    throw new Error('the initialization segment has no moov box')
  }
  const info: Mp4InitInfo = { defaultSampleSizes: new Map() }
  for (const box of boxes(init, moov.body, moov.end)) {
    if (box.type === 'mvex') {
      for (const trex of boxes(init, box.body, box.end).filter(child => child.type === 'trex')) {
        info.defaultSampleSizes.set(init.readUInt32BE(trex.body + 4), init.readUInt32BE(trex.body + 16))
      }
    }
    if (box.type !== 'trak' || info.audio) {
      continue
    }
    const tkhd = only(init, box, 'tkhd')
    const mdia = only(init, box, 'mdia')
    const hdlr = mdia && only(init, mdia, 'hdlr')
    if (!tkhd || !hdlr || init.toString('latin1', hdlr.body + 8, hdlr.body + 12) !== 'soun') {
      continue
    }
    const trackId = init.readUInt32BE(tkhd.body + (init[tkhd.body] === 1 ? 20 : 12))
    const minf = only(init, mdia, 'minf')
    const stbl = minf && only(init, minf, 'stbl')
    const stsd = stbl && only(init, stbl, 'stsd')
    if (!stsd) {
      throw new Error(`sound track ${trackId} has no sample description`)
    }
    // After the version, flags and entry count: the first sample entry.
    const [entry] = boxes(init, stsd.body + 8, stsd.end)
    if (!entry || entry.end - entry.body < 28) {
      throw new Error(`sound track ${trackId} has no sample entry`)
    }
    const esds = entry.type === 'mp4a' ? boxes(init, entry.body + 28, entry.end).find(child => child.type === 'esds') : undefined
    const config = esds && audioSpecificConfig(init, esds)
    info.audio = {
      trackId,
      format: entry.type,
      objectType: config?.objectType,
      // The decoder's own configuration says how many channels a frame holds; 0 leaves it elsewhere.
      channels: config ? config.channels : init.readUInt16BE(entry.body + 16),
      sampleRate: init.readUInt32BE(entry.body + 24) >>> 16,
    }
  }
  return info
}

/** Writes values bit by bit, most significant first, as AAC frames are laid out. */
class BitWriter {
  private readonly bytes: Array<number> = []
  private bits = 0

  write(value: number, count: number): void {
    for (let bit = count - 1; bit >= 0; bit--) {
      if (this.bits % 8 === 0) {
        this.bytes.push(0)
      }
      this.bytes[this.bytes.length - 1]! |= ((value >> bit) & 1) << (7 - (this.bits % 8))
      this.bits++
    }
  }

  buffer(): Buffer {
    return Buffer.from(this.bytes)
  }
}

// What FFmpeg's own AAC encoder writes for silence: this gain, and the KBD window.
const SILENT_GLOBAL_GAIN = 140
const KBD_WINDOW = 1

/**
 * One frame of silence in raw AAC-LC, 1024 samples, for one or two channels: an element with no
 * coded bands, then the end. With no bands, it is the same at any sample rate. FFmpeg's encoder
 * writes the same bytes for silence. Undefined for other channel counts.
 */
export function silentAacFrame(channels: number): Buffer | undefined {
  if (channels !== 1 && channels !== 2) {
    return undefined
  }
  const bits = new BitWriter()
  // A long window, and no scale factor bands: nothing is coded.
  const icsInfo = (): void => {
    bits.write(0, 1) // ics_reserved_bit
    bits.write(0, 2) // window_sequence: ONLY_LONG_SEQUENCE
    bits.write(KBD_WINDOW, 1) // window_shape
    bits.write(0, 6) // max_sfb
    bits.write(0, 1) // predictor_data_present
  }
  const channelStream = (ownInfo: boolean): void => {
    bits.write(SILENT_GLOBAL_GAIN, 8)
    if (ownInfo) {
      icsInfo()
    }
    bits.write(0, 1) // pulse_data_present
    bits.write(0, 1) // tns_data_present
    bits.write(0, 1) // gain_control_data_present
  }
  if (channels === 1) {
    bits.write(0, 3) // ID_SCE
    bits.write(0, 4) // element_instance_tag
    channelStream(true)
  } else {
    bits.write(1, 3) // ID_CPE
    bits.write(0, 4) // element_instance_tag
    bits.write(1, 1) // common_window
    icsInfo()
    bits.write(0, 2) // ms_mask_present
    channelStream(false)
    channelStream(false)
  }
  bits.write(7, 3) // ID_END
  return bits.buffer()
}

/** The silent frame for a recording's sound track, or why there is none. */
export function silenceForTrack(track: Mp4AudioTrack): Buffer | string {
  if (track.format !== 'mp4a' || track.objectType !== 2) {
    return `its sound is ${track.format}${track.objectType === undefined ? '' : ` of object type ${track.objectType}`}, not AAC-LC`
  }
  return silentAacFrame(track.channels) ?? `its sound has ${track.channels} channels`
}

// tfhd flags.
const BASE_DATA_OFFSET = 0x000001
const SAMPLE_DESCRIPTION_INDEX = 0x000002
const DEFAULT_DURATION = 0x000008
const DEFAULT_SIZE = 0x000010
const DEFAULT_BASE_IS_MOOF = 0x020000
// trun flags.
const DATA_OFFSET = 0x000001
const FIRST_SAMPLE_FLAGS = 0x000004
const SAMPLE_DURATION = 0x000100
const SAMPLE_SIZE = 0x000200
const SAMPLE_FLAGS = 0x000400
const SAMPLE_CTO = 0x000800
// Boxes in a track fragment that say nothing about where its samples are or how large.
const PLAIN_TRAF_BOXES = new Set(['tfhd', 'tfdt', 'trun', 'sdtp', 'sbgp', 'sgpd'])

/** A run of samples: its trun, where its bytes are in the fragment, and whether it is sound. */
interface Run {
  trackId: number
  silence: boolean
  version: number
  flags: number
  sampleCount: number
  firstSampleFlags?: number
  /** Each sample's duration, flags and composition time offset, as the trun has them. */
  durations: Array<number>
  sizes: Array<number>
  sampleFlags: Array<number>
  offsets: Array<number>
  /** From the start of the moof. */
  dataStart: number
  dataLength: number
}

function readRun(data: Buffer, trun: Box, trackId: number, defaultSize: number | undefined, silence: boolean, dataStart: number): Run {
  const versionAndFlags = data.readUInt32BE(trun.body)
  const flags = versionAndFlags & 0xFFFFFF
  const sampleCount = data.readUInt32BE(trun.body + 4)
  let offset = trun.body + 8
  if (flags & DATA_OFFSET) {
    dataStart = data.readInt32BE(offset)
    offset += 4
  }
  let firstSampleFlags: number | undefined
  if (flags & FIRST_SAMPLE_FLAGS) {
    firstSampleFlags = data.readUInt32BE(offset)
    offset += 4
  }
  const fields = [SAMPLE_DURATION, SAMPLE_SIZE, SAMPLE_FLAGS, SAMPLE_CTO].filter(field => flags & field).length
  // A trun without a field for each sample could state any count: each sample is one entry below,
  // so the count is held to what the fragment could carry, a byte for each.
  if (sampleCount > data.length) {
    throw new Error(`a trun of track ${trackId} states ${sampleCount} samples, more than its fragment can carry`)
  }
  if (offset + sampleCount * fields * 4 > trun.end) {
    throw new Error(`a trun of track ${trackId} is shorter than its ${sampleCount} samples`)
  }
  if (!(flags & SAMPLE_SIZE) && defaultSize === undefined) {
    throw new Error(`track ${trackId} states no sample sizes`)
  }
  const run: Run = { trackId, silence, version: versionAndFlags >>> 24, flags, sampleCount, firstSampleFlags, durations: [], sizes: [], sampleFlags: [], offsets: [], dataStart, dataLength: 0 }
  for (let sample = 0; sample < sampleCount; sample++) {
    const read = (field: number, into: Array<number>): void => {
      if (flags & field) {
        into.push(data.readUInt32BE(offset))
        offset += 4
      }
    }
    read(SAMPLE_DURATION, run.durations)
    if (flags & SAMPLE_SIZE) {
      run.sizes.push(data.readUInt32BE(offset))
      offset += 4
    } else {
      run.sizes.push(defaultSize!)
    }
    read(SAMPLE_FLAGS, run.sampleFlags)
    read(SAMPLE_CTO, run.offsets)
  }
  run.dataLength = run.sizes.reduce((total, size) => total + size, 0)
  return run
}

/** A trun for the new fragment: always with its data offset, and sound with each sample's size. */
function writeRun(run: Run, frameSize: number, dataOffset: number): Buffer {
  const flags = (run.silence ? run.flags | SAMPLE_SIZE : run.flags) | DATA_OFFSET
  const fields: Array<number> = [(run.version << 24) | flags, run.sampleCount, dataOffset]
  if (flags & FIRST_SAMPLE_FLAGS) {
    fields.push(run.firstSampleFlags!)
  }
  for (let sample = 0; sample < run.sampleCount; sample++) {
    if (flags & SAMPLE_DURATION) {
      fields.push(run.durations[sample]!)
    }
    if (flags & SAMPLE_SIZE) {
      fields.push(run.silence ? frameSize : run.sizes[sample]!)
    }
    if (flags & SAMPLE_FLAGS) {
      fields.push(run.sampleFlags[sample]!)
    }
    if (flags & SAMPLE_CTO) {
      fields.push(run.offsets[sample]!)
    }
  }
  const box = Buffer.alloc(8 + fields.length * 4)
  box.writeUInt32BE(box.length, 0)
  box.write('trun', 4, 'latin1')
  fields.forEach((value, index) => box.writeUInt32BE(value >>> 0, 8 + index * 4))
  return box
}

/** A box around its children. */
function container(type: string, children: Array<Buffer>): Buffer {
  const header = Buffer.alloc(8)
  const box = Buffer.concat([header, ...children])
  box.writeUInt32BE(box.length, 0)
  box.write(type, 4, 'latin1')
  return box
}

/**
 * The fragment, one moof and its mdat, with every sample of the sound track replaced by the silent
 * frame and nothing else changed. Throws when the fragment is not laid out as expected.
 */
export function silenceFragment(fragment: Buffer, init: Mp4InitInfo, frame: Buffer): Buffer {
  const track = init.audio
  if (!track) {
    throw new Error('the recording has no sound track')
  }
  const [moof, mdat, ...rest] = boxes(fragment)
  if (moof?.type !== 'moof' || mdat?.type !== 'mdat' || rest.length > 0) {
    throw new Error(`the fragment is ${[moof, mdat, ...rest].map(box => box?.type).join(' ')}, not moof and mdat`)
  }

  const runs: Array<Run> = []
  const moofChildren: Array<Buffer | Array<Buffer | Run>> = []
  for (const box of boxes(fragment, moof.body, moof.end)) {
    if (box.type !== 'traf') {
      moofChildren.push(fragment.subarray(box.start, box.end))
      continue
    }
    const children = boxes(fragment, box.body, box.end)
    const tfhd = children.find(child => child.type === 'tfhd')
    const unknown = children.find(child => !PLAIN_TRAF_BOXES.has(child.type))
    if (!tfhd || unknown) {
      throw new Error(unknown ? `a track fragment has a ${unknown.type} box` : 'a track fragment has no tfhd')
    }
    const tfhdFlags = fragment.readUInt32BE(tfhd.body) & 0xFFFFFF
    const trackId = fragment.readUInt32BE(tfhd.body + 4)
    if ((tfhdFlags & BASE_DATA_OFFSET) || !(tfhdFlags & DEFAULT_BASE_IS_MOOF)) {
      throw new Error(`track fragment ${trackId} does not count its data from the moof`)
    }
    let defaultSize = init.defaultSampleSizes.get(trackId)
    if (tfhdFlags & DEFAULT_SIZE) {
      let field = tfhd.body + 8
      field += tfhdFlags & SAMPLE_DESCRIPTION_INDEX ? 4 : 0
      field += tfhdFlags & DEFAULT_DURATION ? 4 : 0
      defaultSize = fragment.readUInt32BE(field)
    }
    // A run without a data offset follows the one before it in the track fragment.
    let next = 0
    const parts: Array<Buffer | Run> = []
    for (const child of children) {
      if (child.type !== 'trun') {
        parts.push(fragment.subarray(child.start, child.end))
        continue
      }
      const run = readRun(fragment, child, trackId, defaultSize, trackId === track.trackId, next)
      next = run.dataStart + run.dataLength
      runs.push(run)
      parts.push(run)
    }
    moofChildren.push(parts)
  }

  // The runs' bytes, in the order they are in the mdat.
  const dataStart = mdat.body - moof.start
  const dataEnd = mdat.end - moof.start
  const ordered = [...runs].sort((a, b) => a.dataStart - b.dataStart)
  let previousEnd = dataStart
  for (const run of ordered) {
    if (run.dataStart < previousEnd || run.dataStart + run.dataLength > dataEnd) {
      throw new Error(`the samples of track ${run.trackId} are not where the mdat is`)
    }
    previousEnd = run.dataStart + run.dataLength
  }

  // The new moof: first to learn its size, then with each run's data offset in the new mdat.
  const moofWith = (offsetOf: (run: Run) => number): Buffer => container('moof', moofChildren.map(child => Buffer.isBuffer(child)
    ? child
    : container('traf', child.map(part => Buffer.isBuffer(part) ? part : writeRun(part, frame.length, offsetOf(part)))),
  ))
  const payloadStart = moofWith(() => 0).length + 8
  const payload: Array<Buffer> = []
  const newStart = new Map<Run, number>()
  let position = payloadStart
  for (const run of ordered) {
    newStart.set(run, position)
    const bytes = run.silence
      ? Buffer.concat(Array.from<Buffer>({ length: run.sampleCount }).fill(frame))
      : fragment.subarray(moof.start + run.dataStart, moof.start + run.dataStart + run.dataLength)
    payload.push(bytes)
    position += bytes.length
  }
  return Buffer.concat([moofWith(run => newStart.get(run)!), container('mdat', payload)])
}
