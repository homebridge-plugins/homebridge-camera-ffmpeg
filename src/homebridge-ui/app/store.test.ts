// @vitest-environment happy-dom
import type { Store } from './store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { addCamera, removeCamera, revertCamera, setValue } from '../../config/patch.js'
import { connectHost } from './host.js'
import { createStore, PUSH_DELAY_MS } from './store.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  name: 'Camera FFmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } },
    { name: 'Attic', videoConfig: {} },
  ],
}]

describe('the draft', () => {
  let homebridge: MockHomebridgePluginUi
  let store: Store
  let update: ReturnType<typeof vi.spyOn>
  let enable: ReturnType<typeof vi.spyOn>
  let disable: ReturnType<typeof vi.spyOn>

  // The SAVE button as the Homebridge UI shows it: on until the page says otherwise.
  const saveEnabled = (): boolean => {
    const last = [...enable.mock.invocationCallOrder.map(order => ({ order, on: true })), ...disable.mock.invocationCallOrder.map(order => ({ order, on: false }))]
      .sort((a, b) => a.order - b.order)
      .pop()
    return last?.on ?? true
  }

  async function open(config: unknown = CONFIG): Promise<void> {
    homebridge.mockPluginConfig = structuredClone(config) as never
    store = createStore(connectHost(homebridge))
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    homebridge = new MockHomebridgePluginUi()
    update = vi.spyOn(homebridge, 'updatePluginConfig')
    enable = vi.spyOn(homebridge, 'enableSaveButton')
    disable = vi.spyOn(homebridge, 'disableSaveButton')
  })

  afterEach(() => {
    store.stop()
    vi.useRealTimers()
  })

  it('sends nothing, and leaves SAVE alone, until the user changes something', async () => {
    await open()
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 10)
    expect(update).not.toHaveBeenCalled()
    expect(enable).not.toHaveBeenCalled()
    expect(disable).not.toHaveBeenCalled()
    // The second camera has no source, as it had when it was loaded: that is no reason to hold SAVE back.
    expect(store.problems.value).toEqual([])
  })

  it('hands a change over a moment later, with SAVE off until the Homebridge UI has it', async () => {
    await open()
    store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true))
    expect(saveEnabled()).toBe(false)
    store.edit(draft => setValue(draft, ['cameras', 0, 'doorbell'], true))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS - 1)
    expect(update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(update).toHaveBeenCalledTimes(1)
    expect(homebridge.mockPluginConfig[0].cameras[0]).toEqual({ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' }, motion: true, doorbell: true })
    expect(saveEnabled()).toBe(true)
  })

  it('hands the config as loaded back after a change is undone', async () => {
    await open()
    store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    store.edit(draft => revertCamera(draft, 0))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(homebridge.mockPluginConfig)).toBe(JSON.stringify(CONFIG))
    expect(store.changed.value).toBe(false)
  })

  it('holds a draft with a problem back and turns SAVE off', async () => {
    await open()
    store.edit(draft => setValue(draft, ['cameras', 0, 'videoConfig', 'source'], undefined))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(update).not.toHaveBeenCalled()
    expect(saveEnabled()).toBe(false)
    expect(store.problems.value).toEqual([{ index: 0, name: 'Front Door', code: 'sourceMissing' }])
    expect(store.cameras.value.map(row => row.attention)).toEqual([true, undefined])

    store.edit(draft => setValue(draft, ['cameras', 0, 'videoConfig', 'source'], '-i rtsp://192.168.1.21/stream2'))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update).toHaveBeenCalledTimes(1)
    expect(saveEnabled()).toBe(true)
  })

  it('counts text a field holds back as a problem', async () => {
    await open()
    store.setPending(0, 'source.port', { text: '99999', problem: 'Enter a port from 1 to 65535.', label: 'Port' })
    expect(saveEnabled()).toBe(false)
    expect(store.problems.value).toEqual([{ index: 0, name: 'Front Door', code: 'field', field: 'source.port', label: 'Port', problem: 'Enter a port from 1 to 65535.' }])
    store.setPending(0, 'source.port', undefined)
    expect(saveEnabled()).toBe(true)
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update).not.toHaveBeenCalled()
  })

  it('keeps pending text with its camera when another camera goes', async () => {
    await open()
    store.setPending(1, 'name', { text: ' ', problem: 'x', label: 'Name' })
    store.editCameras(draft => removeCamera(draft, 0), { removed: 0 })
    expect([...store.pending.value.keys()]).toEqual(['0/name'])
    store.editCameras(draft => removeCamera(draft, 0), { removed: 0 })
    expect(store.pending.value.size).toBe(0)
  })

  it('takes a key off the Homebridge UI again after it was added and removed', async () => {
    await open()
    store.edit(draft => setValue(draft, ['porthttp'], 8080))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    store.edit(draft => setValue(draft, ['porthttp'], undefined))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[1][0][0]).toHaveProperty('porthttp', undefined)
    expect(JSON.stringify(homebridge.mockPluginConfig)).toBe(JSON.stringify(CONFIG))
  })

  it('hands a change over at once when the page loses the focus, as it does on the way to SAVE', async () => {
    await open()
    store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true))
    globalThis.dispatchEvent(new Event('blur'))
    expect(update).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('starts the block of an installation that has none with its first camera', async () => {
    await open([])
    store.editCameras(draft => addCamera(draft, { name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.30/live' } }))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update.mock.calls[0][0]).toEqual([{ name: 'Camera FFmpeg', cameras: [{ name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.30/live' } }] }])
    // The Homebridge UI names the platform itself.
    expect(homebridge.mockPluginConfig).toHaveLength(1)

    store.discardAll()
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(update.mock.calls[1][0]).toEqual([])
  })

  it('takes a change made in the classic form as an edit, which the Homebridge UI already has', async () => {
    await open()
    const changed = structuredClone(CONFIG)
    changed[0].cameras[0].name = 'Porch'
    homebridge.dispatchEvent(new MessageEvent('configChanged', { data: changed }))
    expect(store.changed.value).toBe(true)
    expect(store.cameras.value.map(row => [row.name, row.state])).toEqual([['Porch', 'edited'], ['Attic', undefined]])
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(update).not.toHaveBeenCalled()
    expect(saveEnabled()).toBe(true)
  })
})
