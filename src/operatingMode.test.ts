import type { Characteristic, HAP } from 'homebridge'

import type { Logger } from './logger.js'
import type { CameraConfig } from './settings.js'

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

import * as hap24 from '@homebridge/hap-nodejs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { StreamingDelegate } from './streamingDelegate.js'

// The camera's switches in the Home app, written on a real camera controller of HAP-NodeJS 2.4 and
// of the HAP-NodeJS that Homebridge brings, as HomeKit writes them.

interface FakePreBuffer {
  running: boolean
  startPreBuffer: () => Promise<void>
  stop: () => void
}
const fake = vi.hoisted(() => ({ prebuffers: [] as Array<FakePreBuffer> }))
vi.mock('./prebuffer.js', () => ({
  // A function, not an arrow: the code calls it with `new`.
  // eslint-disable-next-line prefer-arrow-callback
  PreBuffer: vi.fn(function () {
    const prebuffer: FakePreBuffer = {
      running: false,
      startPreBuffer: vi.fn(async () => {
        prebuffer.running = true
      }),
      stop: vi.fn(() => {
        prebuffer.running = false
      }),
    }
    fake.prebuffers.push(prebuffer)
    return prebuffer
  }),
}))

/** The HAP-NodeJS that Homebridge itself loads: 2.3.1 with Homebridge 2.5.1. */
async function homebridgeHap(): Promise<HAP> {
  const homebridge = createRequire(import.meta.url).resolve('homebridge')
  return import(pathToFileURL(createRequire(homebridge).resolve('@homebridge/hap-nodejs')).href)
}

const camera: CameraConfig = { name: 'Cam', motion: true, videoConfig: { source: '-i rtsp://192.0.2.10/stream', recording: true, prebuffer: true } }

/** A camera configured on an accessory, as Homebridge does, and its switches in the Home app. */
function setUp(hap: HAP): { delegate: StreamingDelegate, recording: Characteristic, cameraOn: Characteristic, running: () => boolean } {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() } as unknown as Logger
  const delegate = new StreamingDelegate(log, structuredClone(camera), { on: vi.fn() } as any, hap, {} as any)
  const accessory = new (hap as any).Accessory('Cam', hap.uuid.generate('operating-mode-test'))
  accessory.configureController(delegate.controller)
  const management = (delegate.controller as any).recordingManagement
  return {
    delegate,
    recording: management.recordingManagementService.getCharacteristic(hap.Characteristic.Active),
    cameraOn: management.operatingModeService.getCharacteristic(hap.Characteristic.HomeKitCameraActive),
    running: () => fake.prebuffers.at(-1)?.running ?? false,
  }
}

/** Writes a switch, as the Home app does, and lets HAP-NodeJS tell the plugin. */
async function write(characteristic: Characteristic, value: number): Promise<void> {
  characteristic.setValue(value)
  await new Promise(resolve => setImmediate(resolve))
}

beforeEach(() => {
  fake.prebuffers.splice(0)
})

describe('the prebuffer and the camera\'s switches in the Home app', () => {
  it('runs only while the switches allow recording, with HAP-NodeJS 2.4', async () => {
    const { delegate, recording, cameraOn, running } = setUp(hap24 as unknown as HAP)
    const recordingDelegate = delegate.recordingDelegate!
    const update = vi.spyOn(recordingDelegate, 'updateRecordingActive')

    await recordingDelegate.startPreBufferIfRecording()
    expect(running()).toBe(false)
    await write(recording, 1)
    expect(running()).toBe(true)

    // The camera switched off and on in the Home app, while recording stays on.
    await write(cameraOn, 0)
    expect(running()).toBe(false)
    expect(recordingDelegate.recordingAllowed()).toBe(false)
    await write(cameraOn, 1)
    expect(running()).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)

    await write(recording, 0)
    expect(running()).toBe(false)

    // Recording turned on while the camera is off starts nothing, also at startup, until the camera is on.
    await write(cameraOn, 0)
    await write(recording, 1)
    expect(running()).toBe(false)
    await recordingDelegate.startPreBufferIfRecording()
    expect(running()).toBe(false)
    await write(cameraOn, 1)
    expect(running()).toBe(true)
  })

  it('hears Record Audio turned off, with HAP-NodeJS 2.4', async () => {
    const { delegate, recording } = setUp(hap24 as unknown as HAP)
    const recordingDelegate = delegate.recordingDelegate as unknown as { recordAudioTurnedOff: number }
    const recordAudio = (delegate.controller as any).recordingManagement.recordingManagementService.getCharacteristic(hap24.Characteristic.RecordingAudioActive)
    await write(recording, 1)
    await write(recordAudio, 1)
    expect(recordingDelegate.recordAudioTurnedOff).toBe(0)
    await write(recordAudio, 0)
    expect(recordingDelegate.recordAudioTurnedOff).toBe(1)
    await write(recordAudio, 1)
    expect(recordingDelegate.recordAudioTurnedOff).toBe(1)
  })

  it('follows recording alone with the HAP-NodeJS of Homebridge before 2.6, as before', async () => {
    const hap = await homebridgeHap()
    const events = (hap.CameraControllerEvents ?? {}) as Record<string, string>
    // Once Homebridge brings HAP-NodeJS 2.4, the test above covers it.
    if ('OPERATING_MODE_CHANGED' in events) {
      return
    }
    const { delegate, recording, cameraOn, running } = setUp(hap)
    const recordingDelegate = delegate.recordingDelegate!

    await write(recording, 1)
    expect(running()).toBe(true)
    await write(cameraOn, 0)
    expect(running()).toBe(true)
    await write(recording, 0)
    expect(running()).toBe(false)
    await write(recording, 1)
    expect(running()).toBe(true)
    await recordingDelegate.startPreBufferIfRecording()
    expect(running()).toBe(true)
  })

  it('works with no camera controller events at all, as in the oldest HAP-NodeJS', () => {
    const { delegate } = setUp(hap24 as unknown as HAP)
    expect(() => delegate.recordingDelegate!.setController({} as any)).not.toThrow()
    const bare = new StreamingDelegate({ debug: vi.fn(), info: vi.fn() } as any, structuredClone(camera), { on: vi.fn() } as any, { ...(hap24 as any), CameraControllerEvents: undefined }, {} as any)
    expect(bare.recordingDelegate!.recordingAllowed()).toBe(false)
  })
})
