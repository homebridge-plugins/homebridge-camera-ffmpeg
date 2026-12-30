// @vitest-environment happy-dom
import type { StreamReport } from '../../../ffmpeg/probeTypes.js'
import type { RuntimeFacts } from '../../../runtimeFacts.js'
import type { RuntimeAnswer } from '../../server/runtime.js'
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RUNTIME_FACTS_SCHEMA } from '../../../runtimeFacts.js'
import { rememberBitrate, rememberReport } from '../facts.js'
import { PUSH_DELAY_MS } from '../store.js'
import { cameraTabText, editorText, previewText, setLanguage, modernFormText as t, videoTabText } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { nodeIsRecent } from './ModernCamera.js'

const VERSION = '4.5.0'
const MAIN = '-i rtsp://192.168.1.21/stream1'
const SMALL = '-i rtsp://192.168.1.21/stream2'
const MAIN_TIER = { stream: 'source', codec: 'hevc', width: 2560, height: 1440, fps: 20, bitrate: 2900, use: 'both' }
const SMALL_TIER = { stream: 'subSource', codec: 'hevc', width: 640, height: 360, fps: 12.5, bitrate: 180, use: 'view' }

/** What the page's server answers about the running plugin. */
function runtime(modernCamera: boolean, running: Partial<RuntimeFacts> = {}): RuntimeAnswer {
  return {
    pluginVersion: VERSION,
    running: {
      schema: RUNTIME_FACTS_SCHEMA,
      writtenAt: '2026-12-20T08:00:00.000Z',
      pid: 4242,
      pluginVersion: VERSION,
      homebridgeVersion: '2.6.0',
      hapVersion: '2.4.0',
      nodeVersion: 'v24.12.0',
      modernCameraSupported: modernCamera,
      ffmpeg: { path: '/usr/local/bin/ffmpeg', encoders: ['libx264', 'libfdk_aac', 'libopus'] },
      ...running,
    },
    restartPending: false,
    modernCamera,
    cameraDetails: {},
  }
}

function camera(more: Record<string, unknown> = {}, video: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Front Door', motion: true, ...more, videoConfig: { source: MAIN, subSource: SMALL, audio: true, recording: true, ...video } }
}

/** What a preview of a stream address reports when it passes the camera's video through. */
function report(codec: string, width: number, height: number, fps: number): StreamReport {
  return {
    inputFormats: ['rtsp'],
    streams: [
      { direction: 'input', file: 0, stream: 0, kind: 'video', codec, profile: 'Main', width, height, fps },
      { direction: 'output', file: 0, stream: 0, kind: 'video', codec, width, height, fps },
    ],
    mappings: [{ input: { file: 0, stream: 0 }, output: { file: 0, stream: 0 }, copy: true }],
  }
}

/** A preview found this in a stream address, and measured its bitrate when one is given. */
async function previewed(address: string, codec: string, width: number, height: number, fps: number, kbps?: number): Promise<void> {
  await act(() => {
    rememberReport(address, report(codec, width, height, fps))
    if (kbps !== undefined) {
      rememberBitrate(address, kbps)
    }
  })
}

describe('the HomeKit camera type on the Recording tab', () => {
  let page: Page | undefined
  const shut = async (): Promise<void> => {
    await page?.close()
    page = undefined
  }
  afterEach(shut)

  /** Opens the camera on the Recording tab, with the page's server answering /runtime so. */
  async function visit(cameras: Array<Record<string, unknown>>, answer: RuntimeAnswer | 'fails'): Promise<Page> {
    await shut()
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras }], (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string) => {
        if (path === '/runtime') {
          return answer === 'fails' ? Promise.reject(new Error('no server')) : answer
        }
        return {}
      })
    })
    await page.open(String(cameras[0]!.name))
    await page.tab(editorText.tabs.recording)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    return page
  }

  const section = (): HTMLElement | null => page!.root.querySelector('.cf-modern')
  const radio = (title: string): HTMLInputElement | undefined =>
    [...page!.root.querySelectorAll('.cf-modern .cf-choice')].find(card => card.querySelector('.cf-choice-title')?.textContent === title)?.querySelector('input') ?? undefined
  const need = (label: string): HTMLElement => [...page!.root.querySelectorAll<HTMLElement>('.cf-modern .cf-need')].find(item => item.textContent?.startsWith(label))!
  const question = (): HTMLElement | null => page!.root.querySelector('.cf-modern-confirm')
  const text = (): string => section()?.textContent ?? ''

  it('is offered only when the running plugin says that this Homebridge has the form', async () => {
    await visit([camera()], runtime(false))
    expect(section()).toBeNull()
    await visit([camera()], { ...runtime(false), restartPending: true })
    expect(section()).toBeNull()
    await visit([camera()], 'fails')
    expect(section()).toBeNull()
    await visit([camera()], runtime(true))
    expect(section()!.querySelector('h6')!.textContent).toBe(t.title)
    expect(radio(t.standard)!.checked).toBe(true)
    expect(radio(t.modern)!.checked).toBe(false)
    expect(text()).toContain(t.modernHint)
    expect(page!.store.changed.value).toBe(false)
  })

  it('tells a camera set to Modern that the running Homebridge does not offer the form, and keeps it as it is', async () => {
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER] })], runtime(false))
    expect(text()).toContain(t.notOffered)
    expect(section()!.querySelector('input')).toBeNull()
    expect(page!.root.querySelector('.cf-tag-modern')).toBeNull()
    expect(page!.store.changed.value).toBe(false)
  })

  it('is not offered for a camera that sends H.264, with why', async () => {
    await visit([camera()], runtime(true))
    await previewed(MAIN, 'h264', 1920, 1080, 20, 4000)
    expect(text()).toContain(t.needsHevc('H.264'))
    expect(section()!.querySelector('input')).toBeNull()
    await previewed(SMALL, 'h264', 640, 360, 15)
    expect(text()).toContain(t.needsHevc('H.264'))
    // An H.265 small stream is enough to offer it.
    await previewed(SMALL, 'hevc', 640, 360, 15)
    expect(radio(t.modern)).toBeDefined()

    // Not previewed, but its tiers say H.264 alone.
    await visit([camera({}, { tiers: [{ ...MAIN_TIER, codec: 'h264' }] })], runtime(true))
    expect(text()).toContain(t.needsHevc('H.264'))
  })

  it('lets a camera set to Modern that sends H.264 go back to Standard, saying it does not send H.265', async () => {
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER] })], runtime(true))
    await previewed(MAIN, 'h264', 1920, 1080, 20)
    expect(radio(t.modern)!.checked).toBe(true)
    expect(need(t.hevc).className).toContain('cf-need-missing')
    expect(need(t.hevc).textContent).toContain(t.hevcMissing)
  })

  it('asks before switching to Modern, and writes the tiers from what the preview found, as it found them', async () => {
    const shown = await visit([camera()], runtime(true))
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 2900)
    await previewed(SMALL, 'hevc', 640, 360, 12.5, 180)
    await shown.click(radio(t.modern)!)
    // The question, with the focus on CANCEL, and nothing written yet.
    expect(question()!.textContent).toContain(t.confirmModern('Front Door'))
    for (const line of [t.hidesRecordings, t.everyDevice, t.staysPaired]) {
      expect(question()!.textContent).toContain(line)
    }
    expect(document.activeElement?.textContent).toBe(t.cancel)
    expect(shown.store.changed.value).toBe(false)
    expect(need(t.hevc).className).toContain('cf-need-met')
    // Each stream says to a screen reader whether it gives a tier, not by its icon alone.
    expect([...section()!.querySelectorAll('.cf-stream-check .visually-hidden')].map(state => state.textContent)).toEqual([`: ${t.met}`, `: ${t.met}`])

    await shown.click(shown.button(t.switchToModern)!)
    expect(question()).toBeNull()
    expect(shown.camera().homekitForm).toBe('modern')
    expect(shown.videoConfig().tiers).toEqual([MAIN_TIER, SMALL_TIER])
    expect(JSON.stringify(shown.videoConfig().tiers)).not.toContain('encoder')
    expect(document.activeElement).toBe(radio(t.modern))
    expect(text()).toContain([t.streamNames.source, '2560 × 1440', '20 fps', t.kbits(2900), t.uses.both].join(' · '))
    expect(text()).toContain([t.streamNames.subSource, '640 × 360', '12.5 fps', t.kbits(180), t.uses.view].join(' · '))
    expect(text()).toContain(t.afterSaving)
    expect(text()).not.toContain(t.useChecked)
    expect(shown.root.querySelector('.cf-titlebar .cf-tag-modern')?.textContent).toBe(t.badge)
  })

  it('cannot switch before a stream gives a tier, and CANCEL writes nothing', async () => {
    const shown = await visit([camera()], runtime(true))
    await shown.click(radio(t.modern)!)
    expect(need(t.hevc).textContent).toContain(t.startPreview)
    expect((shown.button(t.switchToModern) as HTMLButtonElement).disabled).toBe(true)
    expect(question()!.textContent).toContain(t.needsTier)
    // H.265 found, but no bitrate yet: still no tier.
    await previewed(MAIN, 'hevc', 2560, 1440, 20)
    expect(text()).toContain(t.bitrateUnknown)
    expect([...section()!.querySelectorAll('.cf-stream-check .visually-hidden')].map(state => state.textContent)).toEqual([`: ${t.unknown}`, `: ${t.unknown}`])
    expect((shown.button(t.switchToModern) as HTMLButtonElement).disabled).toBe(true)
    await shown.click(shown.button(t.cancel)!)
    expect(question()).toBeNull()
    expect(radio(t.standard)!.checked).toBe(true)
    expect(document.activeElement).toBe(radio(t.standard))
    expect(shown.store.changed.value).toBe(false)
  })

  it('shows a stream in the preview from its row, as it is', async () => {
    const shown = await visit([camera()], runtime(true))
    await shown.click(radio(t.modern)!)
    await shown.click(shown.root.querySelector<HTMLElement>(`button[aria-label="${t.checkStream.subSource}"]`)!)
    expect(shown.root.querySelector<HTMLInputElement>('input[name="cf-preview-mode"][value="camera"]')!.checked).toBe(true)
    const stream = [...shown.root.querySelectorAll('.cf-preview label.cf-select')].find(label => label.textContent?.startsWith('Stream'))!.querySelector('select')!
    expect(stream.value).toBe('subSource')
    expect(stream.disabled).toBe(false)
  })

  it('warns of a tier above Apple\'s bitrate for its size, and says when an Apple Watch away cannot play the lowest', async () => {
    await visit([camera({ homekitForm: 'modern' }, { tiers: [{ ...MAIN_TIER, bitrate: 5800 }, { ...SMALL_TIER, bitrate: 256 }] })], runtime(true))
    expect(text()).toContain(t.aboveApple(t.streamNames.source, 5800, 3000, '2560 × 1440'))
    expect(text()).toContain(t.aboveApple(t.streamNames.subSource, 256, 190, '640 × 360'))
    expect(text()).toContain(t.watchAway(t.streamNames.subSource, 256))
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER, SMALL_TIER] })], runtime(true))
    expect(section()!.querySelector('.cf-warning-line')).toBeNull()
    expect(text()).not.toContain(t.watchAway(t.streamNames.subSource, 180))
  })

  it('says, before and when switching, that the video filters apply to snapshots only', async () => {
    const filters = 'crop=1280:720:0:0,drawbox=x=0:y=0:w=200:h=100:color=black:t=fill'
    const shown = await visit([camera({}, { videoFilter: `none,${filters}` })], runtime(true))
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 2900)
    await shown.click(radio(t.modern)!)
    expect(need(t.videoFilter).className).toContain('cf-need-missing')
    expect(need(t.videoFilter).textContent).toContain(t.videoFilterMissing(filters))
    expect(question()!.textContent).toContain(t.filtersSnapshotsOnly(filters))
    // Switching still works: it is the user's choice.
    await shown.click(shown.button(t.switchToModern)!)
    expect(shown.camera().homekitForm).toBe('modern')
    expect(need(t.videoFilter).className).toContain('cf-need-missing')

    // Filters that need the graphics chip apply nowhere: snapshots leave them out too.
    const gpu = 'drawbox=x=0:y=0:w=200:h=100:color=black:t=fill,scale_vaapi=w=1280:h=720'
    await visit([camera({}, { videoFilter: gpu })], runtime(true))
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 2900)
    await page!.click(radio(t.modern)!)
    expect(need(t.videoFilter).textContent).toContain(t.videoFilterNowhere(gpu))
    expect(question()!.textContent).toContain(t.filtersNowhere(gpu))

    // Nothing to say without filters.
    for (const videoFilter of [undefined, '', 'none']) {
      await visit([camera({}, { videoFilter })], runtime(true))
      expect(need(t.videoFilter), String(videoFilter)).toBeUndefined()
      await previewed(MAIN, 'hevc', 2560, 1440, 20, 2900)
      await page!.click(radio(t.modern)!)
      expect(question()!.textContent).not.toContain(t.filtersSnapshotsOnly(''))
    }
  })

  it('says why a camera set to Modern would stay Standard', async () => {
    await visit([camera({ homekitForm: 'modern', motion: false })], runtime(true))
    expect(text()).toContain(t.refusals.tiersMissing)
    await visit([camera({ homekitForm: 'modern', motion: false }, { tiers: [MAIN_TIER] })], runtime(true))
    expect(text()).toContain(t.refusals.noTrigger)
    expect(need(t.trigger).className).toContain('cf-need-missing')
    await visit([camera({ homekitForm: 'modern' }, { tiers: [{ ...MAIN_TIER, fps: 0 }] })], runtime(true))
    expect(text()).toContain(t.refusals.noUsableTier)
    expect(text()).toContain(t.tierLeftOut(1))
  })

  it('checks what it can see, and says what it cannot', async () => {
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER] })], runtime(true, { nodeVersion: 'v22.12.0', ffmpeg: { path: 'ffmpeg', encoders: ['libx264'] } }))
    expect(need(t.hap).className).toContain('cf-need-met')
    expect(need(t.hap).textContent).toContain(t.hapRunning('2.4.0'))
    expect(need(t.node).className).toContain('cf-need-missing')
    expect(need(t.node).textContent).toContain(t.nodeOld('v22.12.0'))
    expect(need(t.opus).className).toContain('cf-need-missing')
    expect(need(t.devices).className).not.toMatch(/cf-need-(?:met|missing)/)
    expect(need(t.devices).textContent).toContain(t.devicesHint)
    expect(need(t.devices).querySelector('.visually-hidden')!.textContent).toBe(`: ${t.unknown}`)
    expect(need(t.trigger).className).toContain('cf-need-met')
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER], audio: false })], runtime(true))
    expect(need(t.node).className).toContain('cf-need-met')
    expect(need(t.opus).className).toContain('cf-need-met')
    expect(need(t.opus).textContent).toContain(t.noSound)
  })

  it('says how a camera in Modern talks back', async () => {
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER] })], runtime(true))
    expect(text()).toContain(t.speakerNone)
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER], returnAudioTarget: '-acodec pcm_mulaw -f rtp rtp://192.168.1.21:5656' })], runtime(true))
    expect(text()).toContain(t.speakerRate)
    expect(text()).not.toContain(t.speakerNone)
    await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER], returnAudioTarget: '-acodec pcm_mulaw -ar 8000 -f rtp rtp://192.168.1.21:5656' })], runtime(true))
    expect(text()).not.toContain(t.speakerRate)
  })

  it('goes back to Standard as loaded for a camera loaded Standard, without asking', async () => {
    const loaded = camera()
    const shown = await visit([loaded], runtime(true))
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 2900)
    await shown.click(radio(t.modern)!)
    await shown.click(shown.button(t.switchToModern)!)
    expect(shown.store.changed.value).toBe(true)
    await shown.click(radio(t.standard)!)
    expect(question()).toBeNull()
    expect(shown.store.changed.value).toBe(false)
    expect(JSON.stringify(shown.store.draft.value.blocks)).toBe(JSON.stringify([{ platform: 'Camera-ffmpeg', cameras: [loaded] }]))
  })

  it('asks before taking a camera loaded Modern back to Standard, keeps its tiers, and REVERT puts it back', async () => {
    const loaded = camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER] })
    const shown = await visit([loaded], runtime(true))
    await shown.click(radio(t.standard)!)
    expect(question()!.textContent).toContain(t.confirmStandard('Front Door'))
    expect(question()!.textContent).toContain(t.hidesModernRecordings)
    expect(shown.store.changed.value).toBe(false)
    await shown.click(shown.button(t.switchToStandard)!)
    expect(shown.camera()).not.toHaveProperty('homekitForm')
    expect(shown.videoConfig().tiers).toEqual([MAIN_TIER])
    expect(shown.root.querySelector('.cf-tag-modern')).toBeNull()
    // Back to Modern, as loaded: nothing to ask.
    await shown.click(radio(t.modern)!)
    expect(question()).toBeNull()
    expect(shown.store.changed.value).toBe(false)
    // And REVERT after switching again.
    await shown.click(radio(t.standard)!)
    await shown.click(shown.button(t.switchToStandard)!)
    await shown.click(shown.button(editorText.revert)!)
    await shown.click([...shown.root.querySelectorAll<HTMLElement>('.cf-titlebar-confirm button')].find(button => button.textContent === editorText.revert)!)
    expect(JSON.stringify(shown.store.draft.value.blocks)).toBe(JSON.stringify([{ platform: 'Camera-ffmpeg', cameras: [loaded] }]))
  })

  it('leaves tiers written by hand alone through previews and tabs, until asked to use the checked streams', async () => {
    const written = [
      { ...MAIN_TIER, width: 1920, height: 1080, bitrate: 1800, peakBitrate: 3500 },
      { ...SMALL_TIER, keepRunning: true },
    ]
    const loaded = camera({ homekitForm: 'modern' }, { tiers: written })
    const shown = await visit([loaded], runtime(true))
    // The main stream's own preview says nothing of the small one, whose tier stays.
    await previewed(MAIN, 'hevc', 1920, 1080, 20, 1800)
    expect(text()).not.toContain(t.useChecked)
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 2900)
    await previewed(SMALL, 'hevc', 640, 360, 12.5, 180)
    await shown.tab(editorText.tabs.video)
    await shown.tab(editorText.tabs.recording)
    expect(shown.store.changed.value).toBe(false)
    expect(text()).toContain(t.useChecked)
    await shown.click(shown.button(t.useChecked)!)
    expect(shown.videoConfig().tiers).toEqual([{ ...MAIN_TIER, peakBitrate: 3500 }, { ...SMALL_TIER, keepRunning: true }])
    expect(text()).not.toContain(t.useChecked)
    // The bitrate measured moves with the picture: near the one written, it is not offered again.
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 3040.5)
    expect(text()).not.toContain(t.useChecked)
    await previewed(MAIN, 'hevc', 2560, 1440, 20, 1500)
    expect(text()).toContain(t.useChecked)
  })

  it.each([['legacy'], ['modern'], ['a form from a later version'], [{ kept: ['as', 'is'] }], ['none']])(
    'keeps homekitForm %j and the tiers as they were, where they were, through an edit',
    async (homekitForm) => {
      // A camera without the keys has neither, not keys without values.
      const loaded = homekitForm === 'none' ? camera() : camera({ homekitForm }, homekitForm === 'modern' ? { tiers: [MAIN_TIER] } : {})
      const shown = await visit([loaded], runtime(true))
      await previewed(MAIN, 'hevc', 2560, 1440, 20, 3100)
      await shown.tab(editorText.tabs.video)
      await shown.tab(editorText.tabs.recording)
      expect(shown.store.changed.value).toBe(false)
      await shown.tab(editorText.tabs.camera)
      await shown.type(shown.field(cameraTabText.name), 'Porch')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
      })
      const saved = (shown.homebridge.mockPluginConfig as Array<{ cameras: Array<Record<string, unknown>> }>)[0]!
      expect(JSON.stringify(saved)).toBe(JSON.stringify({ platform: 'Camera-ffmpeg', cameras: [{ ...loaded, name: 'Porch' }] }))
    },
  )

  it('shows nothing for a form of a later version', async () => {
    await visit([camera({ homekitForm: 'auto' })], runtime(true))
    expect(section()).toBeNull()
  })

  it('tells the Video tab and the camera\'s page that a camera in Modern passes its H.265 through in tiers', async () => {
    const shown = await visit([camera({ homekitForm: 'modern' }, { tiers: [MAIN_TIER], vcodec: 'copy' })], runtime(true))
    await previewed(MAIN, 'hevc', 2560, 1440, 20)
    expect(shown.root.textContent).not.toContain(editorText.hevc)
    // The preview's What HomeKit gets is then the camera's stream as it is.
    const hint = (): string | undefined => page!.root.querySelector<HTMLInputElement>('input[name="cf-preview-mode"][value="homekit"]')?.closest('label')?.title
    expect(hint()).toBe(previewText.modeHints.passedThrough)
    await shown.tab(editorText.tabs.video)
    expect(shown.root.textContent).toContain(videoTabText.modernNote)
    // In Standard, passing H.265 through is still a problem.
    await visit([camera({}, { vcodec: 'copy' })], runtime(true))
    await previewed(MAIN, 'hevc', 2560, 1440, 20)
    expect(page!.root.textContent).toContain(editorText.hevc)
    expect(hint()).toBe(previewText.modeHints.homekit)
    await page!.tab(editorText.tabs.video)
    expect(page!.root.textContent).not.toContain(videoTabText.modernNote)
  })

  it('is in Traditional Chinese with the rest of the page', async () => {
    await setLanguage('zh-TW')
    try {
      await visit([camera()], runtime(true))
      expect(section()!.querySelector('h6')!.textContent).toBe('HomeKit 攝影機類型')
      await page!.click(radio('新式（HomeKit 安全錄影 3）')!)
      expect(question()!.textContent).toContain('要將「Front Door」切換為新式嗎？')
      expect(text()).toContain('請開始預覽以檢查。')
      await visit([camera({}, { videoFilter: 'hflip' })], runtime(true))
      await page!.click(radio('新式（HomeKit 安全錄影 3）')!)
      expect(text()).toContain('即時影像與錄影不需要視訊濾鏡')
      expect(text()).toContain('新式會直接轉送攝影機的視訊，因此視訊濾鏡（hflip）只套用在快照上')
      expect(question()!.textContent).toContain('視訊濾鏡（hflip）只套用在快照上：即時影像與錄影會顯示攝影機傳送的原始視訊')
    } finally {
      await shut()
      await setLanguage('en')
    }
  })
})

describe('the Node.js the newer form needs', () => {
  it('is 22.20 or later', () => {
    expect(nodeIsRecent('v22.20.0')).toBe(true)
    expect(nodeIsRecent('22.21.1')).toBe(true)
    expect(nodeIsRecent('v24.12.0')).toBe(true)
    expect(nodeIsRecent('v22.12.0')).toBe(false)
    expect(nodeIsRecent('v20.19.0')).toBe(false)
    expect(nodeIsRecent(undefined)).toBeUndefined()
    expect(nodeIsRecent('unknown')).toBeUndefined()
  })
})
