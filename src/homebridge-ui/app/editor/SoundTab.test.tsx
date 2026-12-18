// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { rememberReport } from '../facts.js'
import { soundTabText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { describeSound } from './SoundTab.js'

const SOURCE = '-i rtsp://192.168.1.21/stream1'
const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: SOURCE, acodec: 'opus' } }] }]

describe('the Sound tab', () => {
  let page: Page
  const switchFor = (label: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-row')].find(row => row.textContent?.includes(label))!.querySelector('input[role="switch"]')!

  afterEach(async () => page.close())

  it('sends the camera\'s sound, in the format chosen, and says what the preview found', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Sound')
    expect(page.root.textContent).toContain(t.unknownSound)
    expect(page.root.textContent).not.toContain(t.format)
    await page.click(switchFor(t.audio))
    expect(page.videoConfig().audio).toBe(true)
    await page.click(page.button(t.formats.aac)!)
    expect(page.videoConfig()).not.toHaveProperty('acodec')
    await page.click(page.button(t.formats.opus)!)
    expect(page.videoConfig().acodec).toBe('opus')
    await act(() => rememberReport(SOURCE, { inputFormats: ['rtsp'], mappings: [], streams: [{ direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'aac', sampleRate: 16000, channels: 1 }] }))
    expect(page.root.textContent).toContain('This camera\'s stream has sound: AAC, 16 kHz, mono.')
    await page.click(switchFor(t.audio))
    expect(JSON.stringify(page.store.draft.value.blocks)).toBe(JSON.stringify(CONFIG))
  })

  it('talks back through the speaker, starting from a template with the camera\'s address', async () => {
    page = await mountPage(CONFIG)
    await page.open('Front Door')
    await page.tab('Sound')
    await page.click(switchFor(t.talkback))
    expect(page.videoConfig().returnAudioTarget).toBe('-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.168.1.21:5656')
    await page.choose(page.field(t.template) as unknown as HTMLSelectElement, 'rtpAlaw')
    expect(page.videoConfig().returnAudioTarget).toBe('-acodec pcm_alaw -ar 8000 -ac 1 -f rtp rtp://192.168.1.21:5656')
    await page.type(page.root.querySelector('textarea')!, '')
    expect(page.root.textContent).toContain(t.speakerMissing)
    expect(page.store.problems.value).toHaveLength(1)
    await page.click(switchFor(t.talkback))
    expect(page.store.problems.value).toEqual([])
    expect(page.videoConfig()).not.toHaveProperty('returnAudioTarget')
  })

  it('describes sound as a person would read it', () => {
    expect(describeSound({ direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'pcm_mulaw', sampleRate: 8000, channels: 1 })).toBe('G.711 \u00B5-law, 8 kHz, mono')
    expect(describeSound({ direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'flac', sampleRate: 44100, channels: 2 })).toBe('FLAC, 44.1 kHz, stereo')
  })
})
