import { describe, expect, it, vi } from 'vitest'

import { defaultPort, streamAddress, TALKBACK_TYPES, talkbackFromTarget, talkbackRoute, targetAddress } from './talkback.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/talkback.ts loaded homebridge')
})

const SOURCE = '-rtsp_transport tcp -i rtsp://admin:hunter2@192.0.2.10:554/Streaming/Channels/101'

function camera(talkback: unknown, more: Record<string, unknown> = {}, source: unknown = SOURCE): unknown {
  const { videoConfig, ...rest } = more
  return { name: 'Cam', videoConfig: { source, talkback, ...(videoConfig as object) }, ...rest }
}

describe('the stream address talking back starts from', () => {
  it('is the address after -i, its user name and password decoded', () => {
    expect(streamAddress('-rtsp_transport tcp -re -i rtsp://ad%20min:p%40ss%3Aw0rd@192.0.2.10:8554/live?channel=1')).toEqual({
      scheme: 'rtsp',
      host: '192.0.2.10',
      port: 8554,
      username: 'ad min',
      password: 'p@ss:w0rd',
      rest: '/live?channel=1',
    })
  })

  it('takes the last @ as the end of the user info, as FFmpeg does', () => {
    expect(streamAddress('-i rtsp://admin:p@ss@192.0.2.10/live')).toMatchObject({ host: '192.0.2.10', username: 'admin', password: 'p@ss' })
  })

  it('keeps a password that is not percent-encoding as it is', () => {
    expect(streamAddress('-i rtsp://admin:100%25off%@192.0.2.10/live')).toMatchObject({ password: '100%25off%' })
  })

  it('reads an address with options the settings page does not know, IPv6 and no user info', () => {
    expect(streamAddress('-fflags +genpts -use_wallclock_as_timestamps 1 -i rtsp://[2001:db8::10]:554/ab')).toEqual({ scheme: 'rtsp', host: '2001:db8::10', port: 554, rest: '/ab' })
    expect(streamAddress('-i RTSP://camera.local/x')).toEqual({ scheme: 'rtsp', host: 'camera.local', rest: '/x' })
    expect(streamAddress('-i rtsp://admin@camera.local/x')).toEqual({ scheme: 'rtsp', host: 'camera.local', username: 'admin', password: undefined, rest: '/x' })
  })

  it('takes the first input that is an address, and none that is not', () => {
    expect(streamAddress('-f v4l2 -i /dev/video0 -i rtsp://192.0.2.11/sound')).toMatchObject({ host: '192.0.2.11' })
    expect(streamAddress('-f v4l2 -i /dev/video0')).toBeUndefined()
    expect(streamAddress('-i')).toBeUndefined()
    expect(streamAddress(undefined)).toBeUndefined()
    expect(streamAddress(42)).toBeUndefined()
  })
})

describe('the way a camera talks back', () => {
  it('is off without either setting, and for what the classic form writes', () => {
    expect(talkbackRoute(camera(undefined))).toEqual({ way: 'off' })
    for (const value of [false, null, '', {}, { https: false }, { type: '' }, { type: '  ', channel: 1 }]) {
      expect(talkbackRoute(camera(value)), JSON.stringify(value)).toEqual({ way: 'off' })
    }
    expect(talkbackRoute({})).toEqual({ way: 'off' })
    expect(talkbackRoute(null)).toEqual({ way: 'off' })
  })

  it('is FFmpeg output options when returnAudioTarget is set, which wins over talkback', () => {
    const options = '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.0.2.10:5656'
    expect(talkbackRoute(camera(undefined, { videoConfig: { returnAudioTarget: options } }))).toEqual({ way: 'ffmpeg', options, ignored: false })
    expect(talkbackRoute(camera({ type: 'hikvision' }, { videoConfig: { returnAudioTarget: options } }))).toEqual({ way: 'ffmpeg', options, ignored: true })
    expect(talkbackRoute(camera({ https: false }, { videoConfig: { returnAudioTarget: options } }))).toEqual({ way: 'ffmpeg', options, ignored: false })
    // An empty speaker output is no speaker output.
    expect(talkbackRoute(camera({ type: 'tplink' }, { videoConfig: { returnAudioTarget: ' ' } }))).toMatchObject({ way: 'built-in' })
  })

  it('says what is wrong with a talkback block it cannot use', () => {
    expect(talkbackRoute(camera('hikvision'))).toEqual({ way: 'unusable', problem: 'not-object' })
    expect(talkbackRoute(camera({ type: 'reolink' }))).toEqual({ way: 'unusable', problem: 'unknown-type', type: 'reolink' })
    expect(talkbackRoute(camera({ type: 'hikvision' }, {}, '-f v4l2 -i /dev/video0'))).toEqual({ way: 'unusable', problem: 'no-host', type: 'hikvision' })
    expect(talkbackRoute(camera({ type: 'onvif' }, {}, '-i http://192.0.2.10/video.mjpg'))).toEqual({ way: 'unusable', problem: 'not-rtsp', type: 'onvif' })
    expect(talkbackRoute(camera({ type: 'onvif', host: '192.0.2.10' }, {}, '-f v4l2 -i /dev/video0'))).toEqual({ way: 'unusable', problem: 'not-rtsp', type: 'onvif' })
  })

  it('talks to the stream address\'s host with its sign-in, on each type\'s port', () => {
    expect(talkbackRoute(camera({ type: 'hikvision' }))).toEqual({
      way: 'built-in',
      target: { type: 'hikvision', host: '192.0.2.10', port: 80, username: 'admin', password: 'hunter2', channel: 1, https: false, hostFrom: 'source', portFrom: 'default', signInFrom: 'source' },
    })
    expect(talkbackRoute(camera({ type: 'hikvision', https: true, channel: 2 }))).toMatchObject({ target: { port: 443, https: true, channel: 2 } })
    expect(talkbackRoute(camera({ type: 'tplink-streamd' }))).toMatchObject({ target: { type: 'tplink-streamd', host: '192.0.2.10', port: 8800, portFrom: 'default' } })
    // MULTITRANS and the backchannel ride the stream's RTSP service, at its port.
    expect(talkbackRoute(camera({ type: 'tplink' }, {}, '-i rtsp://admin:hunter2@192.0.2.10:8554/stream1'))).toMatchObject({ target: { type: 'tplink', port: 8554, portFrom: 'source' } })
    expect(talkbackRoute(camera({ type: 'tplink' }, {}, '-i rtsp://admin:hunter2@192.0.2.10/stream1'))).toMatchObject({ target: { port: 554, portFrom: 'default' } })
    expect(talkbackRoute(camera({ type: 'tplink' }, {}, '-i http://admin:hunter2@192.0.2.10:8080/video'))).toMatchObject({ target: { port: 554, portFrom: 'default' } })
    // But never a web stream's port for the others.
    expect(talkbackRoute(camera({ type: 'hikvision' }, {}, '-i rtsp://admin:hunter2@192.0.2.10:8554/x'))).toMatchObject({ target: { port: 80 } })
  })

  it('talks to an ONVIF camera at its stream address, with the sign-in apart from it', () => {
    expect(talkbackRoute(camera({ type: 'onvif' }))).toEqual({
      way: 'built-in',
      target: {
        type: 'onvif',
        host: '192.0.2.10',
        port: 554,
        url: 'rtsp://192.0.2.10:554/Streaming/Channels/101',
        username: 'admin',
        password: 'hunter2',
        hostFrom: 'source',
        portFrom: 'source',
        signInFrom: 'source',
      },
    })
    expect(talkbackRoute(camera({ type: 'onvif' }, {}, '-i rtsp://u%40x:p%3Aw@[2001:db8::10]/live?ch=1'))).toMatchObject({
      target: { host: '2001:db8::10', port: 554, url: 'rtsp://[2001:db8::10]/live?ch=1', username: 'u@x', password: 'p:w' },
    })
  })

  it('takes the ONVIF link\'s sign-in for a stream address that has none', () => {
    const onvif = { address: 'http://192.0.2.10/onvif/device_service', username: 'onvif', password: 's3cret' }
    expect(talkbackRoute(camera({ type: 'onvif' }, { onvif }, '-i rtsp://192.0.2.10/live'))).toMatchObject({ target: { username: 'onvif', password: 's3cret', signInFrom: 'onvif' } })
    // The address's own sign-in comes first.
    expect(talkbackRoute(camera({ type: 'onvif' }, { onvif }))).toMatchObject({ target: { username: 'admin', password: 'hunter2', signInFrom: 'source' } })
    // An onvif block without an address links nothing.
    expect(talkbackRoute(camera({ type: 'hikvision' }, { onvif: { events: false, username: 'onvif', password: 's3cret' } }, '-i rtsp://192.0.2.10/live'))).toMatchObject({ target: { signInFrom: 'none' } })
    const none = talkbackRoute(camera({ type: 'hikvision' }, {}, '-i rtsp://192.0.2.10/live'))
    expect(none.way === 'built-in' && [none.target.username, none.target.password]).toEqual([undefined, undefined])
  })

  it('takes the host, port and sign-in it is given in place of the stream address\'s', () => {
    const nvr = '-i rtsp://nvr:nvr-pass@192.0.2.50:8554/camera1'
    expect(talkbackRoute(camera({ type: 'hikvision', host: ' 192.0.2.10 ', port: 8080, username: 'admin', password: 'hunter2' }, {}, nvr))).toEqual({
      way: 'built-in',
      target: { type: 'hikvision', host: '192.0.2.10', port: 8080, username: 'admin', password: 'hunter2', channel: 1, https: false, hostFrom: 'override', portFrom: 'override', signInFrom: 'override' },
    })
    // A host of its own leaves the relay's port behind.
    expect(talkbackRoute(camera({ type: 'tplink', host: '192.0.2.10' }, {}, nvr))).toMatchObject({ target: { port: 554, portFrom: 'default' } })
    // Each part of the sign-in on its own.
    expect(talkbackRoute(camera({ type: 'tplink', password: 'other' }, {}, nvr))).toMatchObject({ target: { username: 'nvr', password: 'other', signInFrom: 'override' } })
    expect(talkbackRoute(camera({ type: 'tplink', username: 'viewer' }, {}, '-i rtsp://192.0.2.10/x'))).toMatchObject({ target: { username: 'viewer', password: '', signInFrom: 'override' } })
    // Text for a number, as hand-written configs have it; what is not one is left out.
    expect(talkbackRoute(camera({ type: 'hikvision', port: '8080', channel: '2' }))).toMatchObject({ target: { port: 8080, channel: 2 } })
    expect(talkbackRoute(camera({ type: 'hikvision', port: 'web', channel: 0, https: 'yes' }))).toMatchObject({ target: { port: 80, channel: 1, https: false } })
  })

  it('rewrites the ONVIF stream address for the host and port it is given', () => {
    const nvr = '-rtsp_transport tcp -i rtsp://nvr:nvr-pass@192.0.2.50:8554/camera1?subtype=0'
    expect(talkbackRoute(camera({ type: 'onvif', host: '192.0.2.10' }, {}, nvr))).toMatchObject({ target: { url: 'rtsp://192.0.2.10:554/camera1?subtype=0', port: 554, username: 'nvr', password: 'nvr-pass' } })
    expect(talkbackRoute(camera({ type: 'onvif', port: 10554 }))).toMatchObject({ target: { url: 'rtsp://192.0.2.10:10554/Streaming/Channels/101', port: 10554 } })
    expect(talkbackRoute(camera({ type: 'onvif', host: '2001:db8::10', username: 'a', password: 'b' }))).toMatchObject({ target: { url: 'rtsp://[2001:db8::10]:554/Streaming/Channels/101', username: 'a', password: 'b' } })
  })

  it('never puts the sign-in into an address', () => {
    for (const type of TALKBACK_TYPES) {
      const route = talkbackRoute(camera({ type }))
      expect(route.way, type).toBe('built-in')
      if (route.way === 'built-in') {
        expect(route.target.url ?? '', type).not.toContain('hunter2')
      }
    }
  })

  it('uses each type\'s own port by default', () => {
    expect(TALKBACK_TYPES.map(type => defaultPort(type))).toEqual([554, 554, 8800, 80])
    expect(defaultPort('hikvision', true)).toBe(443)
  })
})

describe('a speaker output that a script turned into talking to the camera', () => {
  const source = '-rtsp_transport tcp -i rtsp://admin:S3cr%40t@192.0.2.10:554/Streaming/Channels/101'
  const camera = (returnAudioTarget: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ name: 'Cam', videoConfig: { source, returnAudioTarget }, ...more })

  it('is the type alone when the address and sign-in are the stream address\'s', () => {
    expect(talkbackFromTarget(camera('-c:a pcm_mulaw -ar 8000 -ac 1 -f mulaw http://admin:S3cr%40t@192.0.2.10/ISAPI/System/TwoWayAudio/channels/1/audioData'))).toEqual({ type: 'hikvision' })
    expect(talkbackFromTarget(camera('-f alaw multitrans://admin:S3cr%40t@192.0.2.10:554'))).toEqual({ type: 'tplink' })
    expect(talkbackFromTarget(camera('-f alaw streamd://admin:S3cr%40t@192.0.2.10:8800'))).toEqual({ type: 'tplink-streamd' })
  })

  it('holds what differs: the host, port, sign-in, channel and https', () => {
    expect(talkbackFromTarget(camera('-f mulaw https://talker:other-pass@192.0.2.11:8443/ISAPI/System/TwoWayAudio/channels/2/audioData')))
      .toEqual({ type: 'hikvision', host: '192.0.2.11', port: 8443, username: 'talker', password: 'other-pass', channel: 2, https: true })
    expect(talkbackFromTarget(camera('-f alaw multitrans://admin:S3cr%40t@192.0.2.10:10554'))).toEqual({ type: 'tplink', port: 10554 })
    expect(talkbackFromTarget(camera('-f alaw multitrans://admin:another@192.0.2.10'))).toEqual({ type: 'tplink', password: 'another' })
  })

  it('takes the host from the script when the stream address has none', () => {
    const found = talkbackFromTarget({ name: 'Cam', videoConfig: { source: '-f v4l2 -i /dev/video0', returnAudioTarget: '-f alaw streamd://admin:pw@192.0.2.12:8800' } })
    expect(found).toEqual({ type: 'tplink-streamd', host: '192.0.2.12', username: 'admin', password: 'pw' })
  })

  it('is nothing for other speaker outputs', () => {
    expect(talkbackFromTarget(camera('-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.0.2.10:5656'))).toBeUndefined()
    expect(talkbackFromTarget(camera('-f mulaw http://192.0.2.10/cgi-bin/audio/transmit.cgi'))).toBeUndefined()
    expect(talkbackFromTarget({ name: 'Cam', videoConfig: { source } })).toBeUndefined()
    expect(talkbackFromTarget('x')).toBeUndefined()
  })

  it('says where a target talks, an IPv6 host in brackets', () => {
    const route = talkbackRoute({ name: 'Cam', videoConfig: { source: '-i rtsp://[fd00::5]:8554/live', talkback: { type: 'tplink' } } })
    expect(route.way === 'built-in' && targetAddress(route.target)).toBe('[fd00::5]:8554')
  })
})
