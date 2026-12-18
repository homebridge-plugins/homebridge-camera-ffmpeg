// @vitest-environment happy-dom
import type { Store } from './store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from './App.js'
import { connectHost } from './host.js'
import { createStore } from './store.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } },
    { name: 'Garage', videoConfig: { source: '-f lavfi -i testsrc' } },
  ],
}]

describe('a camera opened from the list', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let store: Store
  let request: ReturnType<typeof vi.spyOn>

  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find(candidate => candidate.textContent?.trim() === label)

  beforeEach(async () => {
    homebridge = new MockHomebridgePluginUi()
    homebridge.mockPluginConfig = CONFIG as never
    request = vi.spyOn(homebridge, 'request')
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
    await act(async () => {
      const host = connectHost(homebridge)
      store = createStore(host)
      render(<App store={store} host={host} />, root)
    })
  })

  afterEach(async () => {
    await act(async () => render(null, root))
    store.stop()
  })

  it('shows its name and its preview, and nothing connects', async () => {
    await act(async () => {
      button('Garage')!.click()
    })
    expect(root.querySelector('h5')?.textContent).toBe('Garage')
    expect(button('Start Preview')).toBeDefined()
    expect(root.querySelector('.cf-cameras')).toBeNull()
    expect(request).not.toHaveBeenCalled()
    await act(async () => {
      button('‹ All Cameras')!.click()
    })
    expect(root.querySelectorAll('.cf-camera')).toHaveLength(2)
  })

  it('goes back to the list when the camera is removed in the classic form', async () => {
    await act(async () => {
      button('Garage')!.click()
    })
    await act(async () => {
      homebridge.dispatchEvent(new MessageEvent('configChanged', { data: [{ ...CONFIG[0], cameras: [CONFIG[0]!.cameras[0]] }] }))
    })
    expect(root.querySelector('h5')?.textContent).toBe('Cameras')
    expect(root.querySelectorAll('.cf-camera')).toHaveLength(1)
  })
})
