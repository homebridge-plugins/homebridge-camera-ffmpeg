// @vitest-environment happy-dom
import type { Page } from './editor/harness.test.helper.js'

import { afterEach, describe, expect, it } from 'vitest'

import { cameraList } from '../../config/patch.js'
import { mountPage } from './editor/harness.test.helper.js'
import { addText, cameraTabText, editorText, streamText, unsavedText } from './strings.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/a' } },
    { name: 'Garage', videoConfig: { source: '-i rtsp://192.168.1.22/a' } },
    { name: 'Backyard', videoConfig: { source: '-i rtsp://192.168.1.23/a' } },
  ],
}]

describe('deleting a camera', () => {
  let page: Page
  const names = (): Array<unknown> => cameraList(page.store.draft.value).map(camera => camera.name)
  const confirmButton = (): HTMLButtonElement => page.root.querySelector<HTMLButtonElement>('.alert-danger .btn-danger')!

  afterEach(async () => page.close())

  it('asks in place, then says the camera goes when the user saves, and UNDO brings it back as it was', async () => {
    page = await mountPage(CONFIG)
    await page.open('Garage')
    await page.type(page.field(cameraTabText.name), 'Garage 2')
    await page.click(page.button(editorText.delete)!)
    expect(page.root.textContent).toContain(editorText.confirmDelete('Garage 2'))
    expect(page.root.textContent).toContain(editorText.deleteHint)
    expect(document.activeElement?.textContent).toBe(editorText.cancel)
    await page.click(page.button(editorText.cancel)!)
    expect(names()).toEqual(['Front Door', 'Garage 2', 'Backyard'])
    expect(document.activeElement).toBe(page.button(editorText.delete))
    await page.click(page.button(editorText.delete)!)
    await page.click(confirmButton())
    expect(names()).toEqual(['Front Door', 'Backyard'])
    // Back on the list, with the line and UNDO, which has focus.
    expect(page.root.textContent).toContain(unsavedText.willBeDeleted('Garage 2'))
    expect(document.activeElement).toBe(page.button(unsavedText.undo))
    await page.click(page.button(unsavedText.undo)!)
    expect(names()).toEqual(['Front Door', 'Garage 2', 'Backyard'])
    expect(page.root.textContent).not.toContain(unsavedText.willBeDeleted('Garage 2'))
  })

  it('brings a camera back as it was loaded once other changes came after', async () => {
    page = await mountPage(CONFIG)
    await page.open('Garage')
    await page.click(page.button(editorText.delete)!)
    await page.click(confirmButton())
    await page.open('Front Door')
    await page.click(page.button(editorText.delete)!)
    await page.click(confirmButton())
    expect(names()).toEqual(['Backyard'])
    const undo = [...page.root.querySelectorAll<HTMLElement>('.cf-deleted-line')].find(line => line.textContent?.includes('"Garage"'))!.querySelector('button')!
    await page.click(undo)
    expect(names()).toEqual(['Garage', 'Backyard'])
  })

  it('says what keeps SAVE off, and opens the camera on the tab to fix it', async () => {
    page = await mountPage(CONFIG)
    await page.open('Garage')
    await page.type(page.field(`${cameraTabText.streamAddress}: ${streamText.port}`), '0')
    await page.tab('Video')
    await page.click(page.button('All Cameras')!)
    expect(page.root.textContent).toContain(`${unsavedText.fix(1)} Garage, ${cameraTabText.streamAddress}: ${streamText.port}: ${streamText.portRange}`)
    await page.click(page.root.querySelector<HTMLElement>('.cf-problem-link')!)
    expect(page.root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Camera')
    expect(page.field(`${cameraTabText.streamAddress}: ${streamText.port}`).value).toBe('0')
  })

  it('deletes a camera added on this visit without a trace', async () => {
    page = await mountPage(CONFIG)
    await page.click(page.button('Add Camera')!)
    await page.click(page.button(addText.enterManually)!)
    await page.type(page.field(`${addText.streamAddress}: ${streamText.host}`), '192.168.1.30')
    await page.type(page.field(addText.name), 'Porch')
    await page.click(page.button(addText.add)!)
    await page.click(page.button(editorText.delete)!)
    expect(page.root.textContent).toContain(editorText.deleteNewHint)
    await page.click(confirmButton())
    expect(page.store.changed.value).toBe(false)
    await page.click(page.button(unsavedText.undo)!)
    expect(names()).toEqual(['Front Door', 'Garage', 'Backyard', 'Porch'])
  })
})
