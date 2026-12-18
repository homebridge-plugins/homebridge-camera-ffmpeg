import { describe, expect, it } from 'vitest'

import { findBackchannel, parseSdp } from './sdp.js'

// The example of the ONVIF Streaming Specification for a camera with several audio decoders.
const MANY_DECODERS = [
  'v=0',
  'o= 2890842807 IN IP4 192.168.0.1',
  's=RTSP Session with audiobackchannel',
  'm=video 0 RTP/AVP 26',
  'a=control:rtsp://192.168.0.1/video',
  'a=recvonly',
  'm=audio 0 RTP/AVP 0',
  'a=control:rtsp://192.168.0.1/audio',
  'a=recvonly',
  'm=audio 0 RTP/AVP 0 97 98 99 100',
  'a=control:rtsp://192.168.0.1/audioback',
  'a=rtpmap:0 PCMU/8000',
  'a=rtpmap:97 G726-16/8000',
  'a=rtpmap:98 G726-24/8000',
  'a=rtpmap:99 G726-32/8000',
  'a=rtpmap:100 G726-40/8000',
  'a=sendonly',
].join('\r\n')

describe('reading an SDP', () => {
  it('reads each section\'s payload types, rtpmaps, direction and control', () => {
    const sdp = parseSdp(MANY_DECODERS)
    expect(sdp.media.map(media => [media.type, media.direction, media.control])).toEqual([
      ['video', 'recvonly', 'rtsp://192.168.0.1/video'],
      ['audio', 'recvonly', 'rtsp://192.168.0.1/audio'],
      ['audio', 'sendonly', 'rtsp://192.168.0.1/audioback'],
    ])
    expect(sdp.media[2]!.formats).toEqual([0, 97, 98, 99, 100])
    expect(sdp.media[2]!.rtpmaps.get(99)).toEqual({ encoding: 'G726-32', clockRate: 8000, channels: undefined })
  })

  it('reads the session\'s control, and its direction for sections without their own', () => {
    const sdp = parseSdp('v=0\na=control:*\na=sendonly\nm=audio 0 RTP/AVP 8\na=control:trackID=3\nm=video 0 RTP/AVP 96\na=recvonly\n')
    expect(sdp.control).toBe('*')
    expect(sdp.media.map(media => media.direction)).toEqual(['sendonly', 'recvonly'])
  })

  it('reads channels', () => {
    expect(parseSdp('m=audio 0 RTP/AVP 96\na=rtpmap:96 L16/16000/2').media[0]!.rtpmaps.get(96)).toEqual({ encoding: 'L16', clockRate: 16000, channels: 2 })
  })
})

describe('finding the backchannel', () => {
  it('finds PCMU in the specification\'s example', () => {
    expect(findBackchannel(parseSdp(MANY_DECODERS))).toEqual({ codec: 'PCMU', payloadType: 0, sampleRate: 8000, control: 'rtsp://192.168.0.1/audioback' })
  })

  it('takes a dynamic payload type named PCMA, in any case', () => {
    expect(findBackchannel(parseSdp('m=audio 0 RTP/AVP 110\na=rtpmap:110 pcma/8000/1\na=sendonly\na=control:back'))).toEqual({ codec: 'PCMA', payloadType: 110, sampleRate: 8000, control: 'back' })
  })

  it('takes an rtpmap whose type is missing from the m= line', () => {
    expect(findBackchannel(parseSdp('m=audio 0 RTP/AVP 97\na=rtpmap:97 G726-32/8000\na=rtpmap:8 PCMA/8000\na=sendonly'))).toMatchObject({ codec: 'PCMA', payloadType: 8 })
  })

  it('passes over G.711 at another rate, or in stereo', () => {
    expect(findBackchannel(parseSdp('m=audio 0 RTP/AVP 96 97\na=rtpmap:96 PCMU/16000\na=rtpmap:97 PCMA/8000/2\na=sendonly'))).toEqual({ reason: 'no-g711', codecs: ['PCMU/16000', 'PCMA/8000'] })
  })

  it('names payload types it cannot name otherwise', () => {
    expect(findBackchannel(parseSdp('m=audio 0 RTP/AVP 101\na=sendonly'))).toEqual({ reason: 'no-g711', codecs: ['payload type 101'] })
  })

  it('finds none without a sendonly audio section', () => {
    expect(findBackchannel(parseSdp('m=audio 0 RTP/AVP 0\na=recvonly\nm=video 0 RTP/AVP 96\na=sendonly'))).toEqual({ reason: 'no-sendonly-audio', codecs: [] })
    expect(findBackchannel(parseSdp(''))).toEqual({ reason: 'no-sendonly-audio', codecs: [] })
  })
})
