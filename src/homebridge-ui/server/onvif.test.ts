import type { FakeDevice } from '../../onvif/fakeDevice.test.helper.js'
import type { OnvifEvent } from '../protocol.js'

import { afterEach, describe, expect, it } from 'vitest'

import { onvifClient } from '../../onvif/adapter.js'
import { searchNetwork } from '../../onvif/discovery.js'
import { MAIN_H264, MAIN_H265, startFakeDevice, startFakeResponder, SUB_H264 } from '../../onvif/fakeDevice.test.helper.js'
import { OnvifService, withoutUserInfo } from './onvif.js'

// A password no answer, event or error may ever show.
const PASSWORD = 'S3ntinel-pw'

const started: Array<{ close: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(started.splice(0).map(device => device.close()))
})

async function device(options: Parameters<typeof startFakeDevice>[0] = {}): Promise<FakeDevice> {
  const fake = await startFakeDevice({ password: PASSWORD, ...options })
  started.push(fake)
  return fake
}

function service(search = searchNetwork): { onvif: OnvifService, events: Array<OnvifEvent> } {
  const events: Array<OnvifEvent> = []
  return { onvif: new OnvifService({ client: onvifClient, search, send: event => events.push(event) }), events }
}

/** Everything the page would get, as text. */
function seen(...parts: Array<unknown>): string {
  return JSON.stringify(parts)
}

describe('the ONVIF requests', () => {
  it('sign in, step by step, and hand back the camera\'s details, streams and topics', async () => {
    const fake = await device({ auth: 'digest', media2: true, profiles: [MAIN_H264, SUB_H264, MAIN_H265], events: ['RuleEngine/MyRuleDetector/Visitor'] })
    const { onvif, events } = service()
    const answer = await onvif.connect({ ticket: 't1', address: fake.address, username: 'admin', password: PASSWORD })
    expect(answer.ok).toBe(true)
    if (!answer.ok) {
      return
    }
    expect(answer.session.device.model).toBe('Cam 1000')
    expect(answer.session.profiles.map(profile => profile.video?.codec)).toEqual(['H264', 'H264', 'H265'])
    expect(answer.eventTopics).toEqual(['RuleEngine/MyRuleDetector/Visitor'])
    expect(events).toEqual(['reached', 'signed-in', 'details', 'streams'].map(step => ({ ticket: 't1', t: 'step', step })))
    expect(seen(answer, events)).not.toContain(PASSWORD)
  })

  it('give the stream and snapshot addresses as the camera does, without a user name or password', async () => {
    const fake = await device({ snapshot: true })
    const { onvif } = service()
    const answer = await onvif.addresses({ address: fake.address, username: 'admin', password: PASSWORD, profiles: ['Profile_1', 'Profile_2'], snapshot: 'Profile_1' })
    expect(answer).toEqual({
      ok: true,
      streams: {
        Profile_1: 'rtsp://127.0.0.1:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1',
        Profile_2: 'rtsp://127.0.0.1:554/Streaming/Channels/102?transportmode=unicast&profile=Profile_2',
      },
      snapshot: 'http://127.0.0.1/onvif/snapshot?channel=Profile_1',
    })
  })

  it('give the snapshot address at the host the camera was reached at, and none its readers could take for another', async () => {
    const moved = await device({ snapshot: true, reportedHost: '10.0.0.5' })
    const { onvif } = service()
    expect(await onvif.addresses({ address: moved.address, username: 'admin', password: PASSWORD, profiles: ['Profile_1'], snapshot: 'Profile_1' })).toMatchObject({ snapshot: 'http://127.0.0.1/onvif/snapshot?channel=Profile_1' })
    await moved.close()
    const tricky = await device({ snapshot: true, reportedHost: '127.0.0.1\\@evil.invalid' })
    const answer = await onvif.addresses({ address: tricky.address, username: 'admin', password: PASSWORD, profiles: ['Profile_1'], snapshot: 'Profile_1' })
    expect(answer).toMatchObject({ ok: true, unusableSnapshot: true })
    expect(answer).not.toHaveProperty('snapshot')
  })

  it('say why, in words of their own, with no password in them', async () => {
    const fake = await device({ auth: 'ws' })
    const { onvif, events } = service()
    const wrong = await onvif.connect({ ticket: 't2', address: fake.address, username: 'admin', password: `${PASSWORD}x` })
    expect(wrong).toEqual({ ok: false, error: { kind: 'auth', message: 'The camera refused the user name or password.' } })
    expect(events.map(event => event.t === 'step' && event.step)).toEqual(['reached'])
    const addresses = await onvif.addresses({ address: fake.address, username: 'admin', password: PASSWORD, profiles: ['Nope'] })
    expect(addresses).toEqual({ ok: false, error: { kind: 'refused', message: expect.stringMatching(/^The camera refused the stream address/) } })
    expect(seen(wrong, addresses, events)).not.toContain(PASSWORD)
  })

  it('refuse what they do not understand, without throwing', async () => {
    const { onvif } = service()
    for (const body of [undefined, null, 'x', [], {}, { ticket: 't' }, { ticket: 't', address: 'rtsp://x/' }, { ticket: 't', address: 'http://x/', username: 5 }]) {
      expect(await onvif.connect(body)).toMatchObject({ ok: false, error: { kind: 'unknown' } })
    }
    expect(await onvif.addresses({ address: 'http://127.0.0.1:9/', profiles: [] })).toMatchObject({ ok: false })
    expect(await onvif.addresses({ address: 'http://127.0.0.1:9/', profiles: [1] })).toMatchObject({ ok: false })
    expect(await onvif.check({ host: 'a b' })).toMatchObject({ ok: false, error: { message: 'Enter an IP address or host name, such as 192.168.1.50.' } })
    expect(await onvif.check({ host: '192.168.1.5', port: 70000 })).toMatchObject({ ok: false, error: { message: 'The port is a number from 1 to 65535.' } })
    expect(await onvif.search({})).toMatchObject({ ok: false })
  })

  it('check a typed address at the port given', async () => {
    const fake = await device()
    const { onvif } = service()
    expect(await onvif.check({ host: '127.0.0.1', port: fake.port })).toMatchObject({ ok: true, address: fake.address })
  })

  it('search, sending each camera as it answers', async () => {
    const responder = await startFakeResponder([(messageId) => {
      return `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"><s:Header><a:RelatesTo>${messageId}</a:RelatesTo></s:Header>`
        + '<s:Body><d:ProbeMatches><d:ProbeMatch><a:EndpointReference><a:Address>urn:uuid:one</a:Address></a:EndpointReference><d:Types>dn:NetworkVideoTransmitter</d:Types>'
        + '<d:Scopes>onvif://www.onvif.org/name/Porch</d:Scopes><d:XAddrs>http://127.0.0.1/onvif/device_service</d:XAddrs></d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>'
    }])
    started.push(responder)
    const { onvif, events } = service(options => searchNetwork({ ...options, target: { address: '127.0.0.1', port: responder.port }, interfaces: ['127.0.0.1'], duration: 300, resendAfter: 50 }))
    const answer = await onvif.search({ ticket: 's1' })
    expect(answer).toMatchObject({ ok: true, interfaces: 1, devices: [{ id: 'urn:uuid:one', name: 'Porch' }] })
    expect(events).toMatchObject([{ ticket: 's1', t: 'found', device: { id: 'urn:uuid:one' } }])
  })

  it('stop a search when asked, and say when there is nowhere to search', async () => {
    const { onvif } = service(options => searchNetwork({ ...options, target: { address: '127.0.0.1', port: 9 }, interfaces: ['127.0.0.1'], duration: 5000 }))
    const begun = Date.now()
    const running = onvif.search({ ticket: 's2' })
    setTimeout(() => onvif.stopSearch(), 50)
    await running
    expect(Date.now() - begun).toBeLessThan(1000)
    const none = service(options => searchNetwork({ ...options, interfaces: [] }))
    expect(await none.onvif.search({ ticket: 's3' })).toEqual({ ok: false, error: { kind: 'unreachable', message: 'Homebridge has no network interface to search on.' } })
  })

  it('take a user name and password out of an address a camera gives', () => {
    expect(withoutUserInfo('rtsp://admin:pw@192.168.1.21:554/live')).toBe('rtsp://192.168.1.21:554/live')
    expect(withoutUserInfo('rtsp://192.168.1.21/live?a=b@c')).toBe('rtsp://192.168.1.21/live?a=b@c')
  })
})
