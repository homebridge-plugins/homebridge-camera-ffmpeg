import type { RtspMessage } from './rtsp.js'

import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { interleaved, RtpPacketizer } from './rtp.js'
import { formatRequest, headerOf, headersOf, readMessage, resolveControl, RtspReader, rtspTarget, withoutUserInfo } from './rtsp.js'

function frame(channel: number, data: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header[0] = 0x24
  header[1] = channel
  header.writeUInt16BE(data.length, 2)
  return Buffer.concat([header, data])
}

/** A reader that keeps what it reads. */
function reading() {
  const messages: Array<RtspMessage> = []
  const data: Array<[number, string]> = []
  const reader = new RtspReader({ message: message => messages.push(message), interleaved: (channel, bytes) => data.push([channel, bytes.toString('hex')]) })
  return { reader, messages, data }
}

describe('reading messages', () => {
  it('reads an answer with its headers and body', () => {
    const read = readMessage(Buffer.from('RTSP/1.0 200 OK\r\nCSeq: 2\r\nContent-Type: application/sdp\r\nContent-Length: 5\r\n\r\nv=0\r\nextra'))
    expect(read).not.toBe('invalid')
    const { message, used } = read as { message: RtspMessage, used: number }
    expect(message.status).toBe(200)
    expect(headerOf(message, 'cseq')).toBe('2')
    expect(message.body.toString()).toBe('v=0\r\n')
    expect(used).toBe(Buffer.byteLength('RTSP/1.0 200 OK\r\nCSeq: 2\r\nContent-Type: application/sdp\r\nContent-Length: 5\r\n\r\nv=0\r\n'))
  })

  it('waits for the rest of a head or a body', () => {
    expect(readMessage(Buffer.from('RTSP/1.0 200 OK\r\nCSeq: 2\r\n'))).toBeUndefined()
    expect(readMessage(Buffer.from('RTSP/1.0 200 OK\r\nContent-Length: 10\r\n\r\nabc'))).toBeUndefined()
  })

  it('reads HTTP answers and requests from the camera too', () => {
    const http = readMessage(Buffer.from('HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Digest realm="a", nonce="b"\r\nWWW-Authenticate: Basic realm="a"\r\n\r\n'))
    expect(http).toMatchObject({ message: { status: 401 } })
    expect(headersOf((http as { message: RtspMessage }).message, 'www-authenticate')).toHaveLength(2)
    expect(readMessage(Buffer.from('GET_PARAMETER rtsp://192.0.2.9/ RTSP/1.0\r\nCSeq: 9\r\n\r\n'))).toMatchObject({ message: { method: 'GET_PARAMETER', status: undefined } })
  })

  it('reads the head alone when asked, whatever the Content-Length', () => {
    const head = 'HTTP/1.1 200 OK\r\nContent-Length: 99999999\r\n\r\n'
    expect(readMessage(Buffer.from(`${head}--part`), true)).toMatchObject({ message: { status: 200 }, used: head.length })
    expect(readMessage(Buffer.from(head))).toBe('invalid')
  })

  it('takes bare line feeds', () => {
    expect(readMessage(Buffer.from('RTSP/1.0 551 Option not supported\nCSeq: 1\n\n'))).toMatchObject({ message: { status: 551 } })
  })

  it('refuses what is not a message, or a body too large', () => {
    expect(readMessage(Buffer.from('<html>\r\n\r\n'))).toBe('invalid')
    expect(readMessage(Buffer.from('RTSP/1.0 200 OK\r\nContent-Length: 999999999\r\n\r\n'))).toBe('invalid')
    expect(readMessage(Buffer.from('RTSP/1.0 200 OK\r\nContent-Length: -1\r\n\r\n'))).toBe('invalid')
  })
})

describe('the reader', () => {
  const answer = 'RTSP/1.0 200 OK\r\nCSeq: 5\r\nSession: 1234\r\n\r\n'
  const rtcp = Buffer.from('81c90007cafe', 'hex')

  it('splits an answer and interleaved data that arrive in one chunk, in either order', () => {
    const { reader, messages, data } = reading()
    reader.push(Buffer.concat([frame(1, rtcp), Buffer.from(answer), frame(1, rtcp)]))
    expect(messages.map(message => headerOf(message, 'CSeq'))).toEqual(['5'])
    expect(data).toEqual([[1, '81c90007cafe'], [1, '81c90007cafe']])
  })

  it('puts pieces back together, a byte at a time', () => {
    const { reader, messages, data } = reading()
    const all = Buffer.concat([Buffer.from(answer), frame(0, Buffer.from('abcdef')), Buffer.from('RTSP/1.0 200 OK\r\nCSeq: 6\r\nContent-Length: 3\r\n\r\nxyz')])
    for (const byte of all) {
      reader.push(Buffer.from([byte]))
    }
    expect(messages.map(message => headerOf(message, 'CSeq'))).toEqual(['5', '6'])
    expect(messages[1]!.body.toString()).toBe('xyz')
    expect(data).toEqual([[0, Buffer.from('abcdef').toString('hex')]])
  })

  it('skips bytes that are neither, up to the next message', () => {
    const { reader, messages, data } = reading()
    reader.push(Buffer.concat([Buffer.from([0x00, 0xFF, 0x13]), Buffer.from('garbage\r\n\r\n'), Buffer.from(answer), Buffer.from([0x01]), frame(1, rtcp)]))
    expect(messages).toHaveLength(1)
    expect(data).toHaveLength(1)
  })
})

describe('addresses', () => {
  it('takes the user name and password out of the address', () => {
    expect(rtspTarget('rtsp://admin:hunter2@192.0.2.20:8554/onvif1')).toEqual({ host: '192.0.2.20', port: 8554, url: 'rtsp://192.0.2.20:8554/onvif1', username: 'admin', password: 'hunter2' })
  })

  it('decodes them, and takes a password with @ in it', () => {
    expect(rtspTarget('rtsp://ad%20min:p%3Ass@cam.local/s')).toMatchObject({ username: 'ad min', password: 'p:ss', url: 'rtsp://cam.local/s', port: 554 })
    expect(rtspTarget('rtsp://admin:p@ss@cam.local/s')).toMatchObject({ username: 'admin', password: 'p@ss', host: 'cam.local' })
  })

  it('reads IPv6 hosts and keeps the query', () => {
    expect(rtspTarget('rtsp://[fe80::1]/Streaming/Channels/101?transportmode=unicast')).toEqual({ host: 'fe80::1', port: 554, url: 'rtsp://[fe80::1]/Streaming/Channels/101?transportmode=unicast', username: undefined, password: undefined })
  })

  it('refuses other schemes and what is not an address, without repeating it', () => {
    expect(() => rtspTarget('rtsps://admin:hunter2@cam/s')).toThrow(expect.objectContaining({ kind: 'unsupported' }))
    expect(() => rtspTarget('not an address hunter2')).toThrow(expect.objectContaining({ kind: 'unreachable' }))
    try {
      rtspTarget('rtsps://admin:hunter2@cam/s')
    } catch (error) {
      expect(String(error)).not.toContain('hunter2')
    }
  })

  it('takes user info out of any address', () => {
    expect(withoutUserInfo('rtsp://a:b@h:554/x?y=1')).toBe('rtsp://h:554/x?y=1')
    expect(withoutUserInfo('rtsp://h/x@y')).toBe('rtsp://h/x@y')
  })
})

describe('control addresses', () => {
  it('uses an absolute control as it is, without user info', () => {
    expect(resolveControl('rtsp://192.0.2.9/audioback', 'rtsp://192.0.2.9/')).toBe('rtsp://192.0.2.9/audioback')
    expect(resolveControl('rtsp://u:p@192.0.2.9/audioback', 'rtsp://192.0.2.9/')).toBe('rtsp://192.0.2.9/audioback')
  })

  it('puts a relative control after the base, with one slash', () => {
    expect(resolveControl('trackID=4', 'rtsp://192.0.2.9/Streaming/Channels/101/')).toBe('rtsp://192.0.2.9/Streaming/Channels/101/trackID=4')
    expect(resolveControl('trackID=4', 'rtsp://192.0.2.9/Streaming/Channels/101')).toBe('rtsp://192.0.2.9/Streaming/Channels/101/trackID=4')
  })

  it('keeps a base\'s query before the control, as cameras that give one expect', () => {
    expect(resolveControl('track3', 'rtsp://192.0.2.9/live?channel=1&subtype=0')).toBe('rtsp://192.0.2.9/live?channel=1&subtype=0/track3')
  })

  it('takes a control that starts with a slash from the host', () => {
    expect(resolveControl('/audioback', 'rtsp://192.0.2.9:554/a/b/')).toBe('rtsp://192.0.2.9:554/audioback')
  })

  it('takes * or nothing as the base itself', () => {
    expect(resolveControl('*', 'rtsp://u:p@192.0.2.9/a/')).toBe('rtsp://192.0.2.9/a/')
    expect(resolveControl(undefined, 'rtsp://192.0.2.9/a')).toBe('rtsp://192.0.2.9/a')
  })
})

describe('requests', () => {
  it('writes the request line, headers and Content-Length', () => {
    expect(formatRequest('DESCRIBE', 'rtsp://h/s', [['CSeq', 1], ['Require', 'www.onvif.org/ver20/backchannel']]).toString()).toBe('DESCRIBE rtsp://h/s RTSP/1.0\r\nCSeq: 1\r\nRequire: www.onvif.org/ver20/backchannel\r\n\r\n')
    expect(formatRequest('SET', 'rtsp://h/s', [['CSeq', 2]], '{"a":"é"}').toString()).toBe('SET rtsp://h/s RTSP/1.0\r\nCSeq: 2\r\nContent-Length: 10\r\n\r\n{"a":"é"}')
  })
})

describe('rtp packets', () => {
  it('writes version 2, the payload type, and the marker on the first packet only', () => {
    const rtp = new RtpPacketizer({ payloadType: 8, markFirst: true, sequence: 0xFFFF, timestamp: 0xFFFFFFF0, ssrc: 0xDEADBEEF })
    const first = rtp.packet(Buffer.alloc(160, 0xD5))
    const second = rtp.packet(Buffer.alloc(160, 0xD5))
    expect(first.subarray(0, 12).toString('hex')).toBe('8088fffffffffff0deadbeef')
    expect(first).toHaveLength(172)
    // The sequence number and the timestamp wrap.
    expect(second.subarray(0, 12).toString('hex')).toBe('8008000000000090deadbeef')
    expect(second.subarray(12)).toEqual(Buffer.alloc(160, 0xD5))
  })

  it('leaves the marker off when not asked, and starts at random', () => {
    const a = new RtpPacketizer({ payloadType: 0 })
    const b = new RtpPacketizer({ payloadType: 0 })
    expect(a.packet(Buffer.alloc(160))[1]).toBe(0)
    expect([a.ssrc, b.ssrc].every(ssrc => Number.isInteger(ssrc) && ssrc >= 0 && ssrc < 2 ** 32)).toBe(true)
  })

  it('frames a packet for the RTSP connection', () => {
    expect(interleaved(1, Buffer.from('abc')).toString('hex')).toBe('24010003616263')
    expect(interleaved(0, Buffer.alloc(172))).toHaveLength(176)
  })
})
