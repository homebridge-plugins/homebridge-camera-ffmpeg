// @vitest-environment happy-dom
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TEST_TONE_PATH } from '../../protocol.js'
import { rememberReport } from '../facts.js'
import { editorText, soundTabText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { describeSound } from './SoundTab.js'

const SOURCE = '-i rtsp://192.168.1.21/stream1'
const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: SOURCE, acodec: 'opus' } }] }]

describe('the Sound tab', () => {
  let page: Page
  const switchFor = (label: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-row')].find(row => row.textContent?.includes(label))!.querySelector('input[role="switch"]')!

  afterEach(async () => page.close())

  it('says what a sound format the plugin does not know comes to, and lets another be chosen', async () => {
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: SOURCE, audio: true, acodec: 'aac' } }] }])
    await page.open('Front Door')
    await page.tab(editorText.tabs.sound)
    expect(page.root.textContent).toContain(t.unknownFormat('aac'))
    expect(page.button(t.formats.aac)!.className).toContain('btn-primary')
    await page.click(page.button(t.formats.opus)!)
    expect(page.videoConfig().acodec).toBe('libopus')
    expect(page.root.textContent).not.toContain(t.unknownFormat('aac'))
  })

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

  it('plays a test tone through the speaker output as it stands, saved or not', async () => {
    const asked: Array<unknown> = []
    let answer: unknown = { ok: true }
    page = await mountPage(CONFIG, (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
        if (path !== TEST_TONE_PATH) {
          throw new Error('not here')
        }
        asked.push(body)
        return answer
      })
    })
    await page.open('Front Door')
    await page.tab('Sound')
    await page.click(switchFor(t.talkback))
    const play = (): HTMLButtonElement => page.button(t.testTone) as HTMLButtonElement
    const result = (): string | null | undefined => page.root.querySelector('.cf-test-result')?.textContent
    const settle = async (): Promise<void> => act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await page.click(play())
    await settle()
    expect(asked).toEqual([{ returnAudioTarget: '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.168.1.21:5656' }])
    expect(result()).toBe(t.toneSent)
    answer = { ok: false, kind: 'failed', message: 'Connection to rtp://192.168.1.21:5656 failed: Connection refused' }
    await page.click(play())
    await settle()
    expect(result()).toBe(t.toneFailed.failed('Connection to rtp://192.168.1.21:5656 failed: Connection refused'))
    await page.type(page.root.querySelector('textarea')!, '')
    expect(play().disabled).toBe(true)
    expect(asked).toHaveLength(2)
  })

  describe('through a camera the plugin talks to itself', () => {
    const PASSWORD = 'S3ntinel-pw'
    const source = `-rtsp_transport tcp -i rtsp://admin:${PASSWORD}@192.0.2.60:554/Streaming/Channels/101`
    const linked = { name: 'Porch', videoConfig: { source }, onvif: { address: 'http://192.0.2.60/onvif/device_service', username: 'onvif', password: 'S3ntinel-onvif' } }
    const speakerChoice = (): HTMLSelectElement => page.field(t.speakerType) as unknown as HTMLSelectElement
    const status = (): string => [...page.root.querySelectorAll('[role="status"]')].map(node => node.textContent).join('\n')
    /** What the page shows: its text and every field that is not a password's. */
    const shown = (): string => [page.root.textContent, ...[...page.root.querySelectorAll<HTMLInputElement>('input:not([type="password"]), textarea')].map(input => input.value)].join('\n')

    it('talks the ONVIF way to a camera linked to ONVIF, and says where without the password', async () => {
      page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [linked] }])
      await page.open('Porch')
      await page.tab('Sound')
      await page.click(switchFor(t.talkback))
      expect(page.videoConfig()).toEqual({ source, talkback: { type: 'onvif' } })
      expect(speakerChoice().value).toBe('onvif')
      expect(status()).toContain(t.talksTo('192.0.2.60:554', 'source'))
      expect(shown()).not.toContain('S3ntinel')

      // Another type keeps one way of talking back; Other takes the talkback block away.
      await page.choose(speakerChoice(), 'tplink')
      expect(page.videoConfig()).toEqual({ source, talkback: { type: 'tplink' } })
      await page.choose(speakerChoice(), 'other')
      expect(page.videoConfig()).toEqual({ source, returnAudioTarget: '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.0.2.60:5656' })
      await page.click(switchFor(t.talkback))
      expect(JSON.stringify(page.store.draft.value.blocks)).toBe(JSON.stringify([{ platform: 'Camera-ffmpeg', cameras: [linked] }]))
    })

    it('takes another address and sign-in, with the password as dots, and Hikvision\'s channel and HTTPS', async () => {
      page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Porch', videoConfig: { source, talkback: { type: 'hikvision' } } }] }])
      await page.open('Porch')
      await page.tab('Sound')
      expect(status()).toContain(t.talksTo('192.0.2.60:80', 'source', 1, false))
      await page.click(page.button(t.overrides)!)
      // What has to be put right shows again after a look at another tab.
      await page.type(page.field(t.speakerPort), '0')
      await page.tab('Video')
      await page.tab('Sound')
      await page.type(page.field(t.speakerPort), '')
      await page.type(page.field(t.speakerHost), ' 192.0.2.61 ')
      await page.type(page.field(t.speakerUsername), 'talker')
      expect(page.field(t.speakerPassword).type).toBe('password')
      await page.type(page.field(t.speakerPassword), 'S3ntinel-talk')
      await page.type(page.field(t.speakerChannel), '2')
      await page.click(switchFor(t.speakerHttps))
      expect(page.videoConfig().talkback).toEqual({ type: 'hikvision', host: '192.0.2.61', username: 'talker', password: 'S3ntinel-talk', channel: 2, https: true })
      expect(status()).toContain(t.talksTo('192.0.2.61:443', 'override', 2, true))
      expect(shown()).not.toContain('S3ntinel')
      // Nor in Config changes, nor in the list of unsaved changes.
      const changes = [...page.root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.startsWith('Config changes ('))!
      await page.click(changes)
      expect(page.root.querySelector('.cf-json')!.textContent).toContain('"password": "\u2022\u2022\u2022\u2022\u2022\u2022"')
      expect(shown()).not.toContain('S3ntinel')
      await page.click(changes)
      await page.type(page.field(t.speakerPort), '0')
      expect(page.root.textContent).toContain(t.portProblem)
      expect((page.button(t.testTone) as HTMLButtonElement).disabled).toBe(true)
      await page.type(page.field(t.speakerPort), '')
      expect(page.store.problems.value).toEqual([])
      // Another type keeps the host and sign-in, and drops what only Hikvision has.
      await page.choose(speakerChoice(), 'tplink-streamd')
      expect(page.videoConfig().talkback).toEqual({ type: 'tplink-streamd', host: '192.0.2.61', username: 'talker', password: 'S3ntinel-talk' })
      expect(page.root.textContent).not.toContain(t.speakerChannel)
    })

    it('offers the built-in way for a speaker output a script turned into talking to the camera', async () => {
      const script = { name: 'Porch', videoConfig: { source, returnAudioTarget: `-c:a pcm_mulaw -ar 8000 -ac 1 -f mulaw http://admin:${PASSWORD}@192.0.2.60/ISAPI/System/TwoWayAudio/channels/1/audioData` } }
      page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [script] }])
      await page.open('Porch')
      await page.tab('Sound')
      expect(speakerChoice().value).toBe('other')
      expect(status()).toContain(t.fromScript('Hikvision'))
      await page.click(page.button(t.useBuiltIn(t.speakerTypes.hikvision))!)
      // The stream address has the same sign-in, so nothing is copied.
      expect(page.videoConfig()).toEqual({ source, talkback: { type: 'hikvision' } })
      expect(speakerChoice().value).toBe('hikvision')
    })

    it('says what a talkback block names that the page does not know', async () => {
      page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Porch', videoConfig: { source, talkback: { type: 'acme' } } }] }])
      await page.open('Porch')
      await page.tab('Sound')
      expect(switchFor(t.talkback).checked).toBe(true)
      expect(speakerChoice().value).toBe('')
      expect(status()).toContain(t.speakerUnknown('acme'))
      await page.choose(speakerChoice(), 'hikvision')
      expect(page.videoConfig().talkback).toEqual({ type: 'hikvision' })
    })

    it('plays the test tone with the draft\'s talkback, and says why the camera refused it', async () => {
      const asked: Array<unknown> = []
      let answer: unknown = { ok: true }
      page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [{ ...linked, videoConfig: { source, talkback: { type: 'tplink', username: 'talker' } } }] }], (homebridge) => {
        vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
          if (path !== TEST_TONE_PATH) {
            throw new Error('not here')
          }
          asked.push(body)
          return answer
        })
      })
      await page.open('Porch')
      await page.tab('Sound')
      const settle = async (): Promise<void> => act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(page.root.textContent).toContain(t.testToneSpeakerHint)
      await page.click(page.button(t.testTone)!)
      await settle()
      expect(asked).toEqual([{ talkback: { type: 'tplink', username: 'talker' }, source, onvif: { address: 'http://192.0.2.60/onvif/device_service', username: 'onvif', password: 'S3ntinel-onvif' } }])
      answer = { ok: false, kind: 'unsupported', speaker: 'tplink' }
      await page.click(page.button(t.testTone)!)
      await settle()
      expect(page.root.querySelector('.cf-test-result')?.textContent).toBe(t.toneFailed.unsupported(undefined, 'tplink'))
      answer = { ok: false, kind: 'unreachable', message: '192.0.2.60:554', speaker: 'tplink' }
      await page.click(page.button(t.testTone)!)
      await settle()
      expect(page.root.querySelector('.cf-test-result')?.textContent).toBe('Nothing answered at 192.0.2.60:554. Check the camera\'s address, and that it is on.')
    })
  })

  it('describes sound as a person would read it', () => {
    expect(describeSound({ direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'pcm_mulaw', sampleRate: 8000, channels: 1 })).toBe('G.711 \u00B5-law, 8 kHz, mono')
    expect(describeSound({ direction: 'input', file: 0, stream: 1, kind: 'audio', codec: 'flac', sampleRate: 44100, channels: 2 })).toBe('FLAC, 44.1 kHz, stereo')
  })
})
