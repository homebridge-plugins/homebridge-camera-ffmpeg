import type { OnvifClient } from './client.js'

import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { OnvifFailure } from './client.js'
import { checkAddress, isHost, parseProbeMatches, PROBE_TYPES, probeMessage, searchNetwork } from './discovery.js'
import { startFakeResponder } from './fakeDevice.test.helper.js'

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

/** A ProbeMatch for a pretend camera, answering the Probe with this MessageID. */
function probeMatch(messageId: string, id: string, xaddr: string, name = 'Pretend%20Camera'): string {
  return fixture('probematch-port-8000.xml')
    .replace('uuid:0a6dc791-2be6-4991-9af1-454778a1917a', messageId)
    .replace('uuid:2419d68a-2dd2-21b2-a205-ec71dbabcdef', id)
    .replace('http://192.168.1.24:8000/onvif/device_service', xaddr)
    .replace('onvif://www.onvif.org/name/Reolink', `onvif://www.onvif.org/name/${name}`)
}

const responders: Array<{ close: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(responders.splice(0).map(responder => responder.close()))
})

describe('the Probe', () => {
  it('asks for one type, with its own MessageID', () => {
    const probe = probeMessage('dn:NetworkVideoTransmitter', 'uuid:1234')
    expect(probe).toContain('<d:Types>dn:NetworkVideoTransmitter</d:Types>')
    expect(probe).toContain('<a:MessageID>uuid:1234</a:MessageID>')
    expect(probe).toContain('http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe<')
    expect(PROBE_TYPES).toEqual(['dn:NetworkVideoTransmitter', 'tds:Device'])
  })
})

describe('reading a ProbeMatch', () => {
  it('takes the address at the IP that answered, and the name and model from the scopes', () => {
    expect(parseProbeMatches(fixture('probematch-hikvision-style.xml'), '192.168.1.21')).toEqual([{
      id: 'urn:uuid:5f5a69c2-e0ae-504f-829b-00a1b2c3d4e5',
      address: 'http://192.168.1.21/onvif/device_service',
      addresses: ['http://[fe80::c256:e3ff:fea1:b2c3]/onvif/device_service', 'http://192.168.1.21/onvif/device_service'],
      host: '192.168.1.21',
      name: 'HIKVISION DS-2CD2143G2-I',
      hardware: 'DS-2CD2143G2-I',
    }])
  })

  it('reads one laid out over lines, with a port of its own', () => {
    expect(parseProbeMatches(fixture('probematch-port-8000.xml'), '192.168.1.24')).toEqual([{
      id: 'uuid:2419d68a-2dd2-21b2-a205-ec71dbabcdef',
      address: 'http://192.168.1.24:8000/onvif/device_service',
      addresses: ['http://192.168.1.24:8000/onvif/device_service'],
      host: '192.168.1.24',
      name: 'Reolink',
      hardware: 'RLC-410W',
    }])
  })

  it('reads one with no scopes, and decodes the address', () => {
    expect(parseProbeMatches(fixture('probematch-nvr-no-scopes.xml'), '10.0.0.30')).toEqual([{
      id: 'urn:uuid:00000000-0000-1000-8000-0012345678ab',
      address: 'http://10.0.0.30:80/onvif/device_service?vendor=a&b=c',
      addresses: ['http://10.0.0.30:80/onvif/device_service?vendor=a&b=c'],
      host: '10.0.0.30',
    }])
  })

  it('takes nothing from a Probe, a DTD, or a match with no address', () => {
    expect(parseProbeMatches(probeMessage('tds:Device', 'uuid:1'), '10.0.0.1')).toEqual([])
    expect(parseProbeMatches(`<!DOCTYPE x [<!ENTITY a "b">]>${fixture('probematch-port-8000.xml')}`, '10.0.0.1')).toEqual([])
    expect(parseProbeMatches(fixture('probematch-port-8000.xml').replace(/<d:XAddrs>.*<\/d:XAddrs>/, ''), '10.0.0.1')).toEqual([])
    expect(parseProbeMatches('not xml', '10.0.0.1')).toEqual([])
  })
})

describe('searching the network', () => {
  it('sends both Probe types twice, and lists a camera that answers both once', async () => {
    const responder = await startFakeResponder([messageId => probeMatch(messageId, 'urn:uuid:cam-1', 'http://127.0.0.1:8080/onvif/device_service')])
    responders.push(responder)
    const onDevice = vi.fn()
    const result = await searchNetwork({ target: { address: '127.0.0.1', port: responder.port }, interfaces: ['127.0.0.1'], duration: 400, resendAfter: 50, onDevice })
    expect(responder.probes).toHaveLength(4)
    expect(responder.probes.filter(probe => probe.includes('dn:NetworkVideoTransmitter</d:Types>'))).toHaveLength(2)
    expect(result.interfaces).toBe(1)
    expect(result.devices).toEqual([{ id: 'urn:uuid:cam-1', address: 'http://127.0.0.1:8080/onvif/device_service', addresses: ['http://127.0.0.1:8080/onvif/device_service'], host: '127.0.0.1', name: 'Pretend Camera', hardware: 'RLC-410W' }])
    expect(onDevice).toHaveBeenCalledTimes(1)
  })

  it('finds a camera whose answer to the first Probes was lost', async () => {
    let probes = 0
    const responder = await startFakeResponder([messageId => ++probes > 2 ? probeMatch(messageId, 'urn:uuid:late', 'http://127.0.0.1/onvif/device_service') : undefined])
    responders.push(responder)
    const result = await searchNetwork({ target: { address: '127.0.0.1', port: responder.port }, interfaces: ['127.0.0.1'], duration: 400, resendAfter: 50 })
    expect(result.devices.map(device => device.id)).toEqual(['urn:uuid:late'])
  })

  it('lists two cameras, and a camera that answers only one type', async () => {
    const responder = await startFakeResponder([
      (messageId, probe) => probe.includes('dn:NetworkVideoTransmitter</d:Types>') ? probeMatch(messageId, 'urn:uuid:a', 'http://127.0.0.1:81/onvif/device_service', 'A') : undefined,
      messageId => probeMatch(messageId, 'urn:uuid:b', 'http://127.0.0.1:82/onvif/device_service', 'B'),
    ])
    responders.push(responder)
    const result = await searchNetwork({ target: { address: '127.0.0.1', port: responder.port }, interfaces: ['127.0.0.1'], duration: 400, resendAfter: 50 })
    expect(result.devices.map(device => device.name).sort()).toEqual(['A', 'B'])
  })

  it('stops when asked', async () => {
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 50)
    await searchNetwork({ target: { address: '127.0.0.1', port: 9 }, interfaces: ['127.0.0.1'], duration: 4000, signal: controller.signal })
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('says when there is no interface to search on', async () => {
    expect(await searchNetwork({ interfaces: [] })).toEqual({ devices: [], interfaces: 0 })
  })

  it('goes out on the multicast address by default, from every interface but loopback', async () => {
    const { DISCOVERY_TARGET, ipv4Interfaces, SEARCH_MS } = await import('./discovery.js')
    expect(DISCOVERY_TARGET).toEqual({ address: '239.255.255.250', port: 3702 })
    expect(SEARCH_MS).toBe(4000)
    expect(ipv4Interfaces()).not.toContain('127.0.0.1')
  })
})

describe('checking a typed address', () => {
  const client = (answers: Record<string, { clockOffsetMs?: number } | OnvifFailure>): OnvifClient & { asked: Array<string> } => {
    const asked: Array<string> = []
    return {
      asked,
      check: async (address) => {
        asked.push(address)
        const answer = answers[address] ?? new OnvifFailure('unreachable', `Nothing answered at ${new URL(address).host}.`)
        if (answer instanceof OnvifFailure) {
          throw answer
        }
        return answer
      },
      connect: async () => {
        throw new Error('not used')
      },
    }
  }

  it('tries the usual ports for an address typed without one, and takes the first that answers', async () => {
    const fake = client({ 'http://192.168.1.50:8000/onvif/device_service': { clockOffsetMs: 5 }, 'http://192.168.1.50:2020/onvif/device_service': {} })
    expect(await checkAddress(fake, '192.168.1.50')).toEqual({ address: 'http://192.168.1.50:8000/onvif/device_service', clockOffsetMs: 5 })
    expect(fake.asked).toEqual([80, 8000, 8080, 2020].map(port => `http://192.168.1.50${port === 80 ? '' : `:${port}`}/onvif/device_service`))
  })

  it('tries only the port given', async () => {
    const fake = client({ 'http://cam.local:8899/onvif/device_service': {} })
    expect(await checkAddress(fake, 'cam.local', 8899)).toEqual({ address: 'http://cam.local:8899/onvif/device_service' })
    expect(fake.asked).toHaveLength(1)
  })

  it('says something answered, but not as ONVIF, before saying nothing answered', async () => {
    const fake = client({ 'http://192.168.1.50/onvif/device_service': new OnvifFailure('not-onvif', '192.168.1.50 answered, but not as an ONVIF device.') })
    await expect(checkAddress(fake, '192.168.1.50')).rejects.toMatchObject({ kind: 'not-onvif' })
    await expect(checkAddress(client({}), '192.168.1.51')).rejects.toMatchObject({ kind: 'unreachable' })
  })

  it('refuses what is not a host', async () => {
    expect(isHost('192.168.1.50')).toBe(true)
    expect(isHost('fe80::1')).toBe(true)
    expect(isHost('[fe80::1]')).toBe(true)
    expect(isHost('cam-1.local')).toBe(true)
    expect(isHost('http://192.168.1.50')).toBe(false)
    expect(isHost('192.168.1.50/onvif')).toBe(false)
    expect(isHost('a b')).toBe(false)
    expect(isHost('')).toBe(false)
    await expect(checkAddress(client({}), 'rtsp://x')).rejects.toMatchObject({ kind: 'unreachable' })
  })
})
