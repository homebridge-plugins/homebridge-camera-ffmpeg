// @vitest-environment happy-dom
import type { Page } from '../editor/harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FFMPEG_INFO_PATH, MQTT_TEST_PATH } from '../../protocol.js'
import { mountPage } from '../editor/harness.test.helper.js'
import { editorText, settingsText as t, text, unsavedText } from '../strings.js'
import { newToken } from './PluginSettings.js'

const CAMERA = { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }

describe('plugin Settings', () => {
  let page: Page
  let update: ReturnType<typeof vi.spyOn>
  const block = (): Record<string, unknown> => page.store.draft.value.blocks[0] as Record<string, unknown>
  const switchFor = (label: string): HTMLInputElement =>
    [...page.root.querySelectorAll<HTMLElement>('.cf-row')].find(row => row.querySelector('.cf-row-label, label')?.textContent?.startsWith(label))!.querySelector('input[role="switch"]')!
  const open = async (config: Array<Record<string, unknown>>): Promise<void> => {
    page = await mountPage(config, (homebridge) => {
      update = vi.spyOn(homebridge, 'updatePluginConfig')
    })
    await page.click(page.button(text.pluginSettings)!)
  }
  const settle = async (): Promise<void> => act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })

  afterEach(async () => page.close())

  it('opens from the list and from a camera, and changes nothing by being opened', async () => {
    await open([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    expect(page.root.querySelector('h5')?.textContent).toBe(t.title)
    expect(page.root.textContent).toContain(t.mainBridge + t.mainBridgeHint)
    await page.open('Front Door')
    await page.click(page.root.querySelector<HTMLElement>(`[aria-label="${text.pluginSettings}"]`)!)
    expect(page.root.querySelector('h5')?.textContent).toBe(t.title)
    await settle()
    expect(update).not.toHaveBeenCalled()
  })

  it('offers a name for a child bridge that has none', async () => {
    await open([{ platform: 'Camera-ffmpeg', cameras: [CAMERA], _bridge: { username: '0E:11:22:33:44:55' } }])
    expect(page.root.textContent).toContain(t.childBridgeUnnamed)
    await page.click(page.button(t.nameChildBridge('Camera FFmpeg'))!)
    expect(block().name).toBe('Camera FFmpeg')
    expect(page.root.textContent).not.toContain(t.childBridgeUnnamed)
  })

  it('leaves a block saved by the classic form as it is, every switch written', async () => {
    const saved = { name: 'Camera FFmpeg', porthttp: 8080, localhttp: false, mqtt: '127.0.0.1', tlsmqtt: false, cameras: [{ ...CAMERA, onvif: { events: false } }], platform: 'Camera-ffmpeg', _bridge: { username: '0E:11:22:33:44:55', port: 51999 } }
    await open([saved])
    expect(page.root.textContent).toContain(t.childBridge + t.childBridgeHint)
    expect(switchFor(t.httpSwitch).checked).toBe(true)
    expect(switchFor(t.localOnly).checked).toBe(false)
    await page.click(switchFor(t.localOnly))
    expect(block().localhttp).toBe(true)
    await page.click(switchFor(t.localOnly))
    await page.click(switchFor(t.tls))
    await page.click(switchFor(t.tls))
    expect(JSON.stringify(page.store.draft.value.blocks)).toBe(JSON.stringify([saved]))
    await settle()
    expect(update).not.toHaveBeenCalled()
  })

  it('turns Events over HTTP on at 8080, appended last, and warns until a token is set', async () => {
    await open([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    expect(page.root.querySelector(`[aria-label="${t.labels.httpPort}"]`)).toBeNull()
    await page.click(switchFor(t.httpSwitch))
    expect(Object.keys(block()).at(-1)).toBe('porthttp')
    expect(block().porthttp).toBe(8080)
    expect(page.root.textContent).toContain(t.open)
    await page.type(page.field(t.labels.httpPort), '18080')
    expect(block().porthttp).toBe(18080)
    await page.click(page.button(t.generate)!)
    const token = block().tokenhttp as string
    expect(token).toMatch(/^[\da-f]{32}$/)
    expect(page.root.textContent).not.toContain(t.open)
    expect(page.field(t.labels.token).type).toBe('password')
    expect(page.root.textContent).not.toContain(token)
    await page.click(switchFor(t.httpSwitch))
    expect(block()).not.toHaveProperty('porthttp')
    expect(block().tokenhttp).toBe(token)
  })

  it('holds back a port that is not one, and links to it from the list of problems', async () => {
    await open([{ platform: 'Camera-ffmpeg', porthttp: 8080, cameras: [CAMERA] }])
    await page.type(page.field(t.labels.httpPort), '80800')
    expect(block().porthttp).toBe(8080)
    const problem = unsavedText.settingsProblem(t.labels.httpPort, t.portProblem)
    expect(page.root.textContent).toContain(problem)
    await page.click(page.button(editorText.allCameras)!)
    await page.click(page.button(problem)!)
    expect(page.root.querySelector('h5')?.textContent).toBe(t.title)
    await page.type(page.field(t.labels.httpPort), '8081')
    expect(page.store.problems.value).toEqual([])
  })

  it('takes the broker\'s key away when it is cleared, and tells the Homebridge UI so', async () => {
    await open([{ platform: 'Camera-ffmpeg', mqtt: '127.0.0.1', portmqtt: 18883, cameras: [CAMERA] }])
    await page.type(page.field(t.labels.mqttPort), '1883')
    expect(block()).not.toHaveProperty('portmqtt')
    await page.type(page.field(t.labels.mqttPort), '18883')
    await page.type(page.field(t.labels.broker), '')
    expect(block()).not.toHaveProperty('mqtt')
    await settle()
    const [pushed] = update.mock.lastCall![0] as Array<Record<string, unknown>>
    expect(Object.hasOwn(pushed!, 'mqtt')).toBe(true)
    expect(pushed!.mqtt).toBeUndefined()
    expect(pushed!.portmqtt).toBe(18883)
  })

  it('asks for the path of a different FFmpeg before SAVE', async () => {
    await open([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    await page.click(switchFor(t.otherFfmpeg))
    expect(block()).not.toHaveProperty('videoProcessor')
    expect(page.root.textContent).toContain(unsavedText.settingsProblem(t.labels.ffmpegPath, t.ffmpegPathProblem))
    await page.type(page.field(t.labels.ffmpegPath), '/usr/local/bin/ffmpeg')
    expect(block().videoProcessor).toBe('/usr/local/bin/ffmpeg')
    expect(page.store.problems.value).toEqual([])
    await page.click(switchFor(t.otherFfmpeg))
    expect(block()).not.toHaveProperty('videoProcessor')
  })

  it('names the plugin and its version under Help, with the logo, on a fresh install too', async () => {
    await open([])
    const help = [...page.root.querySelectorAll('section')].find(section => section.textContent?.startsWith(t.help))!
    expect(help.querySelector<HTMLImageElement>('img.cf-logo')?.getAttribute('src')).toMatch(/(^|\/)logo\.svg$/)
    expect(help.textContent).toContain(t.pluginName)
    expect(help.textContent).toContain(t.version(page.homebridge.plugin.installedVersion))
    // There is no block for the classic form to show yet.
    expect(page.button(t.openClassicForm)).toBeUndefined()
  })

  it('opens the classic form from Help', async () => {
    await open([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }])
    const show = vi.spyOn(page.homebridge, 'showSchemaForm')
    await page.click(page.button(t.openClassicForm)!)
    expect(show).toHaveBeenCalled()
    expect(page.root.textContent).toContain(t.classicFormOpen)
  })

  it('shows the version and encoders of the plugin\'s FFmpeg, and of another once its path is settled', async () => {
    const asked: Array<unknown> = []
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [CAMERA] }], (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
        expect(path).toBe(FFMPEG_INFO_PATH)
        asked.push(body)
        const typed = (body as { path: string }).path
        return typed === '/opt/missing'
          ? { ok: false, path: typed, bundled: false }
          : { ok: true, path: typed || '/plugin/ffmpeg', bundled: typed === '', version: typed ? 'n7.1' : '8.0-homebridge-darwin-arm64', encoders: typed ? ['libx264', 'h264_vaapi'] : ['libfdk_aac', 'libopus', 'libx264', 'h264_videotoolbox', 'libx265', 'hevc_videotoolbox'] }
      })
    })
    await page.click(page.button(text.pluginSettings)!)
    await settle()
    const info = (): string => page.root.querySelector('.cf-ffmpeg-info')?.textContent ?? ''
    expect(info()).toBe(`FFmpeg 8.0AAC-ELD${t.hasEncoder}Opus${t.hasEncoder}VideoToolbox${t.hasEncoder}H.265 (VideoToolbox, libx265)${t.hasEncoder}`)
    await page.click(switchFor(t.otherFfmpeg))
    await settle()
    expect(asked).toEqual([{ path: '' }])
    await page.type(page.field(t.labels.ffmpegPath), '/opt/missing')
    await page.type(page.field(t.labels.ffmpegPath), '/opt/ffmpeg/bin/ffmpeg')
    expect(info()).toBe(t.ffmpegChecking)
    await settle()
    expect(asked).toEqual([{ path: '' }, { path: '/opt/ffmpeg/bin/ffmpeg' }])
    expect(info()).toBe(`FFmpeg 7.1AAC-ELD${t.lacksEncoder}Opus${t.lacksEncoder}VAAPI${t.hasEncoder}H.265${t.lacksEncoder}`)
    await page.type(page.field(t.labels.ffmpegPath), '/opt/missing')
    await settle()
    expect(info()).toBe(t.ffmpegMissing('/opt/missing'))
  })

  it('tests the MQTT connection with the settings shown, saved or not', async () => {
    const asked: Array<unknown> = []
    let answer: unknown = { ok: true, host: '127.0.0.1:18883' }
    page = await mountPage([{ platform: 'Camera-ffmpeg', mqtt: '127.0.0.1', portmqtt: 18883, usermqtt: 'homebridge', passmqtt: 'mqtt-sentinel-pass', cameras: [CAMERA] }], (homebridge) => {
      update = vi.spyOn(homebridge, 'updatePluginConfig')
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
        if (path === MQTT_TEST_PATH) {
          asked.push(body)
          if (answer instanceof Error) {
            throw answer
          }
          return answer
        }
        return { ok: false, path: '', bundled: true }
      })
    })
    await page.click(page.button(text.pluginSettings)!)
    const test = (): HTMLButtonElement => page.button(t.testConnection) as HTMLButtonElement
    const result = (): string => page.root.querySelector('.cf-test-result')?.textContent ?? ''
    await page.click(test())
    await settle()
    expect(asked).toEqual([{ mqtt: '127.0.0.1', portmqtt: 18883, tlsmqtt: false, usermqtt: 'homebridge', passmqtt: 'mqtt-sentinel-pass' }])
    expect(result()).toBe(t.mqttResult.ok('127.0.0.1:18883'))
    expect(page.root.textContent).not.toContain('mqtt-sentinel-pass')

    // An unsaved change is what the next test uses; the last result goes with the change.
    await page.click(switchFor(t.tls))
    expect(result()).toBe('')
    answer = { ok: false, host: '127.0.0.1:18883', kind: 'tls', message: 'wrong version number' }
    await page.click(test())
    await settle()
    expect(asked[1]).toMatchObject({ tlsmqtt: true })
    expect(result()).toBe(t.mqttResult.tls('127.0.0.1:18883', 'wrong version number'))
    answer = { ok: false, host: '127.0.0.1:18883', kind: 'auth' }
    await page.click(test())
    await settle()
    expect(result()).toBe(t.mqttResult.auth('127.0.0.1:18883'))
    answer = new Error('gone')
    await page.click(test())
    await settle()
    expect(result()).toBe(t.noServer)

    // Not without a broker, nor while a field holds text back.
    await page.type(page.field(t.labels.mqttPort), '99999')
    expect(test().disabled).toBe(true)
    await page.type(page.field(t.labels.mqttPort), '1884')
    expect(test().disabled).toBe(false)
    await page.type(page.field(t.labels.broker), '')
    expect(test().disabled).toBe(true)
    expect(asked).toHaveLength(4)
    expect(update).toHaveBeenCalled()
  })

  it('asks the browser not to fill in a password it keeps for the Homebridge UI', async () => {
    await open([{ platform: 'Camera-ffmpeg', porthttp: 8080, mqtt: '127.0.0.1', cameras: [CAMERA] }])
    const secrets = [...page.root.querySelectorAll('input[type="password"]')]
    expect(secrets.map(input => input.id.split('-').pop())).toEqual(['settings.token', 'settings.mqttPassword'])
    for (const input of secrets) {
      expect(input.getAttribute('autocomplete')).toBe('new-password')
    }
    expect(page.field(t.labels.username).getAttribute('autocomplete')).toBe('off')
  })

  it('makes tokens of 128 random bits', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newToken()))
    expect(tokens.size).toBe(50)
    for (const token of tokens) {
      expect(token).toMatch(/^[\da-f]{32}$/)
    }
  })
})
