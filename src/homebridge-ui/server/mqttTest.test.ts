// Every broker here runs on 127.0.0.1 inside the test.
import type { TestBroker } from '../../mqttBroker.test.helper.js'

import { afterEach, describe, expect, it } from 'vitest'

import { closedPort, silentListener, startBroker } from '../../mqttBroker.test.helper.js'
import { mqttConnection } from '../../mqttConnection.js'
import { mqttFailure, mqttSettingsOf, testMqtt } from './mqttTest.js'

const PASSWORD = 'mqtt-sentinel-pass-7731'

describe('mQTT Test Connection', () => {
  let broker: TestBroker | undefined

  afterEach(async () => {
    await broker?.close()
    broker = undefined
  })

  it('connects as the plugin does, and says where', async () => {
    broker = await startBroker({ username: 'homebridge', password: PASSWORD })
    const answer = await testMqtt({ mqtt: '127.0.0.1', portmqtt: broker.port, usermqtt: 'homebridge', passmqtt: PASSWORD })
    expect(answer).toEqual({ ok: true, host: `127.0.0.1:${broker.port}` })
    expect(broker.signedIn).toEqual(['homebridge'])
    // Nothing is left on the broker.
    expect(broker.published).toEqual([])
  })

  it('says the broker refused the sign-in, without the password', async () => {
    broker = await startBroker({ username: 'homebridge', password: 'the-right-one' })
    const answer = await testMqtt({ mqtt: '127.0.0.1', portmqtt: String(broker.port), usermqtt: 'homebridge', passmqtt: PASSWORD })
    expect(answer).toEqual({ ok: false, host: `127.0.0.1:${broker.port}`, kind: 'auth' })
    expect(JSON.stringify(answer)).not.toContain(PASSWORD)
  })

  it('says when nothing listens, and when nothing answers in time', async () => {
    const port = await closedPort()
    expect(await testMqtt({ mqtt: '127.0.0.1', portmqtt: port })).toEqual({ ok: false, host: `127.0.0.1:${port}`, kind: 'refused' })
    const silent = await silentListener()
    try {
      expect(await testMqtt({ mqtt: '127.0.0.1', portmqtt: silent.port }, undefined, 300)).toEqual({ ok: false, host: `127.0.0.1:${silent.port}`, kind: 'timeout' })
    } finally {
      await silent.close()
    }
  })

  it('says TLS failed against a broker that does not speak it', async () => {
    broker = await startBroker()
    const answer = await testMqtt({ mqtt: '127.0.0.1', portmqtt: broker.port, tlsmqtt: true, usermqtt: 'homebridge', passmqtt: PASSWORD }, undefined, 2000)
    expect(answer).toMatchObject({ ok: false, host: `127.0.0.1:${broker.port}`, kind: 'tls' })
    expect(JSON.stringify(answer)).not.toContain(PASSWORD)
  })

  it('says a password needs a user name, which the MQTT library drops the connection over', async () => {
    broker = await startBroker()
    expect(await testMqtt({ mqtt: '127.0.0.1', portmqtt: broker.port, passmqtt: PASSWORD })).toEqual({ ok: false, host: `127.0.0.1:${broker.port}`, kind: 'no-username' })
    expect(broker.signedIn).toEqual([])
  })

  it('needs a broker address', async () => {
    expect(await testMqtt({ portmqtt: 1883 })).toEqual({ ok: false, host: '', kind: 'no-broker' })
    expect(await testMqtt(undefined)).toEqual({ ok: false, host: '', kind: 'no-broker' })
  })

  it('takes the settings the plugin takes, under the same keys', () => {
    expect(mqttSettingsOf({ mqtt: ' 127.0.0.1 ', portmqtt: '1884', tlsmqtt: true, usermqtt: 'u', passmqtt: 'p', other: 1 })).toEqual({ mqtt: '127.0.0.1', portmqtt: '1884', tlsmqtt: true, usermqtt: 'u', passmqtt: 'p' })
    expect(mqttSettingsOf({ mqtt: 7, portmqtt: 'x', tlsmqtt: 'yes', usermqtt: '', passmqtt: null })).toEqual({ mqtt: undefined, portmqtt: undefined, tlsmqtt: false, usermqtt: undefined, passmqtt: undefined })
    expect(mqttConnection({ mqtt: 'broker.lan', tlsmqtt: true, usermqtt: 'u', passmqtt: 'p' })).toEqual({ url: 'mqtts://broker.lan:1883', options: { username: 'u', password: 'p' } })
    expect(mqttConnection({ mqtt: 'broker.lan', portmqtt: 1884 }).url).toBe('mqtt://broker.lan:1884')
  })

  it('names each failure the network and the library give', () => {
    const failure = (message: string, code?: unknown): ReturnType<typeof mqttFailure> => mqttFailure(Object.assign(new Error(message), { code }))
    expect(failure('getaddrinfo ENOTFOUND broker.lan', 'ENOTFOUND').kind).toBe('not-found')
    expect(failure('connect EHOSTUNREACH', 'EHOSTUNREACH').kind).toBe('unreachable')
    expect(failure('Connection refused: Not authorized', 5).kind).toBe('auth')
    expect(failure('Connection refused: Bad User Name or Password', 134).kind).toBe('auth')
    expect(failure('connack timeout').kind).toBe('timeout')
    expect(failure('self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT')).toEqual({ kind: 'tls', message: 'self-signed certificate' })
    expect(failure('read ECONNRESET', 'ECONNRESET').kind).toBe('closed')
    expect(failure('Connection refused: Server unavailable', 3)).toEqual({ kind: 'other', message: 'Connection refused: Server unavailable' })
  })
})
