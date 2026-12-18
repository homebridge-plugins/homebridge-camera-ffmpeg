/**
 * The MPEG transport stream (ISO/IEC 13818-1) that older TP-Link firmware takes talk-back audio
 * in: one program with one A-law track, stream type 0x90, on PID 0x100. Each 20 ms frame goes as
 * one PES packet in 188-byte TS packets.
 *
 * The bytes follow what the cameras were tested with, including two choices the standard would
 * make otherwise: the unused end of a table's packet and the adaptation field's stuffing are zeros
 * rather than 0xFF, and the PTS is 32 bits and moves on before the first frame. A demuxer skips
 * both fillers whatever they hold.
 */
import { Buffer } from 'node:buffer'

export const TS_PACKET_BYTES = 188
export const AUDIO_PID = 0x100
export const PMT_PID = 0x1000
/** The stream type these cameras take for G.711 A-law; 0x80 and up are private to a maker. */
export const ALAW_STREAM_TYPE = 0x90

/** The CRC of MPEG-2 tables: polynomial 0x04C11DB7, starting from all ones, not reflected. */
export function crc32(bytes: Buffer): number {
  let crc = 0xFFFFFFFF
  for (const byte of bytes) {
    crc ^= byte << 24
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x80000000 ? (crc << 1) ^ 0x04C11DB7 : crc << 1
    }
  }
  return crc >>> 0
}

/** A table section in a packet of its own: payload start, continuity 0, pointer field 0. */
function tablePacket(pid: number, section: Buffer): Buffer {
  const packet = Buffer.alloc(TS_PACKET_BYTES)
  packet[0] = 0x47
  packet.writeUInt16BE(0x4000 | pid, 1)
  packet[3] = 0x10
  packet[4] = 0
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(section))
  Buffer.concat([section, crc]).copy(packet, 5)
  return packet
}

/** The section's head: table id, then section_syntax_indicator, reserved bits and the length (with the CRC). */
function sectionHead(tableId: number, body: number): Buffer {
  const head = Buffer.alloc(3)
  head[0] = tableId
  head.writeUInt16BE(0xB000 | (body + 4), 1)
  return head
}

/** The program association and program map tables, sent once at the start of each connection. */
export function programTables(): Buffer {
  // Transport stream 1, version 0, current; program 1 is mapped at PMT_PID.
  const pat = Buffer.from([0x00, 0x01, 0xC1, 0x00, 0x00, 0x00, 0x01, 0xE0 | (PMT_PID >> 8), PMT_PID & 0xFF])
  // Program 1, version 0, current; no PCR (PID 0x1FFF), no descriptors; one A-law track.
  const pmt = Buffer.from([0x00, 0x01, 0xC1, 0x00, 0x00, 0xFF, 0xFF, 0xF0, 0x00, ALAW_STREAM_TYPE, 0xE0 | (AUDIO_PID >> 8), AUDIO_PID & 0xFF, 0xF0, 0x00])
  return Buffer.concat([
    tablePacket(0x0000, Buffer.concat([sectionHead(0x00, pat.length), pat])),
    tablePacket(PMT_PID, Buffer.concat([sectionHead(0x02, pmt.length), pmt])),
  ])
}

/** Puts audio frames into TS packets, counting continuity and the PTS across the whole stream. */
export class TsMuxer {
  private continuity = 0
  private pts = 0

  /** One frame as a PES packet in TS packets; the PTS (90 kHz) first moves on by the frame's length. */
  mux(frame: Buffer, sampleRate = 8000): Buffer {
    this.pts = (this.pts + Math.floor(frame.length * 90000 / sampleRate)) >>> 0
    const pts = this.pts
    // The PES packet length counts what follows it: 3 bytes of flags, the 5-byte PTS and the frame.
    const length = 3 + 5 + frame.length
    const head = Buffer.from([
      0x00,
      0x00,
      0x01,
      0xC0,
      length > 0xFFFF ? 0 : length >> 8,
      length > 0xFFFF ? 0 : length & 0xFF,
      0x80, // '10', no scrambling, priority, alignment, copyright or original flags
      0x80, // a PTS only
      0x05,
      0x20 | ((pts >>> 29) & 0x0E) | 1,
      (pts >>> 22) & 0xFF,
      ((pts >>> 14) & 0xFF) | 1,
      (pts >>> 7) & 0xFF,
      ((pts << 1) & 0xFF) | 1,
    ])
    let pes = Buffer.concat([head, frame])
    const packets: Array<Buffer> = []
    for (let first = true; pes.length > 0; first = false) {
      const packet = Buffer.alloc(TS_PACKET_BYTES)
      packet[0] = 0x47
      packet.writeUInt16BE((first ? 0x4000 : 0) | AUDIO_PID, 1)
      const continuity = this.continuity
      this.continuity = (this.continuity + 1) & 0x0F
      if (pes.length < 184) {
        // An adaptation field fills the packet up: its length, then flags and stuffing, all zero.
        const fill = 184 - 1 - pes.length
        packet[3] = 0x30 | continuity
        packet[4] = fill
        pes.copy(packet, 5 + fill)
        pes = Buffer.alloc(0)
      } else {
        packet[3] = 0x10 | continuity
        pes.copy(packet, 4, 0, 184)
        pes = pes.subarray(184)
      }
      packets.push(packet)
    }
    return Buffer.concat(packets)
  }
}
