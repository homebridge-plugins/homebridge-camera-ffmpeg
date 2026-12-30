/**
 * SRTP for the voice the plugin hands FFmpeg on this machine (RFC 3711): AES_CM_128_HMAC_SHA1_80,
 * the suite FFmpeg's SDP input reads from an `a=crypto` line since long before FFmpeg 4.4, with a
 * key drawn for each talker. Encryption only, of RTP only: the plugin sends, FFmpeg receives.
 *
 * Anything else on this machine that sends to FFmpeg's port, without the key, is dropped by FFmpeg,
 * where plain RTP would be played through the camera's speaker.
 */
import { Buffer } from 'node:buffer'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'

/** The suite, as the `a=crypto` line names it. */
export const SRTP_SUITE = 'AES_CM_128_HMAC_SHA1_80'

const KEY_LENGTH = 16
const SALT_LENGTH = 14
const AUTH_KEY_LENGTH = 20
const TAG_LENGTH = 10

/** A master key and salt for one talker: 30 random bytes, as the `inline:` of an `a=crypto` line takes them. */
export function newSrtpKey(): string {
  return randomBytes(KEY_LENGTH + SALT_LENGTH).toString('base64')
}

/** AES-128 in counter mode from `iv`, over `length` bytes of zeros: the keystream. */
function keystream(key: Buffer, iv: Buffer, length: number): Buffer {
  const cipher = createCipheriv('aes-128-ctr', key, iv)
  return Buffer.concat([cipher.update(Buffer.alloc(length)), cipher.final()])
}

/** A session key from the master key and salt (RFC 3711 4.3.1), with a key derivation rate of 0. */
export function deriveSrtpKey(masterKey: Buffer, masterSalt: Buffer, label: number, length: number): Buffer {
  const iv = Buffer.alloc(16)
  masterSalt.copy(iv, 0)
  iv[7]! ^= label
  return keystream(masterKey, iv, length)
}

/**
 * Encrypts and signs the RTP packets of one stream, in the order they are sent. The rollover
 * counter starts at 0 and follows the sequence numbers as FFmpeg's receiver guesses it (RFC 3711
 * 3.3.1), so that both count each wrap, and a packet that came late, the same way.
 */
export class SrtpSender {
  private readonly key: Buffer
  private readonly salt: Buffer
  private readonly authKey: Buffer
  private roc = 0
  private lastSeq?: number

  /** `master` is the `inline:` value of the `a=crypto` line: key and salt, base64. */
  constructor(master: string) {
    const bytes = Buffer.from(master, 'base64')
    if (bytes.length !== KEY_LENGTH + SALT_LENGTH) {
      throw new Error('An SRTP master key and salt is 30 bytes.')
    }
    const masterKey = bytes.subarray(0, KEY_LENGTH)
    const masterSalt = bytes.subarray(KEY_LENGTH)
    this.key = deriveSrtpKey(masterKey, masterSalt, 0, KEY_LENGTH)
    this.authKey = deriveSrtpKey(masterKey, masterSalt, 1, AUTH_KEY_LENGTH)
    this.salt = deriveSrtpKey(masterKey, masterSalt, 2, SALT_LENGTH)
  }

  /** The packet as SRTP, or undefined for one too short to be RTP. */
  protect(packet: Buffer): Buffer | undefined {
    const headerLength = rtpHeaderLength(packet)
    if (headerLength === undefined) {
      return undefined
    }
    const seq = packet.readUInt16BE(2)
    const largest = this.lastSeq ?? seq
    let roc = this.roc
    if (largest < 0x8000) {
      // Far above the largest: a late packet from before the last wrap.
      if (seq - largest > 0x8000) {
        roc = (this.roc - 1) >>> 0
      }
    } else if (largest - 0x8000 > seq) {
      // Far below it: the sequence number wrapped.
      roc = (this.roc + 1) >>> 0
    }
    if (roc === this.roc) {
      this.lastSeq = Math.max(largest, seq)
    } else if (roc === ((this.roc + 1) >>> 0)) {
      this.roc = roc
      this.lastSeq = seq
    }
    const iv = Buffer.alloc(16)
    this.salt.copy(iv, 0)
    const ssrc = packet.readUInt32BE(8)
    iv.writeUInt32BE((iv.readUInt32BE(4) ^ ssrc) >>> 0, 4)
    // The packet index, ROC * 65536 + SEQ, 48 bits, ends 2 bytes before the IV's end.
    iv.writeUInt32BE((iv.readUInt32BE(8) ^ roc) >>> 0, 8)
    iv.writeUInt16BE(iv.readUInt16BE(12) ^ seq, 12)
    const payload = packet.subarray(headerLength)
    const stream = keystream(this.key, iv, payload.length)
    const encrypted = Buffer.alloc(packet.length)
    packet.copy(encrypted, 0, 0, headerLength)
    for (let index = 0; index < payload.length; index++) {
      encrypted[headerLength + index] = payload[index]! ^ stream[index]!
    }
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(roc, 0)
    const tag = createHmac('sha1', this.authKey).update(encrypted).update(counter).digest().subarray(0, TAG_LENGTH)
    return Buffer.concat([encrypted, tag])
  }
}

/** Where the payload of an RTP packet starts, past its CSRCs and header extension; undefined for one that is not RTP. */
function rtpHeaderLength(packet: Buffer): number | undefined {
  if (packet.length < 12 || packet[0]! >> 6 !== 2) {
    return undefined
  }
  let length = 12 + 4 * (packet[0]! & 0x0F)
  if (packet[0]! & 0x10) {
    if (packet.length < length + 4) {
      return undefined
    }
    length += 4 + 4 * packet.readUInt16BE(length + 2)
  }
  return length <= packet.length ? length : undefined
}
