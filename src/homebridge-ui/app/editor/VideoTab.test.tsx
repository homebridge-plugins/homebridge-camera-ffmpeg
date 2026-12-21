// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { rememberReport } from '../facts.js'
import { editorText, videoTabText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'

const SOURCE = '-i rtsp://192.168.1.21/stream1'
const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: SOURCE, maxWidth: 1280, maxHeight: 720, vcodec: 'libx264' } },
    { name: 'Odd', videoConfig: { source: '-i x', vcodec: 'libx264 -preset veryfast', videoFilter: 'scale=640:-2' } },
  ],
}]

function report(codec: string): Parameters<typeof rememberReport>[1] {
  return { inputFormats: ['rtsp'], mappings: [], streams: [{ direction: 'input', file: 0, stream: 0, kind: 'video', codec, width: 1920, height: 1080 }] }
}

describe('the Video tab', () => {
  let page: Page
  const radio = (title: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-choice')].find(card => card.textContent?.includes(title))!.querySelector('input')!
  const select = (label: string): HTMLSelectElement => page.field(label) as unknown as HTMLSelectElement

  afterEach(async () => page.close())

  it('chooses how video reaches HomeKit, and an explicit default comes back as written', async () => {
    page = await mountPage(CONFIG, (homebridge) => {
      homebridge.request = (async (path: string) => path === '/runtime' ? { running: { ffmpeg: { encoders: ['libx264', 'h264_vaapi'] } } } : undefined) as never
    })
    await page.open('Front Door')
    await page.tab('Video')
    expect(radio(t.software).checked).toBe(true)
    await page.click(radio(t.copy))
    expect(page.videoConfig().vcodec).toBe('copy')
    expect(select(t.size).disabled).toBe(true)
    await page.click(radio(t.hardware))
    expect(page.videoConfig().vcodec).toBe('h264_vaapi')
    // Only the encoders this FFmpeg has are offered.
    expect([...select(t.hardwareEncoder).options].map(option => option.value)).toEqual(['h264_vaapi'])
    await page.click(page.field(t.gpuDevice))
    expect(page.videoConfig().source).toBe(`-vaapi_device /dev/dri/renderD128 ${SOURCE}`)
    await page.click(page.field(t.gpuDevice))
    await page.click(radio(t.software))
    expect(JSON.stringify(page.store.draft.value.blocks)).toBe(JSON.stringify(CONFIG))
  })

  it('sets the limits, and holds back a packet size HomeKit cannot use', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Video')
    expect(select(t.size).value).toBe('1280x720')
    await page.choose(select(t.size), 'asked')
    expect(page.videoConfig()).not.toHaveProperty('maxWidth')
    await page.choose(select(t.size), 'custom')
    await page.type(page.field(t.width), '800')
    expect(page.videoConfig().maxWidth).toBe(800)
    await page.choose(select(t.fps), '15')
    expect(page.videoConfig().maxFPS).toBe(15)
    await page.click(page.field(t.noLimit))
    await page.type(page.field(t.bitrate), '2048')
    expect(page.videoConfig().maxBitrate).toBe(2048)
    await page.type(page.field(t.maxStreams), '2')
    expect(page.videoConfig()).not.toHaveProperty('maxStreams')
    await page.choose(select(t.turn), 'rotateRight')
    expect(page.videoConfig().videoFilter).toBe('transpose=1')
    await page.click(page.root.querySelector<HTMLElement>('.cf-collapse-toggle')!)
    await page.type(page.field(t.packetSize), '1000')
    expect(page.root.textContent).toContain(t.packetSizeProblem)
    expect(page.store.problems.value).toHaveLength(1)
    await page.type(page.field(t.packetSize), '1316')
    expect(page.store.problems.value).toEqual([])
    expect(page.videoConfig()).not.toHaveProperty('packetSize')
  })

  it('shows what it cannot change as it is', async () => {
    page = await mountPage(CONFIG)
    await page.open('Odd')
    await page.tab('Video')
    expect(page.root.textContent).toContain(t.customEncoder('libx264 -preset veryfast'))
    expect(page.root.textContent).toContain(t.customFilters)
    expect(page.root.querySelectorAll('.cf-choice')).toHaveLength(0)
  })

  it('goes by what the preview found: H.264 can pass through, H.265 cannot', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Video')
    await act(() => rememberReport(SOURCE, report('h264')))
    expect(page.root.textContent).toContain(t.recommended)
    await act(() => rememberReport(SOURCE, report('hevc')))
    expect(radio(t.copy).disabled).toBe(true)
    expect(page.root.textContent).toContain(t.copyHevc)
    expect(page.root.textContent).not.toContain(editorText.hevc)
  })

  it('says so when the camera\'s H.265 passes through', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: SOURCE, vcodec: 'copy' } }] }])
    await page.open('Front Door')
    await act(() => rememberReport(SOURCE, report('hevc')))
    expect(page.root.textContent).toContain(editorText.hevc)
    expect(page.root.querySelector('[role="tab"] .cf-tab-dot')).not.toBeNull()
  })
})
