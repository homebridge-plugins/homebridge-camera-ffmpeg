import type { Control } from './controls.js'

import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { parseEncoders } from '../ffmpeg/probe.js'
import { blockOf, childBridgeUnnamed, CONTROLS, hevcEncoders, PLUGIN_CONTROLS, speakerOf, unknownSettings, useBuiltInTalkback } from './controls.js'
import { controlCameras as cameras, controlBlocks } from './controls.test.helper.js'
import { changes } from './diff.js'
import { cameraList, exportConfig, loadConfig, NEW_BLOCK } from './patch.js'

// The settings page runs this module in the browser.
vi.mock('homebridge', () => {
  throw new Error('config/controls.ts loaded homebridge')
})

const text = (value: unknown): string => JSON.stringify(value)

/** JSON with every object's keys in order, to compare what does not depend on it. */
function sorted(value: unknown): string {
  return JSON.stringify(value, (_, entry: unknown) => typeof entry === 'object' && entry !== null && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
    : entry)
}

/** RT-3 and RT-4 for one control over every camera; returns how many changes were tried. */
function check(id: string, control: Control<unknown>): number {
  let tried = 0
  for (const { label, draft, index } of cameras()) {
    const camera = cameraList(draft)[index]!
    if (!control.usable(camera)) {
      continue
    }
    const before = text(exportConfig(draft))
    const own = control.read(camera)
    for (const value of control.others(camera)) {
      tried++
      const changed = control.write(draft, index, value)
      const where = `${id} ${label} → ${text(value)}`
      // RT-4: the change is the control's own keys, and only them; a control that owns a section,
      // such as onvif, owns the keys in it.
      const paths = changes(cameraList(draft)[index], cameraList(changed)[index]).map(change => change.path)
      expect(paths.length, where).toBeGreaterThan(0)
      expect(paths.filter(path => !control.paths.some(own => text(path.slice(0, own.length)) === text(own))).map(path => text(path)), where).toEqual([])
      expect(text(cameraList(changed).filter((_, at) => at !== index)), where).toBe(text(cameraList(draft).filter((_, at) => at !== index)))
      expect(control.read(cameraList(changed)[index]!), where).toEqual(value)
      // RT-3: putting the value back gives the camera back as it was. A camera added on this visit
      // has no loaded order to go back to: a key taken out and put back goes last.
      const back = exportConfig(control.write(changed, index, own))
      expect(label === 'new camera' ? sorted(back) : text(back), where).toBe(label === 'new camera' ? sorted(JSON.parse(before)) : before)
    }
  }
  return tried
}

describe('every control, over every camera shared in docs/_configs and a few more', () => {
  for (const [id, control] of Object.entries(CONTROLS)) {
    it(`${id}: changes only its own keys, and gives them back as loaded (RT-3, RT-4)`, () => {
      expect(check(id, control as Control<unknown>)).toBeGreaterThan(0)
    })
  }
})

/** RT-3 and RT-4 for one of the plugin's own settings over every block; returns how many changes were tried. */
function checkBlock(id: string, control: Control<unknown>): number {
  let tried = 0
  for (const { label, draft } of controlBlocks()) {
    const block = blockOf(draft)
    if (!control.usable(block)) {
      continue
    }
    const before = text(exportConfig(draft))
    const own = control.read(block)
    for (const value of control.others(block)) {
      tried++
      const changed = control.write(draft, 0, value)
      const where = `${id} ${label} → ${text(value)}`
      // RT-4: the change is the control's own keys of the block, and only them. A fresh install
      // gets the new block with its first change.
      const base = draft.shape === 'empty' ? NEW_BLOCK : block
      const paths = changes(base, blockOf(changed)).map(change => change.path)
      expect(paths.length, where).toBeGreaterThan(0)
      expect(paths.filter(path => !control.paths.some(own => text(path.slice(0, own.length)) === text(own))).map(path => text(path)), where).toEqual([])
      expect(text(changed.blocks.slice(1)), where).toBe(text(draft.blocks.slice(1)))
      expect(control.read(blockOf(changed)), where).toEqual(value)
      // A key the block did not have goes last.
      const added = paths.filter(path => !Object.hasOwn(base, path[0] as string))
      for (const path of added) {
        expect(Object.keys(blockOf(changed)).at(-1), where).toBe(path[0])
      }
      // RT-3: putting the value back gives the config back as it was loaded, key for key.
      expect(text(exportConfig(control.write(changed, 0, own))), where).toBe(before)
    }
  }
  return tried
}

describe('the plugin\'s own settings, over the block of every shared config and a few more', () => {
  for (const [id, control] of Object.entries(PLUGIN_CONTROLS)) {
    it(`${id}: changes only its own keys, and gives them back as loaded (RT-3, RT-4)`, () => {
      expect(checkBlock(id, control as Control<unknown>)).toBeGreaterThan(0)
    })
  }

  it('hands a cleared setting to the Homebridge UI as undefined, so that its key goes', () => {
    const draft = loadConfig([{ platform: 'Camera-ffmpeg', mqtt: '192.168.1.5', portmqtt: 1884, cameras: [] }])
    const cleared = PLUGIN_CONTROLS['settings.broker'].write(draft, 0, '')
    const [block] = exportConfig(cleared) as Array<Record<string, unknown>>
    expect(Object.keys(block!)).toEqual(['platform', 'portmqtt', 'cameras', 'mqtt'])
    expect(block!.mqtt).toBeUndefined()
    expect(JSON.stringify(block)).toBe('{"platform":"Camera-ffmpeg","portmqtt":1884,"cameras":[]}')
  })

  it('writes no key at the default, and 8080 when HTTP is turned on', () => {
    const draft = loadConfig([{ platform: 'Camera-ffmpeg', cameras: [] }])
    expect(PLUGIN_CONTROLS['settings.mqttPort'].write(draft, 0, 1883)).toBe(draft)
    expect(PLUGIN_CONTROLS['settings.localhttp'].write(draft, 0, false)).toBe(draft)
    expect(PLUGIN_CONTROLS['settings.name'].write(draft, 0, 'Camera FFmpeg')).toBe(draft)
    expect(blockOf(PLUGIN_CONTROLS['settings.http'].write(draft, 0, true))).toEqual({ platform: 'Camera-ffmpeg', cameras: [], porthttp: 8080 })
  })

  it('writes the default name for a child bridge that has none, as Homebridge would take the package\'s', () => {
    const block = { platform: 'Camera-ffmpeg', cameras: [], _bridge: { username: '0E:11:22:33:44:55' } }
    expect(childBridgeUnnamed(block)).toBe(true)
    expect(blockOf(PLUGIN_CONTROLS['settings.name'].write(loadConfig([block]), 0, 'Camera FFmpeg'))).toEqual({ ...block, name: 'Camera FFmpeg' })
    for (const named of [{ ...block, name: 'Cameras' }, { ...block, _bridge: { name: 'Cameras' } }, { platform: 'Camera-ffmpeg', cameras: [] }]) {
      expect(childBridgeUnnamed(named)).toBe(false)
    }
  })

  it('leaves the block of a fresh install unwritten when the change is undone', () => {
    const fresh = loadConfig([])
    const named = PLUGIN_CONTROLS['settings.name'].write(fresh, 0, 'Cameras')
    expect(exportConfig(named)).toEqual([{ name: 'Cameras', cameras: [] }])
    expect(exportConfig(PLUGIN_CONTROLS['settings.name'].write(named, 0, ''))).toEqual([])
  })
})

describe('the HomeKit camera type', () => {
  const draftOf = (camera: Record<string, unknown>): ReturnType<typeof loadConfig> => loadConfig([{ platform: 'Camera-ffmpeg', cameras: [camera] }])
  const control = CONTROLS['recording.homekitForm']

  it('is the standard one unless the camera says modern, and writes no key for it', () => {
    const plain = draftOf({ name: 'A', videoConfig: { source: '-i x' } })
    expect(control.read(cameraList(plain)[0]!)).toBe('legacy')
    const modern = control.write(plain, 0, 'modern')
    expect(cameraList(modern)[0]).toEqual({ name: 'A', videoConfig: { source: '-i x' }, homekitForm: 'modern' })
    expect(control.read(cameraList(modern)[0]!)).toBe('modern')
    expect(cameraList(control.write(modern, 0, 'legacy'))[0]).toEqual({ name: 'A', videoConfig: { source: '-i x' } })
  })

  it('keeps a value the plugin does not know as it was found', () => {
    for (const value of ['auto', 'Modern', 1, null]) {
      const camera = cameraList(draftOf({ name: 'A', homekitForm: value }))[0]!
      expect(control.usable(camera), String(value)).toBe(false)
      expect(control.read(camera), String(value)).toBe('legacy')
    }
    expect(control.usable(cameraList(draftOf({ name: 'A', homekitForm: 'legacy' }))[0]!)).toBe(true)
  })

  it('writes the tiers as a whole, none as no key, and keeps a value that is no list as it was found', () => {
    const tiers = CONTROLS['recording.tiers']
    const plain = draftOf({ name: 'A', videoConfig: { source: '-i x' } })
    const tier = { stream: 'source', codec: 'hevc', width: 1920, height: 1080, fps: 20, bitrate: 1800, use: 'both' } as const
    const written = tiers.write(plain, 0, [tier])
    expect(cameraList(written)[0]).toEqual({ name: 'A', videoConfig: { source: '-i x', tiers: [tier] } })
    expect(cameraList(tiers.write(written, 0, []))[0]).toEqual({ name: 'A', videoConfig: { source: '-i x' } })
    expect(cameraList(tiers.write(written, 0, undefined))[0]).toEqual({ name: 'A', videoConfig: { source: '-i x' } })
    expect(tiers.usable(cameraList(draftOf({ name: 'A', videoConfig: { tiers: 'main' } }))[0]!)).toBe(false)
  })
})

describe('settings the page does not show', () => {
  it('are the ones config.schema.json does not list', () => {
    const schema = JSON.parse(readFileSync(new URL('../../config.schema.json', import.meta.url), 'utf8'))
    const properties = schema.schema.cameras.items.properties
    const camera = Object.fromEntries(Object.keys(properties).map(key => [key, {}]))
    camera.videoConfig = {
      ...Object.fromEntries(Object.keys(properties.videoConfig.properties).map(key => [key, 1])),
      talkback: Object.fromEntries(Object.keys(properties.videoConfig.properties.talkback.properties).map(key => [key, 1])),
    }
    camera.mqtt = Object.fromEntries(Object.keys(properties.mqtt.properties).map(key => [key, 1]))
    const onvif = properties.onvif.properties
    camera.onvif = {
      ...Object.fromEntries(Object.keys(onvif).map(key => [key, 1])),
      motion: Object.fromEntries(Object.keys(onvif.motion.properties).map(key => [key, 1])),
      doorbell: Object.fromEntries(Object.keys(onvif.doorbell.properties).map(key => [key, 1])),
    }
    expect(unknownSettings(camera)).toEqual([])
    expect(unknownSettings({ ...camera, unbridge: true }).map(entry => entry.path)).toEqual([['unbridge']])
    expect(unknownSettings({ onvif: { motion: { hold: 1, sensitivity: 2 } } }).map(entry => entry.path)).toEqual([['onvif', 'motion', 'sensitivity']])
    expect(unknownSettings({ videoConfig: { talkback: { type: 'hikvision', volume: 2 } } }).map(entry => entry.path)).toEqual([['videoConfig', 'talkback', 'volume']])
  })
})

/**
 * Every control of the editor's tabs and of Plugin Settings in the control map (控制項對照), with
 * the registry entries that write its keys, or why none does. The preview panel writes no key.
 */
const MAP: Array<{ tab: string, control: string, keys: Array<string>, by: Array<string> } | { tab: string, control: string, keys: Array<string>, none: string }> = [
  { tab: 'Camera', control: 'Name', keys: ['name'], by: ['camera.name'] },
  { tab: 'Camera', control: 'Stream address mode', keys: [], none: 'how the address is shown; writes no key' },
  { tab: 'Camera', control: 'Protocol, Host, Port, Path, Username, Password', keys: ['videoConfig.source'], by: ['camera.source.protocol', 'camera.source.host', 'camera.source.port', 'camera.source.path', 'camera.source.username', 'camera.source.password'] },
  { tab: 'Camera', control: 'Connect over', keys: ['videoConfig.source'], by: ['camera.source.transport'] },
  { tab: 'Camera', control: 'Extra input options', keys: ['videoConfig.source'], by: ['advanced.source'] },
  { tab: 'Camera', control: 'This camera also has a smaller stream', keys: ['videoConfig.subSource'], by: ['camera.small.protocol', 'camera.small.host', 'camera.small.port', 'camera.small.path', 'camera.small.username', 'camera.small.password', 'camera.small.transport', 'advanced.subSource'] },
  { tab: 'Camera', control: 'Link to ONVIF\u2026, Unlink', keys: ['onvif'], by: ['camera.onvif.link'] },
  { tab: 'Camera', control: 'ONVIF address, user name and password', keys: ['onvif.address', 'onvif.username', 'onvif.password'], by: ['camera.onvif.address', 'camera.onvif.username', 'camera.onvif.password'] },
  { tab: 'Camera', control: 'Main stream profile, Small stream profile', keys: ['onvif.profile', 'onvif.subProfile'], by: ['camera.onvif.profile', 'camera.onvif.subProfile'] },
  { tab: 'Camera', control: 'Also update the password in the stream addresses', keys: ['videoConfig.source', 'videoConfig.subSource', 'videoConfig.stillImageSource'], by: ['advanced.source', 'advanced.subSource', 'snapshots.still'] },
  { tab: 'Camera', control: 'Refresh from Camera', keys: ['videoConfig.source', 'videoConfig.subSource', 'manufacturer', 'model', 'serialNumber', 'firmwareRevision'], by: ['advanced.source', 'advanced.subSource', 'camera.manufacturer', 'camera.model', 'camera.serialNumber', 'camera.firmwareRevision'] },
  { tab: 'Camera', control: 'Use the Camera\'s Details', keys: ['manufacturer', 'model', 'serialNumber', 'firmwareRevision'], by: ['camera.manufacturer', 'camera.model', 'camera.serialNumber', 'camera.firmwareRevision'] },
  { tab: 'Camera', control: 'Set up from: <model>', keys: ['template'], by: ['camera.template'] },
  { tab: 'Camera', control: 'Shown in the Home app', keys: ['manufacturer', 'model', 'serialNumber', 'firmwareRevision'], by: ['camera.manufacturer', 'camera.model', 'camera.serialNumber', 'camera.firmwareRevision'] },
  { tab: 'Video', control: 'How video reaches HomeKit', keys: ['videoConfig.vcodec'], by: ['video.encoder'] },
  { tab: 'Video', control: 'Graphics chip options in the source', keys: ['videoConfig.source'], by: ['video.gpuDevice'] },
  { tab: 'Video', control: 'Custom encoder', keys: ['videoConfig.vcodec'], by: ['advanced.vcodec'] },
  { tab: 'Video', control: 'Largest picture', keys: ['videoConfig.maxWidth', 'videoConfig.maxHeight'], by: ['video.size'] },
  { tab: 'Video', control: 'Highest frame rate', keys: ['videoConfig.maxFPS'], by: ['video.fps'] },
  { tab: 'Video', control: 'Highest bitrate', keys: ['videoConfig.maxBitrate'], by: ['video.bitrate'] },
  { tab: 'Video', control: 'Always use these limits', keys: ['videoConfig.forceMax'], by: ['video.forceMax'] },
  { tab: 'Video', control: 'Viewers at the same time', keys: ['videoConfig.maxStreams'], by: ['video.maxStreams'] },
  { tab: 'Video', control: 'Turn the picture', keys: ['videoConfig.videoFilter'], by: ['video.turn', 'advanced.videoFilter'] },
  { tab: 'Video', control: 'Encoder options', keys: ['videoConfig.encoderOptions'], by: ['video.encoderOptions'] },
  { tab: 'Video', control: 'Video track', keys: ['videoConfig.mapvideo'], by: ['video.mapvideo'] },
  { tab: 'Video', control: 'Packet size', keys: ['videoConfig.packetSize'], by: ['video.packetSize'] },
  { tab: 'Sound', control: 'Send the camera\'s sound to HomeKit', keys: ['videoConfig.audio'], by: ['sound.audio'] },
  { tab: 'Sound', control: 'Test Sound', keys: [], none: 'starts the preview; writes no key' },
  { tab: 'Sound', control: 'Sound format', keys: ['videoConfig.acodec'], by: ['sound.format'] },
  { tab: 'Sound', control: 'Sound track', keys: ['videoConfig.mapaudio'], by: ['sound.mapaudio'] },
  { tab: 'Sound', control: 'Talk back through the camera\'s speaker', keys: ['videoConfig.returnAudioTarget', 'videoConfig.talkback'], by: ['sound.talkback'] },
  { tab: 'Sound', control: 'Camera speaker', keys: ['videoConfig.returnAudioTarget', 'videoConfig.talkback'], by: ['sound.speakerType'] },
  { tab: 'Sound', control: 'Speaker output', keys: ['videoConfig.returnAudioTarget'], by: ['sound.speaker'] },
  { tab: 'Sound', control: 'Speaker host', keys: ['videoConfig.talkback.host'], by: ['sound.speakerHost'] },
  { tab: 'Sound', control: 'Speaker port', keys: ['videoConfig.talkback.port'], by: ['sound.speakerPort'] },
  { tab: 'Sound', control: 'Speaker user name', keys: ['videoConfig.talkback.username'], by: ['sound.speakerUsername'] },
  { tab: 'Sound', control: 'Speaker password', keys: ['videoConfig.talkback.password'], by: ['sound.speakerPassword'] },
  { tab: 'Sound', control: 'Two-way audio channel', keys: ['videoConfig.talkback.channel'], by: ['sound.speakerChannel'] },
  { tab: 'Sound', control: 'Over HTTPS', keys: ['videoConfig.talkback.https'], by: ['sound.speakerHttps'] },
  { tab: 'Sound', control: 'Play Test Tone', keys: [], none: 'plays a voice through the draft\'s speaker output; writes no key' },
  { tab: 'Sound', control: 'Sound in recordings', keys: [], none: 'a note; writes no key' },
  { tab: 'Motion & Doorbell', control: 'Motion sensor', keys: ['motion'], by: ['motion.motion'] },
  { tab: 'Motion & Doorbell', control: 'Doorbell', keys: ['doorbell'], by: ['motion.doorbell'] },
  { tab: 'Motion & Doorbell', control: 'The camera\'s own detection (ONVIF)', keys: ['onvif.events'], by: ['motion.onvif.events'] },
  { tab: 'Motion & Doorbell', control: 'Choose Events…: Motion and Doorbell on each event, Use the Usual Events', keys: ['onvif.motion.topics', 'onvif.doorbell.topics', 'motion', 'doorbell'], by: ['motion.onvif.motionTopics', 'motion.onvif.doorbellTopics', 'motion.motion', 'motion.doorbell'] },
  { tab: 'Motion & Doorbell', control: 'Motion ends, Use the Camera\'s Stop Events, seconds after the last motion event and after the stop event', keys: ['onvif.motion.end', 'onvif.motion.hold', 'onvif.motion.join'], by: ['motion.onvif.end', 'motion.onvif.hold', 'motion.onvif.join'] },
  { tab: 'Motion & Doorbell', control: 'Reset what the plugin found about stop events', keys: [], none: 'writes no key; takes back the running plugin\'s finding in its storage folder' },
  {
    tab: 'Motion & Doorbell',
    control: 'MQTT message',
    keys: ['mqtt.motionTopic', 'mqtt.motionMessage', 'mqtt.motionMessageRegExp', 'mqtt.motionResetTopic', 'mqtt.motionResetMessage', 'mqtt.motionResetMessageRegExp', 'mqtt.doorbellTopic', 'mqtt.doorbellMessage', 'mqtt.doorbellMessageRegExp'],
    by: ['motion.mqtt.motionTopic', 'motion.mqtt.motionMessage', 'motion.mqtt.motionMessageRegExp', 'motion.mqtt.motionResetTopic', 'motion.mqtt.motionResetMessage', 'motion.mqtt.motionResetMessageRegExp', 'motion.mqtt.doorbellTopic', 'motion.mqtt.doorbellMessage', 'motion.mqtt.doorbellMessageRegExp'],
  },
  { tab: 'Motion & Doorbell', control: 'HTTP request', keys: [], none: 'URLs to copy; writes no key' },
  { tab: 'Motion & Doorbell', control: 'Video analysis in Homebridge', keys: ['ffmpegMotionDetection', 'ffmpegMotionSensitivity'], by: ['motion.analysis', 'motion.sensitivity'] },
  { tab: 'Motion & Doorbell', control: 'Switches in the Home app', keys: ['switches'], by: ['motion.switches'] },
  { tab: 'Motion & Doorbell', control: 'Clear motion after', keys: ['motionTimeout'], by: ['motion.timeout'] },
  { tab: 'Motion & Doorbell', control: 'Also ring the doorbell on motion', keys: ['motionDoorbell'], by: ['motion.motionDoorbell'] },
  { tab: 'Motion & Doorbell', control: 'Tell MQTT while the camera is streaming', keys: ['mqtt.streamTopic'], by: ['motion.mqtt.streamTopic'] },
  { tab: 'Motion & Doorbell', control: 'Send Test Motion, Ring Test Doorbell', keys: [], none: 'send an event to the running plugin as the saved config allows; write no key' },
  { tab: 'Recording', control: 'Record with HomeKit Secure Video', keys: ['videoConfig.recording'], by: ['recording.recording'] },
  { tab: 'Recording', control: 'Start clips a few seconds before the event', keys: ['videoConfig.prebuffer'], by: ['recording.prebuffer'] },
  { tab: 'Recording', control: 'Record the camera\'s own video', keys: ['videoConfig.recordingCopy'], by: ['recording.recordingCopy'] },
  { tab: 'Recording', control: 'HomeKit camera type', keys: ['homekitForm'], by: ['recording.homekitForm'] },
  { tab: 'Recording', control: 'Use the checked streams (HomeKit camera type, Modern)', keys: ['videoConfig.tiers'], by: ['recording.tiers'] },
  { tab: 'Snapshots', control: 'Where still pictures come from', keys: ['videoConfig.stillImageSource'], by: ['snapshots.still'] },
  { tab: 'Snapshots', control: 'Use the Camera\'s Address', keys: ['videoConfig.stillImageSource'], by: ['snapshots.still'] },
  { tab: 'Snapshots', control: 'Use the picture address the camera gives through ONVIF', keys: ['onvif.ignoreSnapshot'], by: ['snapshots.ignoreOnvif'] },
  { tab: 'Snapshots', control: 'Test Snapshot', keys: [], none: 'tests; writes no key' },
  { tab: 'Advanced', control: 'Log FFmpeg output for this camera', keys: ['videoConfig.debug'], by: ['advanced.debug'] },
  { tab: 'Advanced', control: 'Log FFmpeg output for talk-back', keys: ['videoConfig.debugReturn'], by: ['advanced.debugReturn'] },
  {
    tab: 'Advanced',
    control: 'FFmpeg options',
    keys: ['videoConfig.source', 'videoConfig.subSource', 'videoConfig.stillImageSource', 'videoConfig.videoFilter', 'videoConfig.encoderOptions', 'videoConfig.vcodec', 'videoConfig.mapvideo', 'videoConfig.mapaudio', 'videoConfig.returnAudioTarget'],
    by: ['advanced.source', 'advanced.subSource', 'snapshots.still', 'advanced.videoFilter', 'video.encoderOptions', 'advanced.vcodec', 'video.mapvideo', 'sound.mapaudio', 'sound.speaker'],
  },
  { tab: 'Advanced', control: 'Other settings kept as they are', keys: [], none: 'a list; writes no key' },
  { tab: 'Plugin Settings', control: 'Let other devices trigger motion and the doorbell over HTTP', keys: ['porthttp'], by: ['settings.http'] },
  { tab: 'Plugin Settings', control: 'Port (HTTP)', keys: ['porthttp'], by: ['settings.httpPort'] },
  { tab: 'Plugin Settings', control: 'Only from this computer', keys: ['localhttp'], by: ['settings.localhttp'] },
  { tab: 'Plugin Settings', control: 'Token, Generate', keys: ['tokenhttp'], by: ['settings.token'] },
  { tab: 'Plugin Settings', control: 'Broker address', keys: ['mqtt'], by: ['settings.broker'] },
  { tab: 'Plugin Settings', control: 'Port (MQTT)', keys: ['portmqtt'], by: ['settings.mqttPort'] },
  { tab: 'Plugin Settings', control: 'Use TLS', keys: ['tlsmqtt'], by: ['settings.mqttTls'] },
  { tab: 'Plugin Settings', control: 'Username, Password', keys: ['usermqtt', 'passmqtt'], by: ['settings.mqttUser', 'settings.mqttPassword'] },
  { tab: 'Plugin Settings', control: 'Use a different FFmpeg, its path', keys: ['videoProcessor'], by: ['settings.videoProcessor'] },
  { tab: 'Plugin Settings', control: 'Name', keys: ['name'], by: ['settings.name'] },
  { tab: 'Plugin Settings', control: 'Runs on its own child bridge, Runs on the main bridge', keys: [], none: 'read-only: `_bridge` belongs to the Homebridge UI; writes no key' },
  { tab: 'Plugin Settings', control: 'Open the Classic Form', keys: [], none: 'shows the schema form; writes no key' },
  { tab: 'Plugin Settings', control: 'Test Connection (MQTT)', keys: [], none: 'connects once with the draft\'s settings; writes no key' },
  { tab: 'Plugin Settings', control: 'Share a Working Configuration', keys: [], none: 'writes no key: the person copies the text it shows' },
]

const REGISTRY: Record<string, Control<unknown>> = { ...CONTROLS, ...PLUGIN_CONTROLS } as Record<string, Control<unknown>>

describe('the control map', () => {
  it('has a registry entry, or the reason for none, for every control, and the entries write its keys', () => {
    const ids = Object.keys(REGISTRY)
    for (const row of MAP) {
      if ('none' in row) {
        continue
      }
      expect(row.by.filter(id => !ids.includes(id)), row.control).toEqual([])
      const written = new Set(row.by.flatMap(id => REGISTRY[id]!.paths.map(path => path.join('.'))))
      expect(row.keys.filter(key => !written.has(key)), row.control).toEqual([])
    }
  })

  it('lists every registry entry under a control', () => {
    const listed = new Set(MAP.flatMap(row => 'by' in row ? row.by : []))
    expect(Object.keys(REGISTRY).filter(id => !listed.has(id))).toEqual([])
  })

  it('covers each tab', () => {
    const covered = MAP.filter(row => 'by' in row).length
    const left = MAP.filter(row => 'none' in row && row.keys.length > 0).map(row => row.control)
    // Controls with keys that no entry writes yet, each for a later milestone.
    expect(left).toEqual([])
    expect(covered).toBe(69)
  })
})

describe('talking back', () => {
  const draftOf = (camera: Record<string, unknown>): ReturnType<typeof loadConfig> => loadConfig([{ platform: 'Camera-ffmpeg', cameras: [camera] }])
  const videoOf = (draft: ReturnType<typeof loadConfig>): unknown => (cameraList(draft)[0] as { videoConfig?: unknown }).videoConfig
  const source = '-i rtsp://admin:hunter2@192.0.2.70/live'

  it('turns on the ONVIF way for a camera linked to ONVIF, and FFmpeg output options otherwise', () => {
    const linked = draftOf({ name: 'A', videoConfig: { source, talkback: { https: false } }, onvif: { address: 'http://192.0.2.70/onvif/device_service' } })
    expect(CONTROLS['sound.talkback'].read(cameraList(linked)[0]!)).toBe(false)
    expect(videoOf(CONTROLS['sound.talkback'].write(linked, 0, true))).toEqual({ source, talkback: { type: 'onvif' } })
    const plain = draftOf({ name: 'A', videoConfig: { source } })
    expect(videoOf(CONTROLS['sound.talkback'].write(plain, 0, true))).toEqual({ source, returnAudioTarget: '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.0.2.70:5656' })
    const both = draftOf({ name: 'A', videoConfig: { source, returnAudioTarget: '-f rtp rtp://192.0.2.70:5656', talkback: { type: 'tplink' } } })
    expect(videoOf(CONTROLS['sound.talkback'].write(both, 0, false))).toEqual({ source })
  })

  it('writes one way of talking back: the speaker chosen takes the other away', () => {
    const both = draftOf({ name: 'A', videoConfig: { source, returnAudioTarget: '-f rtp rtp://192.0.2.70:5656', talkback: { type: 'hikvision', channel: 2 } } })
    expect(speakerOf(cameraList(both)[0])).toBe('other')
    // The talkback block's own type keeps its settings.
    expect(videoOf(CONTROLS['sound.speakerType'].write(both, 0, 'hikvision'))).toEqual({ source, talkback: { type: 'hikvision', channel: 2 } })
    const tplink = draftOf({ name: 'A', videoConfig: { source, talkback: { type: 'tplink', username: 'talker' } } })
    expect(videoOf(CONTROLS['sound.speakerType'].write(tplink, 0, 'other'))).toEqual({ source, returnAudioTarget: '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.0.2.70:5656' })
  })

  it('keeps the host and sign-in of its own for another type, and drops what means something else to it', () => {
    const relay = draftOf({ name: 'A', videoConfig: { source, talkback: { type: 'hikvision', host: '192.0.2.71', port: 443, username: 'talker', password: 'talk-pass', channel: 2, https: true } } })
    expect(videoOf(CONTROLS['sound.speakerType'].write(relay, 0, 'tplink'))).toEqual({ source, talkback: { type: 'tplink', host: '192.0.2.71', username: 'talker', password: 'talk-pass' } })
    expect(CONTROLS['sound.speakerChannel'].usable(cameraList(CONTROLS['sound.speakerType'].write(relay, 0, 'tplink'))[0]!)).toBe(false)
    // Taking out the last setting takes out the block.
    const one = draftOf({ name: 'A', videoConfig: { source, talkback: { type: 'tplink', port: 10554 } } })
    expect(videoOf(CONTROLS['sound.talkback'].write(CONTROLS['sound.speakerPort'].write(one, 0, undefined), 0, false))).toEqual({ source })
  })

  it('switches a script\'s speaker output to the built-in way, with only what differs', () => {
    const script = draftOf({ name: 'A', videoConfig: { source, returnAudioTarget: '-f mulaw http://admin:hunter2@192.0.2.72/ISAPI/System/TwoWayAudio/channels/1/audioData' } })
    expect(videoOf(useBuiltInTalkback(script, 0, { type: 'hikvision', host: '192.0.2.72' }))).toEqual({ source, talkback: { type: 'hikvision', host: '192.0.2.72' } })
  })
})

describe('the H.265 encoders', () => {
  it('are named graphics chips first, then libx265, and none where the FFmpeg has neither', () => {
    // ffmpeg-for-homebridge 2.2.2 for macOS on Apple silicon.
    expect(hevcEncoders(parseEncoders(readFileSync('src/ffmpeg/fixtures/encoders.txt', 'utf8')))).toEqual(['hevc_videotoolbox', 'libx265'])
    // Its Linux builds: x86_64, and arm32v7, which has no libx265. hevc_v4l2m2m and hevc_amf are
    // compiled in, but no Raspberry Pi encodes H.265 with V4L2, and the plugin does not drive AMF.
    expect(hevcEncoders(['libx264', 'libx265', 'h264_v4l2m2m', 'hevc_v4l2m2m', 'h264_amf', 'hevc_amf'])).toEqual(['libx265'])
    expect(hevcEncoders(['libx264', 'h264_v4l2m2m', 'hevc_v4l2m2m'])).toEqual([])
    // A distribution's FFmpeg with Intel's encoders.
    expect(hevcEncoders(['libx264', 'h264_vaapi', 'h264_qsv', 'hevc_qsv', 'hevc_vaapi'])).toEqual(['hevc_vaapi', 'hevc_qsv'])
  })
})
