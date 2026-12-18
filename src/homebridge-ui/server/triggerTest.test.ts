// Every server here runs on 127.0.0.1 inside the test: a stand-in for the plugin's HTTP server,
// and a small MQTT broker.
import type { IncomingHttpHeaders, Server } from 'node:http'

import type { TestBroker } from '../../mqttBroker.test.helper.js'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { closedPort, silentListener, startBroker } from '../../mqttBroker.test.helper.js'
import { mqttMessage, savedPort, testTrigger, triggerOf } from './triggerTest.js'

const TOKEN = 'http-sentinel-token-5521'
const PASSWORD = 'mqtt-sentinel-pass-8812'

describe('test events for the running plugin', () => {
  let folder: string
  let file: string
  const save = (block: Record<string, unknown>): void => {
    writeFileSync(file, JSON.stringify({ bridge: {}, platforms: [{ platform: 'Other' }, { platform: 'Camera-ffmpeg', ...block }] }))
  }
  const options = (): { configPath: () => string } => ({ configPath: () => file })

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'trigger-test-'))
    file = join(folder, 'config.json')
  })

  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  describe('over HTTP', () => {
    let server: Server
    let port: number
    const seen: Array<{ url?: string, headers: IncomingHttpHeaders }> = []
    let reply = { status: 200, body: { error: false, message: 'Motion switched on.' } as unknown }

    beforeAll(async () => {
      server = createServer((request, response) => {
        seen.push({ url: request.url, headers: request.headers })
        response.writeHead(reply.status, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(reply.body))
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      port = (server.address() as { port: number }).port
    })

    afterEach(() => {
      seen.length = 0
    })

    afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))

    it('asks the plugin on this computer, with the token in a header', async () => {
      save({ porthttp: port, tokenhttp: TOKEN, cameras: [{ name: 'Front Door & Co', motion: true }] })
      const answer = await testTrigger({ name: 'Front Door & Co', kind: 'motion' }, options())
      expect(answer).toEqual({ ok: true, via: 'http', message: 'Motion switched on.' })
      expect(seen).toHaveLength(1)
      expect(seen[0].url).toBe('/motion?Front%20Door%20%26%20Co')
      expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`)
      expect(seen[0].headers.host).toBe(`127.0.0.1:${port}`)
      expect(JSON.stringify(answer)).not.toContain(TOKEN)
    })

    it('rings the doorbell, without a token when none is saved, and with the port as text', async () => {
      reply = { status: 200, body: { error: false, message: 'Doorbell switched on.' } }
      save({ porthttp: String(port), cameras: [{ name: 'Porch', doorbell: true }] })
      expect(await testTrigger({ name: 'Porch', kind: 'doorbell' }, options())).toEqual({ ok: true, via: 'http', message: 'Doorbell switched on.' })
      expect(seen[0].url).toBe('/doorbell?Porch')
      expect(seen[0].headers.authorization).toBeUndefined()
    })

    it('says what the plugin answered when it turned the event down', async () => {
      save({ porthttp: port, tokenhttp: TOKEN, cameras: [{ name: 'Porch' }] })
      reply = { status: 401, body: { error: true, message: 'Missing or wrong token.' } }
      expect(await testTrigger({ name: 'Porch', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'token', port })
      reply = { status: 403, body: { error: true, message: 'Requests must be sent to localhost.' } }
      expect(await testTrigger({ name: 'Porch', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'forbidden', port })
      reply = { status: 500, body: { error: true, message: 'Camera "Porch" not found.' } }
      expect(await testTrigger({ name: 'Porch', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'plugin', port, message: 'Camera "Porch" not found.' })
      reply = { status: 502, body: 'gateway' }
      expect(await testTrigger({ name: 'Porch', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'other', port, message: 'HTTP 502' })
    })

    it('says when nothing listens on the port, or nothing answers in time', async () => {
      const closed = await closedPort()
      save({ porthttp: closed, cameras: [{ name: 'Porch' }] })
      expect(await testTrigger({ name: 'Porch', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'not-running', port: closed })
      const silent = await silentListener()
      try {
        save({ porthttp: silent.port, cameras: [{ name: 'Porch' }] })
        expect(await testTrigger({ name: 'Porch', kind: 'motion' }, { ...options(), httpTimeoutMs: 300 })).toEqual({ ok: false, kind: 'timeout', port: silent.port })
      } finally {
        await silent.close()
      }
    })
  })

  describe('over MQTT', () => {
    let broker: TestBroker

    beforeAll(async () => {
      broker = await startBroker({ username: 'homebridge', password: PASSWORD })
    })

    afterEach(() => {
      broker.published.length = 0
    })

    afterAll(() => broker.close())

    const mqttBlock = (camera: Record<string, unknown>, password = PASSWORD): Record<string, unknown> =>
      ({ mqtt: '127.0.0.1', portmqtt: broker.port, usermqtt: 'homebridge', passmqtt: password, cameras: [camera] })

    it('publishes the camera\'s message on its topic', async () => {
      save(mqttBlock({ name: 'Garage', motion: true, mqtt: { motionTopic: 'garage/motion', motionMessage: 'ON' } }))
      const answer = await testTrigger({ name: 'Garage', kind: 'motion' }, options())
      expect(answer).toEqual({ ok: true, via: 'mqtt', host: `127.0.0.1:${broker.port}`, topic: 'garage/motion' })
      expect(broker.published).toEqual([{ topic: 'garage/motion', payload: 'ON', qos: 1 }])
    })

    it('publishes the camera\'s name when no message is set, and one a pattern finds', async () => {
      save(mqttBlock({ name: 'Garage', mqtt: { doorbellTopic: 'garage/ring', doorbellMessageRegExp: 'ara' } }))
      expect(await testTrigger({ name: 'Garage', kind: 'doorbell' }, options())).toMatchObject({ ok: true, topic: 'garage/ring' })
      expect(broker.published).toEqual([{ topic: 'garage/ring', payload: 'Garage', qos: 1 }])
    })

    it('sends nothing for a pattern the message does not match, or an event without a topic', async () => {
      save(mqttBlock({ name: 'Garage', mqtt: { motionTopic: 'garage/motion', motionMessageRegExp: '^person$' } }))
      expect(await testTrigger({ name: 'Garage', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'pattern-only' })
      expect(await testTrigger({ name: 'Garage', kind: 'doorbell' }, options())).toEqual({ ok: false, kind: 'no-channel' })
      expect(broker.published).toEqual([])
    })

    it('says the broker turned down the sign-in, without the password', async () => {
      save(mqttBlock({ name: 'Garage', mqtt: { motionTopic: 'garage/motion' } }, 'wrong-sentinel-pass'))
      const answer = await testTrigger({ name: 'Garage', kind: 'motion' }, options())
      expect(answer).toEqual({ ok: false, kind: 'mqtt', mqtt: { ok: false, host: `127.0.0.1:${broker.port}`, kind: 'auth' } })
      expect(JSON.stringify(answer)).not.toContain('sentinel')
    })

    it('prefers HTTP when both are on', async () => {
      const closed = await closedPort()
      save({ ...mqttBlock({ name: 'Garage', mqtt: { motionTopic: 'garage/motion' } }), porthttp: closed })
      expect(await testTrigger({ name: 'Garage', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'not-running', port: closed })
      expect(broker.published).toEqual([])
    })
  })

  it('needs the camera in the saved config, and a way to reach the plugin', async () => {
    save({ cameras: [{ name: 'Porch' }] })
    expect(await testTrigger({ name: 'Porch', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'no-channel' })
    expect(await testTrigger({ name: 'New Camera', kind: 'motion' }, options())).toEqual({ ok: false, kind: 'no-camera' })
    expect(await testTrigger({ name: 'Porch', kind: 'motion' }, { configPath: () => join(folder, 'missing.json') })).toEqual({ ok: false, kind: 'no-camera' })
    expect(await testTrigger({ name: 'Porch', kind: 'reset' }, options())).toEqual({ ok: false, kind: 'no-camera' })
  })

  it('takes only a camera name and an event', () => {
    expect(triggerOf({ name: 'Porch', kind: 'doorbell', port: 80 })).toEqual({ name: 'Porch', kind: 'doorbell' })
    for (const body of [undefined, 'Porch', { name: '', kind: 'motion' }, { name: 7, kind: 'motion' }, { name: 'x'.repeat(300), kind: 'motion' }, { name: 'Porch', kind: 'motion/reset' }]) {
      expect(triggerOf(body)).toBeUndefined()
    }
    expect([8080, '8080', ' 8080 ', 0, '', '80a', 70_000, true].map(porthttp => savedPort({ porthttp }))).toEqual([8080, 8080, 8080, undefined, undefined, undefined, undefined, undefined])
    expect(mqttMessage({ name: 'Porch', mqtt: { motionTopic: 't', motionMessageRegExp: '(' } }, 'motion')).toEqual({ topic: 't', message: 'Porch' })
  })
})
