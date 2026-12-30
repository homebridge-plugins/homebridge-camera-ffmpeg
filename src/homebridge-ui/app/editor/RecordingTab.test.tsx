// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { afterEach, describe, expect, it } from 'vitest'

import { motionTabText, recordingTabText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { hasTrigger } from './RecordingTab.js'

const CAMERA = { name: 'Front Door', homekitForm: 'legacy', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }

describe('the Recording tab', () => {
  let page: Page
  const switchFor = (label: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-row')].find(row => row.querySelector('label')?.textContent?.startsWith(label))!.querySelector('input[role="switch"]')!
  const need = (label: string): string => [...page.root.querySelectorAll('.cf-need')].find(item => item.textContent?.startsWith(label))!.className

  afterEach(async () => page.close())

  it('records, ticks off what recording needs as it is set, and leaves the camera type alone', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    await page.tab('Recording')
    expect(page.root.textContent).not.toContain(t.prebuffer)
    await page.click(switchFor(t.recording))
    expect(page.videoConfig().recording).toBe(true)
    expect(need(t.sensor)).toContain('cf-need-missing')
    expect(need(t.trigger)).toContain('cf-need-missing')
    expect(need(t.hub)).not.toContain('cf-need-missing')
    await page.click(switchFor(t.prebuffer))
    expect(page.videoConfig().prebuffer).toBe(true)

    await page.tab('Motion & Doorbell')
    await page.click(switchFor(motionTabText.motion))
    await page.tab('Recording')
    expect(need(t.sensor)).toContain('cf-need-met')

    // The running plugin has not said that this Homebridge has HomeKit's newer camera form: no control, and the key stays.
    expect(page.root.textContent).not.toMatch(/camera type/i)
    expect(page.camera().homekitForm).toBe('legacy')
  })

  it('records the camera\'s own video when asked, but not with a filter, nor in the newer form, which always does', async () => {
    const camera = (settings: Record<string, unknown>, form = 'legacy'): unknown => ({ ...CAMERA, homekitForm: form, motion: true, videoConfig: { ...CAMERA.videoConfig, recording: true, ...settings } })
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [camera({})] }])
    await page.open('Front Door')
    await page.tab('Recording')
    expect(page.root.textContent).toContain(t.recordingCopyHint)
    await page.click(switchFor(t.recordingCopy))
    expect(page.videoConfig().recordingCopy).toBe(true)
    await page.click(switchFor(t.recordingCopy))
    expect(page.videoConfig()).not.toHaveProperty('recordingCopy')
    await page.close()

    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [camera({ videoFilter: 'hflip' })] }])
    await page.open('Front Door')
    await page.tab('Recording')
    expect(page.root.textContent).toContain(t.recordingCopyFilter)
    expect(switchFor(t.recordingCopy).disabled).toBe(true)
    await page.close()

    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [camera({}, 'modern')] }])
    await page.open('Front Door')
    await page.tab('Recording')
    expect(page.root.textContent).toContain(t.prebuffer)
    expect(page.root.textContent).not.toContain(t.recordingCopy)
  })

  it('counts MQTT only with a broker, and video analysis only with a smaller stream', () => {
    expect(hasTrigger({}, { mqtt: { motionTopic: 'a' } })).toBe(false)
    expect(hasTrigger({ mqtt: '192.168.1.5' }, { mqtt: { motionTopic: 'a' } })).toBe(true)
    expect(hasTrigger({}, { ffmpegMotionDetection: true })).toBe(false)
    expect(hasTrigger({}, { ffmpegMotionDetection: true, videoConfig: { subSource: '-i x' } })).toBe(true)
    expect(hasTrigger({ porthttp: 8080 }, {})).toBe(true)
    expect(hasTrigger({}, { switches: true })).toBe(true)
    const onvif = { address: 'http://192.168.1.40/onvif/device_service', events: true }
    expect(hasTrigger({}, { motion: true, onvif })).toBe(true)
    expect(hasTrigger({}, { doorbell: true, onvif: { ...onvif, motion: { topics: [] } } })).toBe(true)
    expect(hasTrigger({}, { motion: true, onvif: { ...onvif, motion: { topics: [] } } })).toBe(false)
    expect(hasTrigger({}, { onvif })).toBe(false)
    expect(hasTrigger({}, { motion: true, onvif: { ...onvif, events: false } })).toBe(false)
  })
})
