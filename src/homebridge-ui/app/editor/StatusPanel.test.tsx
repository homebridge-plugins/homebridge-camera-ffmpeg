// @vitest-environment happy-dom
import type { CameraStatus } from '../../../cameraStatusTypes.js'
import type { CameraStatusAnswer } from '../../protocol.js'
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CAMERA_STATUS_PATH } from '../../protocol.js'
import { setLanguage, statusText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'
import { STATUS_POLL_MS, timeText } from './StatusPanel.js'

const CAMERA = {
  name: 'Front Door',
  motion: true,
  onvif: { address: 'http://192.168.1.21/onvif/device_service', events: true },
  videoConfig: { source: '-i rtsp://192.168.1.21/stream1', recording: true },
}
const AT = '2026-12-22T01:00:00.000Z'
const LATER = '2026-12-22T02:00:00.000Z'

describe('the camera\'s status on the Camera tab', () => {
  let page: Page
  let answer: CameraStatusAnswer
  let asked = 0

  async function open(status: CameraStatus | undefined, camera: Record<string, unknown> = CAMERA): Promise<void> {
    answer = status ? { status: { startedAt: AT, cameras: { 'Front Door': status } } } : {}
    asked = 0
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [camera] }], (homebridge) => {
      const other = homebridge.request.bind(homebridge)
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: any) => {
        if (path !== CAMERA_STATUS_PATH) {
          return other(path, body)
        }
        asked += 1
        return answer
      })
    })
    await page.open('Front Door')
    await act(async () => void await vi.advanceTimersByTimeAsync(0))
  }
  const title = (): HTMLElement | undefined => [...page.root.querySelectorAll<HTMLElement>('.cf-collapse-toggle')].find(toggle => toggle.textContent === t.title)
  const state = (): string | null | undefined => title()?.parentElement?.querySelector('.cf-tag')?.textContent
  const shown = (): Array<string> => [...page.root.querySelectorAll('.cf-status > div')].map(line => [line.querySelector('dt'), line.querySelector('dd')].map(part => part!.textContent).join(': '))

  afterEach(async () => page.close())

  it('says how each part that is on goes', async () => {
    await open({
      snapshot: { from: 'address', since: AT },
      motion: LATER,
      events: { state: 'listening', since: AT, losses: 2 },
      recordings: { recorded: 12, empty: 1, last: LATER, lastEmpty: AT },
    })
    expect(state()).toBe(t.fine)
    await page.click(title()!)
    expect(shown()).toEqual([
      `Snapshots: ${t.snapshotFrom.address}`,
      `Motion: ${t.last(timeText(LATER))}`,
      `Camera events: ${t.events.listening(timeText(AT))} Lost 2 times.`,
      `Recording: ${t.recorded(12, timeText(LATER))} ${t.empty(1, timeText(AT))}`,
    ])
  })

  it('shows on the closed section that something is wrong', async () => {
    const wrong: Array<CameraStatus> = [
      { snapshot: { from: 'video', since: AT, failing: LATER } },
      { events: { state: 'lost', since: AT, losses: 1 } },
      { recordings: { recorded: 1, empty: 1, last: AT, lastEmpty: LATER } },
      { recordings: { recorded: 0, empty: 1, lastEmpty: LATER } },
      { broken: { runs: 3, last: LATER } },
    ]
    for (const status of wrong) {
      await open(status)
      expect(state(), JSON.stringify(status)).toBe(t.look)
      await page.close()
    }
    await open({ broken: { runs: 2, last: LATER } })
    expect(state()).toBe(t.fine)
  })

  it('offers TCP for video that keeps arriving broken over UDP, and writes it', async () => {
    await open({ broken: { runs: 5, last: LATER } })
    await page.click(title()!)
    expect(page.root.textContent).toContain(t.tcpHint)
    await page.click(page.button(t.useTcp)!)
    expect(page.videoConfig().source).toBe('-rtsp_transport tcp -i rtsp://192.168.1.21/stream1')
    expect(page.root.textContent).not.toContain(t.tcpHint)
    expect(page.root.textContent).toContain(t.brokenHint)
  })

  it('leaves out what is off, and recordings in the newer form, which the home hub makes', async () => {
    await open({}, { ...CAMERA, motion: false, homekitForm: 'modern', onvif: { ...CAMERA.onvif, events: false } })
    await page.click(title()!)
    expect(shown()).toEqual([`Snapshots: ${t.noSnapshot}`])
  })

  it('asks again while the page is open, and shows nothing that is not known', async () => {
    await open(undefined)
    expect(title()).toBeUndefined()
    answer = { status: { startedAt: AT, cameras: { Yard: {} } } }
    await act(async () => void await vi.advanceTimersByTimeAsync(STATUS_POLL_MS))
    expect(title()).toBeUndefined()
    answer = { status: { startedAt: AT, cameras: { 'Front Door': {} } } }
    await act(async () => void await vi.advanceTimersByTimeAsync(STATUS_POLL_MS))
    expect(state()).toBe(t.fine)
    expect(asked).toBe(3)
    await page.tab('Snapshots')
    await act(async () => void await vi.advanceTimersByTimeAsync(3 * STATUS_POLL_MS))
    expect(asked).toBe(3)
  })
})

describe('a time', () => {
  afterEach(async () => void await setLanguage('en'))

  it('is written as the page\'s language does', async () => {
    await setLanguage('zh-TW')
    const text = timeText(new Date(2026, 11, 21, 9, 5).toISOString(), new Date(2026, 11, 22))
    // The spacing differs between ICU versions.
    expect(text).toContain('12月21日')
    expect(text).toContain('9:05')
  })

  it('comes with the day unless it is today', () => {
    const now = new Date(2026, 11, 22, 18, 0)
    expect(timeText(new Date(2026, 11, 22, 9, 5).toISOString(), now)).not.toMatch(/Dec|22/)
    expect(timeText(new Date(2026, 11, 21, 9, 5).toISOString(), now)).toMatch(/Dec 21/)
  })
})
