// @vitest-environment happy-dom
import type { Store } from '../store.js'
import type { Page } from './harness.test.helper.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { writeSourceText } from '../../../config/controls.js'
import { cameraList } from '../../../config/patch.js'
import { App } from '../App.js'
import { loadCatalog } from '../catalog/load.js'
import { connectHost } from '../host.js'
import { createStore, PUSH_DELAY_MS } from '../store.js'
import { cameraTabText, editorText, streamText } from '../strings.js'
import { mountPage } from './harness.test.helper.js'

const CONFIG = [{
  platform: 'Camera-ffmpeg',
  cameras: [
    { name: 'Front Door', videoConfig: { source: '-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/stream1' } },
    { name: 'Webcam', videoConfig: { source: '-f v4l2 -i /dev/video0', subSource: '-i x -i y' } },
  ],
}]

describe('the Camera tab', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let store: Store
  let disable: ReturnType<typeof vi.spyOn>

  const button = (label: string): HTMLElement | undefined =>
    [...root.querySelectorAll<HTMLElement>('button, label.btn')].find(candidate => candidate.textContent?.trim() === label)
  const field = (label: string): HTMLInputElement =>
    root.querySelector<HTMLInputElement>(`[aria-label="${label}"]`) ?? root.querySelector<HTMLInputElement>(`#${[...root.querySelectorAll('label')].find(item => item.textContent === label)!.htmlFor}`)!
  const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => act(() => {
    input.dispatchEvent(new FocusEvent('focus'))
    input.value = value
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    input.dispatchEvent(new FocusEvent('blur'))
  })
  const choose = async (select: HTMLSelectElement, value: string): Promise<void> => act(() => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const camera = (index = 0): Record<string, unknown> => cameraList(store.draft.value)[index] as Record<string, unknown>
  const source = (index = 0, key = 'source'): unknown => (camera(index).videoConfig as Record<string, unknown>)[key]

  async function open(name: string): Promise<void> {
    await act(async () => button(name)!.click())
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    sessionStorage.clear()
    homebridge = new MockHomebridgePluginUi()
    homebridge.mockPluginConfig = structuredClone(CONFIG) as never
    disable = vi.spyOn(homebridge, 'disableSaveButton')
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
    await act(async () => {
      const host = connectHost(homebridge)
      store = createStore(host)
      render(<App store={store} host={host} />, root)
      await vi.advanceTimersByTimeAsync(0)
    })
  })

  afterEach(async () => {
    await act(async () => render(null, root))
    store.stop()
    vi.useRealTimers()
  })

  it('renames the camera, and says what that does in HomeKit', async () => {
    await open('Front Door')
    expect(root.textContent).not.toContain(cameraTabText.renamed)
    await type(field(cameraTabText.name), 'Porch')
    expect(camera().name).toBe('Porch')
    expect(root.textContent).toContain(cameraTabText.renamed)
    await type(field(cameraTabText.name), '')
    expect(camera().name).toBeUndefined()
    expect(root.textContent).toContain(cameraTabText.nameMissing)
    await type(field(cameraTabText.name), 'Front Door')
    expect(JSON.stringify(store.draft.value.blocks)).toBe(JSON.stringify(CONFIG))
  })

  it('edits the address field by field, and holds back what an address cannot take', async () => {
    await open('Front Door')
    await type(field(`${cameraTabText.streamAddress}: ${streamText.host}`), '192.168.1.31')
    expect(source()).toBe('-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.31:554/stream1')
    await type(field(`${cameraTabText.streamAddress}: ${streamText.path}`), 'live/main')
    expect(source()).toBe('-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.31:554/live/main')
    await choose(root.querySelector<HTMLSelectElement>('select[id$="-transport"]')!, 'auto')
    expect(source()).toBe('-i rtsp://admin:hunter2@192.168.1.31:554/live/main')
    expect(root.textContent).toContain(`${streamText.result}-i rtsp://admin:\u2022\u2022\u2022\u2022\u2022\u2022@`)

    disable.mockClear()
    await type(field(`${cameraTabText.streamAddress}: ${streamText.port}`), '99999')
    expect(root.textContent).toContain(streamText.portRange)
    expect(source()).toBe('-i rtsp://admin:hunter2@192.168.1.31:554/live/main')
    expect(disable).toHaveBeenCalled()
    expect(store.problems.value.map(problem => problem.code)).toEqual(['field'])
    await type(field(`${cameraTabText.streamAddress}: ${streamText.password}`), 'a/b')
    expect(root.textContent).toContain(streamText.notHeld)
    await type(field(`${cameraTabText.streamAddress}: ${streamText.port}`), '8554')
    await type(field(`${cameraTabText.streamAddress}: ${streamText.password}`), 'a@b')
    expect(store.problems.value).toEqual([])
    expect(root.textContent).toContain(streamText.passwordWarning)
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(homebridge.mockPluginConfig[0].cameras[0].videoConfig.source).toBe('-i rtsp://admin:a@b@192.168.1.31:8554/live/main')
  })

  it('asks the browser not to fill in a password it keeps for the Homebridge UI', async () => {
    await open('Front Door')
    const password = field(`${cameraTabText.streamAddress}: ${streamText.password}`)
    expect(password.type).toBe('password')
    expect(password.getAttribute('autocomplete')).toBe('new-password')
    expect(field(`${cameraTabText.streamAddress}: ${streamText.username}`).getAttribute('autocomplete')).toBe('off')
  })

  it('takes FFmpeg options as text, and shows a device as them', async () => {
    await open('Webcam')
    expect(button(streamText.modes.raw)!.className).toContain('btn-primary')
    expect(button(streamText.modes.guided)!.className).toContain('disabled')
    expect(root.textContent).toContain(streamText.keptAs(streamText.keptReasons.device))
    await type(root.querySelector('textarea')!, '-f v4l2 -i /dev/video1')
    expect(source(1)).toBe('-f v4l2 -i /dev/video1')
  })

  it('does not say that options without an input work', async () => {
    store.edit(draft => writeSourceText(draft, 1, 'source', 'rtsp://192.168.1.21/stream1'))
    await open('Webcam')
    expect(root.querySelector('.cf-kept')?.textContent).toBe(streamText.keptNoInput)
    expect(root.textContent).toContain(streamText.noInput)
  })

  it('keeps options it cannot show as fields, and starts over with guided setup only when asked', async () => {
    store.edit(draft => writeSourceText(draft, 1, 'source', '-re -i http://a/video.cgi -i http://a/audio.cgi'))
    await open('Webcam')
    expect(root.textContent).toContain(streamText.keptAs(streamText.keptReasons.severalInputs))
    await act(() => button(streamText.startOver)!.click())
    expect(document.activeElement?.textContent).toBe(streamText.cancel)
    await act(() => button(streamText.cancel)!.click())
    expect(root.textContent).not.toContain(streamText.confirmStartOver)
    expect(document.activeElement).toBe(button(streamText.startOver))
    await act(() => button(streamText.startOver)!.click())
    await act(() => root.querySelectorAll<HTMLButtonElement>('.cf-address .cf-confirm button')[1].click())
    // The options stay until the new address is complete; SAVE waits for it.
    expect(source(1)).toBe('-re -i http://a/video.cgi -i http://a/audio.cgi')
    expect(store.problems.value.map(problem => problem.code)).toEqual(['field'])
    await type(field(`${cameraTabText.streamAddress}: ${streamText.host}`), '192.168.1.40')
    expect(source(1)).toBe('-rtsp_transport tcp -i rtsp://192.168.1.40')
    expect(store.problems.value).toEqual([])
  })

  it('keeps the new address, unfinished, while the user looks at another tab', async () => {
    store.edit(draft => writeSourceText(draft, 1, 'source', '-re -i http://a/video.cgi -i http://a/audio.cgi'))
    await open('Webcam')
    await act(() => button(streamText.startOver)!.click())
    await act(() => root.querySelectorAll<HTMLButtonElement>('.cf-address .cf-confirm button')[1].click())
    await choose(root.querySelector<HTMLSelectElement>('select[id$="-scheme"]')!, 'http')
    await type(field(`${cameraTabText.streamAddress}: ${streamText.path}`), '/video.mjpg')
    await open(editorText.tabs.video)
    await open(editorText.tabs.camera)
    expect(field(`${cameraTabText.streamAddress}: ${streamText.path}`).value).toBe('/video.mjpg')
    expect(store.problems.value).toHaveLength(1)
    // Going back to the options as they are gives the new address up.
    await act(() => button(streamText.modes.raw)!.click())
    expect(store.problems.value).toEqual([])
    expect(root.querySelector('textarea')!.value).toBe('-re -i http://a/video.cgi -i http://a/audio.cgi')
  })

  it('takes a small stream for a camera without a main one, whatever is filled in first', async () => {
    store.edit(draft => writeSourceText(draft, 0, 'source', undefined))
    await open('Front Door')
    await act(() => root.querySelector<HTMLInputElement>('input[role="switch"]')!.click())
    const part = (name: string): HTMLInputElement => field(`${cameraTabText.smallStreamAddress}: ${name}`)
    await type(part(streamText.path), '/small')
    expect(part(streamText.path).value).toBe('/small')
    await type(part(streamText.host), '192.168.1.40')
    expect(source(0, 'subSource')).toBe('-rtsp_transport tcp -i rtsp://192.168.1.40/small')
  })

  it('adds a smaller stream at the main stream\'s address, and takes it away again', async () => {
    await open('Front Door')
    const smallSwitch = (): HTMLInputElement => root.querySelector<HTMLInputElement>('input[role="switch"]')!
    expect(smallSwitch().checked).toBe(false)
    await act(() => smallSwitch().click())
    expect(source(0, 'subSource')).toBeUndefined()
    expect(field(`${cameraTabText.smallStreamAddress}: ${streamText.host}`).value).toBe('192.168.1.21')
    await type(field(`${cameraTabText.smallStreamAddress}: ${streamText.path}`), '/stream2')
    expect(source(0, 'subSource')).toBe('-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/stream2')
    await act(() => smallSwitch().click())
    expect(JSON.stringify(store.draft.value.blocks)).toBe(JSON.stringify(CONFIG))
    // Turned on again, it has the address that was typed.
    await act(() => smallSwitch().click())
    expect(source(0, 'subSource')).toBe('-rtsp_transport tcp -i rtsp://admin:hunter2@192.168.1.21:554/stream2')
  })

  it('says what a smaller stream still needs, and keeps the switch on while another tab shows', async () => {
    await open('Front Door')
    const tab = async (name: string): Promise<void> => act(() => [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === name)!.click())
    const smallSwitch = (): HTMLInputElement => root.querySelector<HTMLInputElement>('input[role="switch"]')!
    const results = (): number => root.querySelectorAll('.cf-result').length
    expect(results()).toBe(1)
    await act(() => smallSwitch().click())
    expect(root.textContent).toContain(cameraTabText.smallStreamPath)
    // No line of what FFmpeg will be given, for an address that is not in the config.
    expect(results()).toBe(1)
    expect(store.changed.value).toBe(false)

    await tab('Motion & Doorbell')
    await tab('Camera')
    expect(smallSwitch().checked).toBe(true)
    await type(field(`${cameraTabText.smallStreamAddress}: ${streamText.path}`), '/stream2')
    expect(root.textContent).not.toContain(cameraTabText.smallStreamPath)
    expect(results()).toBe(2)
  })
})

describe('the camera model a camera was set up from', () => {
  let page: Page

  afterEach(async () => page.close())

  it('shows as a line to read, by its name in the list of camera models, and only when there is one', async () => {
    page = await mountPage([{
      platform: 'Camera-ffmpeg',
      cameras: [
        { name: 'Backyard', template: 'reolink/rlc-410w', videoConfig: { source: '-i rtsp://192.168.1.30/h264Preview_01_main' } },
        { name: 'Gone', template: 'acme/x1', videoConfig: { source: '-i rtsp://192.168.1.31/live' } },
        { name: 'Plain', videoConfig: { source: '-i rtsp://192.168.1.32/live' } },
      ],
    }])
    const line = (): string | undefined => page.root.querySelector('.cf-template-line')?.textContent ?? undefined
    await page.open('Backyard')
    await act(async () => {
      await loadCatalog()
    })
    expect(line()).toBe(cameraTabText.setUpFrom('Reolink RLC-410W'))
    expect(page.root.querySelector('.cf-template-line input')).toBeNull()
    await page.click(page.button(editorText.allCameras)!)
    await page.open('Gone')
    expect(line()).toBe(cameraTabText.setUpFrom('acme/x1'))
    await page.click(page.button(editorText.allCameras)!)
    await page.open('Plain')
    expect(line()).toBeUndefined()
  })
})
