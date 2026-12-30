// @vitest-environment happy-dom
import type { Page } from '../editor/harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountPage } from '../editor/harness.test.helper.js'
import { PUSH_DELAY_MS } from '../store.js'
import { cameraTabText, editorText, streamText, addText as t, text } from '../strings.js'

const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }] }]

describe('adding a camera', () => {
  let page: Page
  const addPart = (part: string): HTMLInputElement => page.field(`${t.streamAddress}: ${part}`)
  async function manual(): Promise<void> {
    // From the list, or beside the cameras while one shows.
    await page.click((page.button(text.addCamera) ?? page.button(editorText.add))!)
    expect(page.root.textContent).toContain(t.manualTitle)
    await page.click(page.button(`${t.enterManually}`)!)
  }

  afterEach(async () => page.close())

  it('adds what the user gave, last, with no other keys, and opens it', async () => {
    page = await mountPage(CONFIG)
    await manual()
    await page.type(addPart(streamText.host), '192.168.1.22')
    await page.type(addPart(streamText.path), 'stream1')
    expect(page.root.textContent).toContain(`${streamText.result}-rtsp_transport tcp -i rtsp://192.168.1.22/stream1`)
    // Nothing is in the draft before ADD CAMERA.
    expect(page.store.changed.value).toBe(false)
    await page.type(page.field(t.name), 'Driveway')
    await page.click(page.button(t.add)!)
    expect(JSON.stringify(page.store.draft.value.blocks[0])).toBe(JSON.stringify({
      ...CONFIG[0],
      cameras: [...CONFIG[0].cameras, { name: 'Driveway', videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.22/stream1' } }],
    }))
    // The editor has the new camera open.
    expect(page.field(cameraTabText.name).value).toBe('Driveway')
  })

  it('says what is missing, and adds nothing until it is there', async () => {
    page = await mountPage(CONFIG)
    await manual()
    await page.click(page.button(t.add)!)
    expect(page.root.textContent).toContain(t.sourceMissing)
    expect(page.root.textContent).toContain(t.nameMissing)
    await page.click(page.button(streamText.modes.paste)!)
    await act(() => {
      const input = page.field(streamText.pasteLabel)
      input.value = 'rtsp://admin:pw@192.168.1.23:554/live'
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(page.root.textContent).not.toContain(t.sourceMissing)
    await page.type(page.field(t.name), ' Front Door ')
    expect(page.root.textContent).toContain(t.nameDuplicate)
    await page.click(page.button(t.add)!)
    expect(page.store.changed.value).toBe(false)
    await page.click(page.button(t.cancel)!)
    expect(page.root.textContent).toContain('Front Door')
    expect(page.store.changed.value).toBe(false)
  })

  it('keeps what was typed while another camera shows, until the camera is added or given up', async () => {
    page = await mountPage(CONFIG)
    const typed = (): Array<string> => [addPart(streamText.host).value, addPart(streamText.port).value, page.field(t.name).value]
    await manual()
    await page.type(addPart(streamText.port), '8554')
    await page.type(page.field(t.name), 'Driveway')
    const chip = [...page.root.querySelectorAll<HTMLElement>('button')].find(button => button.textContent?.includes('Front Door'))!
    await page.click(chip)
    expect(page.field(cameraTabText.name).value).toBe('Front Door')
    await manual()
    expect(typed()).toEqual(['', '8554', 'Driveway'])
    await page.type(addPart(streamText.host), '192.168.1.22')
    await page.click(page.button(editorText.allCameras)!)
    await manual()
    expect(typed()).toEqual(['192.168.1.22', '8554', 'Driveway'])
    // Discarding the changes to the cameras is no word about the new one.
    await act(() => page.store.discardAll())
    expect(typed()).toEqual(['192.168.1.22', '8554', 'Driveway'])
    expect(page.store.changed.value).toBe(false)

    await page.click(page.button(t.add)!)
    await page.click(page.button(editorText.allCameras)!)
    await manual()
    expect(typed()).toEqual(['', '', ''])
    await page.type(page.field(t.name), 'Shed')
    await page.click(page.button(t.cancel)!)
    await manual()
    expect(typed()).toEqual(['', '', ''])
  })

  it('keeps what is chosen and typed before the host', async () => {
    page = await mountPage(CONFIG)
    await manual()
    const select = (name: string): HTMLSelectElement => page.root.querySelector<HTMLSelectElement>(`select[id$="-${name}"]`)!
    await page.choose(select('transport'), 'udp')
    expect(select('transport').value).toBe('udp')
    await page.type(addPart(streamText.port), '8554')
    await page.type(addPart(streamText.path), '/live')
    await page.type(addPart(streamText.username), 'admin')
    expect([streamText.port, streamText.path, streamText.username].map(part => addPart(part).value)).toEqual(['8554', '/live', 'admin'])
    // Text that cannot be a host keeps the rest as well, and so does a look at FFmpeg options.
    await page.type(addPart(streamText.host), 'my camera')
    await page.click(page.button(streamText.modes.raw)!)
    await page.click(page.button(streamText.modes.guided)!)
    expect(addPart(streamText.path).value).toBe('/live')
    await page.type(addPart(streamText.host), '192.168.1.22')
    await page.type(page.field(t.name), 'Driveway')
    await page.click(page.button(t.add)!)
    expect(page.videoConfig(1)).toEqual({ source: '-rtsp_transport udp -i rtsp://admin@192.168.1.22:8554/live' })
  })

  it('takes a URL, or FFmpeg options, in place of an address without a host', async () => {
    page = await mountPage(CONFIG)
    await manual()
    await page.choose(page.root.querySelector<HTMLSelectElement>('select[id$="-scheme"]')!, 'http')
    expect(page.root.querySelector<HTMLSelectElement>('select[id$="-scheme"]')!.value).toBe('http')
    await page.click(page.button(streamText.modes.paste)!)
    await act(() => {
      const input = page.field(streamText.pasteLabel)
      input.value = 'http://192.168.1.23/video.mjpg'
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(addPart(streamText.host).value).toBe('192.168.1.23')
    expect(page.root.querySelector('[aria-invalid]')).toBeNull()
    await page.type(addPart(streamText.port), 'x')
    await page.click(page.button(streamText.modes.raw)!)
    await page.type(page.root.querySelector('textarea')!, '-i http://192.168.1.24/video.mjpg')
    await page.type(page.field(t.name), 'Driveway')
    await page.click(page.button(t.add)!)
    expect(page.videoConfig(1)).toEqual({ source: '-i http://192.168.1.24/video.mjpg' })
  })

  it('makes the plugin\'s block on a fresh install, where the classic form has nothing to show', async () => {
    page = await mountPage([])
    expect(page.root.textContent).toContain(text.noCameras)
    expect(page.button(text.openClassicForm)).toBeUndefined()
    await manual()
    await page.click(page.button(streamText.modes.raw)!)
    await page.type(page.root.querySelector('textarea')!, '-f v4l2 -i /dev/video0')
    await page.type(page.field(t.name), 'Desk')
    await page.click(page.button(t.add)!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    })
    // The Homebridge UI adds `platform` to the block it is handed.
    expect(page.homebridge.mockPluginConfig).toEqual([{ name: 'Camera FFmpeg', cameras: [{ name: 'Desk', videoConfig: { source: '-f v4l2 -i /dev/video0' } }] }])
  })
})
