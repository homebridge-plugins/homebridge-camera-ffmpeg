// @vitest-environment happy-dom
import type { Store } from '../store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setValue } from '../../../config/patch.js'
import { CAMERA_STATUS_PATH } from '../../protocol.js'
import { App } from '../App.js'
import { connectHost } from '../host.js'
import { createStore } from '../store.js'
import { editorText, text } from '../strings.js'
import { configLines } from './configLines.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-i rtsp://admin:hunter2@192.168.1.21/stream1', maxFPS: 15 } },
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
  const tabs = (): Array<HTMLElement> => [...root.querySelectorAll<HTMLElement>('[role="tab"]')]
  const selectedTab = (): string | undefined => tabs().find(tab => tab.getAttribute('aria-selected') === 'true')?.textContent ?? undefined
  const press = (key: string): void => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  }

  beforeEach(async () => {
    sessionStorage.clear()
    homebridge = new MockHomebridgePluginUi()
    homebridge.mockPluginConfig = structuredClone(CONFIG) as never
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
    // Only what the running plugin wrote, which reads files and reaches no camera.
    expect(request.mock.calls.map(([path]) => path)).toEqual([CAMERA_STATUS_PATH, '/runtime'])
    // The other cameras are a chip away; All Cameras goes back to the list.
    expect([...root.querySelectorAll('.cf-chipbar button')].map(chip => chip.textContent || chip.getAttribute('aria-label'))).toEqual([editorText.allCameras, 'Front Door', 'Garage', editorText.add, text.pluginSettings])
    await act(async () => button('Front Door')!.click())
    expect(root.querySelector('h5')?.textContent).toBe('Front Door')
    await act(async () => button(editorText.allCameras)!.click())
    expect(root.querySelectorAll('.cf-camera')).toHaveLength(2)
  })

  it('gives its name the focus that the list\'s button had, and leaves a chip\'s where it is', async () => {
    const open = async (name: string): Promise<void> => act(async () => {
      button(name)!.focus()
      button(name)!.click()
    })
    await open('Garage')
    expect(document.activeElement).toBe(root.querySelector('.cf-editor-title'))
    expect(document.activeElement!.textContent).toBe('Garage')
    // The chips stay as another camera opens, so the keyboard goes on from the one used.
    await open('Front Door')
    expect(root.querySelector('.cf-editor-title')!.textContent).toBe('Front Door')
    expect(document.activeElement).toBe(button('Front Door'))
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

  it('walks the seven tabs with the arrow keys, Home and End', async () => {
    await act(async () => button('Front Door')!.click())
    expect(tabs().map(tab => tab.textContent)).toEqual(Object.values(editorText.tabs))
    expect(tabs().map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1])
    tabs()[0]!.focus()
    await act(() => press('ArrowRight'))
    expect(selectedTab()).toBe(editorText.tabs.video)
    expect(document.activeElement?.textContent).toBe(editorText.tabs.video)
    expect(root.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe('cf-tab-video')
    await act(() => press('ArrowLeft'))
    await act(() => press('ArrowLeft'))
    expect(selectedTab()).toBe(editorText.tabs.advanced)
    await act(() => press('Home'))
    expect(selectedTab()).toBe(editorText.tabs.camera)
    await act(() => press('End'))
    expect(selectedTab()).toBe(editorText.tabs.advanced)
    await act(() => press('Home'))
    await act(() => press('ArrowRight'))
    await act(() => press('ArrowRight'))
    expect(root.querySelector('.cf-tab-title')?.textContent).toBe(editorText.tabTitles.sound)
  })

  it('puts a red dot on the tab with a problem', async () => {
    await act(async () => button('Front Door')!.click())
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'videoConfig', 'source'], undefined)))
    expect(tabs().filter(tab => tab.querySelector('.cf-tab-dot')).map(tab => tab.firstChild?.textContent)).toEqual([editorText.tabs.camera])
    await act(() => store.setPending(0, 'video.maxStreams', { text: 'x', problem: 'p', label: 'l' }))
    expect(tabs().filter(tab => tab.querySelector('.cf-tab-dot'))).toHaveLength(2)
  })

  it('tells an edited camera from one that needs attention by shape, not by colour alone', async () => {
    await act(async () => button('Front Door')!.click())
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'videoConfig', 'maxFPS'], 30)))
    await act(() => store.edit(draft => setValue(draft, ['cameras', 1, 'videoConfig', 'source'], undefined)))
    const chip = (name: string): HTMLElement => [...root.querySelectorAll<HTMLElement>('.cf-nav-chip')].find(item => item.title === name)!
    expect(chip('Front Door').querySelector('.cf-dot')?.getAttribute('aria-label')).toBe(text.edited)
    expect(chip('Garage').querySelector('.cf-dot')).toBeNull()
    const attention = chip('Garage').querySelector('.cf-chip-attention')
    expect(attention?.getAttribute('aria-label')).toBe(text.needsAttention)
    expect(attention?.querySelector('svg')).not.toBeNull()
  })

  it('reverts the camera after asking in place', async () => {
    await act(async () => button('Front Door')!.click())
    expect(button(editorText.revert)!.disabled).toBe(true)
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true)))
    expect(root.querySelector('.cf-titlebar .cf-state')?.textContent).toBe(text.edited)
    await act(() => button(editorText.revert)!.click())
    expect(root.textContent).toContain(editorText.confirmRevert('Front Door'))
    expect(document.activeElement?.textContent).toBe(editorText.cancel)
    await act(() => button(editorText.cancel)!.click())
    expect(store.changed.value).toBe(true)
    // Focus goes back to the button that asked.
    expect(document.activeElement).toBe(button(editorText.revert))
    await act(() => button(editorText.revert)!.click())
    await act(() => [...root.querySelectorAll<HTMLButtonElement>('.cf-titlebar-confirm button')].pop()!.click())
    expect(store.changed.value).toBe(false)
    // REVERT has nothing left to do, so the camera's name takes focus.
    expect(button(editorText.revert)!.disabled).toBe(true)
    expect(document.activeElement).toBe(root.querySelector('.cf-editor-title'))
  })

  it('shows the camera\'s JSON with what changed, passwords hidden, and copies it whole', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await act(async () => button('Front Door')!.click())
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'motion'], true)))
    await act(() => store.edit(draft => setValue(draft, ['cameras', 0, 'videoConfig', 'maxFPS'], undefined)))
    expect(button(editorText.configChanges(2))).toBeDefined()
    await act(() => button(editorText.configChanges(2))!.click())
    const json = root.querySelector('.cf-json')!.textContent!
    expect(json).toContain('admin:\u2022\u2022\u2022\u2022\u2022\u2022@')
    expect(json).not.toContain('hunter2')
    await act(async () => button(editorText.copyJson)!.click())
    await act(async () => {})
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(store.draft.value.blocks[0] && (store.draft.value.blocks[0] as { cameras: Array<unknown> }).cameras[0], null, 2))
    expect(root.textContent).toContain(editorText.copied)
  })
})

describe('the lines of a camera\'s JSON', () => {
  it('mark what was added, removed and changed, where it is', () => {
    const before = { name: 'Front Door', motionTimeout: 1, videoConfig: { source: '-i x', maxFPS: 15, recording: true } }
    const after = { name: 'Front Door', motionTimeout: 5, videoConfig: { source: '-i x', recording: true, audio: true }, mqtt: { motionTopic: 'a' } }
    expect(configLines(before, after).map(line => `${line.mark?.[0] ?? ' '} ${line.text}`)).toEqual([
      '  {',
      '    "name": "Front Door",',
      'c   "motionTimeout": 5,',
      '    "videoConfig": {',
      '      "source": "-i x",',
      'r     "maxFPS": 15,',
      '      "recording": true,',
      'a     "audio": true',
      '    },',
      'a   "mqtt": {',
      'a     "motionTopic": "a"',
      'a   }',
      '  }',
    ])
  })

  it('hide the passwords of their own, as of the ONVIF link and of talking back', () => {
    const camera = {
      name: 'Porch',
      videoConfig: { source: '-i x', talkback: { type: 'hikvision', username: 'talker', password: 'S3ntinel-talk' } },
      onvif: { address: 'http://192.0.2.10/onvif/device_service', username: 'admin', password: 'S3ntinel-onvif' },
    }
    const text = configLines(undefined, camera).map(line => line.text).join('\n')
    expect(text).not.toContain('S3ntinel')
    expect(text).toContain('"password": "\u2022\u2022\u2022\u2022\u2022\u2022"')
    expect(text).toContain('"username": "talker"')
    const changed = configLines(camera, { ...camera, onvif: { ...camera.onvif, password: 'S3ntinel-new' } }).map(line => line.text).join('\n')
    expect(changed).not.toContain('S3ntinel')
  })

  it('mark every line of a new camera as added', () => {
    expect(configLines(undefined, { name: 'A' }).map(line => line.mark)).toEqual(['added', 'added', 'added'])
  })
})
