// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { afterEach, describe, expect, it } from 'vitest'

import { unknownSettings } from '../../../config/controls.js'
import { cameraTabText, streamText, advancedTabText as t, videoTabText } from '../strings.js'
import { mountPage } from './harness.test.helper.js'

const CAMERA = {
  name: 'Front Door',
  unbridge: true,
  videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21/stream1', videoFilter: 'hflip', extra: 1 },
}

describe('the Advanced tab', () => {
  let page: Page

  afterEach(async () => page.close())

  it('edits the FFmpeg options as text, and the other tabs follow', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    await page.tab('Advanced')
    expect(page.root.textContent).not.toContain(t.debugReturn)
    // Passwords stay hidden while a field is not being edited.
    expect(page.field(t.fields.source).value).toBe('-rtsp_transport tcp -i rtsp://admin:\u2022\u2022\u2022\u2022\u2022\u2022@192.168.1.21/stream1')
    await page.type(page.field(t.fields.videoFilter), 'scale=640:-2')
    expect(page.root.textContent).toContain(t.filtersCustom)
    await page.type(page.field(t.fields.vcodec), 'h264_nvenc')
    expect(page.root.textContent).toContain(t.encoderCustom)
    await page.type(page.field(t.fields.returnAudioTarget), '-f rtp rtp://192.168.1.21:5656')
    expect(page.root.textContent).toContain(t.debugReturn)
    await page.type(page.field(t.fields.source), '-f v4l2 -i /dev/video0')
    expect(page.root.textContent).toContain(t.sourceNotGuided)

    await page.tab('Video')
    expect(page.root.textContent).toContain(videoTabText.customFilters)
    expect(page.root.textContent).toContain(videoTabText.customEncoder('h264_nvenc'))
    await page.tab('Camera')
    expect(page.root.querySelector('textarea')?.value).toBe('-f v4l2 -i /dev/video0')
    expect(page.button(streamText.modes.guided)!.className).toContain('disabled')
  })

  it('takes the place of text another tab holds back for the same key', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    await page.type(page.field(`${cameraTabText.streamAddress}: ${streamText.port}`), 'x')
    expect(page.store.problems.value).toHaveLength(1)
    await page.tab('Advanced')
    await page.type(page.field(t.fields.videoFilter), '')
    expect(page.store.problems.value).toHaveLength(1)
    await page.type(page.field(t.fields.source), '-f v4l2 -i /dev/video0')
    expect(page.store.problems.value).toEqual([])
  })

  it('offers the talk-back log for a camera that talks back through its talkback block', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, videoConfig: { ...CAMERA.videoConfig, talkback: { type: 'hikvision' } } }] }])
    await page.open('Front Door')
    await page.tab('Advanced')
    expect(page.root.textContent).toContain(t.debugReturn)
  })

  it('lists the settings it does not show, which stay as they are', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    await page.tab('Advanced')
    expect(page.root.textContent).toContain(t.unknown)
    expect(page.root.textContent).toContain('unbridge: true')
    expect(page.root.textContent).toContain('videoConfig.extra: 1')
  })

  it('knows the keys config.schema.json lists, and homekitForm', () => {
    expect(unknownSettings({ name: 'A', homekitForm: 'legacy', onvif: { address: 'x', extra: 1 }, mqtt: { motionTopic: 'a', qos: 1 }, videoConfig: { prebuffer: true } }))
      .toEqual([{ path: ['mqtt', 'qos'], value: 1 }, { path: ['onvif', 'extra'], value: 1 }])
  })
})
