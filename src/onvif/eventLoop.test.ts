import type { OnvifClient, OnvifConnection, OnvifFailureKind, OnvifSubscription } from './client.js'
import type { EventLoopState } from './eventLoop.js'
import type { CameraEventMessage } from './match.js'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OnvifFailure } from './client.js'
import { EventLoop } from './eventLoop.js'

const MOTION: CameraEventMessage = { topic: 'tns1:RuleEngine/CellMotionDetector/Motion', operation: 'Changed', source: [], data: [{ name: 'IsMotion', value: 'true' }] }

type Script = (timeoutMs: number) => Promise<Array<CameraEventMessage>>

/** A camera that answers as the test says; by default each wait ends empty when its time is up. */
function fakeCamera(options: { events?: boolean, grantedMs?: number } = {}) {
  const log: Array<string> = []
  const at: Array<number> = []
  const script: Array<Script> = []
  const connectErrors: Array<OnvifFailure> = []
  const subscribeErrors: Array<OnvifFailure> = []
  const renewErrors: Array<OnvifFailure> = []
  let deliver: ((messages: Array<CameraEventMessage>) => void) | undefined
  let count = 0
  let pending: ((connection: OnvifConnection) => void) | undefined
  let holdConnect = false
  const note = (entry: string): void => {
    log.push(entry)
    at.push(Date.now())
  }

  const subscription = (id: number): OnvifSubscription => ({
    lifetimeMs: options.grantedMs ?? 600_000,
    pull: (timeoutMs, limit, signal) => {
      note(`pull ${id} ${timeoutMs} ${limit}`)
      const scripted = script.shift()
      if (scripted) {
        return scripted(timeoutMs)
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          deliver = undefined
          resolve([])
        }, timeoutMs)
        deliver = (messages) => {
          clearTimeout(timer)
          deliver = undefined
          resolve(messages)
        }
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new OnvifFailure('timeout', 'stopped'))
        })
      })
    },
    renew: async (lifetimeMs) => {
      note(`renew ${id} ${lifetimeMs}`)
      const error = renewErrors.shift()
      if (error) {
        throw error
      }
      return options.grantedMs ?? 600_000
    },
    synchronize: async () => note(`sync ${id}`),
    unsubscribe: async () => note(`unsubscribe ${id}`),
  })

  const connection: OnvifConnection = {
    session: { auth: 'digest', device: { manufacturer: 'Acme', model: 'DB-410', firmwareVersion: '', serialNumber: '', hardwareId: '' }, services: { media: true, media2: false, events: options.events ?? true }, profiles: [] },
    streamUri: async () => '',
    snapshotUri: async () => undefined,
    eventTopics: async () => [],
    eventCapabilities: async () => ({}),
    subscribe: async (lifetimeMs) => {
      note(`subscribe ${lifetimeMs}`)
      const error = subscribeErrors.shift()
      if (error) {
        throw error
      }
      return subscription(++count)
    },
    close: async () => note('close'),
  }

  const client: OnvifClient = {
    check: async () => ({}),
    connect: async () => {
      note('connect')
      const error = connectErrors.shift()
      if (error) {
        throw error
      }
      if (holdConnect) {
        return new Promise(resolve => (pending = resolve))
      }
      return connection
    },
  }

  return {
    client,
    log,
    at,
    script,
    connectErrors,
    subscribeErrors,
    renewErrors,
    emit: (messages: Array<CameraEventMessage>) => deliver?.(messages),
    holdConnect: () => (holdConnect = true),
    answerConnect: () => pending?.(connection),
  }
}

function failNow(kind: OnvifFailureKind): Script {
  return async () => {
    throw new OnvifFailure(kind, kind)
  }
}
const cutAfter = (ms: number): Script => () => new Promise((_resolve, reject) => setTimeout(() => reject(new OnvifFailure('unreachable', 'Nothing answered (ECONNRESET).')), ms))

let loops: Array<EventLoop> = []

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  const stopping = Promise.all(loops.map(loop => loop.stop()))
  await vi.runAllTimersAsync()
  await stopping
  loops = []
  vi.useRealTimers()
})

function listen(camera: ReturnType<typeof fakeCamera>, extra: Partial<ConstructorParameters<typeof EventLoop>[0]> = {}) {
  const events: Array<CameraEventMessage> = []
  const states: Array<[EventLoopState, string | undefined]> = []
  const loop = new EventLoop({
    client: camera.client,
    target: { address: 'http://192.0.2.10/onvif/device_service', username: 'admin', password: 'S3ntinel' },
    onEvents: messages => events.push(...messages),
    onState: (state, failure) => states.push([state, failure?.kind]),
    now: () => Date.now(),
    random: () => 1,
    ...extra,
  })
  loops.push(loop)
  loop.start()
  return { loop, events, states }
}

const pulls = (log: Array<string>): Array<string> => log.filter(entry => entry.startsWith('pull'))

describe('the event loop', () => {
  it('makes a pull point for 10 minutes, asks for the current states, and waits 60 s for up to 100 events', async () => {
    const camera = fakeCamera()
    const { events, states } = listen(camera)
    await vi.advanceTimersByTimeAsync(0)

    expect(camera.log).toEqual(['connect', 'subscribe 600000', 'sync 1', 'pull 1 60000 100'])
    camera.emit([MOTION])
    await vi.advanceTimersByTimeAsync(0)

    expect(events).toEqual([MOTION])
    expect(pulls(camera.log)).toHaveLength(2)
    expect(states).toEqual([['connecting', undefined], ['listening', undefined]])
  })

  it('renews at 80 % of the lifetime the camera granted, and no wait runs past it', async () => {
    const camera = fakeCamera({ grantedMs: 300_000 })
    listen(camera)
    await vi.advanceTimersByTimeAsync(240_000)

    expect(camera.log.slice(-2)).toEqual(['renew 1 600000', 'pull 1 60000 100'])
    expect(camera.at[camera.log.indexOf('renew 1 600000')]! - camera.at[0]!).toBe(240_000)
    expect(pulls(camera.log).slice(0, 4)).toEqual(Array.from({ length: 4 }).fill('pull 1 60000 100'))
  })

  it('cuts the wait short of a renewal that comes first', async () => {
    const camera = fakeCamera({ grantedMs: 100_000 })
    listen(camera)
    await vi.advanceTimersByTimeAsync(80_000)

    expect(pulls(camera.log).slice(0, 2)).toEqual(['pull 1 60000 100', 'pull 1 20000 100'])
    expect(camera.log).toContain('renew 1 600000')
  })

  it('makes a new pull point when a renewal fails', async () => {
    const camera = fakeCamera({ grantedMs: 100_000 })
    camera.renewErrors.push(new OnvifFailure('refused', 'Renew not supported'))
    const { states } = listen(camera)
    await vi.advanceTimersByTimeAsync(80_000)

    expect(camera.log.slice(-5)).toEqual(['renew 1 600000', 'unsubscribe 1', 'subscribe 600000', 'sync 2', 'pull 2 60000 100'])
    expect(states.map(([state]) => state)).toEqual(['connecting', 'listening', 'lost', 'listening'])
  })

  it('halves the wait for 10 minutes after the camera cut it short twice', async () => {
    const camera = fakeCamera()
    camera.script.push(cutAfter(20_000), cutAfter(20_000))
    const { states } = listen(camera)
    await vi.advanceTimersByTimeAsync(43_000)

    expect(pulls(camera.log)).toEqual(['pull 1 60000 100', 'pull 1 60000 100', 'pull 1 30000 100'])
    expect(states.map(([state]) => state)).toEqual(['connecting', 'listening'])
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    const last = pulls(camera.log).at(-1)
    expect(last).toBe('pull 1 60000 100')
    expect(camera.log.filter(entry => entry === 'connect')).toHaveLength(1)
  })

  it('does not ask in a loop a camera that answers at once with nothing', async () => {
    const camera = fakeCamera()
    camera.script.push(async () => [], async () => [])
    listen(camera)
    await vi.advanceTimersByTimeAsync(1500)

    expect(pulls(camera.log)).toHaveLength(2)
  })

  it('waits 60 s after the connection fails, then signs in again', async () => {
    const camera = fakeCamera()
    camera.script.push(failNow('unreachable'))
    const { states } = listen(camera)
    await vi.advanceTimersByTimeAsync(59_000)

    expect(camera.log).toEqual(['connect', 'subscribe 600000', 'sync 1', 'pull 1 60000 100', 'unsubscribe 1', 'close'])
    expect(states).toEqual([['connecting', undefined], ['listening', undefined], ['lost', 'unreachable']])
    await vi.advanceTimersByTimeAsync(1000)
    expect(camera.log.slice(6)).toEqual(['connect', 'subscribe 600000', 'sync 2', 'pull 2 60000 100'])
    expect(states.at(-1)).toEqual(['listening', undefined])
  })

  it('signs in again within 2 s when the connection fails after it held, and waits longer when it does not hold', async () => {
    const camera = fakeCamera()
    camera.script.push(async () => [MOTION], () => new Promise((_resolve, reject) => setTimeout(() => reject(new OnvifFailure('timeout', 'No answer.')), 65_000)), failNow('unreachable'))
    listen(camera)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(camera.log.slice(-2)).toEqual(['unsubscribe 1', 'close'])
    await vi.advanceTimersByTimeAsync(2000)
    expect(camera.log.slice(6)).toEqual(['close', 'connect', 'subscribe 600000', 'sync 2', 'pull 2 60000 100', 'unsubscribe 2', 'close'])
    // The second one failed at once: the camera is given its minute.
    await vi.advanceTimersByTimeAsync(59_000)
    expect(camera.log).toHaveLength(13)
    await vi.advanceTimersByTimeAsync(1000)
    expect(camera.log.at(-1)).toBe('pull 3 60000 100')
  })

  it('backs off from the start when the camera is gone after it held', async () => {
    const camera = fakeCamera()
    camera.script.push(async () => [], () => new Promise((_resolve, reject) => setTimeout(() => {
      camera.connectErrors.push(...Array.from({ length: 3 }, () => new OnvifFailure('unreachable', 'Nothing answered.')))
      reject(new OnvifFailure('timeout', 'No answer.'))
    }, 65_000)))
    listen(camera)
    await vi.advanceTimersByTimeAsync(90_000)
    const connecting = camera.log.flatMap((entry, index) => (entry === 'connect' ? [camera.at[index]! - camera.at[0]!] : []))
    // The empty answer waits a second; then 2 s, and 1 s, 2 s and 4 s after each refusal.
    expect(connecting).toEqual([0, 68_000, 69_000, 71_000, 75_000])
  })

  it('makes a new pull point when the camera forgot it, a second after the last at the soonest, then backs off while it refuses', async () => {
    const camera = fakeCamera()
    camera.script.push(async () => [MOTION], async () => {
      camera.subscribeErrors.push(...Array.from({ length: 3 }, () => new OnvifFailure('refused', 'Too many subscriptions')))
      throw new OnvifFailure('refused', 'No such subscription')
    })
    listen(camera)
    await vi.advanceTimersByTimeAsync(10_000)

    const subscribing = camera.log.flatMap((entry, index) => (entry.startsWith('subscribe') ? [camera.at[index]! - camera.at[0]!] : []))
    expect(subscribing).toEqual([0, 1000, 2000, 4000, 8000])
    expect(camera.log.filter(entry => entry === 'connect')).toHaveLength(4)
    expect(camera.log).toContain('pull 2 60000 100')
  })

  it('lets a burst of events through, and paces a camera that always answers at once', async () => {
    const camera = fakeCamera()
    camera.script.push(...Array.from({ length: 13 }, () => async () => [MOTION]))
    const { events } = listen(camera)
    await vi.advanceTimersByTimeAsync(900)
    expect(events).toHaveLength(10)
    await vi.advanceTimersByTimeAsync(2000)
    expect(events).toHaveLength(12)
    await vi.advanceTimersByTimeAsync(2000)
    expect(events).toHaveLength(13)

    // One that had to wait for its event ends the pacing.
    camera.script.push(...Array.from({ length: 9 }, () => async () => [MOTION]))
    camera.emit([MOTION])
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toHaveLength(23)
  })

  it('says each time it signed in', async () => {
    const camera = fakeCamera()
    camera.connectErrors.push(new OnvifFailure('unreachable', 'Nothing answered.'))
    camera.script.push(failNow('unreachable'))
    const onConnected = vi.fn()
    listen(camera, { onConnected })
    await vi.advanceTimersByTimeAsync(0)
    expect(onConnected).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(onConnected).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onConnected).toHaveBeenCalledTimes(2)
  })

  it('waits 10 minutes after the camera refused the password, as cameras lock out', async () => {
    const camera = fakeCamera()
    camera.connectErrors.push(new OnvifFailure('auth', 'The camera refused the user name or password.'))
    const { states } = listen(camera)
    await vi.advanceTimersByTimeAsync(9 * 60_000)

    expect(camera.log).toEqual(['connect'])
    expect(states.at(-1)).toEqual(['lost', 'auth'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(camera.log.slice(0, 3)).toEqual(['connect', 'connect', 'subscribe 600000'])
  })

  it('stops for a camera without events', async () => {
    const camera = fakeCamera({ events: false })
    const { states } = listen(camera)
    await vi.advanceTimersByTimeAsync(3600_000)

    expect(camera.log).toEqual(['connect', 'close'])
    expect(states.at(-1)).toEqual(['no-events', undefined])
  })

  it('ends the wait, the pull point and the connection when stopped, and then nothing', async () => {
    const camera = fakeCamera()
    const { loop, states } = listen(camera)
    await vi.advanceTimersByTimeAsync(5000)
    await loop.stop()

    expect(camera.log).toEqual(['connect', 'subscribe 600000', 'sync 1', 'pull 1 60000 100', 'unsubscribe 1', 'close'])
    expect(states.at(-1)).toEqual(['stopped', undefined])
    await vi.advanceTimersByTimeAsync(3600_000)
    expect(camera.log).toHaveLength(6)
  })

  it('lets go of a camera that answers the sign-in after the stop', async () => {
    const camera = fakeCamera()
    camera.holdConnect()
    const { loop } = listen(camera)
    await vi.advanceTimersByTimeAsync(0)
    const stopped = loop.stop()
    camera.answerConnect()
    await stopped

    expect(camera.log).toEqual(['connect', 'close'])
  })

  it('keeps going when the one who listens throws', async () => {
    const camera = fakeCamera()
    listen(camera, { onEvents: () => {
      throw new Error('listener failed')
    } })
    await vi.advanceTimersByTimeAsync(0)
    camera.emit([MOTION])
    await vi.advanceTimersByTimeAsync(0)

    expect(pulls(camera.log)).toHaveLength(2)
  })
})
