import type { FailureKind } from '../protocol.js'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { editorText, englishTexts, failureText, pageLanguage, setLanguage, text } from './strings.js'
import { zhTW } from './strings.zh-TW.js'

const KINDS: Array<FailureKind> = ['ffmpeg-missing', 'auth', 'unreachable', 'not-found', 'busy', 'encoder', 'h265', 'not-h264', 'no-sound', 'unreadable', 'no-picture', 'slow-browser', 'no-player', 'undecodable', 'unknown']

describe('why a preview failed', () => {
  it('has its own sentence and something to do for every kind but the unknown', () => {
    const titles = new Set<string>()
    for (const kind of KINDS) {
      const { title, hint } = failureText({ kind }, 'homekit')
      titles.add(title)
      if (kind !== 'unknown') {
        expect(hint, kind).toBeTruthy()
      }
    }
    expect(titles.size).toBe(KINDS.length)
    expect(failureText({ kind: 'unknown' }, 'homekit')).toEqual({ title: 'The preview failed.' })
  })

  it('sends a browser that cannot keep up to the hardware decoder, unless that is the one', () => {
    expect(failureText({ kind: 'slow-browser' }, 'homekit', 'browser').hint).toContain('HTTPS')
    expect(failureText({ kind: 'slow-browser' }, 'homekit', 'hardware').hint).toBe('Choose a smaller picture under Simulate.')
  })

  it('names what it can', () => {
    expect(failureText({ kind: 'unreachable', host: '192.168.1.22:554' }, 'camera').title).toBe('Could not reach the camera at 192.168.1.22:554.')
    expect(failureText({ kind: 'encoder', encoder: 'h264_vaapi' }, 'homekit').title).toBe('This FFmpeg does not have the encoder "h264_vaapi".')
    expect(failureText({ kind: 'ffmpeg-missing', path: '/usr/local/bin/ffmpeg' }, 'homekit').title).toBe('FFmpeg was not found at /usr/local/bin/ffmpeg.')
    expect(failureText({ kind: 'not-h264', codec: 'mjpeg' }, 'camera').title).toBe('The camera sends MJPEG, which this preview cannot show.')
  })

  it('points an H.265 camera to the mode that converts it, or to an encoder', () => {
    expect(failureText({ kind: 'h265' }, 'camera')).toEqual({
      title: 'The camera sends H.265, which this preview cannot show.',
      hint: 'Choose What HomeKit gets to see the video as HomeKit gets it.',
    })
    expect(failureText({ kind: 'h265' }, 'homekit').hint).toBe('Let FFmpeg convert the video: choose an encoder instead of copy.')
    // A camera whose video HomeKit gets as it is has no converted one to look at.
    expect(failureText({ kind: 'undecodable' }, 'camera', undefined, true)).toEqual({ title: 'The camera\'s video could not be decoded.' })
    expect(failureText({ kind: 'not-h264', codec: 'mjpeg' }, 'camera', undefined, true).hint).toBeUndefined()
  })
})

type Tree = Record<string, unknown>

/** Every leaf of a tree of texts, by its path, such as `editorText.tabs.camera`. */
function leaves(tree: unknown, path = ''): Map<string, unknown> {
  const found = new Map<string, unknown>()
  if (typeof tree === 'object' && tree !== null) {
    for (const [key, value] of Object.entries(tree as Tree)) {
      for (const [leaf, at] of leaves(value, path ? `${path}.${key}` : key)) {
        found.set(leaf, at)
      }
    }
  } else {
    found.set(path, tree)
  }
  return found
}

/** What a leaf says: a string as it is, a function as its source, with the escapes the build makes undone. */
function wording(value: unknown): string {
  const source = typeof value === 'function' ? value.toString() : String(value)
  return source.replace(/\\u\{([\da-f]+)\}|\\u([\da-f]{4})/gi, (_, long: string, short: string) => String.fromCodePoint(Number.parseInt(long ?? short, 16)))
}

/** Chinese characters, or the full-width punctuation that goes with them. */
const CHINESE = /[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]/

/** Texts that are the same in every language: names, units, codes and examples. */
const SAME_IN_EVERY_LANGUAGE = new Set([
  'onvifPanelText.notLinked',
  'videoTabText.fpsValue',
  'videoTabText.kbits',
  'videoTabText.encoderOptionsPlaceholder',
  'videoTabText.mapvideoTrack',
  'soundTabText.kiloHertz',
  'soundTabText.trackLine',
  'soundTabText.formats.opus',
  'soundTabText.speakerTypes.tplink',
  'soundTabText.speakerTypes.hikvision',
  'onvifEventsText.isTrue',
  'onvifEventsText.repeated',
  'onvifEventsText.would.none',
  'snapshotsTabText.addressPlaceholder',
  'onvifAddText.hostPlaceholder',
  'onvifAddText.portPlaceholder',
  'onvifAddText.usernamePlaceholder',
  'streamText.transports.udp',
  'streamText.rawPlaceholder',
  'streamText.pastePlaceholder',
  'settingsText.mqtt',
  'settingsText.ffmpeg',
  'settingsText.ffmpegVersion',
  'settingsText.ffmpegNoVersion',
  'settingsText.hevc',
  'snapshotText.size',
  'snapshotText.bytes',
  'previewText.decibels',
  'previewText.simulations.watch',
  'settingsText.pluginName',
  'modernFormText.kbits',
])

function sameInEveryLanguage(path: string): boolean {
  return SAME_IN_EVERY_LANGUAGE.has(path) || /^(?:soundTabText\.codecs|settingsText\.encoderNames)\./.test(path)
}

/**
 * Characters written only in Simplified Chinese, among those a settings page is likely to use. A
 * text converted from Simplified Chinese, rather than written in Taiwan, gives itself away by them.
 */
const SIMPLIFIED = /[这个们设机录视频摄连动时为开关门铃网络码输选择储说显览图声检测试错误请确认删执应启变识区间点线据节转换导备务从发现帧层级编辑缓复载传号头态报继续尝让进还没样对无远处讯将实际产单独体话扬灯题标签闭键页项数称环软盘该过术议权证书钮]/

describe('the page\'s language', () => {
  afterEach(async () => {
    await setLanguage('en')
  })

  it('is Traditional Chinese for zh-TW, and English for any other language', () => {
    for (const code of ['zh-TW', 'zh-tw', 'zh_TW', 'zh-Hant', 'zh-Hant-TW']) {
      expect(pageLanguage(code), code).toBe('zh-TW')
    }
    for (const code of ['zh-CN', 'zh-Hans', 'zh', 'zh-TWX', 'en', 'de', 'ja', '', undefined, null, 42]) {
      expect(pageLanguage(code), String(code)).toBe('en')
    }
  })

  it('has every English text in Traditional Chinese, in the same shape', () => {
    const english = leaves(englishTexts)
    const chinese = leaves(zhTW)
    expect([...chinese.keys()].sort()).toEqual([...english.keys()].sort())
    for (const [path, value] of english) {
      expect(typeof chinese.get(path), path).toBe(typeof value)
    }
  })

  it('translates every text, and writes none of them in Simplified Chinese', () => {
    for (const [path, value] of leaves(zhTW)) {
      const words = wording(value)
      if (!sameInEveryLanguage(path)) {
        expect(words, path).toMatch(CHINESE)
      }
      expect(words.match(SIMPLIFIED), path).toBeNull()
    }
  })

  it('keeps HomeKit, ONVIF, RTSP, FFmpeg, MQTT and HTTP in English', () => {
    const all = [...leaves(zhTW).values()].map(wording).join('\n')
    for (const name of ['HomeKit', 'ONVIF', 'RTSP', 'FFmpeg', 'MQTT', 'HTTP']) {
      expect(all).toContain(name)
    }
    expect(all).not.toMatch(/家庭套件|網路攝影機通訊協定/)
  })

  it('shows a language\'s texts in place, in the objects the page already holds, and goes back to English', async () => {
    const tabs = editorText.tabs
    expect(await setLanguage('zh-TW')).toBe('zh-TW')
    expect(text.addCamera).toBe('加入攝影機')
    expect(tabs.motion).toBe('動作與門鈴')
    expect(failureText({ kind: 'unreachable', host: '192.168.1.21' }, 'homekit')).toEqual({ title: '無法連到位於 192.168.1.21 的攝影機。', hint: '請檢查位址，並確認攝影機已開機。' })
    expect(await setLanguage('en')).toBe('en')
    expect(text.addCamera).toBe('Add Camera')
    expect(tabs.motion).toBe('Motion & Doorbell')
    expect(failureText({ kind: 'unreachable' }, 'homekit').title).toBe('Could not reach the camera.')
  })

  it('stays in English when the Chinese texts cannot be fetched', async () => {
    vi.resetModules()
    vi.doMock('./strings.zh-TW.js', () => {
      throw new Error('offline')
    })
    try {
      const strings = await import('./strings.js')
      expect(await strings.setLanguage('zh-TW')).toBe('en')
      expect(strings.text.addCamera).toBe('Add Camera')
    } finally {
      vi.doUnmock('./strings.zh-TW.js')
      vi.resetModules()
    }
  })
})
