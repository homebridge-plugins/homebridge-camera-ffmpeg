// @vitest-environment happy-dom
import type { RuntimeFacts } from '../../../runtimeFacts.js'
import type { RuntimeAnswer } from '../../server/runtime.js'
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RUNTIME_FACTS_SCHEMA } from '../../../runtimeFacts.js'
import { MODERN_CAMERA_FORM, modernCameraShown } from '../facts.js'
import { PUSH_DELAY_MS } from '../store.js'
import { cameraTabText, editorText } from '../strings.js'
import { mountPage } from './harness.test.helper.js'

const VERSION = '4.4.0'

/** What the page's server answers when the running plugin says it can offer the newer form. */
function runtime(modernCamera: boolean): RuntimeAnswer {
  const running: RuntimeFacts = {
    schema: RUNTIME_FACTS_SCHEMA,
    writtenAt: '2026-12-18T08:00:00.000Z',
    pid: 4242,
    pluginVersion: VERSION,
    nodeVersion: 'v24.12.0',
    modernCameraSupported: modernCamera,
    ffmpeg: { path: '/usr/local/bin/ffmpeg', encoders: ['libx264'] },
  }
  return { pluginVersion: VERSION, running, restartPending: false, modernCamera }
}

function config(homekitForm: unknown): Array<Record<string, unknown>> {
  return [{
    platform: 'Camera-ffmpeg',
    cameras: [{ name: 'Front Door', homekitForm, videoConfig: { source: '-i rtsp://192.168.1.21/stream1', recording: true } }],
  }]
}

describe('the place kept for HomeKit\'s newer camera form (HKSV3, in 4.5.0)', () => {
  let page: Page | undefined
  const shut = async (): Promise<void> => {
    await page?.close()
    page = undefined
  }

  afterEach(shut)

  /** Opens the camera, lets the Video tab ask the server, and returns the title row and the Recording tab. */
  async function visit(homekitForm: unknown, modernCamera: boolean): Promise<{ page: Page, title: string, recording: string }> {
    await shut()
    page = await mountPage(config(homekitForm), (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string) => (path === '/runtime' ? runtime(modernCamera) : {}))
    })
    await page.open('Front Door')
    await page.tab(editorText.tabs.video)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await page.tab(editorText.tabs.recording)
    return {
      page,
      title: page.root.querySelector('.cf-titlebar')!.innerHTML,
      recording: page.root.querySelector('[role="tabpanel"]')!.innerHTML,
    }
  }

  it('is shut in 4.4.0', () => {
    expect(MODERN_CAMERA_FORM).toBe(false)
  })

  it('stays empty even when the running plugin says it can offer the form', async () => {
    const { page: shown, ...offered } = await visit('legacy', true)
    expect(vi.mocked(shown.homebridge.request).mock.calls.map(([path]) => path)).toContain('/runtime')
    expect(modernCameraShown()).toBe(false)
    expect(shown.root.querySelector('.cf-modern-camera')).toBeNull()
    const notOffered = await visit('legacy', false)
    // Not a single character differs from a page whose plugin cannot offer it.
    expect(offered).toEqual({ title: notOffered.title, recording: notOffered.recording })
  })

  it('opens only in a release that has the form, and only when the running plugin offers it', async () => {
    await visit('legacy', true)
    expect(modernCameraShown(true)).toBe(true)
    await visit('legacy', false)
    expect(modernCameraShown(true)).toBe(false)
  })

  it.each([['legacy'], ['modern'], ['a form from a later version'], [{ kept: ['as', 'is'] }]])(
    'keeps homekitForm %j as it was, where it was, through an edit',
    async (homekitForm) => {
      const { page } = await visit(homekitForm, true)
      // Opening and visiting tabs writes nothing.
      expect(page.store.changed.value).toBe(false)
      await page.tab(editorText.tabs.camera)
      await page.type(page.field(cameraTabText.name), 'Porch')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
      })
      const saved = (page.homebridge.mockPluginConfig as Array<{ cameras: Array<Record<string, unknown>> }>)[0].cameras[0]
      expect(Object.keys(saved)).toEqual(['name', 'homekitForm', 'videoConfig'])
      expect(saved.homekitForm).toEqual(homekitForm)
      expect(saved.name).toBe('Porch')
    },
  )
})
