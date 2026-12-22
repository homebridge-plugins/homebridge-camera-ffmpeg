// @vitest-environment happy-dom
import type { ComponentProps } from 'preact'

import type { PreviewEvent } from '../protocol.js'
import type { SoundContext } from './player/audio.js'
import type { PlayerOptions } from './player/client.js'
import type { FromWorker, ToWorker } from './player/workerProtocol.js'
import type { PreviewCamera } from './PreviewPanel.js'

import { MockHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.mock'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PREVIEW_EVENT, PREVIEW_PATHS } from '../protocol.js'
import { connectHost } from './host.js'
import { previewedConfig, PreviewPanel } from './PreviewPanel.js'
import { previewText } from './strings.js'

class FakeWorker extends EventTarget {
  postMessage(message: ToWorker): void {
    if (message.t === 'init') {
      queueMicrotask(() => this.reply({ t: 'ready', sound: [] }))
    }
  }

  reply(message: FromWorker): void {
    this.dispatchEvent(new MessageEvent('message', { data: message }))
  }

  terminate(): void {}
}

describe('the preview panel', () => {
  let homebridge: MockHomebridgePluginUi
  let root: HTMLElement
  let requests: Array<[string, unknown]>
  let worker: FakeWorker
  const host = () => connectHost(homebridge)
  let connected: ReturnType<typeof host>

  const camera: PreviewCamera = { name: 'Garage', videoConfig: { source: '-i rtsp://cam/live' } }

  async function show(shown: PreviewCamera = camera, soundCheck?: { count: number, mode: 'homekit' | 'camera' }, more: PlayerOptions = {}, extra: Pick<ComponentProps<typeof PreviewPanel>, 'failureActions' | 'restart' | 'chooseStream' | 'passedThrough' | 'streamCheck' | 'onReport' | 'onBitrate'> = {}): Promise<void> {
    await act(async () => render(
      <PreviewPanel
        host={connected}
        camera={shown}
        soundCheck={soundCheck}
        {...extra}
        playerOptions={{
          sound: { createContext: () => ({ state: 'suspended', resume: async () => {}, suspend: async () => {}, close: async () => {} }) as unknown as SoundContext },
          players: async () => [{ name: 'browser', stream: 'h264', decoder: 'wasm', probe: async () => true }],
          createWorker: () => {
            worker = new FakeWorker()
            return worker as unknown as Worker
          },
          ...more,
        }}
      />,
      root,
    ))
  }

  const button = (label: string): HTMLButtonElement | undefined =>
    [...root.querySelectorAll('button')].find(candidate => candidate.textContent === label || candidate.getAttribute('aria-label') === label)

  const message = (): string => root.querySelector('.cf-preview-message')?.textContent ?? ''

  async function send(event: PreviewEvent extends infer E ? E extends unknown ? Omit<E, 'id'> : never : never): Promise<void> {
    await act(async () => {
      homebridge.dispatchEvent(new MessageEvent(PREVIEW_EVENT, { data: { id: 'p1', ...event } }))
    })
  }

  async function play(): Promise<void> {
    await act(async () => {
      button('Start Preview')!.click()
    })
    await vi.waitFor(() => expect(requests.some(([path]) => path === PREVIEW_PATHS.start)).toBe(true))
    await send({ t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: 'AAAB' })
    await act(async () => {
      worker.reply({ t: 'frame', n: 1, bitmap: { width: 16, height: 9, close: () => {} } as unknown as ImageBitmap, width: 1280, height: 720 })
    })
  }

  beforeEach(() => {
    homebridge = new MockHomebridgePluginUi()
    requests = []
    vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
      requests.push([path, body])
      return path === PREVIEW_PATHS.start
        ? { id: 'p1', limitSeconds: 60, maxSeconds: 300, video: { vcodec: 'libx264', width: 0, height: 0, fps: 0, bitrate: 0 } }
        : { running: true, remainingSeconds: 58 }
    })
    connected = host()
    document.body.innerHTML = '<div id="root"></div>'
    root = document.getElementById('root')!
  })

  afterEach(async () => {
    await act(async () => render(null, root))
  })

  it('connects to nothing until START PREVIEW', async () => {
    await show()
    expect(message()).toContain('Opens one connection to the camera for up to 60 seconds.')
    expect(requests).toEqual([])
    // There is nothing to say about a preview that has not run.
    expect(root.querySelector('.cf-stats')).toBeNull()
    await play()
    expect(root.querySelectorAll('dd')).toHaveLength(7)
  })

  it('folds its options away on a phone, behind a button', async () => {
    await show()
    const fold = button(previewText.options)!
    // The style sheet hides both on a phone while the class is there, and the button elsewhere.
    const folded = (): Array<boolean> => [...root.querySelectorAll('.cf-preview-options, .cf-snapshot')].map(part => part.parentElement!.classList.contains('cf-preview-folded'))
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(folded()).toEqual([true, true])
    await act(() => fold.click())
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(folded()).toEqual([false, false])
  })

  it('says it is connecting, and plays with the player\'s name and time left', async () => {
    await show()
    await act(async () => {
      button('Start Preview')!.click()
    })
    await vi.waitFor(() => expect(message()).toContain('Connecting to the camera… 0 s'))
    // The seconds are not read out each time they change.
    expect(root.querySelector('[role="status"] .cf-preview-seconds')?.getAttribute('aria-hidden')).toBe('true')
    expect(button('Cancel')).toBeDefined()
    expect(root.querySelector('[role="status"]')).not.toBeNull()
    expect(requests[0]).toEqual([PREVIEW_PATHS.start, { videoConfig: camera.videoConfig, mode: 'homekit', simulate: 'phone', stream: 'h264', sound: [] }])
    await send({ t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: 'AAAB' })
    await act(async () => {
      worker.reply({ t: 'frame', n: 1, bitmap: { width: 16, height: 9, close: () => {} } as unknown as ImageBitmap, width: 1280, height: 720 })
    })
    expect(root.querySelector('.cf-chip-live')?.textContent).toBe('Live1:00')
    expect(root.textContent).toContain('Browser decoder')
    expect(button('Stop')).toBeDefined()
    expect(button('Play 60 seconds longer')).toBeDefined()
  })

  it('asks for the device and mode chosen', async () => {
    await show()
    await act(async () => {
      const select = root.querySelector('select')!
      select.value = 'watch'
      select.dispatchEvent(new Event('change'))
    })
    await act(async () => {
      button('Start Preview')!.click()
    })
    await vi.waitFor(() => expect(requests.find(([path]) => path === PREVIEW_PATHS.start)?.[1], JSON.stringify(requests)).toMatchObject({ simulate: 'watch', mode: 'homekit' }))
    await act(async () => {
      root.querySelector<HTMLInputElement>('input[value="camera"]')!.click()
    })
    // A different preview: it starts again with the new choice.
    await vi.waitFor(() => expect(requests.filter(([path]) => path === PREVIEW_PATHS.start).at(-1)?.[1]).toMatchObject({ mode: 'camera' }))
    expect(root.querySelector('select')!.disabled).toBe(true)
  })

  it('says when the time was up, and starts again', async () => {
    await show()
    await play()
    await send({ t: 'end', reason: 'limit' })
    expect(message()).toBe('Preview stopped after 60 seconds.Start Again')
    expect(root.querySelector('.cf-preview-dim')).not.toBeNull()
    await act(async () => {
      button('Start Again')!.click()
    })
    await vi.waitFor(() => expect(requests.filter(([path]) => path === PREVIEW_PATHS.start)).toHaveLength(2))
  })

  it('says why it failed, with FFmpeg\'s line and output', async () => {
    await show()
    await play()
    await send({ t: 'end', reason: 'failed', failure: { kind: 'auth', line: 'method DESCRIBE failed: 401 Unauthorized', output: ['Input #0', 'method DESCRIBE failed: 401 Unauthorized'] } })
    const failed = root.querySelector('[role="alert"]')!
    expect(failed.querySelector('.cf-preview-title')?.textContent).toBe('The camera rejected the user name or password.')
    expect(failed.querySelector('code')?.textContent).toBe('method DESCRIBE failed: 401 Unauthorized')
    expect(root.querySelector('.cf-preview-output')).toBeNull()
    await act(async () => {
      button('Show FFmpeg Output')!.click()
    })
    expect(root.querySelector('.cf-preview-output')?.textContent).toBe('Input #0\nmethod DESCRIBE failed: 401 Unauthorized')
    expect(button('Try Again')).toBeDefined()
    expect(button('Copy')).toBeDefined()
  })

  it('offers other things to try under a failure, and starts again with the camera as it is then', async () => {
    const offer = <button type="button">Try Another Address</button>
    await show(camera, undefined, {}, { failureActions: offer, restart: 0 })
    await play()
    await send({ t: 'end', reason: 'failed', failure: { kind: 'auth', output: [] } })
    expect(root.querySelector('[role="alert"] .cf-preview-alternatives')?.textContent).toBe('Try Another Address')
    await show({ ...camera, videoConfig: { source: '-i rtsp://cam/other' } }, undefined, {}, { failureActions: offer, restart: 1 })
    await vi.waitFor(() => expect(requests.filter(([path]) => path === PREVIEW_PATHS.start)).toHaveLength(2))
    expect(requests.filter(([path]) => path === PREVIEW_PATHS.start)[1][1]).toMatchObject({ videoConfig: { source: '-i rtsp://cam/other' } })
  })

  it('stops when the camera\'s settings change, and offers to start again', async () => {
    await show()
    await play()
    await show({ ...camera, videoConfig: { source: '-i rtsp://cam/other' } })
    expect(message()).toBe('Settings changed.Restart Preview')
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.stop, { id: 'p1' }])
    await act(async () => {
      button('Restart Preview')!.click()
    })
    await vi.waitFor(() => expect(requests.filter(([path]) => path === PREVIEW_PATHS.start).at(-1)?.[1]).toMatchObject({ videoConfig: { source: '-i rtsp://cam/other' } }))
  })

  it('stops the preview when it goes away', async () => {
    await show()
    await play()
    await act(async () => {
      render(null, root)
    })
    expect(requests.at(-1)).toEqual([PREVIEW_PATHS.stop, { id: 'p1' }])
  })

  it('shows how loud the sound is while it is off, and turns it on with a click', async () => {
    await show()
    await play()
    expect(root.querySelector('[role="meter"]')).toBeNull()
    await send({ t: 'sound-format', format: { codec: 'pcm', sampleRate: 16000, channels: 1 } })
    const meter = root.querySelector('[role="meter"]')!
    expect(meter.getAttribute('aria-valuetext')).toBe('\u221260 dB')
    await act(async () => {
      worker.reply({ t: 'audio', samples: new Float32Array(160).fill(0.125), sampleRate: 16000 })
    })
    expect(meter.getAttribute('aria-valuenow')).toBe('-18')
    expect(root.querySelector('.cf-meter-number')?.textContent).toBe('\u221218 dB')
    expect(button('Turn sound on')).toBeDefined()
    await act(async () => {
      button('Turn sound on')!.click()
    })
    expect(button('Turn sound off')).toBeDefined()
    await act(async () => {
      worker.reply({ t: 'error', what: 'sound', message: 'Decoder closed' })
    })
    expect(root.querySelector('.cf-sound')?.textContent).toBe('The sound could not be played.')
  })

  it('starts for a sound check, and moves the focus to the sound meter once there is sound', async () => {
    await show()
    expect(requests).toEqual([])
    await show(camera, { count: 1, mode: 'camera' })
    await vi.waitFor(() => expect(requests.find(([path]) => path === PREVIEW_PATHS.start)?.[1]).toMatchObject({ mode: 'camera' }))
    await send({ t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: 'AAAB' })
    await act(async () => {
      worker.reply({ t: 'frame', n: 1, bitmap: { width: 16, height: 9, close: () => {} } as unknown as ImageBitmap, width: 1280, height: 720 })
    })
    await send({ t: 'sound-format', format: { codec: 'pcm', sampleRate: 16000, channels: 1 } })
    expect(document.activeElement).toBe(root.querySelector('[role="meter"]'))
  })

  it('says why it shows the Compatibility view, and what that view is for', async () => {
    await show(camera, undefined, {
      players: async () => [
        { name: 'browser', stream: 'h264', decoder: 'wasm', probe: async () => true },
        { name: 'compat', stream: 'jpeg', fallbackOnly: true, probe: async () => true },
      ],
      decodeJpeg: async () => ({ image: {} as CanvasImageSource, width: 640, height: 360, close: () => {} }),
      // The decoder loads for H.264, and has none for H.265.
      createWorker: () => {
        worker = new FakeWorker()
        if (requests.length > 0) {
          worker.postMessage = message => message.t === 'init' && queueMicrotask(() => worker.reply({ t: 'failed', message: 'This decoder cannot decode H.265.' }))
        }
        return worker as unknown as Worker
      },
    })
    await act(async () => {
      button('Start Preview')!.click()
    })
    await vi.waitFor(() => expect(requests.some(([path]) => path === PREVIEW_PATHS.start)).toBe(true))
    await send({ t: 'end', reason: 'failed', failure: { kind: 'h265', output: [] } })
    await vi.waitFor(() => expect(requests.filter(([path]) => path === PREVIEW_PATHS.start)).toHaveLength(2))
    expect(requests.at(-1)![1]).toMatchObject({ stream: 'jpeg', sound: [] })
    await send({ t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: 'AAAB' })
    await vi.waitFor(() => expect(root.querySelector('.cf-chip-live')).not.toBeNull())
    const notice = root.querySelector('.cf-preview-compat')!
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toBe('No decoder for the camera\'s H.265 video could be loaded, so you are seeing a compatibility view (10 pictures a second). The statistics are from the real encoder. Why?')
    expect(root.querySelector('.cf-preview-bottom')!.textContent).toContain('Compatibility view')
    // The Homebridge UI no longer serves the decoders to a page open this long.
    const now = vi.spyOn(Date, 'now').mockReturnValue(performance.timeOrigin + 31 * 60_000)
    await act(async () => {
      button('Why?')!.click()
    })
    expect(notice.textContent).toContain(`(10 pictures a second). ${previewText.compat.openLong} The statistics`)
    now.mockRestore()
    await act(async () => {
      button('Why?')!.click()
    })
    expect(notice.textContent).not.toContain(previewText.compat.openLong)
    await act(async () => {
      button('Why?')!.click()
    })
    expect(button('Why?')!.getAttribute('aria-expanded')).toBe('true')
    expect(notice.textContent).toContain('Compatibility view is only used when no decoder for the camera\'s video can be loaded in this browser')
    await act(async () => {
      button('Stop')!.click()
    })
    expect(root.querySelector('.cf-preview-compat')).toBeNull()
  })

  it('plays the Built-in player in its own element, in place of the canvas', async () => {
    class Source extends EventTarget {
      static isTypeSupported = () => true
      readyState = 'closed'
      open(): void {
        this.readyState = 'open'
        this.dispatchEvent(new Event('sourceopen'))
      }
    }
    await show(camera, undefined, {
      players: async () => [{ name: 'builtin', stream: 'fmp4', probe: async () => true }],
      mse: {
        route: async () => 'blob-url',
        MediaSource: Source as unknown as typeof MediaSource,
        createObjectURL: (source) => {
          queueMicrotask(() => (source as unknown as Source).open())
          return 'blob:preview'
        },
        revokeObjectURL: () => {},
      },
    })
    const video = root.querySelector('video')!
    const canvas = root.querySelector('canvas')!
    expect(video.hidden).toBe(true)
    expect(canvas.hidden).toBe(false)
    await act(async () => {
      button('Start Preview')!.click()
    })
    await vi.waitFor(() => expect(requests.some(([path]) => path === PREVIEW_PATHS.start)).toBe(true))
    expect(requests.find(([path]) => path === PREVIEW_PATHS.start)![1]).toMatchObject({ stream: 'fmp4', sound: [] })
    expect(video.hidden).toBe(false)
    expect(canvas.hidden).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.getAttribute('aria-label')).toBe('Garage')
  })

  it('shows the figures the server sends', async () => {
    await show()
    await play()
    await send({ t: 'stats', stats: { firstPictureMs: 1800, dropped: 0, sent: 3, progress: { dropFrames: 0, continuing: true } } })
    const figures = Object.fromEntries([...root.querySelectorAll('.cf-stat')].map(row => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]))
    expect(figures).toMatchObject({ 'First picture': '1.8 s', 'Dropped': '0 frames', 'Player': expect.stringMatching(/^Browser decoder · 1 fps · \d+ ms delay$/) })
  })
  describe('a camera with a small stream', () => {
    const both: PreviewCamera = { name: 'Garage', videoConfig: { source: '-i rtsp://cam/main', subSource: '-i rtsp://cam/sub', mapvideo: '0:1', mapaudio: '0:2', audio: true } }
    const starts = (): Array<Record<string, unknown>> => requests.filter(([path]) => path === PREVIEW_PATHS.start).map(([, body]) => body as Record<string, unknown>)
    const streamSelect = (): HTMLSelectElement | undefined => [...root.querySelectorAll('label.cf-select')].find(label => label.textContent?.startsWith('Stream'))?.querySelector('select') ?? undefined

    it('reads the small stream in place of the main one, without the main one\'s tracks', () => {
      expect(previewedConfig(both.videoConfig, 'subSource')).toEqual({
        videoConfig: { source: '-i rtsp://cam/sub', subSource: '-i rtsp://cam/sub', audio: true },
        address: '-i rtsp://cam/sub',
      })
      expect(previewedConfig(both.videoConfig, 'source')).toEqual({ videoConfig: both.videoConfig, address: '-i rtsp://cam/main' })
      expect(previewedConfig({ source: '-i a' }, 'subSource')).toEqual({ videoConfig: { source: '-i a' }, address: '-i a' })
    })

    it('offers it for Camera stream only where asked, and shows it as it is', async () => {
      await show(both)
      expect(streamSelect()).toBeUndefined()
      await show(both, undefined, {}, { chooseStream: true })
      expect(streamSelect()!.disabled).toBe(true)
      await act(async () => {
        root.querySelector<HTMLInputElement>('input[value="camera"]')!.click()
      })
      expect(streamSelect()!.disabled).toBe(false)
      await act(async () => {
        streamSelect()!.value = 'subSource'
        streamSelect()!.dispatchEvent(new Event('change'))
      })
      await act(async () => {
        button('Start Preview')!.click()
      })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      expect(starts()[0]).toMatchObject({ mode: 'camera', videoConfig: { source: '-i rtsp://cam/sub', subSource: '-i rtsp://cam/sub', audio: true } })
      expect(starts()[0]!.videoConfig).not.toHaveProperty('mapvideo')
      // What HomeKit gets is the main stream's, whatever the choice for the camera's own stream.
      await act(async () => {
        root.querySelector<HTMLInputElement>('input[value="homekit"]')!.click()
      })
      await vi.waitFor(() => expect(starts()).toHaveLength(2))
      expect(starts()[1]).toMatchObject({ mode: 'homekit', videoConfig: both.videoConfig })
    })

    it('shows the streams as they are for a camera in the newer form, whose video HomeKit gets so', async () => {
      const simulate = (): HTMLSelectElement => [...root.querySelectorAll('label.cf-select')].find(label => label.textContent?.startsWith('Simulate'))!.querySelector('select')!
      await show(both, undefined, {}, { chooseStream: true, passedThrough: true })
      expect(root.querySelector<HTMLInputElement>('input[value="homekit"]')!.checked).toBe(true)
      expect(simulate().disabled).toBe(true)
      expect(streamSelect()!.disabled).toBe(false)
      await act(async () => {
        button('Start Preview')!.click()
      })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      expect(starts()[0]).toMatchObject({ mode: 'camera', videoConfig: both.videoConfig })
      await act(async () => {
        streamSelect()!.value = 'subSource'
        streamSelect()!.dispatchEvent(new Event('change'))
      })
      await vi.waitFor(() => expect(starts()).toHaveLength(2))
      expect(starts()[1]).toMatchObject({ mode: 'camera', videoConfig: { source: '-i rtsp://cam/sub' } })
      // It already shows the stream asked for.
      await show(both, undefined, {}, { chooseStream: true, passedThrough: true, streamCheck: { count: 1, stream: 'subSource' } })
      expect(starts()).toHaveLength(2)
      // Back in the standard form, what it shows is no longer what HomeKit gets.
      await show(both, undefined, {}, { chooseStream: true })
      expect(message()).toContain('Settings changed.')
      expect(simulate().disabled).toBe(false)
    })

    it('says what it found, and the bitrate it measured, for the address it read', async () => {
      const onReport = vi.fn()
      const onBitrate = vi.fn()
      await show(both, undefined, {}, { chooseStream: true, onReport, onBitrate })
      await show(both, undefined, {}, { chooseStream: true, onReport, onBitrate, streamCheck: { count: 1, stream: 'subSource' } })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      expect(starts()[0]).toMatchObject({ mode: 'camera', videoConfig: { source: '-i rtsp://cam/sub' } })
      const report = {
        inputFormats: ['rtsp'],
        streams: [
          { direction: 'input', file: 0, stream: 0, kind: 'video', codec: 'hevc', width: 640, height: 360, fps: 15 },
          { direction: 'output', file: 0, stream: 0, kind: 'video', codec: 'hevc', width: 640, height: 360, fps: 15 },
        ],
        mappings: [{ input: { file: 0, stream: 0 }, output: { file: 0, stream: 0 }, copy: true }],
      } as const
      await send({ t: 'stats', stats: { report: structuredClone(report) as never, dropped: 0, sent: 3, progress: { bitrate: 171.6, outTimeUs: 3_000_000, continuing: true } } })
      expect(onReport).toHaveBeenLastCalledWith(expect.objectContaining({ inputFormats: ['rtsp'] }), '-i rtsp://cam/sub')
      expect(onBitrate).not.toHaveBeenCalled()
      await send({ t: 'stats', stats: { report: structuredClone(report) as never, dropped: 0, sent: 90, progress: { bitrate: 179.2, outTimeUs: 6_000_000, continuing: true } } })
      expect(onBitrate).toHaveBeenLastCalledWith('-i rtsp://cam/sub', 180)
    })

    it('checks the sound of the main stream, whatever stream was chosen', async () => {
      await show(both, undefined, {}, { chooseStream: true })
      await act(async () => {
        root.querySelector<HTMLInputElement>('input[value="camera"]')!.click()
      })
      await act(async () => {
        streamSelect()!.value = 'subSource'
        streamSelect()!.dispatchEvent(new Event('change'))
      })
      await show(both, { count: 1, mode: 'camera' }, {}, { chooseStream: true })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      expect(starts()[0]).toMatchObject({ mode: 'camera', videoConfig: both.videoConfig })
      expect(streamSelect()!.value).toBe('source')
    })

    it('says nothing of a preview it replaced under the stream it reads now', async () => {
      let next = 0
      vi.mocked(homebridge.request).mockImplementation(async (path: string, body?: unknown) => {
        requests.push([path, body])
        return path === PREVIEW_PATHS.start
          ? { id: `p${++next}`, limitSeconds: 60, maxSeconds: 300, video: { vcodec: 'copy', width: 0, height: 0, fps: 0, bitrate: 0 } }
          : { running: true, remainingSeconds: 58 }
      })
      const onReport = vi.fn()
      const onBitrate = vi.fn()
      await show(both, undefined, {}, { chooseStream: true, onReport, onBitrate })
      await show(both, undefined, {}, { chooseStream: true, onReport, onBitrate, streamCheck: { count: 1, stream: 'subSource' } })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      await show(both, undefined, {}, { chooseStream: true, onReport, onBitrate, streamCheck: { count: 2, stream: 'source' } })
      await vi.waitFor(() => expect(starts()).toHaveLength(2))
      await act(async () => {
        await Promise.resolve()
      })
      // The small stream's preview, p1, says something late: it is not the main stream's.
      const late = { inputFormats: ['rtsp'], streams: [{ direction: 'input', file: 0, stream: 0, kind: 'video', codec: 'hevc', width: 640, height: 360, fps: 15 }, { direction: 'output', file: 0, stream: 0, kind: 'video', codec: 'hevc' }], mappings: [{ input: { file: 0, stream: 0 }, output: { file: 0, stream: 0 }, copy: true }] }
      await act(async () => {
        homebridge.dispatchEvent(new MessageEvent(PREVIEW_EVENT, { data: { id: 'p1', t: 'stats', stats: { report: late, dropped: 0, sent: 9, progress: { bitrate: 180, outTimeUs: 9_000_000, continuing: true } } } }))
      })
      expect(onReport).not.toHaveBeenCalled()
      expect(onBitrate).not.toHaveBeenCalled()
    })

    it('does not take a check asked for another camera before it was shown', async () => {
      await show(both, undefined, {}, { chooseStream: true, streamCheck: { count: 4, stream: 'subSource' } })
      await act(async () => {
        await Promise.resolve()
      })
      expect(starts()).toEqual([])
      expect(root.querySelector<HTMLInputElement>('input[value="homekit"]')!.checked).toBe(true)
      await show(both, undefined, {}, { chooseStream: true, streamCheck: { count: 5, stream: 'subSource' } })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
    })

    it('checks a stream when asked, unless it already shows it', async () => {
      await show(both, undefined, {}, { chooseStream: true })
      await show(both, undefined, {}, { chooseStream: true, streamCheck: { count: 1, stream: 'source' } })
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      expect(starts()[0]).toMatchObject({ mode: 'camera', videoConfig: { source: '-i rtsp://cam/main' } })
      await show(both, undefined, {}, { chooseStream: true, streamCheck: { count: 2, stream: 'subSource' } })
      await vi.waitFor(() => expect(starts()).toHaveLength(2))
      expect(starts()[1]).toMatchObject({ mode: 'camera', videoConfig: { source: '-i rtsp://cam/sub' } })
      expect(streamSelect()!.value).toBe('subSource')
      // Asked again while it shows that stream: nothing starts again.
      await send({ t: 'video', n: 1, key: true, i: 0, of: 1, at: 0, data: 'AAAB' })
      await act(async () => {
        worker.reply({ t: 'frame', n: 1, bitmap: { width: 16, height: 9, close: () => {} } as unknown as ImageBitmap, width: 640, height: 360 })
      })
      await show(both, undefined, {}, { chooseStream: true, streamCheck: { count: 3, stream: 'subSource' } })
      await act(async () => {
        await Promise.resolve()
      })
      expect(starts()).toHaveLength(2)
    })
  })
})
