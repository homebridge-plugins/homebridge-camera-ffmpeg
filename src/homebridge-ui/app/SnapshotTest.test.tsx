// @vitest-environment happy-dom
import type { SnapshotTestAnswer } from '../protocol.js'
import type { PreviewCamera } from './PreviewPanel.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SNAPSHOT_TEST_PATH } from '../protocol.js'
import { connectHost } from './host.js'
import { resultLine, SnapshotTest } from './SnapshotTest.js'

describe('test Snapshot', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let requests: Array<[string, unknown]>
  let answer: (body: unknown) => Promise<SnapshotTestAnswer>
  const camera: PreviewCamera = { name: 'Front Door', videoConfig: { source: '-i rtsp://cam/live', stillImageSource: 'http://admin:secret@192.168.1.21/snap.jpg' } }

  beforeEach(() => {
    homebridge = new MockHomebridgePluginUi()
    requests = []
    vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
      requests.push([path, body])
      return answer(body)
    })
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
  })

  afterEach(async () => {
    await act(async () => render(null, root))
  })

  async function show(shown: PreviewCamera = camera): Promise<void> {
    await act(async () => render(<SnapshotTest host={connectHost(homebridge)} camera={shown} />, root))
  }

  const button = () => root.querySelector('button')!
  const status = () => root.querySelector('[role="status"]')!.textContent

  it('takes nothing until asked, then shows the picture and how it came', async () => {
    answer = async () => ({ ok: true, ms: 412, how: 'address', host: '192.168.1.21:80', image: '/9j/', type: 'image/jpeg', bytes: 151_552, width: 1920, height: 1080 })
    await show()
    expect(requests).toEqual([])
    expect(button().textContent).toBe('Test Snapshot')
    await act(async () => button().click())
    expect(requests).toEqual([[SNAPSHOT_TEST_PATH, { videoConfig: camera.videoConfig }]])
    await vi.waitFor(() => expect(root.querySelector('canvas[aria-label="The snapshot"]')).not.toBeNull())
    expect(status()).toBe('Took 0.4 s \u00B7 1920 \u00D7 1080 \u00B7 148 kB \u00B7 fetched directly from 192.168.1.21:80')
  })

  it('is busy while it runs', async () => {
    let finish!: (value: SnapshotTestAnswer) => void
    answer = () => new Promise(resolve => (finish = resolve))
    await show()
    await act(async () => button().click())
    expect(button().disabled).toBe(true)
    expect(button().textContent).toBe('Taking a snapshot…')
    await act(async () => finish({ ok: false, ms: 20_000, how: 'stream', error: 'Fetching the snapshot did not finish within 20 seconds.' }))
    await vi.waitFor(() => expect(button().disabled).toBe(false))
    expect(status()).toBe('No snapshot. Fetching the snapshot did not finish within 20 seconds.Took 20.0 s \u00B7 a frame from the video stream')
  })

  it('shows FFmpeg\'s line when it failed', async () => {
    answer = async () => ({ ok: false, ms: 900, how: 'ffmpeg', host: '192.168.1.21:80', error: 'Failed to fetch snapshot.', line: 'http://***@192.168.1.21/snap.jpg: Server returned 401 Unauthorized' })
    await show()
    await act(async () => button().click())
    await vi.waitFor(() => expect(root.querySelector('pre')).not.toBeNull())
    expect(root.querySelector('pre')?.textContent).toBe('http://***@192.168.1.21/snap.jpg: Server returned 401 Unauthorized')
    expect(status()).toContain('fetched by FFmpeg from 192.168.1.21:80')
  })

  it('forgets the last camera\'s result', async () => {
    answer = async () => ({ ok: false, ms: 900, how: 'stream', error: 'Failed to fetch snapshot.' })
    await show()
    await act(async () => button().click())
    await vi.waitFor(() => expect(status()).not.toBe(''))
    await show({ name: 'Garage', videoConfig: { source: '-i rtsp://garage/live' } })
    expect(status()).toBe('')
  })

  it('sends the camera\'s onvif block, and says how the camera was signed in to', async () => {
    const onvif = { address: 'http://192.168.1.21/onvif/device_service', username: 'admin', password: 'secret' }
    answer = async () => ({ ok: true, ms: 80, how: 'onvif', host: '192.168.1.21:80', auth: 'digest', image: '/9j/', type: 'image/jpeg', bytes: 2048, width: 640, height: 360 })
    const shown = { name: 'Front Door', videoConfig: { source: '-i rtsp://cam/live' }, onvif }
    await show(shown)
    await act(async () => button().click())
    expect(requests).toEqual([[SNAPSHOT_TEST_PATH, { videoConfig: shown.videoConfig, onvif }]])
    await vi.waitFor(() => expect(status()).not.toBe(''))
    expect(status()).toBe('Took 80 ms \u00B7 640 \u00D7 360 \u00B7 2 kB \u00B7 fetched directly from 192.168.1.21:80, the address the camera gives through ONVIF \u00B7 signed in with Digest')
  })

  it('says why the camera\'s own picture address was not used', async () => {
    answer = async () => ({ ok: true, ms: 900, how: 'ffmpeg', host: '192.168.1.21:80', handedOver: 'The snapshot address answers with a web page (Content-Type: text/html), not a JPEG.', image: '/9j/', type: 'image/jpeg', bytes: 2048 })
    await show()
    await act(async () => button().click())
    await vi.waitFor(() => expect(status()).not.toBe(''))
    expect(status()).toContain('Not the camera\'s own snapshot, so FFmpeg fetched it, as the plugin then does: The snapshot address answers with a web page')
    answer = async () => ({ ok: true, ms: 900, how: 'stream', fellBack: 'The camera gives no picture address through ONVIF.', image: '/9j/', type: 'image/jpeg', bytes: 2048 })
    await act(async () => button().click())
    await vi.waitFor(() => expect(status()).toContain('A frame of the video, as the plugin takes while the camera\'s picture address cannot be used: The camera gives no picture address through ONVIF.'))
  })

  it('writes sizes as people read them', () => {
    const base = { ok: true, ms: 50, how: 'stream', image: '', type: 'image/jpeg' } as const
    expect(resultLine({ ...base, bytes: 300 })).toBe('Took 50 ms \u00B7 1 kB \u00B7 a frame from the video stream')
    expect(resultLine({ ...base, ms: 1250, bytes: 2_621_440, width: 3840, height: 2160 })).toBe('Took 1.3 s \u00B7 3840 \u00D7 2160 \u00B7 2.5 MB \u00B7 a frame from the video stream')
  })
})
