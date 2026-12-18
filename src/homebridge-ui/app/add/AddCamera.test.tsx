// @vitest-environment happy-dom
import type { Page } from '../editor/harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountPage } from '../editor/harness.test.helper.js'
import { PUSH_DELAY_MS } from '../store.js'
import { cameraTabText, streamText, addText as t, text } from '../strings.js'

const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }] }]

describe('adding a camera', () => {
  let page: Page
  const addPart = (part: string): HTMLInputElement => page.field(`${t.streamAddress}: ${part}`)
  async function manual(): Promise<void> {
    await page.click(page.button(text.addCamera)!)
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
