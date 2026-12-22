// @vitest-environment happy-dom
import type { Store } from './store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { addCamera, removeCamera, setValue } from '../../config/patch.js'
import { CameraList } from './CameraList.js'
import { connectHost } from './host.js'
import { createStore, PUSH_DELAY_MS } from './store.js'
import { text, unsavedText } from './strings.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } },
    { name: 'Driveway', videoConfig: { source: '-i rtsp://192.168.1.22/live' } },
    { name: 'Garage', videoConfig: { source: '-i rtsp://192.168.1.23/live' } },
  ],
}]

describe('the unsaved-changes banner', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let store: Store
  let opened: Array<number>

  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find(candidate => candidate.textContent?.trim() === label)
  const banner = (): Element | null => root.querySelector('.cf-banner')
  const states = (): Array<string> => [...root.querySelectorAll('.cf-camera-state')].map(state => state.textContent ?? '')

  beforeEach(async () => {
    vi.useFakeTimers()
    sessionStorage.clear()
    homebridge = new MockHomebridgePluginUi()
    homebridge.mockPluginConfig = structuredClone(CONFIG) as never
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
    opened = []
    await act(async () => {
      store = createStore(connectHost(homebridge))
      render(<CameraList store={store} onOpen={index => opened.push(index)} />, root)
      await vi.advanceTimersByTimeAsync(0)
    })
  })

  afterEach(async () => {
    await act(async () => render(null, root))
    store.stop()
    vi.useRealTimers()
  })

  it('is there only while there are changes, and says what SAVE keeps', async () => {
    expect(banner()).toBeNull()
    await act(() => {
      store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true))
      store.edit(draft => setValue(draft, ['cameras', 0, 'doorbell'], true))
      store.editCameras(draft => removeCamera(draft, 2), { removed: 2 })
      store.editCameras(draft => addCamera(draft, { name: 'Backyard', videoConfig: { source: '-i rtsp://192.168.1.24/live' } }))
    })
    expect(banner()?.textContent).toContain(unsavedText.title(3))
    expect(banner()?.textContent).toContain(unsavedText.hint)
    expect(states()).toEqual([text.edited, '', text.added])

    await act(() => button(unsavedText.review)!.click())
    expect([...banner()!.querySelectorAll('li')].map(item => item.textContent)).toEqual([
      unsavedText.edited('Front Door', 2),
      unsavedText.added('Backyard'),
      unsavedText.deleted('Garage'),
    ])
    await act(() => button(unsavedText.added('Backyard'))!.click())
    expect(opened).toEqual([2])

    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], undefined)))
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'doorbell'], undefined)))
    await act(() => store.discardAll())
    expect(banner()).toBeNull()
  })

  it('asks in place before it discards everything', async () => {
    await act(() => store.edit(draft => setValue(draft, ['cameras', 1, 'name'], 'Carport')))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    await act(() => button(unsavedText.discardAll)!.click())
    expect(banner()?.textContent).toContain(unsavedText.confirmDiscard)
    expect(document.activeElement?.textContent).toBe(unsavedText.cancel)

    await act(() => button(unsavedText.cancel)!.click())
    expect(store.changed.value).toBe(true)
    expect(document.activeElement).toBe(button(unsavedText.discardAll))

    await act(() => button(unsavedText.discardAll)!.click())
    await act(() => button(unsavedText.discard)!.click())
    expect(store.changed.value).toBe(false)
    expect(banner()).toBeNull()
    // The Homebridge UI had the change; it gets the config as loaded back.
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(JSON.stringify(homebridge.mockPluginConfig)).toBe(JSON.stringify(CONFIG))
  })

  it('names the field that keeps SAVE off, and does not send the user to SAVE', async () => {
    await act(() => store.setPending(0, 'video.fps', { text: 'abc', problem: 'Enter a whole number from 0 up.', label: 'Highest frame rate' }))
    expect(banner()?.textContent).toContain('Front Door, Highest frame rate: Enter a whole number from 0 up.')
    expect(banner()?.textContent).not.toContain(unsavedText.hint)
    expect(banner()?.textContent).not.toContain(unsavedText.hintFix)
    // A change is kept as a draft; the text of a field is not.
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true)))
    expect(banner()?.textContent).toContain(unsavedText.hintFix)
    expect(banner()?.textContent).not.toContain('SAVE to keep')
  })

  it('marks a changed camera that has to be put right before saving', async () => {
    await act(() => store.edit(draft => setValue(draft, ['cameras', 1, 'videoConfig', 'source'], undefined)))
    expect(states()).toEqual(['', text.needsAttention, ''])
  })
})
