import type { VideoConfig } from '../settings.js'
import type { SettingsNoteCode } from './settingsCheck.js'

import { describe, expect, it } from 'vitest'

import { liveVideo, resolution, useOpus } from '../ffmpeg/args.js'
import { cameraAt } from './controls.js'
import { docConfigs } from './docSamples.test.helper.js'
import { exportConfig, loadConfig } from './patch.js'
import { applyNote, settingsNotes } from './settingsCheck.js'
import { listCameras } from './summary.js'

const SOURCE = '-rtsp_transport tcp -i rtsp://192.168.1.21/main'
const LINK = { address: 'http://192.168.1.21/onvif/device_service', events: true }

function codes(camera: Record<string, unknown>): Array<SettingsNoteCode> {
  return settingsNotes(camera).map(note => note.code)
}

/** The camera after a note's own change, as it would be saved. */
function changed(camera: Record<string, unknown>, code: SettingsNoteCode): Record<string, unknown> {
  const draft = loadConfig([{ platform: 'Camera-ffmpeg', cameras: [camera] }])
  return cameraAt(applyNote(draft, 0, settingsNotes(camera).find(note => note.code === code)!), 0) as Record<string, unknown>
}

describe('the check of a camera\'s settings', () => {
  it('has nothing to say about cameras that are set up as they should be', () => {
    expect(codes({ name: 'A', videoConfig: { source: SOURCE } })).toEqual([])
    expect(codes({
      name: 'A',
      motion: true,
      ffmpegMotionDetection: true,
      videoConfig: { source: SOURCE, subSource: '-i rtsp://192.168.1.21/sub', stillImageSource: '-i http://192.168.1.21/snap.jpg', maxWidth: 1280, forceMax: true, videoFilter: 'hflip', recording: true, prebuffer: true, audio: true, acodec: 'libopus' },
      onvif: { address: LINK.address },
    })).toEqual([])
    // The classic form writes its switches as false.
    expect(codes({ name: 'A', videoConfig: { source: SOURCE, vcodec: 'copy', forceMax: false, prebuffer: false, recording: false } })).toEqual([])
  })

  it.each<[string, Record<string, unknown>, SettingsNoteCode, string, string?]>([
    ['a source without -i', { videoConfig: { source: 'rtsp://192.168.1.21/main' } }, 'sourceWithoutInput', 'camera'],
    ['still pictures without -i', { videoConfig: { source: SOURCE, stillImageSource: 'rtsp://192.168.1.21/main' } }, 'stillImageWithoutInput', 'snapshots'],
    ['filters on passed-through video', { videoConfig: { source: SOURCE, vcodec: 'copy', videoFilter: 'hflip' } }, 'videoFilterWithCopy', 'video'],
    ['recording that nothing starts', { videoConfig: { source: SOURCE, recording: true } }, 'recordingWithoutTrigger', 'motion'],
    ['an ONVIF address that is none', { videoConfig: { source: SOURCE }, onvif: { address: '192.168.1.21' } }, 'onvifAddressInvalid', 'camera'],
    ['ONVIF events without a sensor', { videoConfig: { source: SOURCE }, onvif: LINK }, 'onvifEventsWithoutTrigger', 'motion'],
    ['a speaker the plugin does not know', { videoConfig: { source: SOURCE, talkback: { type: 'axis' } } }, 'talkbackTypeUnknown', 'sound', 'axis'],
  ])('passes on the plugin\'s own warning about %s, with the tab and no change', (_, camera, code, tab, detail) => {
    expect(settingsNotes(camera)).toEqual([{ code, tab, ...(detail && { detail }) }])
  })

  it('leaves what keeps a camera out of HomeKit to the places that say so', () => {
    expect(codes({ name: 'A' })).toEqual([])
    expect(codes({ name: 'A', videoConfig: { source: '' } })).toEqual([])
  })

  it('names a camera without a name by its place, as the plugin does', () => {
    const draft = loadConfig([{ cameras: [{ name: 'A', videoConfig: { source: SOURCE } }, { videoConfig: { source: SOURCE } }] }])
    expect(listCameras(draft).map(row => row.notes)).toEqual([[], [{ code: 'nameMissing', tab: 'camera', detail: 'Camera 2' }]])
  })

  it('does not speak of filters where none is written but none', () => {
    expect(codes({ videoConfig: { source: SOURCE, vcodec: 'copy', videoFilter: 'none' } })).toEqual([])
    expect(codes({ videoConfig: { source: SOURCE, vcodec: 'copy', videoFilter: 'none,crop=100:100' } })).toEqual(['videoFilterWithCopy'])
  })

  it('takes out a sound format the plugin does not know, which sends AAC-ELD either way', () => {
    const camera = { videoConfig: { source: SOURCE, audio: true, acodec: 'aac' } }
    expect(settingsNotes(camera)).toEqual([{ code: 'acodecUnsupported', tab: 'sound', detail: 'aac', remove: [['videoConfig', 'acodec']] }])
    expect(changed(camera, 'acodecUnsupported')).toEqual({ videoConfig: { source: SOURCE, audio: true } })
    expect(useOpus('aac')).toBe(useOpus(undefined))
  })

  it('takes out prebuffer without recording', () => {
    const camera = { videoConfig: { source: SOURCE, prebuffer: true } }
    expect(settingsNotes(camera)).toEqual([{ code: 'prebufferWithoutRecording', tab: 'recording', remove: [['videoConfig', 'prebuffer']] }])
    expect(changed(camera, 'prebufferWithoutRecording')).toEqual({ videoConfig: { source: SOURCE } })
  })

  it('takes out still pictures that come from the video\'s own address', () => {
    for (const stillImageSource of [SOURCE, ` ${SOURCE} `, '-i rtsp://192.168.1.21/main -vframes 1 -r 1', '-rtsp_transport udp -re -i rtsp://192.168.1.21/main']) {
      const camera = { videoConfig: { source: SOURCE, stillImageSource } }
      expect(codes(camera), stillImageSource).toEqual(['stillRepeatsSource'])
      expect(changed(camera, 'stillRepeatsSource')).toEqual({ videoConfig: { source: SOURCE } })
    }
    // Another stream, another picture of the same one, a device, or an address the plugin downloads itself.
    for (const [source, stillImageSource] of [
      [SOURCE, '-i rtsp://192.168.1.21/sub'],
      [SOURCE, '-ss 1 -i rtsp://192.168.1.21/main'],
      [SOURCE, '-i rtsp://192.168.1.21/main -vf hflip'],
      ['-f v4l2 -i /dev/video0', '-f v4l2 -i /dev/video0'],
      ['-i http://192.168.1.21/video', '-i http://192.168.1.21/video'],
    ]) {
      expect(codes({ videoConfig: { source, stillImageSource } }), stillImageSource).toEqual([])
    }
  })

  const REQUESTS = [{ width: 1920, height: 1080, fps: 30, maxBitrate: 2000 }, { width: 320, height: 240, fps: 15, maxBitrate: 150 }]

  it.each<[string, SettingsNoteCode, Partial<VideoConfig>]>([
    ['limits on passed-through video', 'limitsWithCopy', { vcodec: 'copy', maxWidth: 1280, maxHeight: 720, maxFPS: 15, maxBitrate: 300 }],
    ['one limit, forced, on passed-through video', 'limitsWithCopy', { vcodec: 'copy', maxFPS: 0, forceMax: true }],
    ['forced limits without a limit on passed-through video', 'limitsWithCopy', { vcodec: 'copy', forceMax: true }],
    ['forced limits without a limit', 'forceMaxWithoutLimit', { forceMax: true }],
  ])('takes out %s, and FFmpeg gets the same command', (_, code, settings) => {
    const videoConfig = { source: SOURCE, videoFilter: 'none', ...settings }
    expect(codes({ videoConfig })).toEqual([code])
    const after = changed({ videoConfig }, code).videoConfig as VideoConfig
    expect(after).toEqual({ source: SOURCE, videoFilter: 'none', ...(settings.vcodec && { vcodec: 'copy' }) })
    for (const request of REQUESTS) {
      expect(liveVideo(after, request)).toEqual(liveVideo(videoConfig, request))
      expect(resolution(after, request, true)).toEqual(resolution(videoConfig, request, true))
    }
  })

  it('points at video analysis beside the camera\'s own motion events, and leaves the choice to the user', () => {
    const camera = { motion: true, ffmpegMotionDetection: true, videoConfig: { source: SOURCE, subSource: '-i rtsp://192.168.1.21/sub' }, onvif: LINK }
    expect(settingsNotes(camera)).toEqual([{ code: 'analysisWithEvents', tab: 'motion' }])
    // The camera's events give no motion, or no analysis runs.
    expect(codes({ ...camera, onvif: { ...LINK, motion: { topics: [] } } })).toEqual([])
    expect(codes({ ...camera, onvif: { ...LINK, events: false } })).toEqual([])
    expect(codes({ ...camera, videoConfig: { source: SOURCE } })).toEqual([])
  })

  it('points at a firmware version that no longer follows a linked camera', () => {
    const camera = { manufacturer: 'Reolink', model: 'RLC-410W', firmwareRevision: '3.0.0', videoConfig: { source: SOURCE }, onvif: { address: LINK.address } }
    expect(settingsNotes(camera)).toEqual([{ code: 'firmwareFixed', tab: 'camera', detail: '3.0.0', remove: [['firmwareRevision']] }])
    expect(changed(camera, 'firmwareFixed')).toEqual({ manufacturer: 'Reolink', model: 'RLC-410W', videoConfig: { source: SOURCE }, onvif: { address: LINK.address } })
    // Without a link the plugin has only what is written here.
    expect(codes({ ...camera, onvif: undefined })).toEqual([])
    expect(codes({ ...camera, firmwareRevision: ' ' })).toEqual([])
  })

  it('takes any value, and every change leaves the rest of a shared config as it was', () => {
    for (const camera of [null, 'text', 7, [], { videoConfig: 'x', onvif: [] }, { videoConfig: { source: SOURCE, stillImageSource: 5, videoFilter: 5, vcodec: 'copy' } }]) {
      expect(() => settingsNotes(camera)).not.toThrow()
    }
    for (const { file, block } of docConfigs().blocks) {
      const draft = loadConfig([block])
      listCameras(draft).forEach(({ index, notes }) => notes.forEach((note) => {
        const before = JSON.stringify(exportConfig(draft))
        const next = applyNote(draft, index, note)
        const left = settingsNotes(cameraAt(next, index)).map(({ code }) => code)
        expect(note.remove === undefined ? JSON.stringify(exportConfig(next)) === before : !left.includes(note.code), `${file} ${note.code}`).toBe(true)
      }))
    }
  })
})
