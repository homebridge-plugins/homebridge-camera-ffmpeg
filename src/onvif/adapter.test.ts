import type { ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { OnvifConnection, OnvifStep } from './client.js'
import type { FakeDevice, FakeDeviceOptions } from './fakeDevice.test.helper.js'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { monitorEventLoopDelay } from 'node:perf_hooks'

import { afterEach, describe, expect, it } from 'vitest'

import { onvifClient } from './adapter.js'
import { CLOCK_NOTICE_MS, deviceServiceAddress, OnvifFailure } from './client.js'
import { MAIN_H264, MAIN_H265, startFakeDevice, SUB_H264, SUB_H265 } from './fakeDevice.test.helper.js'

// A password no message, answer or error may ever show.
const PASSWORD = 'S3ntinel-pw'

const started: Array<{ close: () => Promise<void> }> = []
const open: Array<OnvifConnection> = []

afterEach(async () => {
  await Promise.all(open.splice(0).map(connection => connection.close()))
  await Promise.all(started.splice(0).map(device => device.close()))
})

async function device(options: FakeDeviceOptions = {}): Promise<FakeDevice> {
  const fake = await startFakeDevice({ password: PASSWORD, ...options })
  started.push(fake)
  return fake
}

async function signIn(fake: FakeDevice, password = PASSWORD, steps?: Array<OnvifStep>): Promise<OnvifConnection> {
  const connection = await onvifClient.connect({ address: fake.address, username: 'admin', password, timeout: 3000 }, step => steps?.push(step))
  open.push(connection)
  return connection
}

async function refusal(promise: Promise<unknown>): Promise<OnvifFailure> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(OnvifFailure)
  expect(JSON.stringify({ message: (error as Error).message, ...(error as object) })).not.toContain(PASSWORD)
  return error as OnvifFailure
}

describe('signing in', () => {
  it('signs in with a WS-UsernameToken, step by step, and reads the device and its streams', async () => {
    const fake = await device({ auth: 'ws', events: ['RuleEngine/CellMotionDetector/Motion'] })
    const steps: Array<OnvifStep> = []
    const connection = await signIn(fake, PASSWORD, steps)
    expect(steps).toEqual(['reached', 'signed-in', 'details', 'streams'])
    const { session } = connection
    expect(session.auth).toBe('ws-security')
    expect(session.device).toEqual({ manufacturer: 'Acme', model: 'Cam 1000', firmwareVersion: 'V5.7.3 build 230512', serialNumber: 'ACME0001', hardwareId: '88' })
    expect(session.services).toEqual({ media: true, media2: false, events: true })
    expect(session.profiles).toEqual([
      { token: 'Profile_1', name: 'mainStream', video: { codec: 'H264', width: 1920, height: 1080, fps: 25, kbps: 4096 }, audio: { codec: 'AAC', sampleRate: 16000 } },
      { token: 'Profile_2', name: 'subStream', video: { codec: 'H264', width: 640, height: 360, fps: 15, kbps: 512 }, audio: { codec: 'AAC', sampleRate: 16000 } },
    ])
    expect(Math.abs(session.clockOffsetMs!)).toBeLessThan(2000)
    expect(fake.requests.some(request => request.digest)).toBe(false)
    expect(JSON.stringify(session)).not.toContain(PASSWORD)
  })

  it('answers HTTP Digest when the camera asks for it, and then stops sending the token', async () => {
    const fake = await device({ auth: 'digest' })
    const connection = await signIn(fake)
    expect(connection.session.auth).toBe('digest')
    const firstDigest = fake.requests.findIndex(request => request.digest)
    expect(firstDigest).toBeGreaterThan(0)
    expect(fake.requests.slice(firstDigest + 1).filter(request => request.wsSecurity)).toEqual([])
    await connection.streamUri('Profile_1')
    expect(fake.requests.at(-1)).toMatchObject({ operation: 'GetStreamUri', digest: true, wsSecurity: false })
  })

  it('signs in with Digest alone when the camera refuses Digest beside a token', async () => {
    const fake = await device({ auth: 'digest-strict' })
    const connection = await signIn(fake)
    expect(connection.session.auth).toBe('digest')
    const answered = fake.requests.filter(request => request.answered && request.operation !== 'GetSystemDateAndTime')
    expect(answered.length).toBeGreaterThan(0)
    expect(answered.every(request => request.digest && !request.wsSecurity)).toBe(true)
  })

  it.each(['ws', 'digest', 'digest-strict'] as const)('says the camera refused a wrong password (%s), after trying both ways', async (auth) => {
    const fake = await device({ auth })
    const failure = await refusal(signIn(fake, 'wrong'))
    expect(failure.kind).toBe('auth')
    expect(failure.message).toBe('The camera refused the user name or password.')
    const tries = fake.requests.filter(request => request.operation === 'GetDeviceInformation')
    expect(tries.some(request => request.wsSecurity)).toBe(true)
    expect(tries.some(request => !request.wsSecurity)).toBe(true)
  })

  it('dates its token by the camera\'s clock, two hours off, and says how far off it is', async () => {
    const skew = (2 * 60 + 13) * 60_000
    const fake = await device({ auth: 'ws', clockSkewMs: skew })
    const connection = await signIn(fake)
    expect(Math.abs(connection.session.clockOffsetMs! - skew)).toBeLessThan(2000)
    expect(Math.abs(connection.session.clockOffsetMs!)).toBeGreaterThan(CLOCK_NOTICE_MS)
  })

  it('the pretend camera refuses a token dated by this computer\'s clock when its own is two hours off', async () => {
    // Without this, the test above would pass for a client that ignores the clock.
    const fake = await device({ auth: 'ws', clockSkewMs: 2 * 3600_000 })
    const nonce = randomBytes(16)
    const created = new Date().toISOString()
    const digest = createHash('sha1').update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(PASSWORD)])).digest('base64')
    const body = `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Header><Security><UsernameToken><Username>admin</Username><Password>${digest}</Password>`
      + `<Nonce>${nonce.toString('base64')}</Nonce><Created>${created}</Created></UsernameToken></Security></s:Header>`
      + `<s:Body><GetDeviceInformation xmlns="http://www.onvif.org/ver10/device/wsdl"/></s:Body></s:Envelope>`
    const response = await fetch(fake.address, { method: 'POST', body, headers: { 'Content-Type': 'application/soap+xml' } })
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('NotAuthorized')
  })

  it('reads the time with a password when the camera will not tell it without one', async () => {
    const fake = await device({ auth: 'ws', dateTimeNeedsAuth: true })
    const connection = await signIn(fake)
    expect(connection.session.device.model).toBe('Cam 1000')
  })

  it('reads a refusal written as gSOAP writes it, sent with HTTP 400, as TP-Link cameras do', async () => {
    const fake = await device({ auth: 'ws', gsoap: true })
    const failure = await refusal(signIn(fake, 'wrong'))
    expect(failure.kind).toBe('auth')
    const connection = await signIn(fake)
    expect(connection.session.device.model).toBe('Cam 1000')
    expect((await refusal(connection.streamUri('Nope'))).message).toBe('The camera refused the stream address (ter:InvalidArgVal/ter:NoProfile).')
  })

  it('signs in on this computer\'s clock when the camera will not tell its time', async () => {
    const fake = await device({ auth: 'ws', gsoap: true, dateTimeNeedsAuth: true })
    const connection = await signIn(fake)
    expect(connection.session.clockOffsetMs).toBeUndefined()
    expect(connection.session.device.model).toBe('Cam 1000')
  })

  it('signs in to a camera that asks for no password', async () => {
    const fake = await device({ auth: 'none' })
    const connection = await onvifClient.connect({ address: fake.address })
    open.push(connection)
    expect(connection.session.auth).toBe('none')
    expect(fake.requests.some(request => request.wsSecurity || request.digest)).toBe(false)
  })

  it('falls back to GetCapabilities on a camera without GetServices', async () => {
    const fake = await device({ noGetServices: true, events: ['VideoSource/MotionAlarm'] })
    const connection = await signIn(fake)
    expect(connection.session.services).toEqual({ media: true, media2: false, events: true })
    expect(fake.requests.map(request => request.operation)).toContain('GetCapabilities')
  })
})

describe('streams', () => {
  it('asks Media2 for the codec, so that an H.265 stream shows as one', async () => {
    const fake = await device({ media2: true, profiles: [MAIN_H264, SUB_H264, MAIN_H265] })
    const connection = await signIn(fake)
    expect(connection.session.services.media2).toBe(true)
    expect(connection.session.profiles.map(profile => `${profile.token} ${profile.video?.codec}`)).toEqual(['Profile_1 H264', 'Profile_2 H264', 'Profile_3 H265'])
    // Media1 does not know the H.265 profile, so its address comes from Media2.
    expect(await connection.streamUri('Profile_3')).toMatch(/^rtsp:\/\/127\.0\.0\.1:554\/Streaming\/Channels\/301/)
    expect(fake.requests.at(-1)?.path).toBe('/onvif/Media2')
    expect(await connection.streamUri('Profile_1')).toMatch(/\/Streaming\/Channels\/101/)
    expect(fake.requests.at(-1)?.path).toBe('/onvif/Media')
  })

  it('reads a camera that offers H.265 only', async () => {
    const fake = await device({ media2: true, media1: false, profiles: [MAIN_H265, SUB_H265] })
    const connection = await signIn(fake)
    expect(connection.session.profiles.map(profile => profile.video?.codec)).toEqual(['H265', 'H265'])
    expect(connection.session.profiles[1]!.audio).toBeUndefined()
    expect(await connection.streamUri('Profile_4')).toMatch(/\/Streaming\/Channels\/302/)
  })

  it('gives the stream address as the camera does, with no user name or password', async () => {
    const fake = await device({ snapshot: true })
    const connection = await signIn(fake)
    const uri = await connection.streamUri('Profile_1')
    expect(uri).toBe('rtsp://127.0.0.1:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1')
    expect(await connection.snapshotUri('Profile_1')).toBe('http://127.0.0.1/onvif/snapshot?channel=Profile_1')
  })

  it('has no picture address for a camera without one', async () => {
    const connection = await signIn(await device({ snapshot: false }))
    expect(await connection.snapshotUri('Profile_1')).toBeUndefined()
  })

  it('lists the event topics without their namespace prefixes', async () => {
    const connection = await signIn(await device({ events: ['RuleEngine/CellMotionDetector/Motion', 'RuleEngine/MyRuleDetector/Visitor', 'VideoSource/MotionAlarm'] }))
    expect((await connection.eventTopics()).sort()).toEqual(['RuleEngine/CellMotionDetector/Motion', 'RuleEngine/MyRuleDetector/Visitor', 'VideoSource/MotionAlarm'])
    const quiet = await signIn(await device())
    expect(await quiet.eventTopics()).toEqual([])
  })

  it('refuses a profile the camera does not have', async () => {
    const connection = await signIn(await device())
    expect((await refusal(connection.streamUri('Nope'))).kind).toBe('refused')
  })
})

describe('what goes wrong', () => {
  it('says when something answered, but not as an ONVIF device', async () => {
    const failure = await refusal(signIn(await device({ notOnvif: true })))
    expect(failure.kind).toBe('not-onvif')
    expect(failure.message).toMatch(/^127\.0\.0\.1:\d+ answered, but not as an ONVIF device\.$/)
  })

  it('says when nothing answers', async () => {
    const fake = await device()
    await fake.close()
    started.pop()
    const failure = await refusal(signIn(fake))
    expect(failure.kind).toBe('unreachable')
    expect(failure.message).toMatch(/^Nothing answered at 127\.0\.0\.1:\d+ \(ECONNREFUSED\)\.$/)
  })

  it('says when the camera takes too long', async () => {
    const server = createServer(() => {})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    started.push({ close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }) })
    const port = (server.address() as AddressInfo).port
    const failure = await refusal(onvifClient.connect({ address: `http://127.0.0.1:${port}/onvif/device_service`, username: 'admin', password: PASSWORD, timeout: 300 }))
    expect(failure.kind).toBe('timeout')
  })

  /** A server that answers every request as told, whatever it asks. */
  async function answering(answer: (response: ServerResponse) => void): Promise<string> {
    const server = createServer((request, response) => {
      request.resume()
      answer(response)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    started.push({ close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }) })
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/onvif/device_service`
  }

  it.each([['with its length', { 'Content-Length': '5000' }], ['in chunks', {}]])('says when an answer is cut off in the middle, sent %s', async (_how, headers) => {
    const address = await answering((response) => {
      response.writeHead(200, { 'Content-Type': 'application/soap+xml', ...headers })
      response.write('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>')
      setTimeout(() => response.destroy(), 20)
    })
    const failure = await refusal(onvifClient.connect({ address, timeout: 3000 }))
    expect(failure.kind).toBe('unreachable')
    expect(failure.message).toMatch(/^Nothing answered at 127\.0\.0\.1:\d+ \(ECONNRESET\)\.$/)
  })

  it('says when an answer stops in the middle', async () => {
    const address = await answering((response) => {
      response.writeHead(200, { 'Content-Type': 'application/soap+xml' })
      response.write('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>')
    })
    expect((await refusal(onvifClient.connect({ address, timeout: 300 }))).kind).toBe('timeout')
  })

  // Read by the package, this one takes about half a second, and four times as long at twice the size.
  it.each([['in one piece', 256 * 1024], ['in small pieces', 8]])('does not read an answer that only keeps Homebridge busy, sent %s', async (_how, piece) => {
    const flood = Buffer.from(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>${'&'.repeat(256 * 1024)};</s:Body></s:Envelope>`)
    const address = await answering((response) => {
      response.writeHead(200, { 'Content-Type': 'application/soap+xml' })
      for (let at = 0; at < Math.min(flood.length, piece * 2000); at += piece) {
        response.write(flood.subarray(at, at + piece))
      }
      response.end()
    })
    const block = monitorEventLoopDelay({ resolution: 5 })
    block.enable()
    const failure = await refusal(onvifClient.connect({ address, timeout: 3000 }))
    block.disable()
    expect(failure.kind).toBe('not-onvif')
    expect(block.max / 1e6).toBeLessThan(250)
  })

  it('reads an answer with many entities, and one with the few loose & that some cameras leave in their addresses', async () => {
    const fake = await device({ info: { Model: `Cam${' & more'.repeat(2000)}` } })
    expect((await signIn(fake)).session.device.model).toMatch(/^Cam(?: & more){2000}$/)

    const time = '<tt:Time><tt:Hour>1</tt:Hour><tt:Minute>2</tt:Minute><tt:Second>3</tt:Second></tt:Time><tt:Date><tt:Year>2026</tt:Year><tt:Month>1</tt:Month><tt:Day>2</tt:Day></tt:Date>'
    const address = await answering(response => response.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><s:Body><tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:DateTimeType>${'a=1&b=2'.repeat(200)}</tt:DateTimeType><tt:UTCDateTime>${time}</tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse></s:Body></s:Envelope>`))
    expect((await onvifClient.check(address, 3000)).clockOffsetMs).toBeDefined()
  })

  it('says a device with no video service has none', async () => {
    expect((await refusal(signIn(await device({ media1: false, media2: false })))).kind).toBe('no-video')
    expect((await refusal(signIn(await device({ noVideo: true })))).kind).toBe('no-video')
  })

  it('refuses an address that is not a web address', async () => {
    expect((await refusal(onvifClient.connect({ address: 'rtsp://192.0.2.1/' }))).kind).toBe('unreachable')
  })
})

describe('checking an address', () => {
  it('finds an ONVIF device and its clock without signing in', async () => {
    const fake = await device({ clockSkewMs: -600_000 })
    const { clockOffsetMs } = await onvifClient.check(fake.address)
    expect(Math.abs(clockOffsetMs! + 600_000)).toBeLessThan(2000)
    expect(fake.requests.every(request => !request.wsSecurity && !request.digest)).toBe(true)
  })

  it('counts a camera that wants a password even for its time', async () => {
    expect(await onvifClient.check((await device({ dateTimeNeedsAuth: true })).address)).toEqual({})
    expect(await onvifClient.check((await device({ dateTimeNeedsAuth: true, gsoap: true })).address)).toEqual({})
    expect(await onvifClient.check((await device({ auth: 'digest', dateTimeNeedsAuth: true })).address)).toEqual({})
  })

  it('does not count a web page', async () => {
    expect((await refusal(onvifClient.check((await device({ notOnvif: true })).address))).kind).toBe('not-onvif')
  })
})

describe('the device service address', () => {
  it('is at /onvif/device_service, with the port when it is not 80', () => {
    expect(deviceServiceAddress('192.168.1.21')).toBe('http://192.168.1.21/onvif/device_service')
    expect(deviceServiceAddress('192.168.1.21', 8000)).toBe('http://192.168.1.21:8000/onvif/device_service')
    expect(deviceServiceAddress('fe80::1', '80')).toBe('http://[fe80::1]/onvif/device_service')
  })
})

describe('events', () => {
  const MOTION = 'RuleEngine/CellMotionDetector/Motion'

  it.each(['ws', 'digest'] as const)('makes a pull point and reads its events, signed in with %s', async (auth) => {
    const fake = await device({ auth, events: [MOTION], maxPullPoints: 4 })
    const connection = await signIn(fake)
    expect(await connection.eventCapabilities()).toEqual({ maxPullPoints: 4 })

    const subscription = await connection.subscribe(600_000)
    expect(subscription.lifetimeMs).toBe(600_000)
    expect(fake.pullPoints()).toBe(1)
    fake.emit({ topic: MOTION, data: { IsMotion: 'true' } })
    const [message] = await subscription.pull(5000, 10)

    expect(message).toMatchObject({
      topic: `tns1:${MOTION}`,
      operation: 'Changed',
      source: [{ name: 'VideoSourceConfigurationToken', value: 'VideoSource_1' }],
      data: [{ name: 'IsMotion', value: 'true' }],
    })
    expect(Date.parse(message!.time!)).toBeGreaterThan(Date.now() - 60_000)
    expect(await subscription.renew(300_000)).toBe(300_000)
    await subscription.unsubscribe()
    expect(fake.pullPoints()).toBe(0)
    expect(fake.requests.filter(request => request.path.includes('Subscription')).every(request => request.answered)).toBe(true)
  })

  it('waits for news, and comes back empty when there is none', async () => {
    const fake = await device({ events: [MOTION] })
    const subscription = await (await signIn(fake)).subscribe(60_000)
    const pulled = subscription.pull(2000, 10)
    setTimeout(() => fake.emit({ topic: MOTION, data: { IsMotion: 'false' } }), 200)

    expect((await pulled).map(message => message.data[0]!.value)).toEqual(['false'])
    expect(await subscription.pull(1000, 10)).toEqual([])
  })

  it('stops a wait when told', async () => {
    const fake = await device({ events: [MOTION] })
    const subscription = await (await signIn(fake)).subscribe(60_000)
    const abort = new AbortController()
    const pulled = subscription.pull(20_000, 10, abort.signal)
    setTimeout(() => abort.abort(), 100)

    expect((await refusal(pulled)).kind).toBe('timeout')
  })

  it('says the connection broke when the camera cuts a wait short', async () => {
    const fake = await device({ events: [MOTION], cutPullsAfterMs: 300 })
    const subscription = await (await signIn(fake)).subscribe(60_000)

    expect((await refusal(subscription.pull(5000, 10))).kind).toBe('unreachable')
  })

  it('says so too when the camera had begun its answer, and when told to stop', async () => {
    const fake = await device({ events: [MOTION], cutPullsAfterMs: 300, pullHeadFirst: true })
    const subscription = await (await signIn(fake)).subscribe(60_000)
    expect((await refusal(subscription.pull(5000, 10))).kind).toBe('unreachable')

    const patient = await device({ events: [MOTION], pullHeadFirst: true })
    const second = await (await signIn(patient)).subscribe(60_000)
    const abort = new AbortController()
    const pulled = second.pull(20_000, 10, abort.signal)
    setTimeout(() => abort.abort(), 100)
    await refusal(pulled)
    const heard = second.pull(5000, 10)
    setTimeout(() => patient.emit({ topic: MOTION, data: { IsMotion: 'true' } }), 100)
    expect(await heard).toHaveLength(1)
  })

  it('keeps to the camera it signed in to, whatever host the pull point names', async () => {
    const fake = await device({ events: [MOTION], pullPointHost: 'elsewhere.invalid' })
    const subscription = await (await signIn(fake)).subscribe(60_000)
    fake.emit({ topic: MOTION, data: { IsMotion: 'true' } })
    expect(await subscription.pull(1000, 10)).toHaveLength(1)
    await subscription.synchronize()
    expect(await subscription.renew(60_000)).toBe(60_000)
    await subscription.unsubscribe()
    expect(fake.pullPoints()).toBe(0)
  })

  it('repeats the current states when asked', async () => {
    const fake = await device({ events: [MOTION] })
    fake.emit({ topic: MOTION, data: { IsMotion: 'true' } })
    const subscription = await (await signIn(fake)).subscribe(60_000)
    await subscription.synchronize()

    expect(await subscription.pull(1000, 10)).toMatchObject([{ operation: 'Initialized', data: [{ name: 'IsMotion', value: 'true' }] }])
  })

  it('is refused by a camera that forgot the pull point, as after a restart', async () => {
    const fake = await device({ events: [MOTION] })
    const subscription = await (await signIn(fake)).subscribe(60_000)
    fake.restart()

    expect((await refusal(subscription.pull(1000, 10))).kind).toBe('refused')
    expect((await refusal(subscription.renew(60_000))).kind).toBe('refused')
    await subscription.unsubscribe()
  })

  it('says when the camera allows no more pull points, and when it has no events', async () => {
    const fake = await device({ events: [MOTION], maxPullPoints: 1 })
    const connection = await signIn(fake)
    await connection.subscribe(60_000)
    expect((await refusal(connection.subscribe(60_000))).kind).toBe('refused')

    const plain = await signIn(await device())
    expect(await plain.eventCapabilities()).toEqual({})
    expect((await refusal(plain.subscribe(60_000))).kind).toBe('refused')
  })

  it('reads the lifetime the camera granted, on its own clock', async () => {
    const fake = await device({ events: [MOTION], clockSkewMs: 2 * 3600_000, grantedLifetimeMs: 120_000 })
    const subscription = await (await signIn(fake)).subscribe(600_000)

    expect(subscription.lifetimeMs).toBe(120_000)
  })
})
