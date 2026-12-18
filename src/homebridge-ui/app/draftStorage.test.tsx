// @vitest-environment happy-dom
import type { Store } from './store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { addCamera, exportConfig, loadConfig, removeCamera, setValue } from '../../config/patch.js'
import { App } from './App.js'
import { keep, KEEP_DELAY_MS, takeOffer } from './draftStorage.js'
import { connectHost } from './host.js'
import { createStore, PUSH_DELAY_MS } from './store.js'
import { offerText } from './strings.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://admin:hunter2@192.168.1.21/stream1' } },
    { name: 'Garage', videoConfig: { source: '-i rtsp://192.168.1.23/live' } },
  ],
}]

describe('a kept draft', () => {
  beforeEach(() => sessionStorage.clear())

  it('is offered again for the config it was made from', () => {
    let draft = setValue(loadConfig(CONFIG), ['cameras', 0, 'motion'], true)
    draft = removeCamera(draft, 1)
    draft = addCamera(draft, { name: 'Shed' })
    keep(sessionStorage, draft, 1000)
    const offer = takeOffer(sessionStorage, structuredClone(CONFIG))!
    expect(offer.savedAt).toBe(1000)
    expect(offer.draft.cameraOrigins).toEqual([0, undefined])
    expect(JSON.stringify(exportConfig(offer.draft))).toBe(JSON.stringify(exportConfig(draft)))
  })

  it('is dropped once the config has changed, as SAVE changes it', () => {
    const draft = setValue(loadConfig(CONFIG), ['cameras', 0, 'motion'], true)
    keep(sessionStorage, draft)
    expect(takeOffer(sessionStorage, exportConfig(draft))).toBeUndefined()
    expect(sessionStorage.length).toBe(0)
  })

  it('is dropped when it makes no change, or cannot be read', () => {
    keep(sessionStorage, setValue(loadConfig(CONFIG), ['cameras', 0, 'motion'], true))
    keep(sessionStorage, loadConfig(CONFIG))
    expect(sessionStorage.length).toBe(0)
    const loaded = [{ cameras: [] }]
    for (const text of ['{', JSON.stringify({ version: 1, savedAt: 1, original: loaded, blocks: 'x', cameraOrigins: [] }), JSON.stringify({ version: 1, savedAt: 1, original: loaded, blocks: [{ cameras: [{}] }], cameraOrigins: [5] })]) {
      sessionStorage.setItem('camera-ffmpeg.draft', text)
      expect(takeOffer(sessionStorage, loaded)).toBeUndefined()
      expect(sessionStorage.length).toBe(0)
    }
  })

  it('stays out of the way where the browser refuses the page its storage', () => {
    const refuse = (): never => {
      throw new Error('no')
    }
    const refusing = { getItem: refuse, setItem: refuse, removeItem: refuse } as unknown as Storage
    expect(() => keep(refusing, setValue(loadConfig(CONFIG), ['cameras', 0, 'motion'], true))).not.toThrow()
    expect(takeOffer(refusing, CONFIG)).toBeUndefined()
  })
})

describe('the page opened again after closing without saving', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let store: Store
  let update: ReturnType<typeof vi.spyOn>

  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find(candidate => candidate.textContent?.trim() === label)

  async function open(): Promise<void> {
    homebridge = new MockHomebridgePluginUi()
    homebridge.mockPluginConfig = structuredClone(CONFIG) as never
    update = vi.spyOn(homebridge, 'updatePluginConfig')
    await act(async () => {
      const host = connectHost(homebridge)
      store = createStore(host)
      render(<App store={store} host={host} />, root)
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function close(): Promise<void> {
    await act(async () => render(null, root))
    globalThis.dispatchEvent(new Event('pagehide'))
    store.stop()
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    sessionStorage.clear()
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
    await open()
    await act(() => store.edit(draft => setValue(draft, ['cameras', 1, 'name'], 'Carport')))
    await vi.advanceTimersByTimeAsync(KEEP_DELAY_MS)
    await close()
  })

  afterEach(async () => {
    await close()
    vi.useRealTimers()
  })

  it('asks first, and puts the changes back on Restore', async () => {
    await open()
    expect(root.textContent).toMatch(new RegExp(offerText.title('\\d\\d:\\d\\d')))
    expect(root.querySelector('.cf-cameras')).toBeNull()
    await act(() => button(offerText.restore)!.click())
    expect(store.cameras.value.map(row => [row.name, row.state])).toEqual([['Front Door', undefined], ['Carport', 'edited']])
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update).toHaveBeenCalledTimes(1)
    expect(root.querySelectorAll('.cf-camera')).toHaveLength(2)
  })

  it('forgets them on Discard', async () => {
    await open()
    await act(() => button(offerText.discard)!.click())
    expect(store.changed.value).toBe(false)
    expect(sessionStorage.length).toBe(0)
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(update).not.toHaveBeenCalled()
  })

  it('forgets them once they are saved', async () => {
    const saved = structuredClone(CONFIG)
    saved[0].cameras[1].name = 'Carport'
    homebridge.mockPluginConfig = saved as never
    const host = connectHost(homebridge)
    await act(async () => {
      store = createStore(host)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(store.offer.value).toBeUndefined()
    expect(sessionStorage.getItem('camera-ffmpeg.draft')).toBeNull()
  })
})
