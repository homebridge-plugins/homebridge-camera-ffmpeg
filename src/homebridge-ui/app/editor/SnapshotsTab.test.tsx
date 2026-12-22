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

  it('shows a choice whose field is still empty again after another tab, and lets go of it', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Snapshots')
    await page.click(radio(t.address))
    await page.tab('Camera')
    await page.tab('Snapshots')
    expect(radio(t.address).checked).toBe(true)
    expect(page.field(t.addressLabel).getAttribute('aria-invalid')).toBe('true')
    await page.click(radio(t.frame))
    expect(page.store.problems.value).toEqual([])
    expect(radio(t.frame).checked).toBe(true)
  })

  it('brings back the address or the FFmpeg input when its choice is made again', async () => {
    const LOADED = 'http://192.168.1.21/snap.jpg'
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1', stillImageSource: LOADED } }] }])
    await page.open('Front Door')
    await page.tab('Snapshots')
    await page.click(radio(t.frame))
    expect(page.videoConfig()).not.toHaveProperty('stillImageSource')
    // Also after another tab, and with what was typed rather than what was loaded.
    await page.tab('Camera')
    await page.tab('Snapshots')
    await page.click(radio(t.address))
    expect(page.videoConfig().stillImageSource).toBe(LOADED)
    expect(page.store.problems.value).toEqual([])
    expect(page.store.changed.value).toBe(false)
    await page.type(page.field(t.addressLabel), 'http://192.168.1.21/other.jpg')
    await page.click(radio(t.frame))
    await page.click(radio(t.address))
    expect(page.videoConfig().stillImageSource).toBe('http://192.168.1.21/other.jpg')

    await page.click(radio(t.custom))
    await page.type(page.field(t.customLabel), '-rtsp_transport tcp -i rtsp://192.168.1.21/sub')
    await page.click(radio(t.address))
    expect(page.videoConfig().stillImageSource).toBe('http://192.168.1.21/other.jpg')
    await page.click(radio(t.frame))
    await page.click(radio(t.custom))
    expect(page.videoConfig().stillImageSource).toBe('-rtsp_transport tcp -i rtsp://192.168.1.21/sub')
  })

  it('says where the camera\'s snapshots come from', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Snapshots')
    const from = (): string => page.root.querySelector('.cf-snapshot-from')!.textContent!
    expect(from()).toBe(t.fromVideo)
    await page.click(radio(t.address))
    await page.type(page.field(t.addressLabel), 'http://192.168.1.21/snap.jpg')
    expect(from()).toBe(t.fromAddress)
    await page.type(page.field(t.addressLabel), 'http://admin:pw@192.168.1.21/snap.jpg')
    expect(from()).toBe(t.fromAddress + t.fromAddressOwnSignIn)
    await page.click(radio(t.custom))
    // FFmpeg's form of a picture address: downloaded by the plugin first, as the address is.
    expect(from()).toBe(t.fromCustomAddress + t.fromAddressOwnSignIn)
    await page.type(page.field(t.customLabel), '-f mjpeg -i http://192.168.1.21/snapshot.cgi -vframes 1 -r 1')
    expect(from()).toBe(t.fromCustomAddress)
    await page.type(page.field(t.customLabel), '-user_agent Mozilla -i http://192.168.1.21/snapshot.cgi')
    expect(from()).toBe(t.fromCustom)
    await page.type(page.field(t.customLabel), '-rtsp_transport tcp -i rtsp://192.168.1.21/sub')
    expect(from()).toBe(t.fromCustom)
    // No ONVIF link: nothing to use through it.
    expect(page.root.querySelector('input[role="switch"]')).toBeNull()
  })

  it('takes the picture address a camera linked to ONVIF gives, unless turned off', async () => {
    const onvif = { address: 'http://192.168.1.21/onvif/device_service', username: 'admin', password: 'pw' }
    page = await mountPage([{ ...CONFIG[0], cameras: [{ ...CONFIG[0]!.cameras[0], onvif }] }])
    await page.open('Front Door')
    await page.tab('Snapshots')
    const from = (): string => page.root.querySelector('.cf-snapshot-from')!.textContent!
    const toggle = (): HTMLInputElement => page.root.querySelector<HTMLInputElement>('input[role="switch"]')!
    expect(from()).toBe(t.fromOnvif)
    // The page cannot tell yet whether the camera gives one.
    expect(from()).toMatch(/^When the camera gives a picture address through ONVIF,/)
    expect(toggle().checked).toBe(true)
    expect(page.root.querySelector(`label[for="${toggle().id}"]`)!.textContent).toBe(t.useOnvif)
    await page.click(toggle())
    expect(page.camera().onvif).toEqual({ ...onvif, ignoreSnapshot: true })
    expect(from()).toBe(t.fromVideo)
    await page.click(toggle())
    expect(page.camera().onvif).toEqual(onvif)
    // A picture address on the ONVIF host signs in with the camera's ONVIF user name and password.
    await page.click(radio(t.address))
    await page.type(page.field(t.addressLabel), 'http://192.168.1.21/snap.jpg')
    expect(from()).toBe(t.fromAddress + t.fromAddressOnvifSignIn)
    expect(page.root.querySelector('input[role="switch"]')).toBeNull()
    await page.type(page.field(t.addressLabel), 'http://192.168.1.99/snap.jpg')
    expect(from()).toBe(t.fromAddress)
  })

  it('reads where pictures come from as the plugin does', () => {
    expect(stillSourceOf(undefined)).toBe('frame')
    expect(stillSourceOf(' ')).toBe('frame')
    expect(stillSourceOf('https://cam/snap.jpg')).toBe('address')
    expect(stillSourceOf('-i https://cam/snap.jpg')).toBe('custom')
  })
})
