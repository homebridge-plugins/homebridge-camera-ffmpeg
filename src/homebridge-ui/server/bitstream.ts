/**
 * Cuts the preview's FFmpeg output into pieces the page can use: H.264 and H.265 into access units
 * (one picture each), fragmented MP4 into fragments, multipart JPEG into pictures and Matroska
 * sound into packets, and all of them into messages small enough for the Homebridge UI's channel,
 * which carries JSON only and at most 1 MB a message.
 */
import { Buffer } from 'node:buffer'

const START_CODE = Buffer.from([0, 0, 1])

/** NAL unit types (H.264 table 7-1) that the splitter looks at. */
const NAL = { slice: 1, idr: 5, sei: 6, sps: 7, pps: 8, aud: 9 } as const

/** The same for H.265 (table 7-1 of H.265): slices are 0 to 31, of which 16 to 23 are IRAP. */
const HEVC = { vps: 32, prefixSei: 39, aud: 35 } as const

export type VideoCodec = 'h264' | 'h265'

/** One picture of H.264 or H.265, Annex B, start codes included. */
export interface AccessUnit {
  data: Buffer
  /** It holds an IDR picture (for H.265, any random access picture): decoding can start here. */
  key: boolean
}

/** What the splitter needs from a NAL unit's header and the bit after it. */
interface NalUnit {
  slice: boolean
  key: boolean
  /** It begins a new access unit, whatever came before. */
  delimiter: boolean
  /** Parameter sets and SEI: after a slice, they begin the next picture. */
  beforePicture: boolean
  /** A slice that is its picture's first. */
  firstSlice: boolean
}

/** Reads an H.264 NAL unit's header at `at`, the byte after the start code. */
function h264Nal(data: Buffer, at: number): NalUnit {
  const type = data[at]! & 0x1F
  const slice = type === NAL.slice || type === NAL.idr
  return {
    slice,
    key: type === NAL.idr,
    delimiter: type === NAL.aud,
    beforePicture: type === NAL.sei || type === NAL.sps || type === NAL.pps || (type >= 14 && type <= 18),
    // first_mb_in_slice is 0, written as the single bit 1, only in a picture's first slice.
    firstSlice: slice && (data[at + 1]! & 0x80) !== 0,
  }
}

/** Reads an H.265 NAL unit's header, two bytes, at `at`. */
function hevcNal(data: Buffer, at: number): NalUnit {
  const type = (data[at]! >> 1) & 0x3F
  const slice = type <= 31
  return {
    slice,
    key: type >= 16 && type <= 23,
    delimiter: type === HEVC.aud,
    beforePicture: (type >= HEVC.vps && type <= 34) || type === HEVC.prefixSei || (type >= 41 && type <= 44) || (type >= 48 && type <= 55),
    // first_slice_segment_in_pic_flag, the first bit after the header.
    firstSlice: slice && (data[at + 2]! & 0x80) !== 0,
  }
}

/**
 * Splits an H.264 or H.265 Annex B stream into access units as it arrives. The preview's command
 * puts an access unit delimiter before each picture; a stream without them is split where a new
 * picture's first slice, or a parameter set or SEI after a slice, begins.
 */
export class AccessUnitSplitter {
  private pending: Buffer = Buffer.alloc(0)
  /** Where in `pending` the current access unit's NAL units have been read up to. */
  private scanned = 0
  private sawSlice = false
  private key = false

  private readonly nal: (data: Buffer, at: number) => NalUnit
  /** Bytes of the NAL header, and the one after it, that must have arrived to read it. */
  private readonly headerBytes: number

  /**
   * @param maxBytes An access unit that grows past this without an end is dropped: the stream is
   * not in this codec or has lost its framing.
   */
  constructor(private readonly maxBytes = 8 * 1024 * 1024, codec: VideoCodec = 'h264') {
    this.nal = codec === 'h265' ? hevcNal : h264Nal
    this.headerBytes = codec === 'h265' ? 3 : 2
  }

  /** Adds data; returns the access units it completes. */
  push(data: Buffer): Array<AccessUnit> {
    this.pending = this.pending.length === 0 ? data : Buffer.concat([this.pending, data])
    const units: Array<AccessUnit> = []
    let from = this.scanned
    for (;;) {
      const start = this.pending.indexOf(START_CODE, from)
      if (start < 0) {
        // A start code may straddle this push and the next: look at the last two bytes again.
        from = Math.max(from, this.pending.length - 2)
        break
      }
      // The NAL header and the byte after it must have arrived as well.
      if (start + 3 + this.headerBytes > this.pending.length) {
        from = start
        break
      }
      const nal = this.nal(this.pending, start + 3)
      const begin = start > 0 && this.pending[start - 1] === 0 ? start - 1 : start
      if (this.startsNewUnit(nal)) {
        if (this.sawSlice) {
          units.push({ data: this.pending.subarray(0, begin), key: this.key })
        }
        // Anything before the first unit's start is not a picture; it is dropped with it.
        this.pending = this.pending.subarray(begin)
        this.sawSlice = false
        this.key = false
        from = start - begin + 3
      } else {
        from = start + 3
      }
      if (nal.slice) {
        this.sawSlice = true
        this.key ||= nal.key
      }
    }
    this.scanned = from
    if (this.pending.length > this.maxBytes) {
      this.reset()
    }
    return units
  }

  /** The last access unit, once the stream has ended. */
  flush(): Array<AccessUnit> {
    const rest = this.pending.length > 0 && this.sawSlice ? [{ data: this.pending, key: this.key }] : []
    this.reset()
    return rest
  }

  private reset(): void {
    this.pending = Buffer.alloc(0)
    this.scanned = 0
    this.sawSlice = false
    this.key = false
  }

  private startsNewUnit(nal: NalUnit): boolean {
    if (nal.delimiter) {
      return true
    }
    return this.sawSlice && (nal.beforePicture || nal.firstSlice)
  }
}

/** Where a box's children start: past its size and type. */
const BOX_HEADER = 8

/** The boxes directly inside `data`, as [type, start of its contents, end]. */
function boxes(data: Buffer): Array<[string, number, number]> {
  const found: Array<[string, number, number]> = []
  for (let at = 0; at + BOX_HEADER <= data.length;) {
    const size = data.readUInt32BE(at)
    if (size < BOX_HEADER || at + size > data.length) {
      break
    }
    found.push([data.toString('latin1', at + 4, at + 8), at + BOX_HEADER, at + size])
    at += size
  }
  return found
}

/** sample_is_non_sync_sample, in a sample's flags (ISO/IEC 14496-12, 8.8.3.1). */
const NON_SYNC = 0x10000

/**
 * Whether a fragment starts with a sync sample: the first sample's flags from the track run, or
 * the fragment's default flags. A fragment that says nothing is taken as not one.
 */
export function startsWithKeyframe(moof: Buffer): boolean {
  const traf = boxes(moof.subarray(BOX_HEADER)).find(([type]) => type === 'traf')
  if (!traf) {
    return false
  }
  const contents = moof.subarray(BOX_HEADER + traf[1], BOX_HEADER + traf[2])
  let defaultFlags: number | undefined
  let firstFlags: number | undefined
  for (const [type, start, end] of boxes(contents)) {
    const box = contents.subarray(start, end)
    if (box.length < 8) {
      continue
    }
    const flags = box.readUInt32BE(0) & 0xFFFFFF
    if (type === 'tfhd') {
      // track_ID, then the optional fields this box's flags list, in order.
      const at = 8 + (flags & 0x1 ? 8 : 0) + (flags & 0x2 ? 4 : 0) + (flags & 0x8 ? 4 : 0) + (flags & 0x10 ? 4 : 0)
      if (flags & 0x20 && at + 4 <= box.length) {
        defaultFlags = box.readUInt32BE(at)
      }
    } else if (type === 'trun') {
      // sample_count, then data_offset and first_sample_flags if present, then the samples.
      let at = 8 + (flags & 0x1 ? 4 : 0)
      if (flags & 0x4) {
        firstFlags = box.readUInt32BE(at)
      } else if (flags & 0x400) {
        at += (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0)
        firstFlags = at + 4 <= box.length ? box.readUInt32BE(at) : undefined
      }
    }
  }
  const sampleFlags = firstFlags ?? defaultFlags
  return sampleFlags !== undefined && (sampleFlags & NON_SYNC) === 0
}

/**
 * Splits fragmented MP4 (`-movflags +frag_keyframe+empty_moov+default_base_moof`) into its
 * fragments as it arrives, each a moof and its mdat. The init segment, ftyp and moov, goes before
 * the first fragment, so that the page has it before anything else; what comes after the last
 * fragment (mfra) is left out.
 */
export class Mp4FragmentSplitter {
  private pending: Buffer = Buffer.alloc(0)
  private init: Array<Buffer> = []
  private sentInit = false
  private moof?: Buffer

  /**
   * @param maxBytes A box that says it is larger than this is not waited for: the stream has lost
   * its framing, and what is pending is dropped.
   */
  constructor(private readonly maxBytes = 8 * 1024 * 1024) {}

  push(data: Buffer): Array<AccessUnit> {
    this.pending = this.pending.length === 0 ? data : Buffer.concat([this.pending, data])
    const units: Array<AccessUnit> = []
    while (this.pending.length >= BOX_HEADER) {
      const size = this.pending.readUInt32BE(0)
      if (size < BOX_HEADER || size > this.maxBytes) {
        this.pending = Buffer.alloc(0)
        this.moof = undefined
        break
      }
      if (this.pending.length < size) {
        break
      }
      const box = this.pending.subarray(0, size)
      this.pending = this.pending.subarray(size)
      const type = box.toString('latin1', 4, 8)
      if (type === 'ftyp' || type === 'moov') {
        if (!this.sentInit) {
          this.init.push(box)
        }
      } else if (type === 'moof') {
        this.moof = box
      } else if (type === 'mdat' && this.moof) {
        const key = startsWithKeyframe(this.moof)
        if (!this.sentInit) {
          if (!key || !this.init.some(part => part.toString('latin1', 4, 8) === 'moov')) {
            this.moof = undefined
            continue
          }
          this.sentInit = true
          units.push({ data: Buffer.concat([...this.init, this.moof, box]), key })
        } else {
          units.push({ data: Buffer.concat([this.moof, box]), key })
        }
        this.moof = undefined
      }
    }
    return units
  }

  flush(): Array<AccessUnit> {
    this.pending = Buffer.alloc(0)
    this.moof = undefined
    return []
  }
}

const HEADER_END = Buffer.from('\r\n\r\n')

/**
 * Splits FFmpeg's multipart JPEG (`-f mpjpeg`) into pictures as it arrives. Each part is a
 * boundary line, headers with the picture's length, an empty line, the picture and a line end.
 */
export class MultipartJpegSplitter {
  private pending: Buffer = Buffer.alloc(0)

  /**
   * @param maxBytes A part that grows past this without an end is dropped: the stream has lost
   * its framing.
   */
  constructor(private readonly maxBytes = 8 * 1024 * 1024) {}

  /** Adds data; returns the pictures it completes. */
  push(data: Buffer): Array<Buffer> {
    this.pending = this.pending.length === 0 ? data : Buffer.concat([this.pending, data])
    const pictures: Array<Buffer> = []
    for (;;) {
      const headerEnd = this.pending.indexOf(HEADER_END)
      if (headerEnd < 0) {
        break
      }
      const length = /content-length:\s*(\d+)/i.exec(this.pending.toString('latin1', 0, headerEnd))
      if (!length) {
        // Not a part this splitter knows: skip to the next boundary, if there is one.
        const next = this.pending.indexOf('--', headerEnd)
        this.pending = next < 0 ? Buffer.alloc(0) : this.pending.subarray(next)
        continue
      }
      const start = headerEnd + HEADER_END.length
      const end = start + Number(length[1])
      if (end > this.pending.length) {
        break
      }
      pictures.push(this.pending.subarray(start, end))
      this.pending = this.pending.subarray(end)
    }
    if (this.pending.length > this.maxBytes) {
      this.pending = Buffer.alloc(0)
    }
    return pictures
  }
}

/**
 * The most bytes of media in one message. Base64 makes them a third larger, so a message stays
 * near 256 kB, well within the channel's 1 MB.
 */
export const MAX_CHUNK_BYTES = 192 * 1024

/** Cuts data into pieces of at most `max` bytes, base64 encoded. */
export function base64Chunks(data: Buffer, max = MAX_CHUNK_BYTES): Array<string> {
  const chunks: Array<string> = []
  for (let offset = 0; offset < data.length; offset += max) {
    chunks.push(data.subarray(offset, offset + max).toString('base64'))
  }
  return chunks.length > 0 ? chunks : ['']
}

/** The sound track in a Matroska stream, as the page needs it to set up a decoder. */
export interface SoundTrack {
  /** Matroska's codec ID: `A_OPUS`, `A_AAC`, `A_MS/ACM`… */
  codecId: string
  /** The decoder configuration: OpusHead for Opus, AudioSpecificConfig for AAC. */
  codecPrivate?: Buffer
  sampleRate?: number
  channels?: number
}

/** One sound packet, with its time in milliseconds from the start of the stream. */
export interface SoundPacket {
  data: Buffer
  ms: number
}

const ID = {
  ebml: 0x1A45DFA3,
  segment: 0x18538067,
  info: 0x1549A966,
  timecodeScale: 0x2AD7B1,
  tracks: 0x1654AE6B,
  trackEntry: 0xAE,
  trackNumber: 0xD7,
  trackType: 0x83,
  codecId: 0x86,
  codecPrivate: 0x63A2,
  audio: 0xE1,
  samplingFrequency: 0xB5,
  channels: 0x9F,
  cluster: 0x1F43B675,
  timecode: 0xE7,
  simpleBlock: 0xA3,
  blockGroup: 0xA0,
  block: 0xA1,
} as const

/** Elements whose children are read; the size of these may be unknown in a live stream. */
const MASTERS = new Set<number>([ID.segment, ID.info, ID.tracks, ID.trackEntry, ID.audio, ID.cluster, ID.blockGroup])

interface Element {
  id: number
  /** Undefined for an unknown size. */
  size?: number
  headerLength: number
}

/** Reads a Matroska element header at `offset`; undefined when not all of it has arrived. */
function readElement(data: Buffer, offset: number): Element | undefined | null {
  if (offset >= data.length) {
    return undefined
  }
  const first = data[offset]!
  const idLength = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0
  if (idLength === 0) {
    return null
  }
  if (offset + idLength >= data.length) {
    return undefined
  }
  const id = data.readUIntBE(offset, idLength)
  const sizeFirst = data[offset + idLength]!
  let sizeLength = 1
  while (sizeLength <= 8 && (sizeFirst & (0x80 >> (sizeLength - 1))) === 0) {
    sizeLength += 1
  }
  if (sizeLength > 8) {
    return null
  }
  if (offset + idLength + sizeLength > data.length) {
    return undefined
  }
  let size = sizeFirst & (0xFF >> sizeLength)
  let unknown = size === (0xFF >> sizeLength)
  for (let i = 1; i < sizeLength; i++) {
    const byte = data[offset + idLength + i]!
    unknown &&= byte === 0xFF
    size = size * 256 + byte
  }
  return { id, size: unknown ? undefined : size, headerLength: idLength + sizeLength }
}

function readUnsigned(data: Buffer): number {
  let value = 0
  for (const byte of data) {
    value = value * 256 + byte
  }
  return value
}

/**
 * Reads the sound packets out of a Matroska stream as it arrives, as FFmpeg writes it to a pipe:
 * one track, sizes of the segment and clusters possibly unknown, a packet per block.
 */
export class MatroskaSoundReader {
  track?: SoundTrack
  private pending: Buffer = Buffer.alloc(0)
  private timecodeScale = 1_000_000
  private clusterTime = 0
  private entry?: SoundTrack & { type?: number }
  private failed = false

  /** Adds data; returns the packets it completes. The track is set before its first packet. */
  push(data: Buffer): Array<SoundPacket> {
    if (this.failed) {
      return []
    }
    this.pending = this.pending.length === 0 ? data : Buffer.concat([this.pending, data])
    const packets: Array<SoundPacket> = []
    let offset = 0
    for (;;) {
      const element = readElement(this.pending, offset)
      if (element === null) {
        // Not Matroska, or lost: stop rather than guess.
        this.failed = true
        break
      }
      if (element === undefined) {
        break
      }
      const bodyStart = offset + element.headerLength
      if (MASTERS.has(element.id)) {
        this.enter(element.id)
        offset = bodyStart
        continue
      }
      if (element.size === undefined) {
        this.failed = true
        break
      }
      const bodyEnd = bodyStart + element.size
      if (bodyEnd > this.pending.length) {
        break
      }
      const packet = this.leaf(element.id, this.pending.subarray(bodyStart, bodyEnd))
      if (packet) {
        packets.push(packet)
      }
      offset = bodyEnd
    }
    this.pending = this.pending.subarray(offset)
    return packets
  }

  private enter(id: number): void {
    if (id === ID.trackEntry) {
      this.finishEntry()
      this.entry = { codecId: '' }
    } else if (id === ID.cluster) {
      this.finishEntry()
    }
  }

  private finishEntry(): void {
    // The first sound track is the one; FFmpeg writes only one to this pipe.
    if (this.entry && !this.track && (this.entry.type === undefined || this.entry.type === 2)) {
      const track: SoundTrack = { ...this.entry }
      delete (track as { type?: number }).type
      this.track = track
    }
    this.entry = undefined
  }

  private leaf(id: number, body: Buffer): SoundPacket | undefined {
    switch (id) {
      case ID.timecodeScale:
        this.timecodeScale = readUnsigned(body) || 1_000_000
        break
      case ID.trackType:
        if (this.entry) {
          this.entry.type = readUnsigned(body)
        }
        break
      case ID.codecId:
        if (this.entry) {
          this.entry.codecId = body.toString('latin1').replace(/\0+$/, '')
        }
        break
      case ID.codecPrivate:
        if (this.entry) {
          this.entry.codecPrivate = Buffer.from(body)
        }
        break
      case ID.samplingFrequency:
        if (this.entry) {
          this.entry.sampleRate = body.length === 4 ? body.readFloatBE(0) : body.length === 8 ? body.readDoubleBE(0) : undefined
        }
        break
      case ID.channels:
        if (this.entry) {
          this.entry.channels = readUnsigned(body)
        }
        break
      case ID.timecode:
        this.clusterTime = readUnsigned(body)
        break
      case ID.simpleBlock:
      case ID.block:
        return this.block(body)
    }
    return undefined
  }

  private block(body: Buffer): SoundPacket | undefined {
    this.finishEntry()
    // Track number (a variable-length integer), relative time, flags, then the frame.
    const first = body[0] ?? 0
    const trackLength = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : 4
    if (body.length < trackLength + 3) {
      return undefined
    }
    const relative = body.readInt16BE(trackLength)
    const flags = body[trackLength + 2]!
    if ((flags & 0x06) !== 0) {
      // Laced blocks hold several frames; FFmpeg does not write them for sound.
      return undefined
    }
    const ms = ((this.clusterTime + relative) * this.timecodeScale) / 1_000_000
    return { data: Buffer.from(body.subarray(trackLength + 3)), ms }
  }
}
