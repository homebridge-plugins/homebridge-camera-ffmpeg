import type { FakeDevice, FakeDeviceOptions } from '../../onvif/fakeDevice.test.helper.js'
import type { OnvifEvent } from '../protocol.js'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { fileProvenStore } from '../../automation/motionEnd.js'
import { onvifClient } from '../../onvif/adapter.js'
import { startFakeDevice } from '../../onvif/fakeDevice.test.helper.js'
import { OnvifListener } from './onvifEvents.js'

// A password no answer, event or error may ever show.
const PASSWORD = 'S3ntinel-pw'
const CELL = 'RuleEngine/CellMotionDetector/Motion'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step()
  }
})

async function device(options: FakeDeviceOptions = {}): Promise<FakeDevice> {
  const fake = await startFakeDevice({ auth: 'digest', password: PASSWORD, events: [CELL], ...options })
  cleanup.push(() => fake.close())
  return fake
}

function listener(options: { limitMs?: number, heartbeatMs?: number } = {}) {
  const events: Array<OnvifEvent> = []
  const storage = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-listen-'))
  const service = new OnvifListener({ client: onvifClient, send: event => events.push(event), storagePath: () => storage, ...options })
  cleanup.push(() => rmSync(storage, { recursive: true, force: true }))
  cleanup.push(() => service.close())
  return { service, events, storage }
}

const body = (fake: FakeDevice, extra: Record<string, unknown> = {}) => ({ ticket: 'l1', address: fake.address, username: 'admin', password: PASSWORD, ...extra })

describe('listening for the live event view', () => {
  it('opens a short pull point of its own, and sends what arrives with the time it came', async () => {
    const fake = await device()
    const { service, events } = listener()

    expect(await service.listen(body(fake))).toEqual({ ok: true, state: 'listening', topics: [CELL], clockOffsetMs: expect.any(Number) })
    await vi.waitFor(() => expect(events).toContainEqual({ ticket: 'l1', t: 'listening' }))
    expect(fake.pullPoints()).toBe(1)
    const create = fake.requests.find(request => request.operation === 'CreatePullPointSubscription')
    expect(create?.answered).toBe(true)

    fake.emit({ topic: CELL, data: { IsMotion: 'true' } })
    await vi.waitFor(() => expect(events.some(event => event.t === 'events')).toBe(true))
    const batch = events.find(event => event.t === 'events')
    expect(batch).toMatchObject({ t: 'events', events: [{ topic: `tns1:${CELL}`, data: [{ name: 'IsMotion', value: 'true' }], at: expect.any(Number) }] })

    expect(await service.sync({ ticket: 'l1' })).toEqual({ ok: true, done: true })
    await vi.waitFor(() => expect(events.filter(event => event.t === 'events').flatMap(event => (event as { events: Array<{ operation?: string }> }).events).some(arrived => arrived.operation === 'Initialized')).toBe(true))

    await service.stop({ ticket: 'l1' })
    expect(events.at(-1)).toEqual({ ticket: 'l1', t: 'ended', reason: 'stopped' })
    expect(fake.pullPoints()).toBe(0)
    expect(JSON.stringify(events)).not.toContain(PASSWORD)
  })

  it('stops after its time limit, and without the page\'s heartbeat', async () => {
    const fake = await device()
    const limited = listener({ limitMs: 300 })
    await limited.service.listen(body(fake))
    await vi.waitFor(() => expect(limited.events.at(-1)).toEqual({ ticket: 'l1', t: 'ended', reason: 'limit' }))
    await vi.waitFor(() => expect(fake.pullPoints()).toBe(0))

    const quiet = listener({ heartbeatMs: 300 })
    await quiet.service.listen(body(fake, { ticket: 'l2' }))
    expect(quiet.service.beat({ ticket: 'l2' })).toEqual({ ok: true, listening: true })
    await vi.waitFor(() => expect(quiet.events.at(-1)).toEqual({ ticket: 'l2', t: 'ended', reason: 'heartbeat' }))
    expect(quiet.service.beat({ ticket: 'l2' })).toEqual({ ok: true, listening: false })
  })

  it('listens to one camera at a time', async () => {
    const fake = await device()
    const { service, events } = listener()
    await service.listen(body(fake))
    await service.listen(body(fake, { ticket: 'l2' }))

    expect(events).toContainEqual({ ticket: 'l1', t: 'ended', reason: 'replaced' })
    await vi.waitFor(() => expect(fake.pullPoints()).toBe(1))
  })

  it('asks first when the camera allows one listener and the plugin is one', async () => {
    const fake = await device({ maxPullPoints: 1 })
    const { service } = listener()

    expect(await service.listen(body(fake, { pluginListens: true }))).toEqual({ ok: true, state: 'confirm', maxPullPoints: 1 })
    expect(fake.pullPoints()).toBe(0)
    expect(await service.listen(body(fake, { pluginListens: true, anyway: true }))).toMatchObject({ ok: true, state: 'listening' })
    expect(await service.listen(body(fake, { ticket: 'l3' }))).toMatchObject({ ok: true, state: 'listening' })
  })

  it('says when the camera has no events, or refuses the password, without the password', async () => {
    const plain = await device({ events: undefined })
    const { service, events } = listener()
    expect(await service.listen(body(plain))).toEqual({ ok: true, state: 'no-events' })

    const fake = await device()
    const answer = await service.listen(body(fake, { password: 'wrong' }))
    expect(answer).toEqual({ ok: false, error: { kind: 'auth', message: 'The camera refused the user name or password.' } })
    expect(JSON.stringify([answer, events])).not.toMatch(/S3ntinel|wrong/)
  })

  it('ends the pull point when the server stops', async () => {
    const fake = await device()
    const { service, events } = listener()
    await service.listen(body(fake))
    await vi.waitFor(() => expect(events).toContainEqual({ ticket: 'l1', t: 'listening' }))
    await service.close()

    expect(fake.pullPoints()).toBe(0)
    expect(events.at(-1)).toEqual({ ticket: 'l1', t: 'ended', reason: 'stopped' })
  })

  it('does not begin when stopped while it signs in', async () => {
    const fake = await device()
    const { service, events } = listener()
    const listening = service.listen(body(fake))
    await service.stop({ ticket: 'l1' })

    expect(await listening).toMatchObject({ ok: false })
    expect(fake.pullPoints()).toBe(0)
    expect(events).toEqual([])
  })
})

describe('the plugin\'s finding about stop events', () => {
  it('is read from the plugin\'s folder, and Reset takes it back', () => {
    const { service, storage } = listener()
    expect(service.motionEnd({ name: 'Porch' })).toEqual({ ok: true, proven: false })
    fileProvenStore(storage).setProven('Porch', true)
    expect(service.motionEnd({ name: 'Porch' })).toEqual({ ok: true, proven: true })

    expect(service.motionEndReset({ name: 'Porch' })).toEqual({ ok: true, reset: true })
    expect(service.motionEnd({ name: 'Porch' })).toEqual({ ok: true, proven: false })
    expect(service.motionEndReset({ name: 'Porch' })).toEqual({ ok: true, reset: false })
  })
})
