// @vitest-environment happy-dom
import type { Store } from './store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { computed, signal } from '@preact/signals'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { docConfigs } from '../../config/docSamples.test.helper.js'
import { oddConfigs } from '../../config/oddConfigs.test.helper.js'
import { addCamera, loadConfig, setValue } from '../../config/patch.js'
import { listCameras } from '../../config/summary.js'
import { CameraList } from './CameraList.js'
import { connectHost } from './host.js'
import { createStore, PLUGIN_SETTINGS } from './store.js'
import { checkText, text } from './strings.js'

const MOCK_UP = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/stream1' } },
    { name: 'Driveway', videoConfig: { source: '-i rtsp://192.168.1.22/live' } },
    { name: 'Garage', videoConfig: { source: '-f lavfi -i testsrc=size=1280x720 -f lavfi -i sine' } },
    { name: 'Backyard', videoConfig: { source: '-i http://viewer:s3cret@192.168.1.24/video.mjpg' } },
  ],
}]

describe('the camera list', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let store: Store
  let update: ReturnType<typeof vi.spyOn>
  let save: ReturnType<typeof vi.spyOn>

  async function open(config: unknown, cached: Array<object> = [], props: { onOpen?: (index: number) => void, onAdd?: () => void } = {}): Promise<void> {
    homebridge.mockPluginConfig = config as never
    homebridge.getCachedAccessories = async () => cached as never
    await act(async () => {
      store = createStore(connectHost(homebridge))
      render(<CameraList store={store} {...props} />, root)
    })
  }

  const rows = (): Array<Array<string>> => [...root.querySelectorAll('.cf-camera')].map(row =>
    ['.cf-camera-name', '.cf-camera-address', '.cf-camera-state'].map(part => row.querySelector(part)?.textContent ?? ''))

  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find(candidate => candidate.textContent === label || candidate.getAttribute('aria-label') === label)

  beforeEach(() => {
    homebridge = new MockHomebridgePluginUi()
    update = vi.spyOn(homebridge, 'updatePluginConfig')
    save = vi.spyOn(homebridge, 'savePluginConfig')
    localStorage.clear()
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
  })

  afterEach(() => {
    render(null, root)
    store.stop()
    // Whatever a test did, the page asked the Homebridge UI to change nothing.
    expect(update).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('shows a line per camera: name, where the stream comes from, and a state', async () => {
    await open(MOCK_UP, [{ displayName: 'Garage' }])
    expect(rows()).toEqual([
      ['Front Door', '192.168.1.21 · RTSP', ''],
      ['Driveway', '192.168.1.22 · RTSP', ''],
      ['Garage', text.customSource, text.bridged],
      ['Backyard', '192.168.1.24 · HTTP', ''],
    ])
    expect(root.querySelector('.cf-count')?.textContent).toBe('4')
  })

  it('never shows a user name or a password', async () => {
    await open(MOCK_UP)
    for (const secret of ['admin', 'hunter2', 'viewer', 's3cret']) {
      expect(root.innerHTML).not.toContain(secret)
    }
  })

  it('says which cameras the plugin leaves out of HomeKit, before anything else about them', async () => {
    await open([{
      platform: 'Camera-ffmpeg',
      cameras: [
        { name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.30/a' } },
        { name: 'Porch', videoConfig: { source: '-i rtsp://192.168.1.31/a' } },
        { name: 'Attic', videoConfig: {} },
        { name: 'Cellar' },
      ],
    }], [{ displayName: 'Attic' }])
    expect(rows()).toEqual([
      ['Porch', '192.168.1.30 · RTSP', ''],
      ['Porch', '192.168.1.31 · RTSP', 'Name used twice'],
      ['Attic', '', 'No video source'],
      ['Cellar', '', 'No video settings'],
    ])
  })

  it('marks a camera that has unsaved changes, and one that is new', async () => {
    // The draft is made here, so that nothing goes to the Homebridge UI.
    let draft = loadConfig(MOCK_UP)
    draft = setValue(draft, ['cameras', 0, 'videoConfig', 'maxWidth'], 1280)
    draft = addCamera(draft, { name: 'Shed', videoConfig: { source: '-i rtsp://192.168.1.25/a' } })
    const edited = signal(draft)
    store = {
      ...createStore(connectHost(homebridge)),
      loadState: signal('ready'),
      draft: edited,
      cameras: computed(() => listCameras(edited.value, ['Front Door', 'Garage'])),
    }
    await act(() => render(<CameraList store={store} />, root))
    expect(rows().map(row => row[2])).toEqual([text.edited, '', text.bridged, '', text.added])
  })

  it('marks a camera whose settings need a look, quietly, unless something else about it matters more', async () => {
    const copied = (name: string): Record<string, unknown> => ({ name, videoConfig: { source: '-i rtsp://192.168.1.22/a', vcodec: 'copy', maxWidth: 1280, prebuffer: true } })
    await open([{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Fine', videoConfig: { source: '-i rtsp://192.168.1.21/a' } }, copied('Copied'), copied('Old'), copied('Copied')] }], [{ displayName: 'Old' }])
    expect(rows().map(row => row[2])).toEqual(['', text.toReview(2), text.bridged + text.toReview(2), 'Name used twice'])
    const mark = root.querySelector('.cf-state-notes')!
    expect(mark.classList).toContain('cf-state-quiet')
    expect(mark.getAttribute('title')).toBe(checkText.count(2))
  })

  it('opens and closes the classic form', async () => {
    const show = vi.spyOn(homebridge, 'showSchemaForm')
    const hide = vi.spyOn(homebridge, 'hideSchemaForm')
    await open(MOCK_UP)
    expect(show).not.toHaveBeenCalled()

    await act(() => button(text.openClassicForm)!.click())
    expect(show).toHaveBeenCalledTimes(1)
    expect(root.textContent).toContain(text.classicFormOpen)

    await act(() => button(text.closeClassicForm)!.click())
    expect(hide).toHaveBeenCalledTimes(1)
    expect(button(text.openClassicForm)).toBeDefined()
  })

  it('leaves the classic form to Help on Plugin Settings once that page can be opened', async () => {
    const opened: Array<number> = []
    const hide = vi.spyOn(homebridge, 'hideSchemaForm')
    for (const config of [MOCK_UP, [{ platform: 'Camera-ffmpeg', cameras: [] }]]) {
      await open(config, [], { onOpen: index => opened.push(index), onAdd: () => {} })
      expect(button(text.openClassicForm)).toBeUndefined()
      await act(() => button(text.pluginSettings)!.click())
      render(null, root)
      store.stop()
    }
    expect(opened).toEqual([PLUGIN_SETTINGS, PLUGIN_SETTINGS])

    // Opened from Help, it can be closed from the list too.
    await open(MOCK_UP, [], { onOpen: () => {}, onAdd: () => {} })
    await act(() => store.showClassicForm(true))
    expect(root.textContent).toContain(text.classicFormOpen)
    await act(() => button(text.closeClassicForm)!.click())
    expect(hide).toHaveBeenCalledTimes(1)
    expect(root.textContent).not.toContain(text.classicFormOpen)
  })

  it('follows what the user changes in the classic form', async () => {
    await open(MOCK_UP)
    await act(() => {
      homebridge.dispatchEvent(new MessageEvent('configChanged', {
        data: [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Shed', videoConfig: { source: '-i rtsps://shed.local:322/a' } }] }],
      }))
    })
    // It is a change to the config as loaded, still to be saved.
    expect(rows()).toEqual([['Shed', 'shed.local · RTSPS', text.added]])
    expect(root.querySelector('.cf-count')?.textContent).toBe('1')
  })

  it('tells a camera on the bridge as a plain fact, and says in the line of advice why it is there', async () => {
    await open(MOCK_UP, [{ displayName: 'Garage' }])
    const state = root.querySelector('.cf-state')!
    expect(state.textContent).toBe(text.bridged)
    expect(state.classList.contains('cf-state-attention')).toBe(false)
    expect(state.querySelector('svg')).toBeNull()
    expect(root.textContent).toContain(text.listInfoBridged)
    expect(root.textContent).not.toContain(text.listInfo)

    render(null, root)
    store.stop()
    await open(MOCK_UP)
    expect(root.textContent).toContain(text.listInfo)
    expect(root.textContent).not.toContain(text.listInfoBridged)
  })

  it('keeps the line of advice away once it is dismissed', async () => {
    await open(MOCK_UP)
    expect(root.textContent).toContain(text.listInfo)
    await act(() => button(text.dismiss)!.click())
    expect(root.textContent).not.toContain(text.listInfo)

    render(null, root)
    await open(MOCK_UP)
    expect(root.textContent).not.toContain(text.listInfo)
  })

  it('offers the classic form where there are no cameras', async () => {
    for (const config of [[], [{ platform: 'Camera-ffmpeg' }], [{ platform: 'Camera-ffmpeg', cameras: [] }]]) {
      await open(config)
      expect(root.textContent).toContain(text.noCameras)
      expect(root.querySelectorAll('.cf-camera')).toHaveLength(0)
      // The project's logo welcomes a fresh install: decoration, beside the words.
      const logo = root.querySelector<HTMLImageElement>('.cf-empty img.cf-logo')!
      expect(logo.getAttribute('src')).toMatch(/(^|\/)logo\.svg$/)
      expect(logo.getAttribute('alt')).toBe('')
      expect(logo.width).toBeGreaterThanOrEqual(24)
      expect(button(text.openClassicForm)).toBeDefined()
      render(null, root)
      store.stop()
    }
  })

  it('says so, and offers the classic form, where the config cannot be read', async () => {
    homebridge.getPluginConfig = async () => {
      throw new Error('no')
    }
    await open([])
    expect(root.textContent).toContain(text.notLoaded)
    expect(button(text.openClassicForm)).toBeDefined()
  })

  it('shows every camera of the shared configurations, and no password', async () => {
    const { blocks, cameras } = docConfigs()
    let shown = 0
    for (const { block } of blocks) {
      await open([block])
      shown += root.querySelectorAll('.cf-camera').length
      for (const camera of (block as { cameras: Array<{ videoConfig?: { source?: string } }> }).cameras) {
        const password = /:\/\/[^:@/\s]*:([^@/\s]+)@/.exec(camera.videoConfig?.source ?? '')?.[1]
        if (password && password.length > 3) {
          expect(root.querySelector('.cf-cameras')!.textContent).not.toContain(password)
        }
      }
      render(null, root)
      store.stop()
    }
    expect(shown).toBe(cameras)
    expect(shown).toBe(171)
  })

  it('shows something for every odd config, without an error', async () => {
    const errors = vi.spyOn(console, 'error')
    for (const [name, blocks] of Object.entries(oddConfigs())) {
      await open(blocks)
      expect(root.textContent, name).not.toBe('')
      expect(button(text.openClassicForm) ?? button(text.closeClassicForm), name).toBeDefined()
      render(null, root)
      store.stop()
    }
    expect(errors).not.toHaveBeenCalled()
  })
})
