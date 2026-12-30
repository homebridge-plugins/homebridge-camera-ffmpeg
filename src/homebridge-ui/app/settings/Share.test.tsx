// @vitest-environment happy-dom
import type { Page } from '../editor/harness.test.helper.js'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountPage } from '../editor/harness.test.helper.js'
import { shareText as t, text } from '../strings.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    {
      name: 'Backyard',
      manufacturer: 'Reolink',
      model: 'RLC-410W',
      serialNumber: '00112233',
      videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:Hunter-22@192.168.1.30:554/h264Preview_01_main', audio: true },
    },
    { name: 'Clip', videoConfig: { source: '-re -i /home/pi/clip.mp4' } },
  ],
}]

describe('sharing a working configuration', () => {
  let page: Page

  afterEach(async () => page.close())

  async function open(): Promise<void> {
    page = await mountPage(CONFIG)
    vi.setSystemTime(new Date(2026, 11, 18, 12))
    await page.click(page.button(text.pluginSettings)!)
    await page.click(page.button(t.open)!)
  }

  const shown = (): string => page.root.querySelector('.cf-share-text')?.textContent ?? ''
  const copy = (): HTMLButtonElement => page.button(t.copy) as HTMLButtonElement

  it('shows the whole text with words in place of what is the person\'s own, and copies exactly that', async () => {
    await open()
    expect(page.field(t.title).value).toBe('Reolink RLC-410W')
    expect(shown()).toContain('"source": "-rtsp_transport tcp -i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/h264Preview_01_main"')
    expect(shown()).toContain('date: 2026-12-18')
    expect(shown()).not.toMatch(/Hunter-22|192\.168|00112233|Backyard/)
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await page.type(page.field(t.comment), 'Homebridge on a Raspberry Pi 4')
    await page.click(copy())
    expect(writeText).toHaveBeenCalledWith(shown())
    expect(shown()).toContain('comment: Homebridge on a Raspberry Pi 4')
    expect(page.root.textContent).toContain(t.copied)
    // Nothing was written to the config.
    expect(page.store.changed.value).toBe(false)
  })

  it('copies nothing while the text holds the camera\'s own password or address, or has no title', async () => {
    await open()
    const notes = page.root.querySelector<HTMLTextAreaElement>(`#${CSS.escape([...page.root.querySelectorAll('label')].find(label => label.textContent === t.notes)!.htmlFor)}`)!
    await page.type(notes as unknown as HTMLInputElement, 'The password Hunter-22 works.')
    expect(page.root.querySelector('[role="alert"]')?.textContent).toBe(t.own)
    expect(copy().disabled).toBe(true)
    await page.type(notes as unknown as HTMLInputElement, 'Works from 10.0.0.5 too.')
    expect(copy().disabled).toBe(true)
    await page.type(notes as unknown as HTMLInputElement, 'Smooth.')
    expect(copy().disabled).toBe(false)
    await page.type(page.field(t.title), '')
    expect(page.root.textContent).toContain(t.titleMissing)
    expect(copy().disabled).toBe(true)
  })

  it('names a camera and keeps its serial number out as it reported them through ONVIF, where its settings leave them empty', async () => {
    const address = 'http://192.168.1.30/onvif/device_service'
    const camera = { name: 'Backyard', videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.30:554/h264Preview_01_main' }, onvif: { address } }
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [camera] }], (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string) => path === '/runtime'
        ? { pluginVersion: '4.5.0', restartPending: false, cameraDetails: { Backyard: { address, details: { manufacturer: 'Reolink', model: 'RLC-410W', serialNumber: '00112233' }, heardAt: '2026-12-21T08:00:00.000Z' } } }
        : {})
    })
    await page.click(page.button(text.pluginSettings)!)
    await page.click(page.button(t.open)!)
    expect(page.field(t.title).value).toBe('Reolink RLC-410W')
    const notes = page.root.querySelector<HTMLTextAreaElement>(`#${CSS.escape([...page.root.querySelectorAll('label')].find(label => label.textContent === t.notes)!.htmlFor)}`)!
    await page.type(notes as unknown as HTMLInputElement, 'Serial 00112233 on the label.')
    expect(page.root.querySelector('[role="alert"]')?.textContent).toBe(t.own)
    expect(copy().disabled).toBe(true)
  })

  it('says why there is nothing to share for a camera that streams a file', async () => {
    await open()
    await page.choose(page.field(t.camera) as unknown as HTMLSelectElement, '1')
    expect(page.field(t.title).value).toBe('')
    expect(page.root.textContent).toContain(t.refused(t.reasons.localFile))
    expect(page.root.querySelector('.cf-share-text')).toBeNull()
    expect(page.button(t.copy)).toBeUndefined()
  })
})
