import type { Control } from './controls.js'

import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { CONTROLS, unknownSettings } from './controls.js'
import { controlCameras as cameras } from './controls.test.helper.js'
import { changes } from './diff.js'
import { cameraList, exportConfig } from './patch.js'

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

describe('settings the page does not show', () => {
  it('are the ones config.schema.json does not list', () => {
    const schema = JSON.parse(readFileSync(new URL('../../config.schema.json', import.meta.url), 'utf8'))
    const properties = schema.schema.cameras.items.properties
    const camera = Object.fromEntries(Object.keys(properties).map(key => [key, {}]))
    camera.videoConfig = Object.fromEntries(Object.keys(properties.videoConfig.properties).map(key => [key, 1]))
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
  })
})

/**
 * Every control of the editor's tabs in the control map (控制項對照), with the registry entries
 * that write its keys, or why none does. Plugin Settings and the preview panel are not camera
 * controls and come in their own milestones.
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
  { tab: 'Camera', control: 'Fill from Camera', keys: ['manufacturer', 'model', 'serialNumber', 'firmwareRevision'], by: ['camera.manufacturer', 'camera.model', 'camera.serialNumber', 'camera.firmwareRevision'] },
  { tab: 'Camera', control: 'Set up from: <model>', keys: ['template'], none: 'templates come with M10' },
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
  { tab: 'Sound', control: 'Talk back through the camera\'s speaker', keys: ['videoConfig.returnAudioTarget'], by: ['sound.talkback'] },
  { tab: 'Sound', control: 'Speaker output', keys: ['videoConfig.returnAudioTarget'], by: ['sound.speaker'] },
  { tab: 'Sound', control: 'Play Test Tone', keys: [], none: 'writes no key; comes with M6' },
  { tab: 'Sound', control: 'Sound in recordings', keys: [], none: 'a note; writes no key' },
  { tab: 'Motion & Doorbell', control: 'Motion sensor', keys: ['motion'], by: ['motion.motion'] },
  { tab: 'Motion & Doorbell', control: 'Doorbell', keys: ['doorbell'], by: ['motion.doorbell'] },
  { tab: 'Motion & Doorbell', control: 'The camera\'s own detection (ONVIF)', keys: ['onvif.events'], by: ['motion.onvif.events'] },
  { tab: 'Motion & Doorbell', control: 'Choose Events…: Use as Motion trigger, Use as Doorbell trigger, Remove, Use the Usual Events', keys: ['onvif.motion.topics', 'onvif.doorbell.topics'], by: ['motion.onvif.motionTopics', 'motion.onvif.doorbellTopics'] },
  { tab: 'Motion & Doorbell', control: 'Motion ends, Use the Camera\'s Stop Events, seconds after the last motion event', keys: ['onvif.motion.end', 'onvif.motion.hold'], by: ['motion.onvif.end', 'motion.onvif.hold'] },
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
  { tab: 'Motion & Doorbell', control: 'Send Test Motion, Ring Test Doorbell', keys: [], none: 'test the running plugin; come with M6' },
  { tab: 'Recording', control: 'Record with HomeKit Secure Video', keys: ['videoConfig.recording'], by: ['recording.recording'] },
  { tab: 'Recording', control: 'Start clips a few seconds before the event', keys: ['videoConfig.prebuffer'], by: ['recording.prebuffer'] },
  { tab: 'Recording', control: 'HomeKit camera type', keys: ['homekitForm'], none: 'HomeKit\'s newer camera form comes in 4.5.0; until then the key is kept as written' },
  { tab: 'Snapshots', control: 'Where still pictures come from', keys: ['videoConfig.stillImageSource'], by: ['snapshots.still'] },
  { tab: 'Snapshots', control: 'Use the Camera\'s Address', keys: ['videoConfig.stillImageSource'], by: ['snapshots.still'] },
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
]

describe('the control map', () => {
  it('has a registry entry, or the reason for none, for every control, and the entries write its keys', () => {
    const ids = Object.keys(CONTROLS)
    for (const row of MAP) {
      if ('none' in row) {
        continue
      }
      expect(row.by.filter(id => !ids.includes(id)), row.control).toEqual([])
      const written = new Set(row.by.flatMap(id => (CONTROLS[id as keyof typeof CONTROLS] as Control<unknown>).paths.map(path => path.join('.'))))
      expect(row.keys.filter(key => !written.has(key)), row.control).toEqual([])
    }
  })

  it('lists every registry entry under a control', () => {
    const listed = new Set(MAP.flatMap(row => 'by' in row ? row.by : []))
    expect(Object.keys(CONTROLS).filter(id => !listed.has(id))).toEqual([])
  })

  it('covers each tab', () => {
    const covered = MAP.filter(row => 'by' in row).length
    const left = MAP.filter(row => 'none' in row && row.keys.length > 0).map(row => row.control)
    // Controls with keys that no entry writes yet, each for a later milestone.
    expect(left).toEqual(['Set up from: <model>', 'HomeKit camera type'])
    expect(covered).toBe(47)
  })
})
