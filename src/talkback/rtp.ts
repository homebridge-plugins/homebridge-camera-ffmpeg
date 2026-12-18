/**
 * RTP packets of G.711 audio (RFC 3550, RFC 3551), and their framing for an RTSP connection:
 * `$`, the channel, a 16-bit length, then the packet (RFC 2326, 10.12).
 */
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'

function random32(): number {
  return randomBytes(4).readUInt32BE(0)
}

export interface RtpOptions {
  payloadType: number
  /** Set the marker bit on the first packet, as the start of a talkspurt. */
  markFirst?: boolean
  /** Where the sequence number, timestamp and SSRC start: random unless given. */
  sequence?: number
  timestamp?: number
  ssrc?: number
}

/** Numbers packets and moves the timestamp on by each packet's samples, one byte each in G.711. */
export class RtpPacketizer {
  readonly ssrc: number
  private sequence: number
  private timestamp: number
  private first = true

  constructor(private readonly options: RtpOptions) {
    this.sequence = (options.sequence ?? random32()) & 0xFFFF
    this.timestamp = (options.timestamp ?? random32()) >>> 0
    this.ssrc = (options.ssrc ?? random32()) >>> 0
  }

  packet(payload: Buffer): Buffer {
    const packet = Buffer.alloc(12 + payload.length)
    // Version 2; no padding, extension or CSRC.
    packet[0] = 0x80
    packet[1] = ((this.first && this.options.markFirst) ? 0x80 : 0) | (this.options.payloadType & 0x7F)
    packet.writeUInt16BE(this.sequence, 2)
    packet.writeUInt32BE(this.timestamp, 4)
    packet.writeUInt32BE(this.ssrc, 8)
    payload.copy(packet, 12)
    this.first = false
    this.sequence = (this.sequence + 1) & 0xFFFF
    this.timestamp = (this.timestamp + payload.length) >>> 0
    return packet
  }
}

/** A packet framed for the RTSP connection, on an interleaved channel. */
export function interleaved(channel: number, packet: Buffer): Buffer {
  const header = Buffer.from([0x24, channel & 0xFF, 0, 0])
  header.writeUInt16BE(packet.length, 2)
  return Buffer.concat([header, packet])
}
