// @vitest-environment happy-dom
import type { Page } from './editor/harness.test.helper.js'

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import catalog from './catalog/catalog.generated.json'
import { mountPage } from './editor/harness.test.helper.js'
import { TABS } from './editor/Tabs.js'
import { addText, editorText, englishTexts, setLanguage, text } from './strings.js'
import { zhTW } from './strings.zh-TW.js'

/** A camera with something on every tab, named in Chinese so that its name is no English. */
const CONFIG = [{
  platform: 'Camera-ffmpeg',
  porthttp: 8080,
  mqtt: '192.168.1.5',
  cameras: [{
    name: '前門',
    motion: true,
    doorbell: true,
    switches: true,
    mqtt: { motionTopic: 'front/motion' },
    onvif: { address: 'http://192.168.1.21/onvif/device_service', events: true },
    videoConfig: {
      source: '-rtsp_transport tcp -i rtsp://admin:secret@192.168.1.21:554/stream1',
      subSource: '-i rtsp://192.168.1.21:554/stream2',
      stillImageSource: '-i http://192.168.1.21/snapshot.jpg',
      audio: true,
      returnAudioTarget: '-acodec pcm_mulaw -ar 8000 -ac 1 -f rtp rtp://192.168.1.21:5004',
      recording: true,
      vcodec: 'libx264',
    },
  }, {
    name: '車庫',
    videoConfig: { source: '-f v4l2 -i /dev/video0' },
  }],
}]

/** English sentences: the texts of more than two words that the translation words otherwise. */
function englishSentences(): Array<string> {
  const found: Array<string> = []
  const walk = (english: unknown, chinese: unknown): void => {
    if (typeof english === 'string') {
      if (english !== chinese && english.trim().split(/\s+/).length > 2) {
        found.push(english)
      }
    } else if (typeof english === 'object' && english !== null) {
      for (const [key, value] of Object.entries(english)) {
        walk(value, (chinese as Record<string, unknown>)[key])
      }
    }
  }
  walk(englishTexts, zhTW)
  return found
}

/** What a person sees or hears of the page: its text and its labels, less addresses and FFmpeg options. */
function shown(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement
  copy.querySelectorAll('code, .cf-mono, .cf-camera-address, option[value^="-"]').forEach(element => element.remove())
  const labels = [...copy.querySelectorAll('[aria-label], [title], [placeholder]')]
    .flatMap(element => ['aria-label', 'title', 'placeholder'].map(name => element.getAttribute(name) ?? ''))
  const walker = copy.ownerDocument.createTreeWalker(copy, 4)
  const texts: Array<string> = []
  while (walker.nextNode()) {
    texts.push(walker.currentNode.textContent ?? '')
  }
  return [...texts, ...labels].join('\n').replace(/\S+:\/\/\S+/g, '')
}

/** Words in Latin letters that are names, units or codes, and stay as they are in every language. */
// Brand and model names stay as written: the brands in the camera catalogue, and the search's example.
const BRANDS = catalog.templates.filter(template => template.trust === 'generic').flatMap(template => template.brand.split(/[^A-Z]+/i))
const KEPT = new Set([...BRANDS, 'Reolink', 'RLC', 'HomeKit', 'ONVIF', 'RTSP', 'FFmpeg', 'MQTT', 'HTTP', 'HTTPS', 'TLS', 'JSON', 'CPU', 'Homebridge', 'UI', 'App', 'Apple', 'TV', 'HomePod', 'iCloud', 'iPhone', 'iPad', 'Watch', 'AAC', 'ELD', 'Opus', 'RTP', 'Mobotix', 'TCP', 'UDP', 'URL', 'IP', 'VLAN', 'USB', 'RE', 'true', 'false', 'kbit', 'fps', 'kHz', 'dB', 'ms', 'MB', 'kB', 'law', 'µ', 'copy', 'tcp', 'rtsp', 'transport', 'http', 'https', 'mp', 'libx', 'H', 'G', 'MP', 'MPEG', 'MJPEG', 'PCM', 'VideoToolbox', 'VAAPI', 'Quick', 'Sync', 'OMX', 'V', 'L', 'admin', 'Docker', 'A', 'JPEG', 'i', 's', 'RTMP', 'RTSPS', 'Camera', 'v'])

describe('the page in Traditional Chinese', () => {
  let page: Page
  const seen: Array<string> = []
  const look = (): void => {
    seen.push(shown(page.root))
  }

  beforeAll(async () => {
    await setLanguage('zh-TW')
  })
  afterEach(async () => page.close())
  afterAll(async () => {
    await setLanguage('en')
  })

  it('shows no English on the list, any tab, Plugin Settings or Add Camera', async () => {
    page = await mountPage(CONFIG)
    look()
    await page.open('前門')
    for (const tab of TABS) {
      await page.tab(editorText.tabs[tab])
      look()
    }
    await page.click(page.root.querySelector<HTMLElement>(`[aria-label="${text.pluginSettings}"]`)!)
    look()
    await page.click(page.button(editorText.allCameras)!)
    await page.click(page.button(text.addCamera)!)
    look()
    await page.click(page.button(addText.enterManually)!)
    look()

    const all = seen.join('\n')
    expect(all).toContain('動作與門鈴')
    for (const sentence of englishSentences()) {
      expect(all, sentence).not.toContain(sentence)
    }
    // What the voice of PLAY TEST TONE says is English, whatever the page's language.
    const latin = new Set(all.replace(/Mic check, 1, 2, 3|Testing, testing, 1, 2, 3/g, '').match(/[A-Za-zµ]+/g) ?? [])
    expect([...latin].filter(word => !KEPT.has(word)).sort()).toEqual([])
  })
})
