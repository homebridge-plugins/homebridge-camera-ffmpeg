import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { FfmpegPlatform } from './platform.js'

const client = Object.assign(new EventEmitter(), { publish: vi.fn(), subscribe: vi.fn(), end: vi.fn() })
vi.mock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }))
vi.mock('ffmpeg-for-homebridge', () => ({ default: '/usr/bin/ffmpeg' }))
vi.mock('homebridge', () => ({
  APIEvent: { DID_FINISH_LAUNCHING: 'didFinishLaunching', SHUTDOWN: 'shutdown' },
  CharacteristicEventTypes: { SET: 'set' },
  PlatformAccessoryEvent: { IDENTIFY: 'identify' },
}))

describe('streaming topic on MQTT', () => {
  it('publishes ON while the camera streams, and the current state on every connection', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), success: vi.fn() }
    const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', mqtt: '127.0.0.1', cameras: [] } as any, { on: vi.fn() } as any)
    const delegate: { onStreamingChange?: (streaming: boolean) => void } = {}
    platform.publishStreaming(delegate, { name: 'Nursery', mqtt: { streamTopic: 'nursery/streaming' } } as any)

    // A change before the connection is published once it connects.
    delegate.onStreamingChange!(true)
    await (platform as any).connectMqtt()
    client.emit('connect')
    expect(client.publish).toHaveBeenLastCalledWith('nursery/streaming', 'ON', { retain: true })

    delegate.onStreamingChange!(false)
    expect(client.publish).toHaveBeenLastCalledWith('nursery/streaming', 'OFF', { retain: true })

    client.emit('connect')
    expect(client.publish).toHaveBeenLastCalledWith('nursery/streaming', 'OFF', { retain: true })
  })

  it('needs the MQTT broker set', () => {
    const platform = new FfmpegPlatform({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any, { platform: 'Camera-ffmpeg', cameras: [] } as any, { on: vi.fn() } as any)
    const delegate: { onStreamingChange?: (streaming: boolean) => void } = {}
    platform.publishStreaming(delegate, { name: 'Nursery', mqtt: { streamTopic: 'nursery/streaming' } } as any)
    expect(delegate.onStreamingChange).toBeUndefined()
  })
})
