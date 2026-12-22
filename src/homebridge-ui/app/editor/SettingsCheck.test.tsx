// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { editorText, snapshotsTabText, checkText as t, text } from '../strings.js'
import { mountPage } from './harness.test.helper.js'

const SOURCE = '-rtsp_transport tcp -i rtsp://192.168.1.21/main'
const CAMERA = { name: 'Front Door', videoConfig: { source: SOURCE, stillImageSource: SOURCE, vcodec: 'copy', maxFPS: 15, videoFilter: 'hflip' } }

describe('the check of a camera\'s settings, under its name', () => {
  let page: Page
  // The banner of unsaved changes has a Review of its own.
  const review = (): HTMLButtonElement => page.root.querySelector<HTMLButtonElement>('.cf-check-line button')!
  const items = (): Array<string> => [...page.root.querySelectorAll('.cf-check-list > li > div:first-child')].map(item => item.textContent ?? '')
  const open = async (camera: Record<string, unknown>): Promise<ReturnType<typeof vi.spyOn>> => {
    let save!: ReturnType<typeof vi.spyOn>
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [camera] }], (homebridge) => {
      save = vi.spyOn(homebridge, 'savePluginConfig')
    })
    await page.open('Front Door')
    return save
  }

  afterEach(async () => page.close())

  it('says nothing about a camera without notes', async () => {
    await open({ name: 'Front Door', videoConfig: { source: SOURCE } })
    expect(page.root.querySelector('.cf-check-notes')).toBeNull()
  })

  it('counts the notes in one line, and lists them behind Review', async () => {
    await open(CAMERA)
    expect(page.root.querySelector('.cf-check-line [role="status"]')?.textContent).toBe('3 settings here need a look.')
    expect(items()).toEqual([])
    await page.click(review())
    expect(review().getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(review().getAttribute('aria-controls')!)?.tagName).toBe('UL')
    expect(items()).toEqual([t.notes.videoFilterWithCopy(''), t.notes.stillRepeatsSource(''), t.notes.limitsWithCopy('')])
    await page.click(review())
    expect(items()).toEqual([])
  })

  it('opens the tab of a note, with the focus on it', async () => {
    await open(CAMERA)
    await page.click(review())
    // The filters stay the user's to decide: a way to the tab, and nothing that removes them.
    expect(page.root.querySelectorAll('.cf-check-list > li:first-child button')).toHaveLength(1)
    await page.click(page.button(editorText.openTab(editorText.tabs.video))!)
    expect(document.activeElement?.id).toBe('cf-tab-video')
    expect(document.activeElement?.getAttribute('aria-selected')).toBe('true')
  })

  it('takes a setting out of the draft, saves nothing, and keeps the focus', async () => {
    const save = await open(CAMERA)
    await page.click(review())
    await page.click(page.button(t.changes.stillRepeatsSource!)!)
    expect(page.videoConfig()).toEqual({ source: SOURCE, vcodec: 'copy', maxFPS: 15, videoFilter: 'hflip' })
    expect(items()).toHaveLength(2)
    expect(document.activeElement).toBe(review())
    expect(save).not.toHaveBeenCalled()
    expect(page.root.textContent).toContain(text.edited)
    await page.click(page.button(t.changes.limitsWithCopy!)!)
    expect(page.videoConfig()).toEqual({ source: SOURCE, vcodec: 'copy', videoFilter: 'hflip' })
  })

  it('goes with its last note, and gives the camera\'s name the focus', async () => {
    await open({ name: 'Front Door', videoConfig: { source: SOURCE, forceMax: true } })
    expect(page.root.textContent).toContain('1 setting here needs a look.')
    await page.click(review())
    await page.click(page.button(t.changes.forceMaxWithoutLimit!)!)
    expect(page.root.querySelector('.cf-check-notes')).toBeNull()
    expect(document.activeElement).toBe(page.root.querySelector('h5'))
  })

  it('lets go of an address typed over the one it takes out, which kept SAVE off', async () => {
    await open({ name: 'Front Door', videoConfig: { source: SOURCE, stillImageSource: SOURCE } })
    await page.tab(editorText.tabs.snapshots)
    await page.type(page.field(snapshotsTabText.customLabel), ' ')
    expect(page.store.problems.value).toHaveLength(1)
    await page.click(review())
    await page.click(page.button(t.changes.stillRepeatsSource!)!)
    expect(page.store.problems.value).toEqual([])
    expect(page.videoConfig()).toEqual({ source: SOURCE })
  })

  it('has a text for a change where the check offers one', () => {
    expect(Object.keys(t.changes).filter(code => !(code in t.notes))).toEqual([])
  })
})
