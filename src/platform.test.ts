import type { Server } from 'node:http'

import { Buffer } from 'node:buffer'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer as netServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process, { execPath } from 'node:process'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { CameraSnapshot } from './cameraSnapshot.js'
import { killAllFfmpeg } from './ffmpegRunner.js'
import { testTrigger } from './homebridge-ui/server/triggerTest.js'
import { OnvifFailure } from './onvif/client.js'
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
vi.mock('ffmpeg-for-homebridge', () => ({ default: '/usr/bin/ffmpeg' }))
const onvifConnect = vi.fn(async () => {
  throw new OnvifFailure('unreachable', 'Nothing answered at 192.0.2.40.')
})
vi.mock('./onvif/adapter.js', () => ({ onvifClient: { check: vi.fn(), connect: onvifConnect } }))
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

function send(port: number, path: string, options: { method?: string, headers?: Record<string, string>, body?: string | Buffer, host?: string } = {}): Promise<{ status: number, body: any }> {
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

async function startPlatform(config: Record<string, unknown>): Promise<{ port: number, log: any, shutdown: () => void, platform: FfmpegPlatform }> {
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
  const shutdown = (): void => api.on.mock.calls.find(([event]: [string]) => event === 'shutdown')[1]()
  return { port, log, shutdown, platform }
}

const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 0xFF, 0xD9])
// A form as SynoAI posts it: the image part has a file name but no Content-Type.
function imageForm(): { headers: Record<string, string>, body: Buffer } {
  const boundary = 'b7c3d2'
  return {
    headers: { 'Content-Type': `multipart/form-data; boundary="${boundary}"` },
    body: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name=message\r\n\r\nPerson detected\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name=image; filename=Front.jpeg\r\n\r\n`),
      jpeg,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  }
}

afterAll(() => {
  for (const server of servers) {
    server.close()
  }
})

describe('http automation server with a token', () => {
  let port: number
  let log: any
  let platform: FfmpegPlatform

  beforeAll(async () => {
    ({ port, log, platform } = await startPlatform({ tokenhttp: 'correct horse' }))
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

  it('uses a JPEG posted with the event as the snapshot', async () => {
    const useSnapshot = vi.fn()
    ;(platform as any).delegates.set(accessory.UUID, { useSnapshot })

    const response = await send(port, '/motion?Front%20Door&token=correct%20horse', { method: 'POST', ...imageForm() })

    expect(response.status).toBe(200)
    expect(useSnapshot).toHaveBeenCalledWith(jpeg)
    expect(motion.updateCharacteristic).toHaveBeenLastCalledWith('MotionDetected', true)
    expect((await send(port, '/doorbell?Front%20Door&token=correct%20horse', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg })).status).toBe(200)
    expect(useSnapshot).toHaveBeenCalledTimes(2)
  })

  it('does not read a posted image before the token is checked', async () => {
    const useSnapshot = vi.fn()
    ;(platform as any).delegates.set(accessory.UUID, { useSnapshot })

    expect((await send(port, '/motion?Front%20Door', { method: 'POST', ...imageForm() })).status).toBe(401)
    expect(useSnapshot).not.toHaveBeenCalled()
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

  it('ignores posted images, which anyone on the network could send', async () => {
    const { port, log, platform } = await startPlatform({})
    const useSnapshot = vi.fn()
    ;(platform as any).delegates.set(accessory.UUID, { useSnapshot })

    expect((await send(port, '/motion?Front%20Door', { method: 'POST', ...imageForm() })).status).toBe(200)
    expect(useSnapshot).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenLastCalledWith(expect.stringContaining('Ignoring an image'))
  })
})

describe('http automation server at shutdown', () => {
  it('closes, so that Homebridge can exit at once', async () => {
    const { port, shutdown } = await startPlatform({})
    const server = servers.at(-1)!
    expect((await send(port, '/motion?Front%20Door')).status).toBe(200)

    shutdown()

    await new Promise(resolve => server.once('close', resolve))
    expect(server.listening).toBe(false)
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

describe('test events from the settings page', () => {
  it('reach the running plugin as the saved config says, also when it takes only localhost', async () => {
    const { port } = await startPlatform({ localhttp: true, tokenhttp: 'correct horse' })
    const folder = mkdtempSync(join(tmpdir(), 'trigger-'))
    const configPath = join(folder, 'config.json')
    const save = (block: Record<string, unknown>): void => writeFileSync(configPath, JSON.stringify({ platforms: [{ platform: 'Camera-ffmpeg', ...block }] }))
    try {
      motion.updateCharacteristic.mockClear()
      doorbell.updateCharacteristic.mockClear()
      save({ porthttp: port, localhttp: true, tokenhttp: 'correct horse', cameras: [{ name: 'Front Door', motion: true, doorbell: true }, { name: 'Back Door' }] })
      expect(await testTrigger({ name: 'Front Door', kind: 'motion' }, { configPath: () => configPath })).toEqual({ ok: true, via: 'http', message: 'Motion switched on.' })
      expect(motion.updateCharacteristic).toHaveBeenCalledWith('MotionDetected', true)
      expect(await testTrigger({ name: 'Front Door', kind: 'doorbell' }, { configPath: () => configPath })).toEqual({ ok: true, via: 'http', message: 'Doorbell switched on.' })
      expect(doorbell.updateCharacteristic).toHaveBeenCalled()
      // Saved, but not running yet: the plugin knows nothing of it.
      expect(await testTrigger({ name: 'Back Door', kind: 'motion' }, { configPath: () => configPath })).toEqual({ ok: false, kind: 'plugin', port, message: 'Camera "Back Door" not found.' })
      // A token saved since the plugin started.
      save({ porthttp: port, tokenhttp: 'battery staple', cameras: [{ name: 'Front Door' }] })
      expect(await testTrigger({ name: 'Front Door', kind: 'motion' }, { configPath: () => configPath })).toEqual({ ok: false, kind: 'token', port })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

// A stand-in for FFmpeg: it records its arguments, prints scene scores like the metadata filter, and
// then either keeps running or fails, as named by the last word of subSource. Asked for its options,
// as the plugin does at start-up, it has none to give.
const fakeMotionFfmpeg = `#!${execPath}
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args.includes('-h')) {
  process.exit(0)
}
writeFileSync(process.argv[1] + '.args', JSON.stringify(args))
const mode = args[args.indexOf('-i') + 1]
if (mode === 'fail') {
  process.stderr.write('[in#0 @ 0x1] [error] Error opening input: Connection refused\\n')
  process.stderr.write('[error] Error opening input file rtsp://admin:secret@camera.\\n')
  process.stderr.write('[info] frame=    0 fps=0.0 q=0.0 Lsize=N/A time=N/A bitrate=N/A speed=N/A\\n')
  process.exit(1)
}
process.stderr.write('[info]       vendor_id       : [0][0][0][0]\\n')
process.stderr.write('[Parsed_metadata_1 @ 0x1] [info] frame:0    pts:0       pts_time:0\\n')
process.stderr.write('[Parsed_metadata_1 @ 0x1] [info] lavfi.scene_score=0.512000\\n')
process.stderr.write('[Parsed_metadata_1 @ 0x1] [info] lavfi.scene_score=0.420000\\n')
// Like FFmpeg, quit on "q".
process.stdin.on('data', data => String(data).includes('q') && process.exit(0))
setInterval(() => {}, 1000)
`

describe('motion detection with FFmpeg', () => {
  let fakeDir: string
  let fakeFfmpeg: string
  let shutdown: () => void
  let platform: FfmpegPlatform
  let log: any

  beforeAll(() => {
    fakeDir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-motion-'))
    fakeFfmpeg = join(fakeDir, 'ffmpeg')
    writeFileSync(fakeFfmpeg, fakeMotionFfmpeg)
    chmodSync(fakeFfmpeg, 0o755)
  })

  beforeEach(() => {
    motion.updateCharacteristic.mockClear()
    log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = {
      on: vi.fn((event: string, listener: () => void) => {
        if (event === 'shutdown') {
          shutdown = listener
        }
      }),
      hap: {
        Service: { MotionSensor, Doorbell, Switch },
        Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent },
      },
    }
    platform = new FfmpegPlatform(log, { platform: 'Camera-ffmpeg', videoProcessor: fakeFfmpeg, cameras: [] } as any, api)
  })

  afterEach(() => {
    shutdown()
    vi.useRealTimers()
  })

  afterAll(() => {
    rmSync(fakeDir, { recursive: true, force: true })
  })

  function start(subSource: string, settings: Record<string, unknown> = {}): void {
    ;(platform as any).startMotionDetection(accessory, { name: 'Front Door', motion: true, ffmpegMotionDetection: true, motionTimeout: 0, ...settings, videoConfig: { source: '-i rtsp://camera', subSource } })
  }

  function processes(): Map<string, any> {
    return (platform as any).motionDetectionProcesses
  }

  it('decodes only keyframes of the sub stream, with the sensitivity kept in range', async () => {
    start('-rtsp_transport tcp -i hang', { ffmpegMotionSensitivity: 5 })

    await vi.waitFor(() => expect(motion.updateCharacteristic).toHaveBeenCalled(), { timeout: 5000 })
    const args: Array<string> = JSON.parse(readFileSync(`${fakeFfmpeg}.args`, 'utf8'))
    expect(args.indexOf('-skip_frame')).toBeLessThan(args.indexOf('-i'))
    expect(args[args.indexOf('-skip_frame') + 1]).toBe('nokey')
    // Every score is printed; those above the sensitivity are motion.
    expect(args).toContain(`select='gte(scene,0)',metadata=print`)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('ffmpegMotionSensitivity must be between 0.01 and 0.1'))
  })

  it('reports motion once per cooldown', async () => {
    start('-i hang', { motionTimeout: 60 })

    await vi.waitFor(() => expect(motion.updateCharacteristic).toHaveBeenCalledWith('MotionDetected', true), { timeout: 5000 })
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(motion.updateCharacteristic.mock.calls.filter(call => call[1] === true)).toHaveLength(1)
  })

  it('resets the motion sensor even when motionTimeout is 0', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    ;(platform as any).cameraConfigs.set(accessory.UUID, { name: 'Front Door', motionTimeout: 0 })
    start('-i hang')

    await vi.waitFor(() => expect(motion.updateCharacteristic).toHaveBeenCalledWith('MotionDetected', true), { timeout: 5000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(motion.updateCharacteristic).toHaveBeenLastCalledWith('MotionDetected', false)
  })

  it('runs one FFmpeg per camera', async () => {
    start('-i hang')
    const first = processes().get(accessory.UUID).process
    start('-i hang')

    expect(processes().get(accessory.UUID).process).toBe(first)
  })

  it('restarts a failing FFmpeg less and less often, and never after shutdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    start('-i fail')

    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('restarting in 10 seconds')), { timeout: 5000 })
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('(Error opening input file rtsp://admin:***@camera.)'))
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret')
    await vi.advanceTimersByTimeAsync(10 * 1000)
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('restarting in 20 seconds')), { timeout: 5000 })

    shutdown()
    expect(processes().size).toBe(0)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(processes().size).toBe(0)
  })

  it('restarts an FFmpeg that decodes no picture any more, after 30 seconds, then twice as long each time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    start('-i hang')
    const first = processes().get(accessory.UUID).process
    await vi.waitFor(() => expect(motion.updateCharacteristic).toHaveBeenCalledWith('MotionDetected', true), { timeout: 5000 })
    await vi.advanceTimersByTimeAsync(30 * 1000)
    expect(first.running).toBe(true)
    await vi.advanceTimersByTimeAsync(10 * 1000)
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/FFmpeg motion detection got no picture for 30 seconds.*, restarting in 10 seconds\.\.\.$/)), { timeout: 5000 })
    expect(first.running).toBe(false)

    motion.updateCharacteristic.mockClear()
    await vi.advanceTimersByTimeAsync(10 * 1000)
    const second = processes().get(accessory.UUID).process
    expect(second).not.toBe(first)
    // Its first picture.
    await vi.waitFor(() => expect(motion.updateCharacteristic).toHaveBeenCalledWith('MotionDetected', true), { timeout: 5000 })
    await vi.advanceTimersByTimeAsync(60 * 1000)
    expect(second.running).toBe(true)
    await vi.advanceTimersByTimeAsync(10 * 1000)
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('got no picture for 60 seconds')), { timeout: 5000 })
  })

  it('stops its FFmpeg at shutdown', async () => {
    start('-i hang')
    const { process } = processes().get(accessory.UUID)

    shutdown()
    expect(await process.exited).toMatchObject({ code: 0, signal: null })
    expect(processes().size).toBe(0)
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

describe('events from a source such as ONVIF', () => {
  let platform: FfmpegPlatform

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    motion.updateCharacteristic.mockClear()
    doorbell.updateCharacteristic.mockClear()
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = {
      on: vi.fn(),
      hap: {
        Service: { MotionSensor, Doorbell, Switch },
        Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent },
      },
    }
    platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [] } as any, api)
    ;(platform as any).cameraConfigs.set(accessory.UUID, { name: 'Front Door', motion: true, doorbell: true, motionDoorbell: true, motionTimeout: 5 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function motionStates(): Array<boolean> {
    return motion.updateCharacteristic.mock.calls.map(call => call[1])
  }

  it('holds motion past motionTimeout until the source ends it', () => {
    const events = platform.cameraEvents(accessory as any)

    events.reportMotion(true, { hold: true })
    vi.advanceTimersByTime(60_000)
    expect(motionStates()).toEqual([true])
    events.reportMotion(true, { hold: true })
    events.reportMotion(false)

    expect(motionStates()).toEqual([true, true, false])
    // The doorbell on motion rings once for the motion, not for each event.
    expect(doorbell.updateCharacteristic.mock.calls.filter(call => call[1] === ProgrammableSwitchEvent.SINGLE_PRESS)).toHaveLength(1)
  })

  it('leaves motion without hold to motionTimeout, as for MQTT and HTTP', () => {
    platform.cameraEvents(accessory as any).reportMotion(true)
    vi.advanceTimersByTime(5000)

    expect(motionStates()).toEqual([true, false])
  })

  it('rings the doorbell', () => {
    platform.cameraEvents(accessory as any).ringDoorbell()

    expect(doorbell.updateCharacteristic).toHaveBeenCalledWith(ProgrammableSwitchEvent, ProgrammableSwitchEvent.SINGLE_PRESS)
  })
})

describe('the cameras\' own ONVIF events', () => {
  // Every detail for the Home app is set, so the plugin signs in to these cameras only for their events.
  const camera = { name: 'Front Door', motion: true, manufacturer: 'Acme', model: 'Cam 1000', serialNumber: 'ACME0001', firmwareRevision: '5.7.3', videoConfig: { source: '-i rtsp://192.0.2.40/live' } }

  beforeEach(() => {
    onvifConnect.mockClear()
  })

  function launch(cameras: Array<Record<string, unknown>>): { log: any, shutdown: () => void } {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = {
      on: vi.fn(),
      hap: {
        uuid: { generate: () => 'uuid-1' },
        Service: { MotionSensor, Doorbell, Switch },
        Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent },
      },
    }
    const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras } as any, api)
    ;(platform as any).cachedAccessories.push(accessory)
    platform.didFinishLaunching()
    return { log, shutdown: () => api.on.mock.calls.find(([event]: [string]) => event === 'shutdown')[1]() }
  }

  it('are not listened to for a config without them, nor for the block the classic form writes', async () => {
    for (const onvif of [undefined, { events: false }, { events: true }, { address: 'http://192.0.2.40/onvif/device_service' }]) {
      const { shutdown } = launch([{ ...camera, onvif }])
      await new Promise(resolve => setTimeout(resolve, 20))
      shutdown()
    }
    expect(onvifConnect).not.toHaveBeenCalled()
  })

  it('are listened to for a camera that asks, and the camera is let go at shutdown', async () => {
    const { shutdown, log } = launch([{ ...camera, onvif: { address: 'http://192.0.2.40/onvif/device_service', username: 'admin', password: 'S3ntinel', events: true } }])
    await vi.waitFor(() => expect(onvifConnect).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith('[Front Door] Lost the camera\'s ONVIF events: Nothing answered at 192.0.2.40. Trying again.'))
    shutdown()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(onvifConnect).toHaveBeenCalledTimes(1)
  })
})

describe('the snapshot address cameras give through ONVIF', () => {
  const camera = { name: 'Front Door', videoConfig: { source: '-i rtsp://192.0.2.40/live' } }
  const address = 'http://192.0.2.40/onvif/device_service'

  beforeEach(() => {
    onvifConnect.mockClear()
  })

  function launch(cameraConfig: Record<string, unknown>): { log: any, shutdown: () => void } {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), hap: { uuid: { generate: () => 'uuid-1' }, Service: {}, Characteristic: {} } }
    const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [cameraConfig] } as any, api)
    ;(platform as any).cachedAccessories.push(accessory)
    const snapshot = new CameraSnapshot({ log: log as any, cameraName: 'Front Door', onvif: cameraConfig.onvif as any })
    ;(platform as any).delegates.set(accessory.UUID, { useSnapshot: vi.fn(), snapshots: { camera: snapshot } })
    platform.didFinishLaunching()
    return { log, shutdown: () => api.on.mock.calls.find(([event]: [string]) => event === 'shutdown')[1]() }
  }

  it('is asked at start-up of a camera linked to ONVIF without a stillImageSource, and asked no more at shutdown', async () => {
    const { shutdown, log } = launch({ ...camera, videoConfig: { ...camera.videoConfig, debug: true }, onvif: { address, username: 'admin', password: 'S3ntinel' } })
    await vi.waitFor(() => expect(onvifConnect).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith('[Front Door] Could not take the camera\'s snapshot address from ONVIF (Nothing answered at 192.0.2.40). Trying again in 1 minute.'))
    shutdown()
    expect(onvifConnect).toHaveBeenCalledTimes(1)
  })

  it('is asked of a camera that also listens to its events after the event source signed in, and not after a refused password', async () => {
    const both = { ...camera, motion: true, onvif: { address, username: 'admin', password: 'S3ntinel', events: true } }
    const unreachable = onvifConnect.getMockImplementation()!
    onTestFinished(() => void onvifConnect.mockImplementation(unreachable))
    const targets: Array<string> = []
    let answer!: () => void
    onvifConnect.mockImplementation(async () => {
      targets.push('connect')
      await new Promise<void>(resolve => (answer = resolve))
      throw new OnvifFailure('unreachable', 'Nothing answered at 192.0.2.40.')
    })
    const first = launch(both)
    await vi.waitFor(() => expect(targets).toHaveLength(1))
    // One sign-in at a time: the lookup waits for the event source's.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(targets).toHaveLength(1)
    answer()
    await vi.waitFor(() => expect(targets).toHaveLength(2))
    answer()
    first.shutdown()

    onvifConnect.mockClear()
    onvifConnect.mockImplementation(async () => {
      throw new OnvifFailure('auth', 'The camera refused the user name or password.')
    })
    const second = launch(both)
    await vi.waitFor(() => expect(second.log.info).toHaveBeenCalledWith('[Front Door] The camera refused the ONVIF user name or password, so its snapshot address is not asked for, and snapshots come from the video. The plugin asks again when Homebridge restarts.'))
    expect(onvifConnect).toHaveBeenCalledTimes(1)
    second.shutdown()
  })

  it('is not asked of a camera with a stillImageSource, nor of one that says to ignore it', async () => {
    const details = { manufacturer: 'Acme', model: 'Cam 1000', serialNumber: 'ACME0001', firmwareRevision: '5.7.3' }
    for (const config of [
      { ...camera, ...details, videoConfig: { ...camera.videoConfig, stillImageSource: 'http://192.0.2.40/snap.jpg' }, onvif: { address } },
      { ...camera, ...details, onvif: { address, ignoreSnapshot: true } },
      { ...camera, onvif: { events: false } },
    ]) {
      const { shutdown } = launch(config)
      await new Promise(resolve => setTimeout(resolve, 20))
      shutdown()
    }
    expect(onvifConnect).not.toHaveBeenCalled()
  })
})

describe('the cameras\' details in the Home app', () => {
  const address = 'http://192.0.2.40/onvif/device_service'
  const camera = { name: 'Front Door', videoConfig: { source: '-i rtsp://192.0.2.40/live', stillImageSource: 'http://192.0.2.40/snap.jpg' }, onvif: { address, username: 'admin', password: 'S3ntinel' } }
  const said = { manufacturer: 'HIKVISION', model: 'DS-2CD2143G2-I', firmwareVersion: 'V5.5.800 build 210628', serialNumber: 'DS-2CD2143G2-I2021AAWR', hardwareId: '88' }
  let storage: string

  class AccessoryInformation {}

  beforeEach(() => {
    onvifConnect.mockClear()
    storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-details-'))
  })

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true })
  })

  function answering(session: Record<string, unknown> = { device: said, services: { events: false } }): void {
    const unreachable = onvifConnect.getMockImplementation()!
    onTestFinished(() => void onvifConnect.mockImplementation(unreachable))
    onvifConnect.mockImplementation((async () => ({ session, close: vi.fn(async () => {}) })) as any)
  }

  function launch(cameraConfig: Record<string, unknown>): { log: any, shown: Map<string, unknown>, shutdown: () => void } {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const shown = new Map<string, unknown>()
    const info = { updateCharacteristic: vi.fn((name: string, value: unknown) => void shown.set(name, value)) }
    const api: any = {
      on: vi.fn(),
      user: { storagePath: () => storage },
      hap: {
        uuid: { generate: () => 'uuid-1' },
        Service: { MotionSensor, Doorbell, Switch, AccessoryInformation },
        Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent, Manufacturer: 'Manufacturer', Model: 'Model', SerialNumber: 'SerialNumber', FirmwareRevision: 'FirmwareRevision' },
      },
    }
    const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [cameraConfig] } as any, api)
    ;(platform as any).cachedAccessories.push({ ...accessory, getService: (service: unknown) => (service === AccessoryInformation ? info : accessory.getService(service)) })
    platform.didFinishLaunching()
    return { log, shown, shutdown: () => api.on.mock.calls.find(([event]: [string]) => event === 'shutdown')[1]() }
  }

  it('are asked once of a camera linked to ONVIF that has a stillImageSource, and shown where the settings leave them empty', async () => {
    answering()
    const { log, shown, shutdown } = launch({ ...camera, model: 'Porch Cam' })
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith('[Front Door] The Home app shows what the camera reports through ONVIF: manufacturer HIKVISION, serial number DS-2CD2143G2-I2021AAWR, firmware 5.5.800.'))
    expect(Object.fromEntries(shown)).toEqual({ Manufacturer: 'HIKVISION', Model: 'Porch Cam', SerialNumber: 'DS-2CD2143G2-I2021AAWR', FirmwareRevision: '5.5.800' })
    expect(onvifConnect).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(join(storage, 'camera-ffmpeg', 'camera-details.json'), 'utf8')).cameras['Front Door']).toMatchObject({
      address,
      details: { manufacturer: 'HIKVISION', model: 'DS-2CD2143G2-I', serialNumber: 'DS-2CD2143G2-I2021AAWR', firmwareRevision: '5.5.800' },
    })
    shutdown()
  })

  it('log nothing when the camera says again what it said before', async () => {
    answering()
    const first = launch(camera)
    await vi.waitFor(() => expect(first.log.info).toHaveBeenCalledWith(expect.stringContaining('The Home app shows')))
    first.shutdown()
    const again = launch(camera)
    await vi.waitFor(() => expect(onvifConnect).toHaveBeenCalledTimes(2))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(again.log.info).not.toHaveBeenCalledWith(expect.stringContaining('The Home app shows'))
    again.shutdown()
  })

  it('are not asked of a camera whose settings fill in every detail, nor of one without a link', async () => {
    answering()
    for (const config of [
      { ...camera, manufacturer: 'Acme', model: 'Cam 1000', serialNumber: 'ACME0001', firmwareRevision: '5.7.3' },
      { ...camera, onvif: { events: false } },
    ]) {
      const { shutdown } = launch(config)
      await new Promise(resolve => setTimeout(resolve, 20))
      shutdown()
    }
    expect(onvifConnect).not.toHaveBeenCalled()
  })

  it('come from the event source\'s sign-in for a camera that listens to its events, with no second sign-in', async () => {
    answering()
    const { log, shown, shutdown } = launch({ ...camera, motion: true, onvif: { ...camera.onvif, events: true } })
    await vi.waitFor(() => expect(shown.get('Manufacturer')).toBe('HIKVISION'))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(onvifConnect).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('[Front Door] The Home app shows what the camera reports through ONVIF'))
    shutdown()
  })

  it('are not asked again of a camera that refuses the password', async () => {
    onvifConnect.mockImplementationOnce(async () => {
      throw new OnvifFailure('auth', 'The camera refused the user name or password.')
    })
    const { log, shown, shutdown } = launch(camera)
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith('[Front Door] The camera refused the ONVIF user name or password, so the Home app shows the details from the settings or the plugin\'s defaults. The plugin asks again when Homebridge restarts.'))
    expect(onvifConnect).toHaveBeenCalledTimes(1)
    expect(shown.size).toBe(0)
    shutdown()
  })
})

describe('the cameras\' status for the settings page', () => {
  it('suggests TCP once, for a camera on UDP whose video arrives broken three times', () => {
    for (const [source, suggested] of [['-i rtsp://192.0.2.40/live', true], ['-rtsp_transport tcp -i rtsp://192.0.2.40/live', false]] as const) {
      const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
      const camera = { name: 'Front Door', videoConfig: { source } }
      const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [camera] } as any, { on: vi.fn(), hap: { uuid: { generate: () => 'uuid-1' } } } as any)
      const delegate: any = { snapshots: {}, recordingDelegate: {} }
      ;(platform as any).reportStatus(delegate, camera)
      delegate.onBrokenVideo()
      delegate.recordingDelegate.onBrokenVideo()
      expect(log.warn).not.toHaveBeenCalled()
      delegate.recordingDelegate.onBrokenVideo()
      delegate.onBrokenVideo()
      expect(log.warn.mock.calls.filter(([line]) => line.includes('-rtsp_transport tcp'))).toHaveLength(suggested ? 1 : 0)
      expect((platform as any).status.cameras['Front Door'].broken.runs).toBe(4)
    }
  })

  it('tells of motion, the doorbell and events, and holds no password', async () => {
    const storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-status-'))
    onTestFinished(() => rmSync(storage, { recursive: true, force: true }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())
    const camera = {
      name: 'Front Door',
      motion: true,
      motionDoorbell: true,
      videoConfig: { source: '-i rtsp://admin:S3ntinel@192.0.2.40/live' },
      onvif: { address: 'http://192.0.2.40/onvif/device_service', username: 'admin', password: 'S3ntinel', events: true },
    }
    const api: any = {
      on: vi.fn(),
      user: { storagePath: () => storage },
      hap: {
        uuid: { generate: () => 'uuid-1' },
        Service: { MotionSensor, Doorbell, Switch },
        Characteristic: { MotionDetected: 'MotionDetected', On: 'On', ProgrammableSwitchEvent },
      },
    }
    const platform = new FfmpegPlatform({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any, { platform: 'Camera-ffmpeg', cameras: [camera] } as any, api)
    ;(platform as any).cachedAccessories.push(accessory)
    platform.didFinishLaunching()
    platform.cameraEvents(accessory as any).reportMotion(true, { hold: true })
    platform.cameraEvents(accessory as any).reportMotion(true, { hold: true })
    await vi.waitFor(() => expect((platform as any).status.cameras['Front Door'].events?.state).toBe('lost'))
    await vi.advanceTimersByTimeAsync(1000)
    const file = join(storage, 'camera-ffmpeg', 'status.json')
    await vi.waitFor(() => expect(existsSync(file)).toBe(true))
    const text = readFileSync(file, 'utf8')
    expect(JSON.parse(text).cameras).toEqual({ 'Front Door': { motion: expect.any(String), doorbell: expect.any(String), events: { state: 'lost', since: expect.any(String), losses: 1 } } })
    expect(text).not.toMatch(/S3ntinel|admin|192\.0/)
    api.on.mock.calls.find(([event]: [string]) => event === 'shutdown')[1]()
    expect(existsSync(file)).toBe(false)
  })
})

describe('runtime facts', () => {
  const storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-platform-'))
  afterAll(() => rmSync(storage, { recursive: true, force: true }))

  function launch(user: unknown, videoProcessor?: string): any {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), user, serverVersion: '2.5.1', hap: { uuid: { generate: (name: string) => name }, HAPLibraryVersion: () => '2.1.0' } }
    new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', videoProcessor, cameras: [] } as any, api).didFinishLaunching()
    return log
  }

  it('say the newer camera form is there only when the running HAP-NodeJS has it', async () => {
    const hap = await import('@homebridge/hap-nodejs')
    const home = mkdtempSync(join(storage, 'modern-'))
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', videoProcessor: '/opt/ffmpeg', cameras: [] } as any, { on: vi.fn(), user: { storagePath: () => home }, hap } as any).didFinishLaunching()
    const file = join(home, 'camera-ffmpeg', 'runtime.json')
    await vi.waitFor(() => readFileSync(file, 'utf8'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ hapVersion: hap.HAPLibraryVersion(), modernCameraSupported: true })
  })

  it('are written for the settings page once Homebridge has started', async () => {
    launch({ storagePath: () => storage }, '/opt/ffmpeg')
    const file = join(storage, 'camera-ffmpeg', 'runtime.json')
    await vi.waitFor(() => readFileSync(file, 'utf8'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      schema: 1,
      writtenAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      pid: process.pid,
      pluginVersion: JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
      homebridgeVersion: '2.5.1',
      hapVersion: '2.1.0',
      nodeVersion: process.versions.node,
      modernCameraSupported: false,
      ffmpeg: { path: '/opt/ffmpeg' },
    })
  })

  it('name the version and encoders of the FFmpeg the plugin runs', async () => {
    const home = mkdtempSync(join(storage, 'probe-'))
    const ffmpeg = join(home, 'ffmpeg')
    const encoders = ' V..... = Video\n ------\n V....D libx264              libx264 H.264\n A....D libfdk_aac           Fraunhofer FDK AAC\n'
    writeFileSync(ffmpeg, `#!${execPath}\nprocess.stdout.write(process.argv.includes('-version') ? 'ffmpeg version 8.0-test Copyright' : ${JSON.stringify(encoders)})\n`)
    chmodSync(ffmpeg, 0o755)
    launch({ storagePath: () => home }, ffmpeg)
    const file = join(home, 'camera-ffmpeg', 'runtime.json')
    await vi.waitFor(() => readFileSync(file, 'utf8'), { timeout: 5000 })
    expect(JSON.parse(readFileSync(file, 'utf8')).ffmpeg).toEqual({ path: ffmpeg, version: '8.0-test', encoders: ['libx264', 'libfdk_aac'] })
  })

  it('leave out what FFmpeg cannot do, and the log says how an FFmpeg older than 5.1 is used', async () => {
    const home = mkdtempSync(join(storage, 'old-ffmpeg-'))
    const ffmpeg = join(home, 'ffmpeg')
    // FFmpeg 4.4's options: -vsync, no -fps_mode, an SDP input without -localaddr.
    const long = 'Global options (affect whole program instead of just one file):\n-y                  overwrite output files\n-vsync              video sync method\n'
    const sdp = 'Demuxer sdp [(null)]:\nSDP demuxer AVOptions:\n  -listen_timeout    <int>        .D....... set maximum timeout (in seconds) to wait for incoming connections (default 10)\n'
    writeFileSync(ffmpeg, `#!${execPath}\nprocess.stdout.write(process.argv.includes('long') ? ${JSON.stringify(long)} : process.argv.includes('demuxer=sdp') ? ${JSON.stringify(sdp)} : '')\n`)
    chmodSync(ffmpeg, 0o755)
    const log = launch({ storagePath: () => home }, ffmpeg)
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith('The FFmpeg in use has no -fps_mode, which came with FFmpeg 5.1, so the snapshot feed for the Homebridge UI\'s camera tiles uses -vsync passthrough in its place.'), { timeout: 5000 })
    // runtime.json is as before.
    const file = join(home, 'camera-ffmpeg', 'runtime.json')
    await vi.waitFor(() => readFileSync(file, 'utf8'), { timeout: 5000 })
    expect(JSON.parse(readFileSync(file, 'utf8')).ffmpeg).toEqual({ path: ffmpeg })
  })

  it('do not stop the plugin where they cannot be written', async () => {
    const blocked = join(storage, 'blocked')
    writeFileSync(blocked, 'a file where the storage folder should be')
    const log = launch({ storagePath: () => blocked })
    // The write fails in the background; an unhandled failure would fail this test.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(log.error).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
    expect(() => launch(undefined)).not.toThrow()
    expect(() => launch({})).not.toThrow()
  })
})

describe('the FFmpeg that comes with the plugin, when it is missing', () => {
  afterEach(() => {
    vi.doUnmock('ffmpeg-for-homebridge')
    vi.resetModules()
  })

  it('is named once at start-up, unless another FFmpeg is set up', async () => {
    vi.resetModules()
    vi.doMock('ffmpeg-for-homebridge', () => ({ default: undefined }))
    const { FfmpegPlatform: Platform } = await import('./platform.js')
    const api: any = { on: vi.fn(), hap: { uuid: { generate: (name: string) => name } } }
    const warnings = (config: Record<string, unknown>): Array<string> => {
      const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
      void new Platform(log as any, { platform: 'Camera-ffmpeg', cameras: [{ name: 'Cam', videoConfig: { source: '-i rtsp://camera' } }], ...config } as any, api)
      return log.warn.mock.calls.map(([message]) => message)
    }
    expect(warnings({})).toEqual([expect.stringContaining('"allowScripts": { "ffmpeg-for-homebridge": true }')])
    expect(warnings({ videoProcessor: '/usr/local/bin/ffmpeg' })).toEqual([])
  })
})

describe('ffmpeg when Homebridge exits', () => {
  it('is killed if it still runs, even after a request to stop', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), hap: { uuid: { generate: (name: string) => name } } }
    void new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [] } as any, api)
    void new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [] } as any, api)
    expect(process.listeners('exit').filter(listener => listener === killAllFfmpeg)).toHaveLength(1)
  })
})

describe('configuration checks', () => {
  function warnings(camera: Record<string, unknown>): Array<string> {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), hap: { uuid: { generate: (name: string) => name } } }
    void new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [camera] } as any, api)
    return [...log.warn.mock.calls, ...log.error.mock.calls].map(([message]) => message)
  }

  it('warns about a recording camera that nothing can trigger', () => {
    expect(warnings({ name: 'Cam', videoConfig: { source: '-i rtsp://camera', recording: true } })).toEqual([expect.stringContaining('records only when')])
    expect(warnings({ name: 'Cam', motion: true, videoConfig: { source: '-i rtsp://camera', recording: true } })).toEqual([])
    expect(warnings({ name: 'Cam', doorbell: true, videoConfig: { source: '-i rtsp://camera', recording: true, prebuffer: true } })).toEqual([])
  })

  it('warns about an audio codec HomeKit cannot take', () => {
    expect(warnings({ name: 'Cam', videoConfig: { source: '-i rtsp://camera', acodec: 'copy' } })).toEqual([expect.stringContaining('acodec "copy" is not supported')])
    expect(warnings({ name: 'Cam', videoConfig: { source: '-i rtsp://camera', acodec: 'libopus' } })).toEqual([])
  })

  it('warns about a prebuffer without recording', () => {
    expect(warnings({ name: 'Cam', videoConfig: { source: '-i rtsp://camera', prebuffer: true } })).toEqual([expect.stringContaining('prebuffer only works with recording')])
  })

  it('warns about an ONVIF link it cannot use, keeps the camera, and never logs the ONVIF password', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), hap: { uuid: { generate: (name: string) => name } } }
    const camera = { name: 'Cam', videoConfig: { source: '-i rtsp://camera' }, onvif: { address: 'camera', password: 'S3ntinel', motion: { end: 'later' } } }
    const platform: any = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [camera] } as any, api)
    expect([...platform.cameraConfigs.keys()]).toEqual(['Cam'])
    expect(log.warn.mock.calls.map(([message]) => message)).toEqual([
      '[Cam] onvif.address is not the camera\'s ONVIF address, such as http://192.168.1.21/onvif/device_service. ONVIF is not used for this camera.',
      '[Cam] onvif.motion.end "later" is not one of auto, camera or timer. auto is used.',
    ])
    expect(JSON.stringify([log.warn.mock.calls, log.error.mock.calls, log.info.mock.calls, log.debug.mock.calls])).not.toContain('S3ntinel')
    expect(warnings({ name: 'Cam', motion: true, videoConfig: { source: '-i rtsp://camera' }, onvif: { address: 'http://192.168.1.21/onvif/device_service', events: true } })).toEqual([])
  })

  it('says in one line which way of talking back it uses when both are set, and warns about a talkback it cannot use', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), hap: { uuid: { generate: (name: string) => name } } }
    const cameras = [
      { name: 'Both', videoConfig: { source: '-i rtsp://admin:S3ntinel@192.0.2.10/live', returnAudioTarget: '-f rtp rtp://192.0.2.10:5656', talkback: { type: 'hikvision', password: 'S3ntinel' } } },
      { name: 'Classic form', videoConfig: { source: '-i rtsp://192.0.2.11/live', returnAudioTarget: '-f rtp rtp://192.0.2.11:5656', talkback: { https: false } } },
      { name: 'Unknown', videoConfig: { source: '-i rtsp://192.0.2.12/live', talkback: { type: 'reolink' } } },
      { name: 'No host', videoConfig: { source: '-f v4l2 -i /dev/video0', talkback: { type: 'tplink' } } },
    ]
    void new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras } as any, api)
    expect(log.info.mock.calls.map(([message]) => message)).toEqual(['[Both] Both returnAudioTarget and talkback are set. Talking back uses returnAudioTarget; talkback is ignored.'])
    expect(log.warn.mock.calls.map(([message]) => message)).toEqual([
      '[Unknown] talkback.type "reolink" is not one of onvif, tplink, tplink-streamd or hikvision. Talking back is off.',
      '[No host] talkback has no host to talk to, and the stream address in source names none. Set talkback.host. Talking back is off.',
    ])
    expect(JSON.stringify([log.warn.mock.calls, log.error.mock.calls, log.info.mock.calls, log.debug.mock.calls])).not.toContain('S3ntinel')
  })

  it('names a camera that has no name, and keeps it', () => {
    expect(warnings({ videoConfig: { source: '-i rtsp://camera' } })).toEqual(['One of your cameras has no name configured. It is named "Camera 1".'])
  })

  it('skips a camera without a usable source, and the second of two with one name', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const api: any = { on: vi.fn(), hap: { uuid: { generate: (name: string) => name } } }
    const cameras = [
      { name: 'A', videoConfig: { source: '-i rtsp://a' } },
      { name: 'B' },
      { name: 'C', videoConfig: { source: 554 } },
      { name: 'A', videoConfig: { source: '-i rtsp://a2' } },
      { videoConfig: { source: 'rtsp://d' } },
    ]
    const platform: any = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras } as any, api)
    expect([...platform.cameraConfigs.keys()]).toEqual(['A', 'Camera 2'])
    expect(log.error.mock.calls).toEqual([
      ['[B] The videoConfig section is missing from the config. This camera will be skipped.'],
      ['[C] There is no source configured for this camera. This camera will be skipped.'],
    ])
    expect(log.warn.mock.calls).toEqual([
      ['[A] Multiple cameras are configured with this name. Duplicate cameras will be skipped.'],
      ['One of your cameras has no name configured. It is named "Camera 2".'],
      ['[Camera 2] The source for this camera is missing "-i", it is likely misconfigured.'],
    ])
  })
})
