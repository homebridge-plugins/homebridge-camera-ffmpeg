import type { HAP, PlatformAccessory } from 'homebridge'

import type { CameraConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execPath } from 'node:process'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ffmpegCapabilities, knownCapabilities } from './ffmpeg/capabilities.js'
import { ModernCamera } from './modern/camera.js'
import { VIDEO_FILTER_NOT_APPLIED, VIDEO_FILTER_SNAPSHOTS_ONLY } from './modern/messages.js'
import { CAPABILITIES_WAIT, FfmpegPlatform } from './platform.js'

// A camera that asks for HomeKit's newer form, set up by the platform on a real accessory: in that
// form where it can be, and otherwise in the standard form, with why in the log.

// The prebuffer would start FFmpeg; nothing here records.
vi.mock('./prebuffer.js', () => ({
  // A function, not an arrow: the code calls it with `new`.
  // eslint-disable-next-line prefer-arrow-callback
  PreBuffer: vi.fn(function () {
    return { running: false, startPreBuffer: vi.fn(async () => {}), stop: vi.fn() }
  }),
}))

// The FFmpeg that comes with the plugin is missing where its download was skipped, as npm 12 does,
// and the start-up warning about that would join the warnings checked here. settings.test.ts tests
// that warning; here the FFmpeg counts as installed, and the one the plugin runs stays as it is.
vi.mock('./settings.js', async importOriginal => ({ ...await importOriginal<typeof import('./settings.js')>(), bundledFfmpeg: 'ffmpeg' }))

interface Library {
  hap: HAP
  IdentifierCache: new (username: string) => unknown
}

const require = createRequire(import.meta.url)

async function library(entry: string): Promise<Library> {
  const hap = await import(pathToFileURL(entry).href)
  const { IdentifierCache } = await import(pathToFileURL(join(dirname(entry), 'lib', 'model', 'IdentifierCache.js')).href)
  return { hap, IdentifierCache }
}

const hap24 = (): Promise<Library> => library(require.resolve('@homebridge/hap-nodejs'))
/** The HAP-NodeJS of Homebridge 2.5, before the newer form. */
const hap23 = (): Promise<Library> => library(require.resolve('hap-nodejs-2.3'))

const MAIN = { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 20, bitrate: 1800 }
const SMALL = { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 15, bitrate: 180 }

function camera(settings: Record<string, unknown> = {}, videoConfig: Record<string, unknown> = {}): CameraConfig {
  return {
    name: 'Porch',
    motion: true,
    homekitForm: 'modern',
    ...settings,
    videoConfig: { source: '-i rtsp://192.0.2.10/main', subSource: '-i rtsp://192.0.2.10/sub', recording: true, tiers: [MAIN, SMALL], ...videoConfig },
  } as CameraConfig
}

interface SetUp {
  platform: FfmpegPlatform
  accessory: PlatformAccessory
  log: Record<'debug' | 'info' | 'warn' | 'error', ReturnType<typeof vi.fn>>
}

const setUps: Array<SetUp> = []
afterEach(() => {
  // Stops listening to the problems of each camera in the newer form.
  for (const { platform, accessory } of setUps.splice(0)) {
    const delegate = (platform as any).delegates.get(accessory.UUID)
    if (delegate instanceof ModernCamera) {
      delegate.stop()
    }
  }
})

function setUp(hap: HAP, cameraConfig: CameraConfig, accessory?: PlatformAccessory, videoProcessor?: string): SetUp {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }
  const api = { hap, on: vi.fn(), user: { storagePath: () => undefined } }
  const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', videoProcessor, cameras: [cameraConfig] } as any, api as any)
  accessory ??= new (hap as any).Accessory(cameraConfig.name, hap.uuid.generate(cameraConfig.name!)) as PlatformAccessory
  platform.setupAccessory(accessory, cameraConfig)
  const result = { platform, accessory, log }
  setUps.push(result)
  return result
}

/** The accessory as Homebridge's cache gives it back after a run with this config, numbered as it was published. */
function cached({ hap, IdentifierCache }: Library, cameraConfig: CameraConfig, cache: unknown): { accessory: PlatformAccessory, sensorIid: number } {
  const { platform, accessory } = setUp(hap, cameraConfig)
  ;(accessory as any)._assignIDs(cache ?? new IdentifierCache('AA:BB:CC:DD:EE:02'))
  const delegate = (platform as any).delegates.get(accessory.UUID)
  if (delegate instanceof ModernCamera) {
    delegate.stop()
  }
  return {
    accessory: (hap as any).Accessory.deserialize(JSON.parse(JSON.stringify((hap as any).Accessory.serialize(accessory)))),
    sensorIid: accessory.getService(hap.Service.MotionSensor)!.iid!,
  }
}

function serviceNames(hap: HAP, accessory: PlatformAccessory): Array<string> {
  const names = new Map(Object.entries(hap.Service).flatMap(([name, type]) => typeof (type as any)?.UUID === 'string' ? [[(type as any).UUID as string, name]] : []))
  return accessory.services.map(service => names.get(service.UUID) ?? service.UUID).sort()
}

const LEGACY = 'CameraRTPStreamManagement'
const MODERN = ['CameraMultiTierRTPStreamManagement', 'CameraWebRTCStreamManagement']

describe('a camera that asks for HomeKit\'s newer form', () => {
  it('takes it with HAP-NodeJS 2.4, saying what it asks of the home', async () => {
    const { hap } = await hap24()
    const { platform, accessory, log } = setUp(hap, camera({}, { videoFilter: 'hflip' }))
    const services = serviceNames(hap, accessory)
    expect(services).toEqual(expect.arrayContaining([...MODERN, 'CameraRecordingManagement', 'Microphone', 'MotionSensor']))
    expect(services).not.toContain(LEGACY)
    // Speaker and TelevisionSpeaker share a UUID, which the names above cannot tell apart.
    expect(accessory.getService(hap.Service.Speaker)).toBeUndefined()
    expect(log.info).toHaveBeenCalledWith('[Porch] In HomeKit\'s newer camera form, with 2 tiers. Every Apple device and home hub in the home must be on version 27 or later to use this camera. The camera has no speaker in HomeKit, as it has no way to talk back.')
    expect(log.info).toHaveBeenCalledWith('[Porch] Tier 1 (1920x1080, live view and recording): source\'s H.265, passed through at 20 fps, 1800 kbit/s.')
    expect(log.info).toHaveBeenCalledWith('[Porch] Tier 2 (640x360, live view): subSource\'s H.265, passed through at 15 fps, 180 kbit/s.')
    // Only that videoFilter is not applied to live view and recordings.
    expect(log.warn.mock.calls).toEqual([['[Porch] videoFilter applies only to snapshots in HomeKit\'s newer form: the tiers pass the camera\'s video through as it is, so live view and recordings show what the filters crop, mask or turn as the camera sends it.']])

    // A posted image is its snapshot, as in the standard form.
    const delegate = (platform as any).delegates.get(accessory.UUID)
    expect(delegate).toBeInstanceOf(ModernCamera)
    const image = Buffer.from([0xFF, 0xD8, 0xFF, 0xD9])
    delegate.useSnapshot(image)
    expect(await delegate.snapshots.handleRequest({ width: 640, height: 360 })).toBe(image)
    // Motion still reaches its sensor.
    platform.cameraEvents(accessory).reportMotion(true)
    expect(accessory.getService(hap.Service.MotionSensor)!.getCharacteristic(hap.Characteristic.MotionDetected).value).toBe(true)
  })

  it('has a speaker in HomeKit when it has a way to talk back, saying which', async () => {
    const { hap } = await hap24()
    const ffmpeg = setUp(hap, camera({}, { returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' }))
    expect(ffmpeg.accessory.getService(hap.Service.Speaker)).toBeDefined()
    expect(ffmpeg.log.info).toHaveBeenCalledWith(expect.stringMatching(/^\[Porch\] In HomeKit's newer camera form, with 2 tiers\. .* Viewers talk through returnAudioTarget, one at a time\.$/))
    const tplink = setUp(hap, camera({ name: 'Yard' }, { talkback: { type: 'tplink' }, tiers: [MAIN, { ...SMALL, keepRunning: true }] }))
    expect(tplink.accessory.getService(hap.Service.Speaker)).toBeDefined()
    expect(tplink.log.info).toHaveBeenCalledWith('[Yard] Tier 2 (640x360, live view): subSource\'s H.265, passed through at 15 fps, 180 kbit/s, kept running.')
    expect(tplink.log.info).toHaveBeenCalledWith(expect.stringMatching(/^\[Yard\] In HomeKit's newer camera form, .* Viewers talk through the camera's speaker \(tplink\), one at a time\.$/))
    // A talkback block the plugin cannot use talks back to nothing, as in the standard form.
    const unknown = setUp(hap, camera({ name: 'Shed' }, { talkback: { type: 'reolink' } }))
    expect(unknown.accessory.getService(hap.Service.Speaker)).toBeUndefined()
  })

  it('has no speaker in HomeKit with an FFmpeg older than 5.0, which would take a voice from the whole network, saying so', async () => {
    const { hap } = await hap24()
    const home = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-old-'))
    try {
      // FFmpeg 4.4's answers, from ffmpeg-for-homebridge 0.0.10: its SDP input has no -localaddr.
      const ffmpeg = join(home, 'ffmpeg')
      const fixture = (name: string): string => JSON.stringify(readFileSync(new URL(`./ffmpeg/fixtures/${name}`, import.meta.url), 'utf8'))
      writeFileSync(ffmpeg, `#!${execPath}\nprocess.stdout.write(process.argv.includes('long') ? ${fixture('help-long-4.4.txt')} : process.argv.includes('demuxer=sdp') ? ${fixture('help-sdp-4.4.txt')} : '')\n`)
      chmodSync(ffmpeg, 0o755)
      // As the platform has it once Homebridge has finished launching: see the test below.
      await ffmpegCapabilities(ffmpeg)
      for (const settings of [{ returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' }, { talkback: { type: 'tplink' } }]) {
        const old = setUp(hap, camera({}, settings), undefined, ffmpeg)
        expect(old.accessory.getService(hap.Service.Speaker)).toBeUndefined()
        expect(serviceNames(hap, old.accessory)).not.toContain(LEGACY)
        expect(old.log.info).toHaveBeenCalledWith(expect.stringMatching(/^\[Porch\] In HomeKit's newer camera form, with 2 tiers\. .* The camera has no speaker in HomeKit, as talking back needs FFmpeg 5\.0 or later\.$/))
        expect(old.log.warn.mock.calls.flat()).toEqual(['[Porch] The FFmpeg in use has no -localaddr for an SDP input, which came with FFmpeg 5.0, so it would take a viewer\'s voice from every network of this computer, not from Homebridge alone. Talking back is off. Set videoProcessor to FFmpeg 5.0 or later, or leave it out to use the FFmpeg that comes with the plugin.'])
      }
      // A camera that does not talk back is not told.
      const quiet = setUp(hap, camera(), undefined, ffmpeg)
      expect(quiet.log.warn).not.toHaveBeenCalled()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('sets up a camera that talks back once FFmpeg has said what it can do, without blocking Homebridge, and the others at once', async () => {
    const { hap } = await hap24()
    const home = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-launch-'))
    const platforms: Array<FfmpegPlatform> = []
    try {
      // FFmpeg 4.4, slow to answer, as on a busy computer with a cold disk.
      const ffmpeg = join(home, 'ffmpeg')
      const fixture = (name: string): string => JSON.stringify(readFileSync(new URL(`./ffmpeg/fixtures/${name}`, import.meta.url), 'utf8'))
      writeFileSync(ffmpeg, `#!${execPath}\nsetTimeout(() => process.stdout.write(process.argv.includes('long') ? ${fixture('help-long-4.4.txt')} : process.argv.includes('demuxer=sdp') ? ${fixture('help-sdp-4.4.txt')} : ''), 300)\n`)
      chmodSync(ffmpeg, 0o755)
      const launch = (cameraConfig: CameraConfig): { published: ReturnType<typeof vi.fn>, log: Record<string, ReturnType<typeof vi.fn>> } => {
        const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }
        const published = vi.fn()
        const api = {
          hap,
          on: vi.fn(),
          user: { storagePath: () => undefined },
          // eslint-disable-next-line prefer-arrow-callback
          platformAccessory: vi.fn(function (name: string, uuid: string) {
            return new (hap as any).Accessory(name, uuid)
          }),
          publishExternalAccessories: published,
          unregisterPlatformAccessories: vi.fn(),
        }
        const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', videoProcessor: ffmpeg, cameras: [cameraConfig] } as any, api as any)
        platforms.push(platform)
        platform.didFinishLaunching()
        return { published, log }
      }
      const talking = launch(camera({}, { returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' }))
      expect(knownCapabilities(ffmpeg)).toBeUndefined()
      expect(talking.published).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(talking.published).toHaveBeenCalledTimes(1), { timeout: CAPABILITIES_WAIT + 2000 })
      const [[, [accessory]]] = talking.published.mock.calls
      expect(accessory.getService(hap.Service.Speaker)).toBeUndefined()
      expect(talking.log.warn.mock.calls.flat()).toEqual([expect.stringContaining('has no -localaddr for an SDP input')])
      // Known now: no wait, as for a camera that does not talk back.
      const later = launch(camera({}, { returnAudioTarget: '-f rtp rtp://192.0.2.10:5656' }))
      expect(later.published).toHaveBeenCalledTimes(1)
      const quiet = launch(camera({ name: 'Shed' }))
      expect(quiet.published).toHaveBeenCalledTimes(1)
    } finally {
      for (const platform of platforms) {
        for (const accessory of (platform as any).accessories) {
          const delegate = (platform as any).delegates.get(accessory.UUID)
          if (delegate instanceof ModernCamera) {
            delegate.stop()
          }
        }
      }
      rmSync(home, { recursive: true, force: true })
    }
  }, 15_000)

  it('warns that videoFilter is left out of live view and recordings, and of snapshots too for GPU filters, but not for none', async () => {
    const { hap } = await hap24()
    const warnings = (videoFilter: string): Array<unknown> => setUp(hap, camera({}, { videoFilter })).log.warn.mock.calls
    expect(warnings('none')).toEqual([])
    expect(warnings('none,hflip')).toEqual([[`[Porch] ${VIDEO_FILTER_SNAPSHOTS_ONLY}`]])
    expect(warnings('drawbox=w=200:h=100:t=fill,scale_vaapi=w=1280:h=720')).toEqual([[`[Porch] ${VIDEO_FILTER_NOT_APPLIED}`]])
  })

  it('stays in the standard form with the HAP-NodeJS Homebridge 2.5 brings, saying why', async () => {
    const { hap } = await hap23()
    const { accessory, log } = setUp(hap, camera())
    expect(serviceNames(hap, accessory)).toContain(LEGACY)
    expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[Porch\] homekitForm is modern, but the HAP-NodeJS of this Homebridge, 2\.\d+\.\d+, has no newer camera form \(it lacks CameraSensorIntent, CameraVideoQuality, onCameraProblem, CameraController\.latestKeyframe\)\. It needs Homebridge 2\.6 or later\. The camera stays in the standard form\.$/))
  })

  it('stays in the standard form for a camera that sends H.264, without a tier it can make, or without a motion sensor or doorbell, saying why', async () => {
    const { hap } = await hap24()
    const h264 = setUp(hap, camera({}, { tiers: [{ ...MAIN, codec: 'h264' }, { ...SMALL, codec: 'h264' }] }))
    expect(serviceNames(hap, h264.accessory)).toContain(LEGACY)
    expect(h264.log.warn.mock.calls.flat()).toEqual([
      '[Porch] Tier 1 of videoConfig.tiers: its stream is H.264, and HomeKit\'s newer form takes H.265 only. The plugin does not convert it, which would load this computer. It is left out.',
      '[Porch] Tier 2 of videoConfig.tiers: its stream is H.264, and HomeKit\'s newer form takes H.265 only. The plugin does not convert it, which would load this computer. It is left out.',
      '[Porch] homekitForm is modern, but HomeKit\'s iOS 27 form needs H.265, and converting this camera\'s H.264 would load this computer. The camera stays in the standard form.',
    ])
    const unusable = setUp(hap, camera({ name: 'Yard' }, { tiers: [{ ...MAIN, fps: 0 }] }))
    expect(unusable.log.warn).toHaveBeenLastCalledWith('[Yard] homekitForm is modern, but none of the tiers in videoConfig.tiers can be used. The camera stays in the standard form.')
    const none = setUp(hap, camera({ name: 'Garage' }, { tiers: undefined }))
    expect(none.log.warn).toHaveBeenCalledWith(expect.stringContaining('videoConfig.tiers lists no tiers'))
    const noTrigger = setUp(hap, camera({ name: 'Shed', motion: false }))
    expect(serviceNames(hap, noTrigger.accessory)).toContain(LEGACY)
    expect(noTrigger.log.warn).toHaveBeenCalledWith('[Shed] homekitForm is modern, which starts recordings at a motion sensor or a doorbell: turn on motion or doorbell for this camera. The camera stays in the standard form.')
  })

  it('stays in the standard form when HAP-NodeJS refuses it, with nothing of the newer form left', async () => {
    const { hap } = await hap24()
    // A sensor whose every tier is only recorded offers viewers nothing, which HAP-NodeJS refuses.
    const { accessory, log } = setUp(hap, camera({ doorbell: true }, { tiers: [{ ...MAIN, use: 'record' }] }))
    expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[Porch\] HAP-NodeJS refused the camera in its newer form: .+ The camera stays in the standard form\.$/))
    const services = serviceNames(hap, accessory)
    expect(services).toContain(LEGACY)
    expect(services.filter(name => MODERN.includes(name))).toEqual([])
    expect(services.filter(name => name === 'Doorbell')).toHaveLength(1)
  })

  it('stays in the standard form when its controller cannot be configured, with nothing of the newer form left', async () => {
    const { hap } = await hap24()
    const disposed = vi.fn()
    const subscribed = vi.fn(() => ({ [Symbol.dispose]: disposed }))
    const accessory = new (hap as any).Accessory('Porch', hap.uuid.generate('Porch'))
    const configure = accessory.configureController.bind(accessory)
    accessory.configureController = vi.fn()
      .mockImplementationOnce(() => {
        throw new Error('Configuring failed.')
      })
      .mockImplementation(configure)
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() }
    const api = { hap: { ...hap, onCameraProblem: subscribed }, on: vi.fn(), user: { storagePath: () => undefined } }
    const cameraConfig = camera({ doorbell: true })
    const platform = new FfmpegPlatform(log as any, { platform: 'Camera-ffmpeg', cameras: [cameraConfig] } as any, api as any)
    const listeners = api.on.mock.calls.length
    platform.setupAccessory(accessory, cameraConfig)

    expect(log.warn).toHaveBeenCalledWith('[Porch] HAP-NodeJS refused the camera in its newer form: Configuring failed. The camera stays in the standard form.')
    expect(subscribed).toHaveBeenCalledTimes(1)
    expect(disposed).toHaveBeenCalledTimes(1)
    // The standard form's delegates listen for the shutdown; the newer form left no listener.
    const standard = setUp(hap, { ...cameraConfig, homekitForm: 'legacy' } as CameraConfig)
    const standardApi = (standard.platform as any).api
    expect(api.on.mock.calls.length - listeners).toBe(standardApi.on.mock.calls.length - listeners)
    expect(accessory.configureController).toHaveBeenCalledTimes(2)
    const services = serviceNames(hap, accessory)
    expect(services).toContain(LEGACY)
    expect(services.filter(name => MODERN.includes(name))).toEqual([])
    expect(services.filter(name => name === 'Doorbell')).toHaveLength(1)
  })

  it('is a doorbell with one doorbell service, which the doorbell triggers ring', async () => {
    const { hap } = await hap24()
    const { platform, accessory } = setUp(hap, camera({ motion: false, doorbell: true }))
    const doorbells = accessory.services.filter(service => service.UUID === hap.Service.Doorbell.UUID)
    expect(doorbells).toHaveLength(1)
    expect(doorbells[0]!.isPrimaryService).toBe(true)
    expect(serviceNames(hap, accessory)).toEqual(expect.arrayContaining(MODERN))
    const changes: Array<unknown> = []
    doorbells[0]!.getCharacteristic(hap.Characteristic.ProgrammableSwitchEvent).on('change', change => changes.push(change.newValue))
    platform.cameraEvents(accessory).ringDoorbell()
    expect(changes).toEqual([hap.Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS])
  })

  it('keeps its doorbell when a doorbell camera changes form, with one of each service and none of the other form\'s', async () => {
    const lib = await hap24()
    const { hap, IdentifierCache } = lib
    const cache = new IdentifierCache('AA:BB:CC:DD:EE:03')
    const doorbellCamera = (settings: Record<string, unknown>): CameraConfig => camera({ name: 'Door', motion: false, doorbell: true, switches: true, ...settings })
    const count = (accessory: PlatformAccessory, name: string): number => serviceNames(hap, accessory).filter(service => service === name).length
    const iid = (accessory: PlatformAccessory): number | null | undefined => accessory.getService(hap.Service.Doorbell)!.iid

    const first = setUp(hap, doorbellCamera({ homekitForm: undefined }))
    ;(first.accessory as any)._assignIDs(cache)
    const doorbellIid = iid(first.accessory)
    const restore = (accessory: PlatformAccessory): PlatformAccessory => (hap as any).Accessory.deserialize(JSON.parse(JSON.stringify((hap as any).Accessory.serialize(accessory))))

    const modern = setUp(hap, doorbellCamera({}), restore(first.accessory))
    ;(modern.accessory as any)._assignIDs(cache)
    expect(modern.log.warn).not.toHaveBeenCalled()
    expect((modern.platform as any).delegates.get(modern.accessory.UUID)).toBeInstanceOf(ModernCamera)
    expect(count(modern.accessory, 'Doorbell')).toBe(1)
    expect(count(modern.accessory, 'Microphone')).toBe(1)
    expect(count(modern.accessory, LEGACY)).toBe(0)
    expect(iid(modern.accessory)).toBe(doorbellIid)
    expect(modern.accessory.getService(hap.Service.Doorbell)!.isPrimaryService).toBe(true)

    const back = setUp(hap, doorbellCamera({ homekitForm: 'legacy' }), restore(modern.accessory))
    ;(back.accessory as any)._assignIDs(cache)
    expect(back.log.warn).not.toHaveBeenCalled()
    expect(count(back.accessory, 'Doorbell')).toBe(1)
    expect(count(back.accessory, 'Microphone')).toBe(1)
    expect(serviceNames(hap, back.accessory).filter(name => MODERN.includes(name))).toEqual([])
    expect(count(back.accessory, LEGACY)).toBeGreaterThan(0)
    expect(iid(back.accessory)).toBe(doorbellIid)
  })

  it('keeps its accessory and its motion sensor when it changes form, and leaves none of the other form\'s services', async () => {
    const lib = await hap24()
    const { hap, IdentifierCache } = lib
    const cache = new IdentifierCache('AA:BB:CC:DD:EE:02')
    const { accessory: standard, sensorIid } = cached(lib, camera({ homekitForm: undefined }), cache)
    expect(serviceNames(hap, standard)).toContain(LEGACY)

    const modern = setUp(hap, camera(), standard)
    ;(modern.accessory as any)._assignIDs(cache)
    expect(modern.log.warn).not.toHaveBeenCalled()
    let services = serviceNames(hap, modern.accessory)
    expect(services).toEqual(expect.arrayContaining(MODERN))
    expect(services).not.toContain(LEGACY)
    expect(modern.accessory.getService(hap.Service.MotionSensor)!.iid).toBe(sensorIid)

    // Back to the standard form after a restart in the newer one.
    const back = (hap as any).Accessory.deserialize(JSON.parse(JSON.stringify((hap as any).Accessory.serialize(modern.accessory))))
    const again = setUp(hap, camera({ homekitForm: 'legacy' }), back)
    ;(again.accessory as any)._assignIDs(cache)
    services = serviceNames(hap, again.accessory)
    expect(services).toContain(LEGACY)
    expect(services.filter(name => MODERN.includes(name))).toEqual([])
    expect(again.accessory.getService(hap.Service.MotionSensor)!.iid).toBe(sensorIid)
    expect(again.accessory.UUID).toBe(standard.UUID)
  })
})
