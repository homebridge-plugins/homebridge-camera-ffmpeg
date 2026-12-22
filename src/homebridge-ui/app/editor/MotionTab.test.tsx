// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TRIGGER_TEST_PATH } from '../../protocol.js'
import { editorText, onvifEventsText, settingsText, motionTabText as t, triggerText as tt } from '../strings.js'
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

  it('has a button to what each trigger is missing, and to the sensors for recording', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    const toCamera = editorText.openTab(editorText.tabs.camera)
    const focused = (): string | undefined => document.activeElement?.textContent ?? undefined
    for (const title of [onvifEventsText.title, t.analysis]) {
      await page.tab(editorText.tabs.motion)
      await section(title)
      await page.click(page.button(toCamera)!)
      expect(page.root.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe('cf-tab-camera')
      expect(focused()).toBe(editorText.tabs.camera)
    }
    for (const title of [t.mqtt, t.http]) {
      await page.tab(editorText.tabs.motion)
      await section(title)
      await page.click(page.button(editorText.openSettings)!)
      expect(focused()).toBe(settingsText.title)
      await page.open('Front Door')
    }

    // The Recording tab: a sensor first, then what triggers it.
    const toMotion = editorText.openTab(editorText.tabs.motion)
    await page.tab(editorText.tabs.recording)
    await page.click(page.button(toMotion)!)
    await page.click(switchFor(t.motion))
    await page.tab(editorText.tabs.recording)
    await page.click(page.button(toMotion)!)
    expect(focused()).toBe(editorText.tabs.motion)
    await section(t.switches)
    await page.click(switchFor(t.switchesSwitch))
    await page.tab(editorText.tabs.recording)
    expect(page.button(toMotion)).toBeUndefined()
  })

  it('shows a switch written as text as the plugin reads it, and lets it be turned', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motion: 'true', doorbell: 'false', switches: '' }] }])
    await page.open('Front Door')
    await page.tab(editorText.tabs.motion)
    // Any text is on for the plugin, also "false"; only empty text is off.
    expect([switchFor(t.motion), switchFor(t.doorbell)].map(input => [input.checked, input.disabled])).toEqual([[true, false], [true, false]])
    expect(page.root.textContent).not.toContain(t.triggersNeedSensor)
    await section(t.switches)
    expect(switchFor(t.switchesSwitch).checked).toBe(false)
    await page.click(switchFor(t.switchesSwitch))
    expect(page.camera().switches).toBe(true)
    await page.click(switchFor(t.doorbell))
    expect(page.camera()).not.toHaveProperty('doorbell')
    await page.tab(editorText.tabs.recording)
    expect(page.root.querySelector('.cf-need')!.classList.contains('cf-need-met')).toBe(true)
  })

  it('brings back the time motion took to clear when Never is taken away', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motionTimeout: 5 }, { ...CAMERA, name: 'Garage', motionTimeout: 0 }] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    await page.click(page.field(t.never))
    await page.tab('Camera')
    await page.tab('Motion & Doorbell')
    await page.click(page.field(t.never))
    expect(page.camera().motionTimeout).toBe(5)
    await page.type(page.root.querySelector<HTMLInputElement>('input[id$="-timeout"]')!, '20')
    await page.click(page.field(t.never))
    await page.click(page.field(t.never))
    expect(page.camera().motionTimeout).toBe(20)
    await page.type(page.root.querySelector<HTMLInputElement>('input[id$="-timeout"]')!, '')
    await page.click(page.field(t.never))
    await page.click(page.field(t.never))
    expect(page.camera()).not.toHaveProperty('motionTimeout')
    // Never as loaded: there is no time to bring back, so the plugin's own applies.
    await page.open('Garage')
    await page.click(page.field(t.never))
    expect(page.camera(1)).not.toHaveProperty('motionTimeout')
  })

  it('writes the 1 second the user types, which is not the same as nothing for video analysis', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    const seconds = (): HTMLInputElement => page.root.querySelector<HTMLInputElement>('input[id$="-timeout"]')!
    expect(seconds().value).toBe('')
    expect(seconds().placeholder).toBe('1')
    await page.type(seconds(), '1')
    expect(page.camera().motionTimeout).toBe(1)
    await page.type(seconds(), '')
    expect(page.camera()).not.toHaveProperty('motionTimeout')
    expect(page.root.textContent).toContain(t.clearAfterHint)
  })

  it('asks for the smaller stream before video analysis', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motion: true }] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    await section(t.analysis)
    expect(switchFor(t.analysisSwitch).disabled).toBe(true)
    expect(page.root.textContent).toContain(t.analysisNeedsSmall)
  })

  describe('test events', () => {
    const asked: Array<unknown> = []
    let answer: unknown
    const mount = async (block: Record<string, unknown>): Promise<void> => {
      asked.length = 0
      page = await mountPage([{ platform: 'Camera-ffmpeg', ...block }], (homebridge) => {
        vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
          if (path !== TRIGGER_TEST_PATH) {
            throw new Error('not here')
          }
          asked.push(body)
          return answer
        })
      })
      await page.open('Front Door')
      await page.tab('Motion & Doorbell')
    }
    const settle = async (): Promise<void> => act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const result = (): string => [...page.root.querySelectorAll('.cf-test-result')].map(line => line.textContent).join('|')
    const hint = (): string | null | undefined => page.root.querySelector('.cf-test-action .cf-row-hint')?.textContent

    it('send the saved camera\'s name to the running plugin, and show what it answered', async () => {
      await mount({ porthttp: 8080, tokenhttp: 'http-sentinel', cameras: [{ ...CAMERA, motion: true, doorbell: true }] })
      expect(hint()).toBe(tt.hint)
      answer = { ok: true, via: 'http', message: 'Motion switched on.' }
      await page.click(page.button(tt.motion)!)
      await settle()
      expect(asked).toEqual([{ name: 'Front Door', kind: 'motion' }])
      expect(result()).toBe(tt.sentHttp('Motion switched on.'))
      answer = { ok: false, kind: 'plugin', port: 8080, message: 'Camera "Front Door" not found.' }
      await page.click(page.button(tt.doorbell)!)
      await settle()
      expect(asked[1]).toEqual({ name: 'Front Door', kind: 'doorbell' })
      expect(result()).toBe(`${tt.sentHttp('Motion switched on.')}|${tt.failed.plugin(8080, 'Camera "Front Door" not found.')}`)
      expect(page.root.textContent).not.toContain('http-sentinel')
    })

    it('say what the broker answered when MQTT carries them', async () => {
      await mount({ mqtt: '127.0.0.1', cameras: [{ ...CAMERA, motion: true, mqtt: { motionTopic: 'front/motion' } }] })
      expect((page.button(tt.doorbell) as HTMLButtonElement).disabled).toBe(true)
      answer = { ok: false, kind: 'mqtt', mqtt: { ok: false, host: '127.0.0.1:1883', kind: 'refused' } }
      await page.click(page.button(tt.motion)!)
      await settle()
      expect(result()).toBe(settingsText.mqttResult.refused('127.0.0.1:1883'))
      answer = { ok: true, via: 'mqtt', host: '127.0.0.1:1883', topic: 'front/motion' }
      await page.click(page.button(tt.motion)!)
      await settle()
      expect(result()).toBe(tt.sentMqtt('127.0.0.1:1883', 'front/motion'))
    })

    it('wait for a save and restart while the plugin cannot know the camera or has no way in', async () => {
      await mount({ cameras: [{ ...CAMERA, motion: true }] })
      expect(hint()).toBe(tt.noChannel)
      expect((page.button(tt.motion) as HTMLButtonElement).disabled).toBe(true)
      await page.close()

      await mount({ porthttp: 8080, cameras: [{ ...CAMERA, motion: true }] })
      expect((page.button(tt.motion) as HTMLButtonElement).disabled).toBe(false)
      expect((page.button(tt.doorbell) as HTMLButtonElement).title).toBe(tt.doorbellOff)
      expect((page.button(tt.doorbell) as HTMLButtonElement).disabled).toBe(true)
      // Turned on in the draft only: the running plugin has no doorbell yet.
      await page.click(switchFor(t.doorbell))
      expect((page.button(tt.doorbell) as HTMLButtonElement).disabled).toBe(true)
      await page.tab('Camera')
      await page.type(page.field('Name'), 'Front Gate')
      await page.tab('Motion & Doorbell')
      expect(hint()).toBe(tt.saveFirst)
      expect((page.button(tt.motion) as HTMLButtonElement).disabled).toBe(true)
      expect(asked).toEqual([])
    })
  })

  it('keeps a sensitivity that has to be put right in sight, and lets go of it with video analysis', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motion: true, ffmpegMotionDetection: true, videoConfig: { ...CAMERA.videoConfig, subSource: '-i rtsp://192.168.1.21/stream2' } }] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    await section(t.analysis)
    await page.type(page.field(t.sensitivity), '5')
    await page.tab('Camera')
    await page.tab('Motion & Doorbell')
    expect(page.field(t.sensitivity).value).toBe('5')
    await page.click(switchFor(t.analysisSwitch))
    expect(page.store.problems.value).toEqual([])
  })

  it('lets go of the time after the camera\'s last event with what it belongs to', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motion: true, onvif: { address: '192.168.1.21', events: true } }] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    const hold = async (): Promise<void> => {
      await page.type(page.field(onvifEventsText.hold), '0')
      expect(page.store.problems.value).toHaveLength(1)
    }
    await hold()
    await page.choose(page.field(onvifEventsText.motionEnds) as unknown as HTMLSelectElement, 'camera')
    expect(page.store.problems.value).toEqual([])
    await page.choose(page.field(onvifEventsText.motionEnds) as unknown as HTMLSelectElement, 'auto')
    await hold()
    await page.click(switchFor(t.motion))
    expect(page.store.problems.value).toEqual([])
    await page.click(switchFor(t.motion))
    await hold()
    await page.click(page.field(onvifEventsText.useIt))
    expect(page.store.problems.value).toEqual([])
  })

  it('says On only for a trigger that does something', async () => {
    const all = { ...CAMERA, switches: true, ffmpegMotionDetection: true, mqtt: { motionTopic: 'front' }, onvif: { address: '192.168.1.21', events: true } }
    page = await mountPage([{ platform: 'Camera-ffmpeg', porthttp: 8080, cameras: [all] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    const states = (): Array<string | null> => [...page.root.querySelectorAll('.cf-collapse-state')].map(state => state.textContent)
    // Without a sensor nothing in the list has anything to trigger.
    expect(page.root.textContent).toContain(t.triggersNeedSensor)
    expect(states()).toEqual([t.needsSensor, t.needsSensor, t.needsSensor, t.needsSensor, t.needsSensor])
    await page.click(switchFor(t.motion))
    expect(page.root.textContent).not.toContain(t.triggersNeedSensor)
    // MQTT has no broker, and video analysis no smaller stream.
    expect(states()).toEqual([t.on, onvifEventsText.needsSetup, t.on, onvifEventsText.needsSetup, t.on])
    await page.click(switchFor(t.motion))
    await page.click(switchFor(t.doorbell))
    expect(states()).toEqual([t.on, onvifEventsText.needsSetup, t.on, t.needsSensor, t.on])
  })

  it('rings the doorbell on motion only for a camera that has one', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...CAMERA, motion: true }] }])
    await page.open('Front Door')
    await page.tab('Motion & Doorbell')
    expect(switchFor(t.motionDoorbell).disabled).toBe(true)
    expect(page.root.textContent).toContain(t.motionDoorbellNeedsDoorbell)
    await page.click(switchFor(t.doorbell))
    await page.click(switchFor(t.motionDoorbell))
    expect(page.camera().motionDoorbell).toBe(true)
    expect(page.root.textContent).toContain(t.motionDoorbellHint)
    // One that is on can always be turned off.
    await page.click(switchFor(t.doorbell))
    expect(page.root.textContent).toContain(t.motionDoorbellNeedsDoorbell)
    expect(switchFor(t.motionDoorbell).disabled).toBe(false)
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
