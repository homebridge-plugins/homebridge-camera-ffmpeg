// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { afterEach, describe, expect, it } from 'vitest'

import { snapshotsTabText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { stillSourceOf } from './SnapshotsTab.js'

const CONFIG = [{ platform: 'Camera-ffmpeg', porthttp: 8080, cameras: [{ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }] }]

describe('the Snapshots tab', () => {
  let page: Page
  const radio = (title: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-choice')].find(card => card.textContent?.includes(title))!.querySelector('input')!

  afterEach(async () => page.close())

  it('takes pictures from an address, or FFmpeg input, and holds SAVE while the field is empty', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Snapshots')
    expect(radio(t.frame).checked).toBe(true)
    expect(page.root.textContent).toContain(t.posted)
    await page.click(radio(t.address))
    expect(page.root.textContent).toContain(t.addressMissing)
    expect(page.store.problems.value).toHaveLength(1)
    expect(page.videoConfig()).not.toHaveProperty('stillImageSource')
    await page.type(page.field(t.addressLabel), 'http://admin:pw@192.168.1.21/snap.jpg')
    expect(page.store.problems.value).toEqual([])
    expect(page.videoConfig().stillImageSource).toBe('http://admin:pw@192.168.1.21/snap.jpg')
    // The password is hidden while the field does not have the focus.
    expect(page.field(t.addressLabel).value).toBe('http://admin:\u2022\u2022\u2022\u2022\u2022\u2022@192.168.1.21/snap.jpg')
    await page.click(radio(t.custom))
    expect(page.videoConfig().stillImageSource).toBe('-i http://admin:pw@192.168.1.21/snap.jpg')
    await page.click(radio(t.address))
    expect(page.videoConfig().stillImageSource).toBe('http://admin:pw@192.168.1.21/snap.jpg')
    await page.click(radio(t.frame))
    expect(JSON.stringify(page.store.draft.value.blocks)).toBe(JSON.stringify(CONFIG))
    expect(page.button('Test Snapshot')).toBeDefined()
  })

  it('reads where pictures come from as the plugin does', () => {
    expect(stillSourceOf(undefined)).toBe('frame')
    expect(stillSourceOf(' ')).toBe('frame')
    expect(stillSourceOf('https://cam/snap.jpg')).toBe('address')
    expect(stillSourceOf('-i https://cam/snap.jpg')).toBe('custom')
  })
})
