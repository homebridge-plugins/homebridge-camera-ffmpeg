// The settings page mounted on a mock Homebridge UI, with helpers to work it as a user would.
import type { Store } from '../store.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { vi } from 'vitest'

import { cameraList } from '../../../config/patch.js'
import { App } from '../App.js'
import { forgetFacts } from '../facts.js'
import { connectHost } from '../host.js'
import { createStore } from '../store.js'

export interface Page {
  homebridge: MockHomebridgePluginUi
  root: HTMLElement
  store: Store
  button: (label: string) => HTMLElement | undefined
  /** The field with this aria-label, or the one this label names. */
  field: (label: string) => HTMLInputElement
  type: (input: HTMLInputElement | HTMLTextAreaElement, value: string) => Promise<void>
  choose: (select: HTMLSelectElement, value: string) => Promise<void>
  click: (element: HTMLElement) => Promise<void>
  camera: (index?: number) => Record<string, unknown>
  videoConfig: (index?: number) => Record<string, unknown>
  open: (name: string) => Promise<void>
  tab: (name: string) => Promise<void>
  close: () => Promise<void>
}

/** Mounts the page with fake timers on a config; close it after the test. */
export async function mountPage(config: Array<Record<string, unknown>>, setup?: (homebridge: MockHomebridgePluginUi) => void): Promise<Page> {
  vi.useFakeTimers()
  sessionStorage.clear()
  forgetFacts()
  const homebridge = new MockHomebridgePluginUi()
  homebridge.mockPluginConfig = structuredClone(config) as never
  setup?.(homebridge)
  document.body.innerHTML = '<div id="root"></div>'
  const root = document.getElementById('root')!
  let store!: Store
  await act(async () => {
    const host = connectHost(homebridge)
    store = createStore(host)
    render(<App store={store} host={host} />, root)
    await vi.advanceTimersByTimeAsync(0)
  })
  const button = (label: string): HTMLElement | undefined =>
    [...root.querySelectorAll<HTMLElement>('button, [role="tab"], label.btn')].find(candidate => candidate.textContent?.trim() === label)
  const page: Page = {
    homebridge,
    root,
    store,
    button,
    field: label => root.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)
      ?? root.querySelector<HTMLInputElement>(`#${CSS.escape([...root.querySelectorAll('label')].find(item => item.textContent === label)!.htmlFor)}`)!,
    type: async (input, value) => act(() => {
      input.dispatchEvent(new FocusEvent('focus'))
      input.value = value
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      input.dispatchEvent(new FocusEvent('blur'))
    }),
    choose: async (select, value) => act(() => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }),
    click: async element => act(() => element.click()),
    camera: (index = 0) => cameraList(store.draft.value)[index] as Record<string, unknown>,
    videoConfig: (index = 0) => (page.camera(index).videoConfig ?? {}) as Record<string, unknown>,
    open: async name => act(async () => button(name)!.click()),
    tab: async name => act(async () => button(name)!.click()),
    close: async () => {
      await act(async () => render(null, root))
      store.stop()
      vi.useRealTimers()
    },
  }
  return page
}
