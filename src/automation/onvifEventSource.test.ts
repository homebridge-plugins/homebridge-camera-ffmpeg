import type { AddressInfo } from 'node:net'

import type { FakeDevice } from '../onvif/fakeDevice.test.helper.js'
import type { CameraEvents } from './cameraEvents.js'
import type { EventSourceLog, OnvifEventsCamera, OnvifEventSourceOptions } from './onvifEventSource.js'

import { createServer } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { onvifClient } from '../onvif/adapter.js'
import { startFakeDevice } from '../onvif/fakeDevice.test.helper.js'
import { OnvifEventSource, wantsOnvifEvents } from './onvifEventSource.js'

const PASSWORD = 'S3ntinel-pw'
const CELL = 'RuleEngine/CellMotionDetector/Motion'
const ALARM = 'VideoSource/MotionAlarm'
const VISITOR = 'RuleEngine/MyRuleDetector/Visitor'

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step()
  }
})

async function fake(events: Array<string>): Promise<FakeDevice> {
  const device = await startFakeDevice({ auth: 'digest', password: PASSWORD, events })
  cleanup.push(() => device.close())
  return device
}

// An ONVIF address whose line breaks at once: this test's own server closes every connection. A
// port with nothing on it is not enough, as some computers answer it late or not at all.
async function brokenLine(): Promise<string> {
  const server = createServer(socket => socket.destroy())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/onvif/device_service`
}

function run(camera: OnvifEventsCamera, onDevice?: OnvifEventSourceOptions['onDevice']) {
  const motion: Array<boolean> = []
  const rings: Array<number> = []
  const lines: Array<string> = []
  const log: EventSourceLog = {
    info: message => lines.push(`info ${message}`),
    warn: message => lines.push(`warn ${message}`),
    debug: message => lines.push(`debug ${message}`),
  }
  const events: CameraEvents = { name: 'Porch', reportMotion: active => motion.push(active), ringDoorbell: () => rings.push(Date.now()) }
  const proven = new Set<string>()
  const source = new OnvifEventSource({
    camera,
    events,
    client: onvifClient,
    store: { isProven: name => proven.has(name), setProven: (name, value) => void (value ? proven.add(name) : proven.delete(name)) },
    log,
    onDevice,
  })
  cleanup.push(() => source.stop())
  source.start()
  return { source, motion, rings, lines }
}

/** The events the camera sent as news. It repeats a state it sent before the plugin asked for the states. */
function news(lines: Array<string>): Array<string> {
  return lines.filter(line => /^debug ONVIF event \S+ Changed /.test(line))
}

function linked(device: FakeDevice, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { address: device.address, username: 'admin', password: PASSWORD, events: true, ...extra }
}

describe('which cameras listen', () => {
  it.each<[string, OnvifEventsCamera, boolean]>([
    ['events on, with motion', { motion: true, onvif: { address: 'http://192.0.2.1/onvif/device_service', events: true } }, true],
    ['events on, with the doorbell', { doorbell: true, onvif: { address: 'http://192.0.2.1/onvif/device_service', events: true } }, true],
    ['the classic form\'s block', { motion: true, onvif: { events: false } }, false],
    ['events on without an address', { motion: true, onvif: { events: true } }, false],
    ['events off', { motion: true, onvif: { address: 'http://192.0.2.1/onvif/device_service' } }, false],
    ['motion written as text', { motion: 'true' as unknown as boolean, onvif: { address: 'http://192.0.2.1/onvif/device_service', events: true } }, true],
    ['neither motion nor doorbell', { onvif: { address: 'http://192.0.2.1/onvif/device_service', events: true } }, false],
    ['no onvif block', { motion: true }, false],
  ])('%s', (_what, camera, wanted) => {
    expect(wantsOnvifEvents(camera)).toBe(wanted)
  })
})

describe('the ONVIF event source', () => {
  it('reports motion and presses, ends motion with the camera when told to, and lets the camera go on stop', async () => {
    const device = await fake([CELL, VISITOR])
    const { source, motion, rings, lines } = run({ name: 'Porch', motion: true, doorbell: true, onvif: linked(device, { motion: { end: 'camera', join: 0 } }) })
    await vi.waitFor(() => expect(device.pullPoints()).toBe(1))
    await vi.waitFor(() => expect(lines).toContain('info Listening to the camera\'s ONVIF events.'))

    device.emit({ topic: VISITOR, data: { State: 'true' }, operation: 'Initialized' })
    device.emit({ topic: VISITOR, data: { State: 'true' } })
    device.emit({ topic: VISITOR, data: { State: 'false' } })
    device.emit({ topic: VISITOR, data: { State: 'true' } })
    device.emit({ topic: CELL, data: { IsMotion: 'true' } })
    await vi.waitFor(() => expect(motion).toEqual([true]))
    device.emit({ topic: CELL, data: { IsMotion: 'false' } })
    await vi.waitFor(() => expect(motion).toEqual([true, false]))
    // A repeated state never rings, and a second press within 5 s is the same press.
    expect(rings).toHaveLength(1)

    expect(await source.signedIn).toBe('signed-in')
    await source.stop()
    expect(device.pullPoints()).toBe(0)
    expect(lines.join('\n')).not.toContain(PASSWORD)
  })

  it('says how its first sign-in went, for the camera\'s snapshot lookup to wait for', async () => {
    const device = await fake([CELL])
    expect(await run({ name: 'Porch', motion: true, onvif: linked(device, { password: 'wrong-Secret' }) }).source.signedIn).toBe('refused')
    expect(await run({ name: 'Porch', motion: true, onvif: linked(device, { address: await brokenLine() }) }).source.signedIn).toBe('failed')
    const { source } = run({ name: 'Porch', motion: true, onvif: linked(device) })
    await source.stop()
    expect(await source.signedIn).toBe('stopped')
  })

  it('hands over what the camera says of itself when it signs in, so the details need no second sign-in', async () => {
    const device = await fake([CELL])
    const onDevice = vi.fn()
    const { source } = run({ name: 'Porch', motion: true, onvif: linked(device) }, onDevice)
    expect(await source.signedIn).toBe('signed-in')
    expect(onDevice).toHaveBeenCalledWith(expect.objectContaining({ manufacturer: 'Acme', model: 'Cam 1000', firmwareVersion: 'V5.7.3 build 230512', serialNumber: 'ACME0001' }))
    expect(onDevice).toHaveBeenCalledTimes(1)
  })

  it('uses the most reliable motion topic the camera offers when the config names none', async () => {
    const device = await fake([CELL, ALARM])
    const { motion, lines } = run({ name: 'Porch', motion: true, onvif: linked(device) })
    await vi.waitFor(() => expect(lines.some(line => line.startsWith('debug ONVIF topics offered'))).toBe(true))

    device.emit({ topic: CELL, data: { IsMotion: 'true' } })
    device.emit({ topic: ALARM, data: { State: 'true' } })
    await vi.waitFor(() => expect(news(lines)).toHaveLength(2))
    expect(motion).toEqual([true])
    expect(lines.find(line => line.startsWith('debug ONVIF event tns1'))).toContain('CellMotionDetector')
  })

  it('follows the topics picked in the config, whatever the camera offers', async () => {
    const device = await fake([CELL, ALARM])
    const { motion, lines } = run({ name: 'Porch', motion: true, onvif: linked(device, { motion: { topics: [{ topic: `tns1:${CELL}` }] } }) })
    await vi.waitFor(() => expect(device.pullPoints()).toBe(1))

    device.emit({ topic: ALARM, data: { State: 'true' } })
    device.emit({ topic: CELL, data: { IsMotion: 'true' } })
    await vi.waitFor(() => expect(news(lines)).toHaveLength(2))
    await vi.waitFor(() => expect(motion).toEqual([true]))
  })

  it('takes motion for a sensor switched on with text, as the sensor exists', async () => {
    const device = await fake([CELL])
    const { source, motion } = run({ name: 'Porch', motion: 'true' as unknown as boolean, onvif: linked(device, { motion: { end: 'camera', join: 0 } }) })
    await vi.waitFor(() => expect(device.pullPoints()).toBe(1))
    device.emit({ topic: CELL, data: { IsMotion: 'true' } })
    await vi.waitFor(() => expect(motion).toEqual([true]))
    await source.stop()
  })

  it('takes no event for a sensor whose list is empty', async () => {
    const device = await fake([CELL])
    const { motion, lines } = run({ name: 'Porch', motion: true, onvif: linked(device, { motion: { topics: [] } }) })
    await vi.waitFor(() => expect(device.pullPoints()).toBe(1))

    device.emit({ topic: CELL, data: { IsMotion: 'true' } })
    await vi.waitFor(() => expect(news(lines)).toHaveLength(1))
    expect(motion).toEqual([])
  })

  it('warns once about an event of the camera\'s own state that counts as motion, and still counts it', async () => {
    const device = await fake([ALARM])
    const { motion, lines } = run({ name: 'Porch', motion: true, onvif: linked(device, { motion: { topics: [{ topic: ALARM }, { topic: 'tns1:Monitoring/ProcessorUsage' }] }, doorbell: { topics: [{ topic: 'Monitoring/ProcessorUsage' }] } }) })
    await vi.waitFor(() => expect(device.pullPoints()).toBe(1))
    device.emit({ topic: 'Monitoring/ProcessorUsage', data: { Value: '37' } })
    device.emit({ topic: 'Monitoring/ProcessorUsage', data: { Value: '41' } })
    await vi.waitFor(() => expect(motion).toEqual([true, true]))
    // The doorbell is off, so its list says nothing.
    expect(lines.filter(line => line.startsWith('warn'))).toEqual([expect.stringMatching(/^warn onvif\.motion\.topics counts Monitoring\/ProcessorUsage as motion\. /)])
  })

  it('says once that the camera refused the password, without the password', async () => {
    const device = await fake([CELL])
    const { lines } = run({ name: 'Porch', motion: true, onvif: linked(device, { password: 'wrong-Secret' }) })
    await vi.waitFor(() => expect(lines.filter(line => line.startsWith('warn'))).toEqual(['warn Lost the camera\'s ONVIF events: The camera refused the user name or password. Trying again.']))

    expect(lines.join('\n')).not.toMatch(/wrong-Secret|S3ntinel/)
  })

  it('says when the camera has no events', async () => {
    const device = await fake([])
    // An empty list still advertises the event service; this one has none.
    await device.close()
    const plain = await startFakeDevice({ auth: 'digest', password: PASSWORD })
    cleanup.push(() => plain.close())
    const { lines } = run({ name: 'Porch', doorbell: true, onvif: linked(plain) })

    await vi.waitFor(() => expect(lines).toContain('warn The camera offers no ONVIF events, so its own motion detection and doorbell are not used.'))
  })
})
