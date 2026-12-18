// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { afterEach, describe, expect, it } from 'vitest'

import { motionTabText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { automationUrls } from './MotionTab.js'

const CAMERA = { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }

describe('the Motion & Doorbell tab', () => {
  let page: Page
  const switchFor = (label: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-row')].find(row => row.querySelector('.cf-row-label, label')?.textContent?.startsWith(label))!.querySelector('input[role="switch"]')!
  const section = async (title: string): Promise<void> =>
    page.click([...page.root.querySelectorAll<HTMLElement>('.cf-collapse-toggle')].find(toggle => toggle.textContent === title)!)

  afterEach(async () => page.close())

  it('turns the sensors on, and MQTT keys go into the camera\'s own mqtt section', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    await page.click(switchFor(t.motion))
    await page.click(switchFor(t.doorbell))
    expect(page.camera()).toMatchObject({ motion: true, doorbell: true })
    await section(t.mqtt)
    expect(page.root.textContent).toContain(t.noBroker)
    await page.type(page.field(t.mqttLabel('Motion', t.topic)), 'cameras/front')
    expect(page.camera().mqtt).toEqual({ motionTopic: 'cameras/front' })
    await page.type(page.field(t.mqttLabel('Motion', t.topic)), '')
    expect(page.camera()).not.toHaveProperty('mqtt')
    await page.click(page.field(t.never))
    expect(page.camera().motionTimeout).toBe(0)
    await page.click(page.field(t.never))
    expect(page.camera()).not.toHaveProperty('motionTimeout')
  })

  it('asks for the smaller stream before video analysis', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motion: true }] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    await section(t.analysis)
    expect(switchFor(t.analysisSwitch).disabled).toBe(true)
    expect(page.root.textContent).toContain(t.analysisNeedsSmall)
  })

  it('gives the URLs the plugin\'s HTTP server answers', () => {
    expect(automationUrls({}, 'Front Door', '192.168.1.10')).toBeUndefined()
    expect(automationUrls({ porthttp: 8080 }, 'Front Door', '192.168.1.10')).toEqual({
      motion: 'http://192.168.1.10:8080/motion?Front%20Door',
      doorbell: 'http://192.168.1.10:8080/doorbell?Front%20Door',
    })
    expect(automationUrls({ porthttp: '8080', localhttp: true, tokenhttp: 's3cret' }, 'A&B', 'hb.local')).toEqual({
      motion: 'http://localhost:8080/motion?A%26B',
      doorbell: 'http://localhost:8080/doorbell?A%26B',
      token: 's3cret',
    })
  })
})
