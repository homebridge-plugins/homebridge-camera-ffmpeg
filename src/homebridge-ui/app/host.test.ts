import type { HomebridgeUi } from './host.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { describe, expect, it, vi } from 'vitest'

import { connectHost, LANGUAGE_WAIT_MS } from './host.js'

function oldHomebridgeUi(): HomebridgeUi {
  const target = new EventTarget()
  return { addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target) }
}

describe('the Homebridge UI', () => {
  it('hands over the config', async () => {
    const homebridge = new MockHomebridgePluginUi()
    homebridge.mockPluginConfig = [{ platform: 'Camera-ffmpeg', cameras: [] }]
    expect(await connectHost(homebridge).loadConfig()).toEqual([{ platform: 'Camera-ffmpeg', cameras: [] }])
  })

  it('takes a config back, and turns its SAVE button on and off', async () => {
    const homebridge = new MockHomebridgePluginUi()
    const enable = vi.spyOn(homebridge, 'enableSaveButton')
    const disable = vi.spyOn(homebridge, 'disableSaveButton')
    const host = connectHost(homebridge)
    await host.pushConfig([{ cameras: [{ name: 'A' }] }])
    expect(homebridge.mockPluginConfig).toEqual([{ cameras: [{ name: 'A' }] }])
    host.enableSave(false)
    host.enableSave(true)
    expect(disable.mock.invocationCallOrder[0]).toBeLessThan(enable.mock.invocationCallOrder[0])

    const old = connectHost(oldHomebridgeUi())
    await expect(old.pushConfig([])).rejects.toThrow()
    expect(() => old.enableSave(false)).not.toThrow()
  })

  it('names the accessories cached for this plugin', async () => {
    const homebridge = new MockHomebridgePluginUi()
    homebridge.plugin = { ...homebridge.plugin, name: '@homebridge-plugins/homebridge-camera-ffmpeg' }
    homebridge.getCachedAccessories = async () => [
      { displayName: 'Garage', plugin: '@homebridge-plugins/homebridge-camera-ffmpeg' },
      { displayName: 'Lamp', plugin: 'homebridge-lamps' },
      { displayName: 'Shed' },
      { plugin: '@homebridge-plugins/homebridge-camera-ffmpeg' },
      null,
    ] as any
    expect(await connectHost(homebridge).cachedAccessoryNames()).toEqual(['Garage', 'Shed'])
  })

  it('asks the page\'s server for them where the Homebridge UI is too old to know', async () => {
    const homebridge = oldHomebridgeUi()
    homebridge.request = vi.fn(async () => [{ displayName: 'Garage' }])
    expect(await connectHost(homebridge).cachedAccessoryNames()).toEqual(['Garage'])
    expect(homebridge.request).toHaveBeenCalledWith('/cachedAccessories', undefined)
  })

  it('does without what an older Homebridge UI lacks or refuses', async () => {
    const host = connectHost(oldHomebridgeUi())
    expect(await host.loadConfig()).toEqual([])
    expect(await host.cachedAccessoryNames()).toEqual([])
    expect(() => host.showClassicForm(true)).not.toThrow()
    expect(host.runningInDocker()).toBe(false)
    await expect(host.request('/runtime')).rejects.toThrow()

    const refusing = oldHomebridgeUi()
    refusing.getCachedAccessories = async () => {
      throw new Error('no')
    }
    expect(await connectHost(refusing).cachedAccessoryNames()).toEqual([])
  })

  it('says whether Homebridge runs in Docker', () => {
    const homebridge = new MockHomebridgePluginUi()
    expect(connectHost(homebridge).runningInDocker()).toBe(false)
    homebridge.serverEnv.env.runningInDocker = true
    expect(connectHost(homebridge).runningInDocker()).toBe(true)
  })

  it('shows and hides the form made from the schema', () => {
    const homebridge = new MockHomebridgePluginUi()
    const show = vi.spyOn(homebridge, 'showSchemaForm')
    const hide = vi.spyOn(homebridge, 'hideSchemaForm')
    const host = connectHost(homebridge)
    host.showClassicForm(true)
    host.showClassicForm(false)
    expect(show).toHaveBeenCalledTimes(1)
    expect(hide).toHaveBeenCalledTimes(1)
  })

  it('passes on a config the user changed in that form, until told to stop', () => {
    const homebridge = new MockHomebridgePluginUi()
    const seen: Array<unknown> = []
    const stop = connectHost(homebridge).onConfigChanged(blocks => seen.push(blocks))
    homebridge.dispatchEvent(new MessageEvent('configChanged', { data: [{ name: 'Edited' }] }))
    stop()
    homebridge.dispatchEvent(new MessageEvent('configChanged', { data: [{ name: 'Again' }] }))
    expect(seen).toEqual([[{ name: 'Edited' }]])
  })

  it('passes on the events of the page\'s server, by name, until told to stop', () => {
    const homebridge = new MockHomebridgePluginUi()
    const seen: Array<unknown> = []
    const stop = connectHost(homebridge).onEvent('preview', data => seen.push(data))
    homebridge.dispatchEvent(new MessageEvent('preview', { data: { t: 'stats' } }))
    homebridge.dispatchEvent(new MessageEvent('other', { data: { t: 'other' } }))
    stop()
    homebridge.dispatchEvent(new MessageEvent('preview', { data: { t: 'end' } }))
    expect(seen).toEqual([{ t: 'stats' }])
  })

  it('names the language the Homebridge UI shows, or nothing when it cannot say in time', async () => {
    const homebridge = new MockHomebridgePluginUi()
    homebridge.i18nCurrentLang = async () => 'zh-TW'
    expect(await connectHost(homebridge).language()).toBe('zh-TW')
    expect(await connectHost(oldHomebridgeUi()).language()).toBeUndefined()

    homebridge.i18nCurrentLang = async () => {
      throw new Error('no answer')
    }
    expect(await connectHost(homebridge).language()).toBeUndefined()
    homebridge.i18nCurrentLang = async () => 42 as never
    expect(await connectHost(homebridge).language()).toBeUndefined()

    vi.useFakeTimers()
    try {
      homebridge.i18nCurrentLang = () => new Promise(() => {})
      const language = connectHost(homebridge).language()
      await vi.advanceTimersByTimeAsync(LANGUAGE_WAIT_MS)
      expect(await language).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
