import type { CameraControllerCapabilitiesOptions, TierStream } from '@homebridge/hap-nodejs'
import type { PlatformAccessory } from 'homebridge'

import type { CameraConfig } from '../settings.js'
import type { ModernHap } from './gate.js'
import type { VoiceRoute } from './speaker.js'
import type { TierSource } from './tierSource.js'

import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as hap24 from '@homebridge/hap-nodejs'
import { CameraReporter } from '@homebridge/hap-nodejs/dist/lib/camera/diagnostics/CameraReporter.js'
import { SessionTalkback } from '@homebridge/hap-nodejs/dist/lib/camera/session/SessionTalkback.js'
import ffmpegForHomebridge from 'ffmpeg-for-homebridge'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { modernPlan } from '../config/modernForm.js'
import { Logger } from '../logger.js'
import { JPEG, startSnapshotCamera } from '../snapshotServer.test.helper.js'
import { keyframeFits, LAST_SNAPSHOT_MAX_AGE, LAST_SNAPSHOT_SIZES, ModernCamera, sensorUUID, smallStreamFor, SNAPSHOT_DEADLINE } from './camera.js'
import { modernHap } from './gate.js'

// A camera in HomeKit's newer form on HAP-NodeJS 2.4's own camera controller, driven through its API.

const ffmpeg = ffmpegForHomebridge && existsSync(ffmpegForHomebridge) ? ffmpegForHomebridge : undefined
const home = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-modern-'))

const MAIN = { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 20, bitrate: 1800 }
const SMALL = { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180 }

interface Built {
  camera: ModernCamera
  accessory: PlatformAccessory
  options: CameraControllerCapabilitiesOptions
  starts: Array<TierStream>
  log: Record<'debug' | 'info' | 'warn' | 'error', ReturnType<typeof vi.fn>>
}

const cameras: Array<Built> = []
afterEach(() => {
  for (const { camera, accessory } of cameras.splice(0)) {
    camera.stop()
    ;(accessory as any).removeController(camera.controller)
  }
})
afterAll(() => rmSync(home, { recursive: true, force: true }))

function config(settings: Record<string, unknown> = {}, videoConfig: Record<string, unknown> = {}): CameraConfig {
  return {
    name: 'Porch',
    motion: true,
    homekitForm: 'modern',
    ...settings,
    videoConfig: { source: '-i rtsp://192.0.2.10/main', subSource: '-i rtsp://192.0.2.10/sub', recording: true, prebuffer: true, tiers: [MAIN, SMALL], ...videoConfig },
  } as CameraConfig
}

/** The camera on a new accessory, as the platform sets it up, with HAP-NodeJS's options to it kept. */
function build(cameraConfig: CameraConfig, extra: { tierSource?: (tier: any) => TierSource, videoProcessor?: string, voiceRoute?: (after: Promise<void>) => VoiceRoute } = {}): Built {
  let options: CameraControllerCapabilitiesOptions | undefined
  const hap = { ...modernHap(hap24 as any)! } as ModernHap
  hap.CameraController = class extends hap24.CameraController {
    constructor(given: any) {
      options = given
      super(given)
    }
  } as any
  hap.DoorbellController = class extends hap24.DoorbellController {
    constructor(given: any) {
      options = given
      super(given)
    }
  } as any
  const accessory = new hap24.Accessory(cameraConfig.name!, hap24.uuid.generate(cameraConfig.name!)) as unknown as PlatformAccessory
  const motionSensor = cameraConfig.motion ? accessory.addService(new hap24.Service.MotionSensor(cameraConfig.name) as any) : undefined
  const doorbell = cameraConfig.doorbell ? accessory.addService(new hap24.Service.Doorbell(`${cameraConfig.name} Doorbell`) as any) : undefined
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }
  const starts: Array<TierStream> = []
  const camera = new ModernCamera({
    log: new Logger(log as any),
    cameraConfig,
    hap,
    accessory,
    videoProcessor: extra.videoProcessor ?? '/usr/bin/false',
    tiers: modernPlan(cameraConfig).tiers,
    motionSensor,
    doorbell,
    // The FFmpeg given makes the tiers; without it, the test sees each start.
    tierSource: extra.tierSource ?? (extra.videoProcessor ? undefined : () => ({ start: stream => void starts.push(stream) })),
    voiceRoute: extra.voiceRoute,
  })
  camera.start()
  accessory.configureController(camera.controller as any)
  const built = { camera, accessory, options: options!, starts, log }
  cameras.push(built)
  return built
}

/** Hands the controller the published accessory, as Homebridge's publish does: tiers can run from then on. */
function publish({ camera, accessory }: Built): void {
  camera.controller.handleAccessoryContext({ accessoryInformation: accessory.getService(hap24.Service.AccessoryInformation as any) as any, accessoryUUID: accessory.UUID, published: true } as any)
}

function turnRecordingOn({ accessory }: Built): void {
  accessory.getService(hap24.Service.CameraRecordingManagement as any)!.getCharacteristic(hap24.Characteristic.Active as any).setValue(1)
}

describe('a camera in HomeKit\'s newer form', () => {
  it('offers its tiers on one video sensor, with sound, the recording services and no speaker', () => {
    const built = build(config())
    const sensor = built.options.cameraCapabilities.videoSensors[0]!
    expect(sensor.uuid).toBe(sensorUUID(hap24 as any, built.accessory.UUID))
    expect(sensor.uuid).toBe(hap24.uuid.generate(`${built.accessory.UUID}:main`))
    expect(sensor).toMatchObject({ dimensions: { width: 1920, height: 1080 }, intent: hap24.CameraSensorIntent.MAIN, audio: { bitrate: 24 } })
    expect(sensor.tiers).toEqual([
      { id: 1, width: 1920, height: 1080, frameRate: 20, bitrate: 1800, quality: hap24.CameraVideoQuality.HIGH, use: 'both', keepRunning: false },
      { id: 2, width: 640, height: 360, frameRate: 15, bitrate: 180, quality: hap24.CameraVideoQuality.LOW, use: 'view', keepRunning: false },
    ])
    expect('talkbackStarted' in built.options.cameraCapabilities.streaming.delegate).toBe(false)

    const services = built.accessory.services.map(service => service.UUID)
    for (const service of [hap24.Service.CameraMultiTierRTPStreamManagement, hap24.Service.CameraWebRTCStreamManagement, hap24.Service.CameraRecordingManagement, hap24.Service.Microphone, hap24.Service.MotionSensor]) {
      expect(services).toContain(service.UUID)
    }
    expect(services).not.toContain(hap24.Service.Speaker.UUID)
    expect(services).not.toContain(hap24.Service.CameraRTPStreamManagement.UUID)
    const motion = built.accessory.getService(hap24.Service.MotionSensor as any)!
    expect(built.accessory.getService(hap24.Service.CameraRecordingManagement as any)!.linkedServices).toContain(motion)
  })

  it('records from a prebuffer while recording is on, and declines every recording while it is off', () => {
    const on = build(config())
    expect(on.options.cameraCapabilities.recording).toMatchObject({ prebuffer: true })
    expect((on.options.cameraCapabilities.recording as any).shouldRecord({})).toBe(true)
    const onDemand = build(config({ name: 'Garage' }, { prebuffer: false }))
    expect(onDemand.options.cameraCapabilities.recording).toMatchObject({ prebuffer: false })
    const off = build(config({ name: 'Shed' }, { recording: false, prebuffer: true }))
    expect(off.options.cameraCapabilities.recording).toMatchObject({ prebuffer: false })
    expect((off.options.cameraCapabilities.recording as any).shouldRecord({})).toBe(false)
    expect(off.accessory.getService(hap24.Service.CameraRecordingManagement as any)).toBeDefined()
  })

  it('starts a tier HomeKit keeps running once the camera is published, through the tier source', () => {
    const built = build(config({}, { tiers: [MAIN, { ...SMALL, keepRunning: true }] }))
    expect(built.starts).toEqual([])
    publish(built)
    expect(built.starts.map(stream => [stream.tier.id, stream.reason, stream.tier.sound])).toEqual([[2, 'keepRunning', true]])
  })

  it('starts the recorded tier for the prebuffer when recording is turned on in the Home app, and none while recording is off', async () => {
    const on = build(config())
    publish(on)
    expect(on.starts).toEqual([])
    turnRecordingOn(on)
    await vi.waitFor(() => expect(on.starts.map(stream => [stream.tier.id, stream.reason])).toEqual([[1, 'keepRunning']]))

    const off = build(config({ name: 'Shed' }, { recording: false }))
    publish(off)
    turnRecordingOn(off)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(off.accessory.getService(hap24.Service.CameraRecordingManagement as any)!.getCharacteristic(hap24.Characteristic.Active as any).value).toBe(1)
    expect(off.starts).toEqual([])
  })

  it('tells when HomeKit starts and stops watching or recording', () => {
    const built = build(config())
    const changes: Array<boolean> = []
    built.camera.onStreamingChange = streaming => changes.push(streaming)
    const controller = built.camera.controller as any
    controller.emit('live-view-started', { sensorUUID: 'x', sessionIdentifier: 'a', where: 'home', tierId: 2 })
    controller.emit('live-view-started', { sensorUUID: 'x', sessionIdentifier: 'b', where: 'away' })
    controller.emit('recording-started', { sensorUUID: 'x', tierIds: [1], streamId: 1 })
    controller.emit('live-view-ended', { sensorUUID: 'x', sessionIdentifier: 'a', where: 'home', tierId: 2 })
    controller.emit('live-view-ended', { sensorUUID: 'x', sessionIdentifier: 'b', where: 'away' })
    expect(changes).toEqual([true])
    controller.emit('recording-ended', { sensorUUID: 'x', tierIds: [1], streamId: 1, outcome: 'ended', segments: 4 })
    expect(changes).toEqual([true, false])
    expect(built.log.info).toHaveBeenCalledWith('[Porch] HomeKit Secure Video recording 1 ended: 4 segments.')
  })

  it('logs the problems HAP-NodeJS reports under the camera\'s name, a tier\'s failure with debug, as the tier source has logged it', async () => {
    const built = build(config())
    const report = (uuid: string, problem: Record<string, unknown>): void => channel(hap24.cameraProblemsChannel(uuid)).publish({ accessoryUUID: uuid, ...problem })
    report(built.accessory.UUID, { kind: 'store-full', level: 'warning', sentence: 'The camera buffer is full.' })
    report(built.accessory.UUID, { kind: 'stream-failed', cause: 'plugin', level: 'warning', sentence: 'Tier 1 failed.', sensorUUID: 'x', tierId: 1 })
    report(built.accessory.UUID, { kind: 'library-failure', level: 'error', sentence: 'Something broke.' })
    report(hap24.uuid.generate('another camera'), { kind: 'store-full', level: 'warning', sentence: 'The camera buffer is full.' })
    await vi.waitFor(() => expect(built.log.error).toHaveBeenCalled())
    expect(built.log.warn.mock.calls).toEqual([['[Porch] The camera buffer is full.']])
    expect(built.log.error.mock.calls).toEqual([['[Porch] Something broke.']])
    built.camera.stop()
    report(built.accessory.UUID, { kind: 'store-full', level: 'warning', sentence: 'Again.' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(built.log.warn).toHaveBeenCalledTimes(1)
  })

  it('warns once when HAP-NodeJS refuses what a tier passes through, until the tier gives a picture again', async () => {
    const built = build(config())
    const report = (problem: Record<string, unknown>): void => channel(hap24.cameraProblemsChannel(built.accessory.UUID)).publish({ accessoryUUID: built.accessory.UUID, sensorUUID: 'x', ...problem })
    const refused = { kind: 'stream-failed', cause: 'refused', level: 'warning', tierId: 1, sentence: 'HAP-NodeJS refused the stream of the video tier 1 (The stream\'s video track\'s sample entry is avc1, which is neither hev1 nor hvc1.), and HAP-NodeJS asks for it again.' }
    report(refused)
    report(refused)
    report({ ...refused, tierId: 2 })
    await vi.waitFor(() => expect(built.log.warn).toHaveBeenCalledTimes(2))
    expect(built.log.warn.mock.calls[0]).toEqual([expect.stringMatching(/^\[Porch\] HAP-NodeJS refused the stream of the video tier 1 .* A tier passes the camera's stream through, which must be H\.265: check the stream's codec in the camera's settings\.$/)])
    report({ kind: 'tier-resumed', level: 'warning', tierId: 1, sentence: 'Tier 1 is back.' })
    report(refused)
    await vi.waitFor(() => expect(built.log.warn).toHaveBeenCalledTimes(4))
    expect(built.log.warn.mock.calls[3]![0]).toMatch(/video tier 1 .* must be H\.265/)
  })

  it('has a speaker with a way to talk back, and plays one viewer\'s voice at a time through it, as HAP-NodeJS hands it over', async () => {
    const opened: Array<{ packets: Array<number>, closed: boolean }> = []
    const voiceRoute = (): VoiceRoute => {
      const record = { packets: [] as Array<number>, closed: false }
      opened.push(record)
      return { write: packet => void record.packets.push(packet.readUInt16BE(2)), close: () => void (record.closed = true), closed: Promise.resolve() }
    }
    const built = build(config({}, { returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' }), { voiceRoute })
    expect(built.accessory.getService(hap24.Service.Speaker as any)).toBeDefined()
    expect(built.camera.talkback).toMatchObject({ way: 'ffmpeg' })
    const delegate = built.options.cameraCapabilities.streaming.delegate
    expect(typeof delegate.talkbackStarted).toBe('function')
    publish(built)

    // Each viewer's talkback as HAP-NodeJS runs it for a session, its problems on the camera's channel.
    const reporter = new CameraReporter(() => ({ accessoryUUID: built.accessory.UUID, accessoryInformation: built.accessory.getService(hap24.Service.AccessoryInformation as any) } as any))
    const viewer = (name: string): { write: (sequence: number) => boolean, end: () => void } => {
      const stack: Array<() => void> = []
      const talkback = new SessionTalkback({ defer: release => void stack.push(release), ended: () => false, reporter, sensorUUID: 'x', session: `multi-tier session ${name}`, sessionIdentifier: name, start: talker => delegate.talkbackStarted?.(talker) })
      const packet = (sequence: number): Buffer => Buffer.from([0x80, 110, sequence >> 8, sequence & 0xFF, 0, 0, 0, 0, 0, 0, 0, 1, 0xFC])
      return { write: sequence => talkback.write(packet(sequence)), end: () => stack.splice(0).reverse().forEach(release => release()) }
    }
    const first = viewer('A')
    const second = viewer('B')
    expect(first.write(1)).toBe(true)
    expect(second.write(100)).toBe(true)
    first.write(2)
    expect(opened.map(route => route.packets)).toEqual([[1, 2]])
    first.end()
    second.write(101)
    expect(opened.map(route => [route.packets, route.closed])).toEqual([[[1, 2], true], [[101], false]])
    built.camera.stop()
    expect(opened[1]!.closed).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(built.log.warn).not.toHaveBeenCalled()
    expect(built.log.error).not.toHaveBeenCalled()
  })

  it('has no speaker without a way to talk back, or with a talkback block it cannot use', () => {
    for (const videoConfig of [{}, { talkback: { type: 'reolink' } }, { talkback: { https: false } }]) {
      const built = build(config({ name: `Shed ${JSON.stringify(videoConfig)}` }, videoConfig))
      expect(built.accessory.getService(hap24.Service.Speaker as any)).toBeUndefined()
      expect('talkbackStarted' in built.options.cameraCapabilities.streaming.delegate).toBe(false)
    }
    const tplink = build(config({ name: 'Yard' }, { talkback: { type: 'tplink' } }))
    expect(tplink.accessory.getService(hap24.Service.Speaker as any)).toBeDefined()
    expect(tplink.camera.talkback).toMatchObject({ way: 'built-in', target: { type: 'tplink', host: '192.0.2.10' } })
  })

  it('is a doorbell with the doorbell it is given, without a motion sensor', () => {
    const built = build(config({ motion: false, doorbell: true }))
    expect(built.camera.controller).toBeInstanceOf(hap24.DoorbellController)
    const doorbell = built.accessory.getService(hap24.Service.Doorbell as any)!
    expect(built.accessory.services.filter(service => service.UUID === hap24.Service.Doorbell.UUID)).toEqual([doorbell])
    expect(doorbell.isPrimaryService).toBe(true)
    ;(built.camera.controller as any).ringDoorbell()
    expect(doorbell.getCharacteristic(hap24.Characteristic.ProgrammableSwitchEvent as any).value).toBe(hap24.Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS)
  })

  it('leaves nothing behind when HAP-NodeJS refuses it', () => {
    const subscribe = vi.fn(hap24.onCameraProblem)
    const accessory = new hap24.Accessory('Bare', hap24.uuid.generate('Bare'))
    const before = accessory.services.length
    const cameraConfig = config({ name: 'Bare', motion: false })
    expect(() => new ModernCamera({
      log: new Logger({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() } as any),
      cameraConfig,
      hap: { ...modernHap(hap24 as any)!, onCameraProblem: subscribe },
      accessory: accessory as any,
      videoProcessor: '/usr/bin/false',
      tiers: modernPlan({ ...cameraConfig, motion: true }).tiers,
    })).toThrow(TypeError)
    expect(subscribe).not.toHaveBeenCalled()
    expect(accessory.services).toHaveLength(before)
  })
})

describe('the snapshots of a camera in HomeKit\'s newer form', () => {
  it('are an image posted with an event while it lasts', async () => {
    const built = build(config())
    const posted = Buffer.from([0xFF, 0xD8, 0xFF, 0xD9])
    built.camera.useSnapshot(posted)
    expect(await built.options.cameraCapabilities.snapshot({ width: 1920, height: 1080, sensorUUID: 'x' }, new AbortController().signal)).toBe(posted)
  })

  it('are the last one sent at that size when the camera takes too long, while it is recent', async () => {
    const built = build(config())
    vi.useFakeTimers()
    try {
      const first = Buffer.from('first')
      const slow = Buffer.from('slow')
      let finish: (image: Buffer) => void = () => {}
      const handle = vi.spyOn(built.camera.snapshots, 'handleRequest')
        .mockResolvedValueOnce(first)
        .mockImplementationOnce(async () => await new Promise<Buffer>((resolve) => {
          finish = resolve
        }))
      const snapshot = (width: number, height: number): Promise<Buffer> => built.options.cameraCapabilities.snapshot({ width, height, sensorUUID: 'x' }, new AbortController().signal)

      expect(await snapshot(1920, 1080)).toBe(first)
      const late = snapshot(1920, 1080)
      let answered: Buffer | undefined
      void late.then((image) => {
        answered = image
      })
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DEADLINE - 100)
      expect(answered).toBeUndefined()
      await vi.advanceTimersByTimeAsync(100)
      expect(answered).toBe(first)
      // The slow picture, when it comes, is the one the next late request gets.
      finish(slow)
      await vi.advanceTimersByTimeAsync(0)
      handle.mockImplementationOnce(async () => await new Promise<Buffer>(() => {}))
      const next = snapshot(1920, 1080)
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DEADLINE)
      expect(await next).toBe(slow)

      // Another size, or a last picture too old, waits for the camera.
      const other = Buffer.from('other')
      handle.mockImplementationOnce(async () => await new Promise<Buffer>(resolve => setTimeout(resolve, 8000, other)))
      const otherSize = snapshot(640, 360)
      await vi.advanceTimersByTimeAsync(8000)
      expect(await otherSize).toBe(other)
      await vi.advanceTimersByTimeAsync(LAST_SNAPSHOT_MAX_AGE + 1)
      const older = Buffer.from('older')
      handle.mockImplementationOnce(async () => await new Promise<Buffer>(resolve => setTimeout(resolve, 8000, older)))
      const stale = snapshot(640, 360)
      await vi.advanceTimersByTimeAsync(8000)
      expect(await stale).toBe(older)
    } finally {
      vi.useRealTimers()
    }
  })

  it('are fetched from the small stream for a size one of its tiers covers, and from the main stream otherwise', () => {
    const tiers = [{ stream: 'source', width: 1920, height: 1080 }, { stream: 'subSource', width: 640, height: 360 }] as any
    const videoConfig = { source: '-i rtsp://camera/main', subSource: ' -i rtsp://camera/sub ' }
    expect(smallStreamFor(videoConfig, tiers, 640, 360)).toBe('-i rtsp://camera/sub')
    expect(smallStreamFor(videoConfig, tiers, 320, 240)).toBe('-i rtsp://camera/sub')
    expect(smallStreamFor(videoConfig, tiers, 1280, 720)).toBeUndefined()
    expect(smallStreamFor(videoConfig, tiers, 640, 480)).toBeUndefined()
    // Without a tier of it, its size is not known.
    expect(smallStreamFor(videoConfig, [tiers[0]], 320, 180)).toBeUndefined()
    expect(smallStreamFor({ source: videoConfig.source }, tiers, 320, 180)).toBeUndefined()
    // Video filters are written for the main stream's picture.
    expect(smallStreamFor({ ...videoConfig, videoFilter: 'crop=1280:720:0:0' }, tiers, 320, 180)).toBeUndefined()
    expect(smallStreamFor({ ...videoConfig, videoFilter: 'none' }, tiers, 320, 180)).toBe('-i rtsp://camera/sub')
    // As the camera's tiers say.
    const built = build(config())
    expect(built.camera.snapshots.fetchInput({ width: 640, height: 360 })).toBe('-i rtsp://192.0.2.10/sub')
    expect(built.camera.snapshots.fetchInput({ width: 1920, height: 1080 })).toBe('-i rtsp://192.0.2.10/main')
  })

  it('take HomeKit\'s keyframe up to 10 seconds old for a periodic request and up to 3 for an event, as in the standard form', async () => {
    const built = build(config())
    const service = built.camera.snapshots as any
    vi.spyOn(service, 'decodeKeyframe').mockResolvedValue(Buffer.from('decoded'))
    vi.spyOn(service, 'fetchFfmpegSnapshot').mockResolvedValue(Buffer.from('fetched'))
    vi.spyOn(service, 'resizeSnapshot').mockImplementation(async (image: any) => image)
    const keyframe = (age: number): any => ({ movie: Buffer.from(`movie ${age}`), age, width: 640, height: 360 })
    const snapshot = async (reason: number, age: number): Promise<string> => (await built.options.cameraCapabilities.snapshot({ width: 640, height: 360, reason, sensorUUID: 'x', keyframe: keyframe(age) }, new AbortController().signal)).toString()
    expect(await snapshot(0, 8000)).toBe('decoded')
    expect(await snapshot(1, 8000)).toBe('fetched')
    expect(await snapshot(1, 2000)).toBe('decoded')
    expect(await snapshot(0, 11_000)).toBe('fetched')
  })

  it('leave out a keyframe of the small stream when they have video filters, which are written for the main stream', async () => {
    const tiers = [MAIN, SMALL] as any
    const cropped = { videoFilter: 'crop=1280:720:0:0' }
    expect(keyframeFits(cropped, tiers, 1920, 1080)).toBe(true)
    expect(keyframeFits(cropped, tiers, 640, 360)).toBe(false)
    // One tier alone needs no telling apart, whatever size the camera sends it at.
    expect(keyframeFits(cropped, [MAIN] as any, 1920, 1088)).toBe(true)
    expect(keyframeFits(cropped, [SMALL] as any, 640, 360)).toBe(false)
    expect(keyframeFits({}, tiers, 640, 360)).toBe(true)
    expect(keyframeFits({ videoFilter: 'none' }, tiers, 640, 360)).toBe(true)

    const built = build(config({}, cropped))
    const service = built.camera.snapshots as any
    const decode = vi.spyOn(service, 'decodeKeyframe').mockResolvedValue(Buffer.from('decoded'))
    const fetch = vi.spyOn(service, 'fetchFfmpegSnapshot').mockResolvedValue(Buffer.from('fetched'))
    vi.spyOn(service, 'resizeSnapshot').mockImplementation(async (image: any) => image)
    const snapshot = async (width: number, height: number): Promise<string> => (await built.options.cameraCapabilities.snapshot({ width: 640, height: 360, reason: 0, sensorUUID: 'x', keyframe: { movie: Buffer.from(`${width}`), age: 100, width, height } as any }, new AbortController().signal)).toString()
    expect(await snapshot(640, 360)).toBe('fetched')
    expect(fetch.mock.calls[0]![0]).toBe('-i rtsp://192.0.2.10/main')
    expect(decode).not.toHaveBeenCalled()
    expect(await snapshot(1920, 1080)).toBe('decoded')
  })

  it('keep the last one sent for the few sizes asked most recently, and hand the service HAP-NodeJS\'s keyframe and signal', async () => {
    const built = build(config())
    const handle = vi.spyOn(built.camera.snapshots, 'handleRequest').mockImplementation(async request => Buffer.from(`${request.width}`))
    const signal = new AbortController().signal
    const keyframe = { movie: Buffer.from('movie'), age: 500, width: 640, height: 360 }
    const latest = vi.spyOn(built.camera.controller, 'latestKeyframe')
    for (let index = 0; index < 10; index++) {
      await built.options.cameraCapabilities.snapshot({ width: 100 + index, height: 100, sensorUUID: 'x', keyframe: keyframe as any }, signal)
    }
    const kept = (built.camera as any).lastSnapshots as Map<string, unknown>
    expect([...kept.keys()]).toEqual(Array.from({ length: LAST_SNAPSHOT_SIZES }, (_, index) => `${106 + index}x100`))
    // Asked again, a size is the most recent.
    await built.options.cameraCapabilities.snapshot({ width: 106, height: 100, sensorUUID: 'x' }, signal)
    expect([...kept.keys()].at(-1)).toBe('106x100')
    const [, context] = handle.mock.calls[0]!
    expect(context!.signal).toBe(signal)
    const handed = context!.keyframe!()!
    expect(handed.mp4()).toBe(keyframe.movie)
    expect(Date.now() - handed.time).toBeGreaterThanOrEqual(500)
    expect(latest).not.toHaveBeenCalled()
  })

  it('come from the camera\'s own snapshot before the newest keyframe HomeKit holds, also one the camera gives through ONVIF', async () => {
    const own = await startSnapshotCamera({ auth: { scheme: 'digest' } })
    try {
      const keyframe = { movie: Buffer.from('movie'), age: 0, width: 640, height: 360 }
      const configured = build(config({}, { stillImageSource: `http://admin:S3ntinel@127.0.0.1:${own.port}/snap.jpg` }))
      const latest = vi.spyOn(configured.camera.controller, 'latestKeyframe').mockReturnValue(keyframe as any)
      expect(await configured.options.cameraCapabilities.snapshot({ width: 1920, height: 1080, sensorUUID: 'x' }, new AbortController().signal)).toEqual(JPEG)
      expect(latest).not.toHaveBeenCalled()

      const linked = build(config({ name: 'Gate', onvif: { address: `http://127.0.0.1:${own.port}/onvif/device_service`, username: 'admin', password: 'S3ntinel' } }))
      const linkedLatest = vi.spyOn(linked.camera.controller, 'latestKeyframe').mockReturnValue(keyframe as any)
      expect(linked.camera.snapshots.camera.useOnvif(`${own.base}/snap.jpg`)).toBe(true)
      expect(await linked.options.cameraCapabilities.snapshot({ width: 1920, height: 1080, sensorUUID: 'x' }, new AbortController().signal)).toEqual(JPEG)
      expect(linkedLatest).not.toHaveBeenCalled()
      expect(own.requests.filter(request => request.authorization?.startsWith('Digest username="admin"'))).toHaveLength(2)
    } finally {
      await own.close()
    }
  })

  // A camera's stream as the camera sends it, played in real time: 640x360 H.265 at 15 frames a
  // second, a keyframe each second, for four seconds.
  it.skipIf(!ffmpeg)('come from the newest keyframe of a running tier, decoded at the size asked, end to end', async () => {
    const camera = join(home, 'camera.mkv')
    const made = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=15:d=4', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'keyint=15:min-keyint=15:scenecut=0:log-level=error', '-y', camera])
    expect(made.status, made.stderr.toString()).toBe(0)
    const built = build(config({}, { source: `-re -i ${camera}`, tiers: [{ ...SMALL, stream: 'source', keepRunning: true }], prebuffer: false, audio: false, debug: true }), { videoProcessor: ffmpeg })
    publish(built)
    await vi.waitFor(() => expect(built.camera.controller.latestKeyframe()).toBeDefined(), { timeout: 10_000 })
    expect(built.camera.controller.latestKeyframe()).toMatchObject({ width: 640, height: 360 })

    // As HAP-NodeJS calls it: with the newest keyframe, as latestKeyframe() answers it then.
    const image = await built.options.cameraCapabilities.snapshot({ width: 320, height: 180, sensorUUID: built.options.cameraCapabilities.videoSensors[0]!.uuid, keyframe: built.camera.controller.latestKeyframe() }, new AbortController().signal)
    expect([...image.subarray(0, 3)]).toEqual([0xFF, 0xD8, 0xFF])
    const probe = spawnSync(ffmpeg!, ['-hide_banner', '-i', 'pipe:', '-f', 'null', '-'], { input: image })
    expect(probe.stderr.toString()).toMatch(/mjpeg.*320x180/)
    // With debug for the camera, the plugin's debug lines go to the log as information.
    expect(built.log.info.mock.calls.flat().join('\n')).toMatch(/Sending snapshot: 320 x 180 \(the newest keyframe HomeKit holds, \d\.\d seconds old\)/)
    // HAP-NodeJS ends the tier with the camera, which stops FFmpeg.
  }, 20_000)
})
