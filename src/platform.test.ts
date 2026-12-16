import type { Server } from 'node:http'

import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer as netServer } from 'node:net'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { compileMessagePattern, FfmpegPlatform, isLoopbackHost, parseAutomationUrl, tokenMatches } from './platform.js'

const servers: Array<Server> = []
vi.mock('node:http', async (importOriginal) => {
  const real = (await importOriginal()) as any
  const createServer = (...args: Array<any>) => {
    const server = real.default.createServer(...args)
    servers.push(server)
    return server
  }
  return { ...real, createServer, default: { ...real.default, createServer } }
})
vi.mock('@homebridge/camera-utils', () => ({ defaultFfmpegPath: '/usr/bin/ffmpeg' }))
vi.mock('homebridge', () => ({
  APIEvent: { DID_FINISH_LAUNCHING: 'didFinishLaunching', SHUTDOWN: 'shutdown' },
  CharacteristicEventTypes: { SET: 'set' },
  PlatformAccessoryEvent: { IDENTIFY: 'identify' },
  AudioRecordingCodecType: {},
  AudioRecordingSamplerate: {},
  AudioStreamingCodecType: {},
  AudioStreamingSamplerate: {},
  StreamRequestTypes: {},
}))

describe('automation URLs', () => {
  it('reads the camera name as before', () => {
    expect(parseAutomationUrl('/motion?Front%20Door')).toEqual({ path: '/motion', name: 'Front Door', token: undefined })
    expect(parseAutomationUrl('/motion/reset?Front%20Door=')).toEqual({ path: '/motion/reset', name: 'Front Door', token: undefined })
    expect(parseAutomationUrl('/doorbell?Tom%26Jerry')).toMatchObject({ name: 'Tom&Jerry' })
    expect(parseAutomationUrl('/doorbell?Tom&Jerry')).toMatchObject({ name: 'Tom&Jerry' })
  })

  it('reads a token at the end', () => {
    expect(parseAutomationUrl('/motion?Front%20Door&token=s3cr%3Dt')).toEqual({ path: '/motion', name: 'Front Door', token: 's3cr=t' })
  })

  it('rejects malformed URLs', () => {
    expect(parseAutomationUrl('/motion')).toBeUndefined()
    expect(parseAutomationUrl('/motion?a?b')).toBeUndefined()
    expect(parseAutomationUrl('/motion?%E0%A4%A')).toBeUndefined()
  })

  it('compares tokens exactly', () => {
    expect(tokenMatches('secret', 'secret')).toBe(true)
    expect(tokenMatches('secret', 'secret2')).toBe(false)
    expect(tokenMatches('secret', '')).toBe(false)
    expect(tokenMatches('secret', undefined)).toBe(false)
  })

  it('knows the host names of this computer', () => {
    for (const host of ['localhost', 'localhost:8080', '127.0.0.1:8080', '127.0.1.1', '[::1]:8080', 'LOCALHOST']) {
      expect(isLoopbackHost(host), host).toBe(true)
    }
    for (const host of [undefined, '', 'attacker.example:8080', '192.168.1.5:8080', '127.0.0.1.attacker.example', 'localhost.attacker.example']) {
      expect(isLoopbackHost(host), String(host)).toBe(false)
    }
  })
})

class MotionSensor {}
class Doorbell {}
class Switch {}
const ProgrammableSwitchEvent = { SINGLE_PRESS: 0 }
const motion = { updateCharacteristic: vi.fn() }
const doorbell = { updateCharacteristic: vi.fn() }
const accessory = {
  UUID: 'uuid-1',
  displayName: 'Front Door',
  getService: (service: unknown) => (service === MotionSensor ? motion : service === Doorbell ? doorbell : undefined),
  getServiceById: () => undefined,
}

async function freePort(): Promise<number> {
  return new Promise<number>((resolve) => {
    const server = netServer().listen(0, () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

function send(port: number, path: string, options: { method?: string, headers?: Record<string, string>, body?: string, host?: string } = {}): Promise<{ status: number, body: any }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: options.host ?? '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers }, (response) => {
      let body = ''
      response.on('data', (chunk) => {
        body += chunk
      })
      response.on('end', () => resolve({ status: response.statusCode!, body: JSON.parse(body) }))
    })
    request.on('error', reject)
    request.end(options.body)
  })
}

async function startPlatform(config: Record<string, unknown>): Promise<{ port: number, log: any }> {
  const port = await freePort()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
  const api: any = {
    on: vi.fn(),
    hap: {
      uuid: { generate: () => 'uuid-1' },
      Service: { MotionSensor, Doorbell, Switch },
      Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent },
    },
  }
  const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', porthttp: port, cameras: [], ...config } as any, api)
  ;(platform as any).accessories.push(accessory)
  const before = servers.length
  platform.didFinishLaunching()
  await new Promise(resolve => servers[before].once('listening', resolve))
  return { port, log }
}

afterAll(() => {
  for (const server of servers) {
    server.close()
  }
})

describe('http automation server with a token', () => {
  let port: number
  let log: any

  beforeAll(async () => {
    ({ port, log } = await startPlatform({ tokenhttp: 'correct horse' }))
  })

  beforeEach(() => {
    motion.updateCharacteristic.mockClear()
    doorbell.updateCharacteristic.mockClear()
  })

  it('does not warn about an open server', () => {
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('refuses requests without the right token', async () => {
    expect((await send(port, '/doorbell?Front%20Door')).status).toBe(401)
    expect((await send(port, '/doorbell?Front%20Door&token=wrong')).status).toBe(401)
    expect((await send(port, '/doorbell?Front%20Door', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401)
    expect(doorbell.updateCharacteristic).not.toHaveBeenCalled()
  })

  it('accepts the token in the URL or in a header', async () => {
    expect((await send(port, '/doorbell?Front%20Door&token=correct%20horse')).status).toBe(200)
    expect((await send(port, '/motion?Front%20Door', { headers: { Authorization: 'Bearer correct horse' } })).status).toBe(200)
    expect(doorbell.updateCharacteristic).toHaveBeenCalledWith(ProgrammableSwitchEvent, 0)
    expect(motion.updateCharacteristic).toHaveBeenLastCalledWith('MotionDetected', true)
  })

  it('accepts POST with a body, as cameras send their alarms', async () => {
    const response = await send(port, '/motion/reset?Front%20Door&token=correct%20horse', { method: 'POST', body: '<EventNotificationAlert/>' })
    expect(response.status).toBe(200)
    expect(motion.updateCharacteristic).toHaveBeenLastCalledWith('MotionDetected', false)
  })

  it('refuses other methods', async () => {
    const response = await send(port, '/motion?Front%20Door&token=correct%20horse', { method: 'DELETE' })
    expect(response.status).toBe(405)
    expect(motion.updateCharacteristic).not.toHaveBeenCalled()
  })
})

describe('http automation server without a token', () => {
  it('warns that every device on the network can use it, and still works', async () => {
    const { port, log } = await startPlatform({})
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('tokenhttp'))
    expect((await send(port, '/motion?Front%20Door')).status).toBe(200)
  })
})

describe('http automation server for localhost only', () => {
  it('refuses requests addressed to another host name', async () => {
    const { port, log } = await startPlatform({ localhttp: true })
    expect(log.warn).not.toHaveBeenCalled()
    // 'localhost' resolves to 127.0.0.1 or ::1, depending on the system.
    const host = (servers.at(-1)!.address() as { address: string }).address
    expect((await send(port, '/motion?Front%20Door', { host, headers: { Host: `localhost:${port}` } })).status).toBe(200)
    expect((await send(port, '/motion?Front%20Door', { host, headers: { Host: 'attacker.example' } })).status).toBe(403)
  })
})
describe('matching of MQTT messages', () => {
  let platform: FfmpegPlatform
  let log: any

  beforeEach(() => {
    motion.updateCharacteristic.mockClear()
    doorbell.updateCharacteristic.mockClear()
    log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = {
      on: vi.fn(),
      hap: {
        Service: { MotionSensor, Doorbell, Switch },
        Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent },
      },
    }
    platform = new FfmpegPlatform(log, { platform: 'Camera-ffmpeg', mqtt: '127.0.0.1', cameras: [] } as any, api)
  })

  function camera(mqtt: Record<string, string>): void {
    const config = { name: 'Front Door', motion: true, motionTimeout: 0, doorbell: true, mqtt }
    ;(platform as any).cameraConfigs.set(accessory.UUID, config)
    platform.addMqttActions(accessory as any, config as any)
  }

  function motionStates(): Array<boolean> {
    return motion.updateCharacteristic.mock.calls.map(call => call[1])
  }

  it('still matches exact messages, or the camera name', () => {
    camera({ motionTopic: 'home/camera', motionMessage: 'ON', doorbellTopic: 'home/doorbell' })

    platform.handleMqttMessage('home/camera', 'ON ')
    platform.handleMqttMessage('home/camera', 'ON')
    platform.handleMqttMessage('home/doorbell', 'Front Door')

    expect(motionStates()).toEqual([true])
    expect(doorbell.updateCharacteristic).toHaveBeenCalledTimes(1)
  })

  it('rings the doorbell for a Dahua VTO call, as in the docs', () => {
    const docs = readFileSync(new URL('../docs/_automation/mqtt.md', import.meta.url), 'utf8')
    const example = JSON.parse(`{${/"mqtt": \{\s*"doorbellTopic"[^}]*\}/.exec(docs)![0]}}`).mqtt
    camera(example)

    platform.handleMqttMessage('DahuaVTO/CallNoAnswered/Event', '{ "Action": "Start", "Code": "CallNoAnswered", "Data": { "CallID": "8", "UserID": "9901" }, "Index": 0 }')
    platform.handleMqttMessage('DahuaVTO/CallNoAnswered/Event', '{ "Action": "Stop", "Code": "CallNoAnswered", "Index": 0 }')

    expect(doorbell.updateCharacteristic).toHaveBeenCalledTimes(1)
  })

  it('follows zigbee2mqtt occupancy, as in the docs', () => {
    const docs = readFileSync(new URL('../docs/_automation/mqtt.md', import.meta.url), 'utf8')
    const example = JSON.parse(`{${/"mqtt": \{\s*"motionTopic": "zigbee2mqtt[^}]*\}/.exec(docs)![0]}}`).mqtt
    camera(example)

    platform.handleMqttMessage('zigbee2mqtt/Motion Sensor', '{"battery":100,"battery_low":false,"linkquality":107,"occupancy":true,"tamper":false,"voltage":3200}')
    platform.handleMqttMessage('zigbee2mqtt/Motion Sensor', '{"battery":100,"battery_low":false,"linkquality":107,"occupancy":false,"tamper":false,"voltage":3200}')

    expect(motionStates()).toEqual([true, false])
  })

  it('warns about an invalid pattern and falls back to the message', () => {
    camera({ motionTopic: 'home/camera', motionMessage: 'ON', motionMessageRegExp: '("Action"' })

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('[Front Door] motionMessageRegExp is not a valid regular expression'))
    platform.handleMqttMessage('home/camera', 'ON')
    expect(motionStates()).toEqual([true])
  })

  it('takes no longer for a message built to slow down regular expressions', () => {
    const pattern = compileMessagePattern('^(a+)+$')
    expect(pattern).not.toBeInstanceOf(Error)
    camera({ motionTopic: 'home/camera', motionMessageRegExp: '^(a+)+$' })

    const start = performance.now()
    platform.handleMqttMessage('home/camera', `${'a'.repeat(100_000)}!`)

    expect(performance.now() - start).toBeLessThan(1000)
    expect(motionStates()).toEqual([])
  })
})
