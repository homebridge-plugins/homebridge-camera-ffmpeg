import { Buffer } from 'node:buffer'
import { createCipheriv, createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { deriveSrtpKey, newSrtpKey, SrtpSender } from './srtp.js'

const hex = (text: string): Buffer => Buffer.from(text.replace(/\s/g, ''), 'hex')

/** An RTP packet of Opus on payload type 110. */
function rtp(seq: number, payload: Buffer, ssrc = 0x12345678): Buffer {
  const header = Buffer.alloc(12)
  header[0] = 0x80
  header[1] = 110
  header.writeUInt16BE(seq, 2)
  header.writeUInt32BE(seq * 960, 4)
  header.writeUInt32BE(ssrc, 8)
  return Buffer.concat([header, payload])
}

/** What a receiver does, written from RFC 3711 apart from the sender: checks the tag and decrypts. */
function unprotect(master: string, packet: Buffer, roc: number): Buffer | undefined {
  const bytes = Buffer.from(master, 'base64')
  const derive = (label: number, length: number): Buffer => {
    const x = Buffer.concat([bytes.subarray(16), Buffer.alloc(2)])
    x[7]! ^= label
    const cipher = createCipheriv('aes-128-ctr', bytes.subarray(0, 16), x)
    return cipher.update(Buffer.alloc(length))
  }
  const body = packet.subarray(0, packet.length - 10)
  const rocBytes = Buffer.alloc(4)
  rocBytes.writeUInt32BE(roc)
  const tag = createHmac('sha1', derive(1, 20)).update(body).update(rocBytes).digest().subarray(0, 10)
  if (!tag.equals(packet.subarray(packet.length - 10))) {
    return undefined
  }
  const index = BigInt(roc) * 65536n + BigInt(body.readUInt16BE(2))
  const iv = Buffer.concat([derive(2, 14), Buffer.alloc(2)])
  const ivNumber = BigInt(`0x${iv.toString('hex')}`) ^ (BigInt(body.readUInt32BE(8)) << 64n) ^ (index << 16n)
  const counter = Buffer.from(ivNumber.toString(16).padStart(32, '0'), 'hex')
  const cipher = createCipheriv('aes-128-ctr', derive(0, 16), counter)
  return Buffer.concat([body.subarray(0, 12), cipher.update(body.subarray(12))])
}

describe('the SRTP of the voice handed to FFmpeg', () => {
  it('derives the session keys as RFC 3711\'s test vectors do (B.3), and its keystream (B.2)', () => {
    const masterKey = hex('E1F97A0D3E018BE0D64FA32C06DE4139')
    const masterSalt = hex('0EC675AD498AFEEBB6960B3AABE6')
    expect(deriveSrtpKey(masterKey, masterSalt, 0, 16).toString('hex').toUpperCase()).toBe('C61E7A93744F39EE10734AFE3FF7A087')
    expect(deriveSrtpKey(masterKey, masterSalt, 2, 14).toString('hex').toUpperCase()).toBe('30CBBC08863D8C85D49DB34A9AE1')
    expect(deriveSrtpKey(masterKey, masterSalt, 1, 20).toString('hex').toUpperCase()).toBe('CEBE321F6FF7716B6FD4AB49AF256A156D38BAA4')
    // The keystream of session key and salt at packet index 0 and SSRC 0.
    expect(deriveSrtpKey(hex('2B7E151628AED2A6ABF7158809CF4F3C'), hex('F0F1F2F3F4F5F6F7F8F9FAFBFCFD'), 0, 32).toString('hex').toUpperCase())
      .toBe('E03EAD0935C95E80E166B16DD92B4EB4D23513162B02D0F72A43A2FE4A5F97AB')
  })

  it('encrypts each packet\'s payload, signs it, and counts the sequence number\'s wraps', () => {
    const master = newSrtpKey()
    expect(Buffer.from(master, 'base64')).toHaveLength(30)
    expect(newSrtpKey()).not.toBe(master)
    const sender = new SrtpSender(master)
    const voice = Buffer.from([0xF8, 0xFF, 0xFE])
    let roc = 0
    for (const seq of [65533, 65534, 65535, 0, 1]) {
      if (seq === 0) {
        roc = 1
      }
      const packet = rtp(seq, voice)
      const sent = sender.protect(packet)!
      expect(sent).toHaveLength(packet.length + 10)
      expect(sent.subarray(0, 12)).toEqual(packet.subarray(0, 12))
      expect(sent.subarray(12, 15)).not.toEqual(voice)
      expect(unprotect(master, sent, roc)).toEqual(packet)
      expect(unprotect(newSrtpKey(), sent, roc)).toBeUndefined()
    }
    // One that came late, from before the wrap, keeps the counter it had; the next goes on after the wrap.
    expect(unprotect(master, sender.protect(rtp(65530, voice))!, 0)).toEqual(rtp(65530, voice))
    expect(unprotect(master, sender.protect(rtp(2, voice))!, 1)).toEqual(rtp(2, voice))
    expect(sender.protect(Buffer.from([0x80, 110, 0]))).toBeUndefined()
    expect(() => new SrtpSender(Buffer.alloc(16).toString('base64'))).toThrow('30 bytes')
  })
})
