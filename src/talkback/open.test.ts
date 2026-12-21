// From a camera's settings to its speaker: each type, through the resolver the plugin uses, to a
// pretend camera on 127.0.0.1, with the sign-in from the stream address.
import type { TalkbackSink } from './sink.js'

import { Buffer } from 'node:buffer'

import { afterEach, describe, expect, it } from 'vitest'

import { talkbackRoute } from '../config/talkback.js'
import { startFakeRtspServer } from '../onvif/fakeRtspServer.test.helper.js'
import { startFakeHikvision } from './fakeHikvision.test.helper.js'
import { startFakeMultitrans, startFakeStreamd } from './fakeTplink.test.helper.js'
import { openTalkback } from './open.js'

const PASSWORD = 'S3cr@t-hunter2'
// PASSWORD as older TP-Link firmware obscures it (see tplink.test.ts).
const OBSCURED = 'L14RL89oz31VM8K'

let cameras: Array<{ close: () => Promise<void> }> = []
let sinks: Array<TalkbackSink> = []

afterEach(async () => {
  await Promise.all(sinks.map(sink => sink.close()))
  await Promise.all(cameras.map(camera => camera.close()))
  cameras = []
  sinks = []
})

async function until(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 10_000 && !check(); turn++) {
    await new Promise(resolve => setImmediate(resolve))
  }
  expect(check()).toBe(true)
}

/** Opens the speaker of a camera with these settings, as the plugin would. */
async function open(videoConfig: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<TalkbackSink> {
  const route = talkbackRoute({ name: 'Cam', videoConfig, ...more })
  expect(route.way).toBe('built-in')
  const sink = await openTalkback((route as Extract<typeof route, { way: 'built-in' }>).target)
  sinks.push(sink)
  return sink
}

const signIn = `admin:${encodeURIComponent(PASSWORD)}`

describe('opening the speaker from a camera\'s settings', () => {
  it('onvif: the backchannel of the stream address, signed in with its user name and password', async () => {
    const camera = await startFakeRtspServer({ auth: 'digest', username: 'admin', password: PASSWORD, path: 'Streaming/Channels/101' })
    cameras.push(camera)
    const sink = await open({ source: `-rtsp_transport tcp -i rtsp://${signIn}@127.0.0.1:${camera.port}/Streaming/Channels/101`, talkback: { type: 'onvif' } })
    expect(sink.codec).toBe('PCMU')
    sink.write(Buffer.alloc(320, 0x7F))
    await camera.received(2)
    expect(camera.requests.map(request => request.method).slice(-3)).toEqual(['DESCRIBE', 'SETUP', 'PLAY'])
    expect(camera.requests.every(request => !request.url.includes(PASSWORD))).toBe(true)
  })

  it('onvif: with the ONVIF link\'s sign-in, for a stream address without one', async () => {
    const camera = await startFakeRtspServer({ auth: 'digest', username: 'onvif', password: PASSWORD })
    cameras.push(camera)
    const onvif = { address: 'http://127.0.0.1/onvif/device_service', username: 'onvif', password: PASSWORD }
    const sink = await open({ source: `-i ${camera.url}`, talkback: { type: 'onvif' } }, { onvif })
    sink.write(Buffer.alloc(160))
    await camera.received(1)
  })

  it('tplink: MULTITRANS at the stream address\'s RTSP port', async () => {
    const camera = await startFakeMultitrans({ password: PASSWORD })
    cameras.push(camera)
    const sink = await open({ source: `-i rtsp://${signIn}@127.0.0.1:${camera.port}/stream1`, talkback: { type: 'tplink' } })
    expect(sink.codec).toBe('PCMA')
    sink.write(Buffer.alloc(320, 0xD5))
    await until(() => camera.packets.length === 2)
  })

  it('tplink-streamd: older firmware, at the port it is given', async () => {
    const camera = await startFakeStreamd({ obscuredPassword: OBSCURED })
    cameras.push(camera)
    const sink = await open({ source: `-i rtsp://${signIn}@127.0.0.1/stream1`, talkback: { type: 'tplink-streamd', port: camera.port } })
    expect(sink.codec).toBe('PCMA')
    sink.write(Buffer.alloc(160, 0xD5))
    await until(() => camera.parts.length >= 3)
  })

  it('hikvision: ISAPI at the port and with the sign-in it is given, in place of a relay\'s', async () => {
    const camera = await startFakeHikvision({ password: PASSWORD, codec: 'G.711alaw' })
    cameras.push(camera)
    const sink = await open({
      source: '-i rtsp://relay:relay-pass@192.0.2.50:8554/porch',
      talkback: { type: 'hikvision', host: '127.0.0.1', port: camera.port, username: 'admin', password: PASSWORD },
    })
    expect(sink.codec).toBe('PCMA')
    sink.write(Buffer.alloc(320, 0xD5))
    await camera.until(() => (camera.audio[0]?.length ?? 0) >= 320)
    expect(camera.requests[0]!.path).toBe('/ISAPI/System/TwoWayAudio/channels/1')
    await sink.close()
    expect(camera.requests.at(-1)!.path).toBe('/ISAPI/System/TwoWayAudio/channels/1/close')
  })
})
