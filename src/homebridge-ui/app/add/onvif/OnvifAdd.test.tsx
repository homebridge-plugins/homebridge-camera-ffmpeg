// @vitest-environment happy-dom
import type { DiscoveredDevice, OnvifProfile, OnvifSession } from '../../../../onvif/client.js'
import type { Page } from '../../editor/harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ONVIF_EVENT, ONVIF_PATHS } from '../../../protocol.js'
import { loadCatalog } from '../../catalog/load.js'
import { mountPage } from '../../editor/harness.test.helper.js'
import { addText, cameraTabText, catalogText, modelText, onvifAddText as t, text } from '../../strings.js'

const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig: { source: '-i rtsp://192.168.1.21/stream1' } }] }]
const PASSWORD = 'S3ntinel-pw'

const H264_MAIN: OnvifProfile = { token: 'Profile_1', name: 'Profile_1', video: { codec: 'H264', width: 1920, height: 1080, fps: 25, kbps: 4096 }, audio: { codec: 'AAC', sampleRate: 16000 } }
const H264_SUB: OnvifProfile = { token: 'Profile_2', name: 'Profile_2', video: { codec: 'H264', width: 640, height: 360, fps: 15, kbps: 512 }, audio: { codec: 'AAC', sampleRate: 16000 } }
const H265_MAIN: OnvifProfile = { token: 'Profile_3', name: 'Profile_3', video: { codec: 'H265', width: 2560, height: 1440, fps: 25, kbps: 6144 }, audio: { codec: 'AAC', sampleRate: 16000 } }
const H265_SUB: OnvifProfile = { token: 'Profile_4', name: 'Profile_4', video: { codec: 'H265', width: 640, height: 360, fps: 15, kbps: 512 } }

function session(profiles: Array<OnvifProfile>, extra: Partial<OnvifSession> = {}): OnvifSession {
  return {
    auth: 'ws-security',
    clockOffsetMs: -1000,
    device: { manufacturer: 'Reolink', model: 'RLC-410W', firmwareVersion: 'v3.0.0', serialNumber: '00112233', hardwareId: 'IPC_51516M5M' },
    services: { media: true, media2: true, events: true },
    profiles,
    ...extra,
  }
}

const FOUND: DiscoveredDevice = { id: 'urn:uuid:reolink', address: 'http://192.168.1.24:8000/onvif/device_service', addresses: ['http://192.168.1.24:8000/onvif/device_service'], host: '192.168.1.24', name: 'Reolink', hardware: 'RLC-410W' }
const ADDED: DiscoveredDevice = { id: 'urn:uuid:ipcam', address: 'http://192.168.1.21/onvif/device_service', addresses: ['http://192.168.1.21/onvif/device_service'], host: '192.168.1.21', name: 'IP Camera' }

type Answer = (body: any) => unknown

describe('adding a camera through ONVIF', () => {
  beforeAll(async () => {
    // The page fetches the list of camera models when it first needs it; here it is already there.
    await loadCatalog()
  })

  let page: Page
  let requests: Array<[string, any]>
  let answers: Record<string, Answer>
  let finishSearch: (answer: unknown) => void

  async function settle(): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  async function open(options: { docker?: boolean } = {}): Promise<void> {
    requests = []
    page = await mountPage(CONFIG, (homebridge) => {
      homebridge.serverEnv.env.runningInDocker = options.docker === true
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: unknown) => {
        requests.push([path, body])
        if (path === ONVIF_PATHS.search) {
          return await new Promise((resolve) => {
            finishSearch = resolve
          })
        }
        return answers[path]?.(body) ?? {}
      })
    })
    await page.click(page.button(text.addCamera)!)
    await page.click(page.button(t.routeButton)!)
    await settle()
  }

  function found(device: DiscoveredDevice): void {
    const ticket = requests.find(([path]) => path === ONVIF_PATHS.search)![1].ticket
    act(() => {
      page.homebridge.dispatchEvent(new MessageEvent(ONVIF_EVENT, { data: { ticket, t: 'found', device } }))
    })
  }

  async function signIn(username: string, password: string): Promise<void> {
    await page.type(page.field(t.username), username)
    await page.type(page.field(t.password), password)
    await page.click(page.button(t.continue)!)
    await settle()
  }

  const radio = (label: string): HTMLInputElement => [...page.root.querySelectorAll('label')].find(item => item.textContent?.startsWith(label))!.querySelector('input')!
  const checkbox = (label: string): HTMLInputElement => page.field(label)

  afterEach(async () => page.close())

  it('finds the camera, signs in, takes its H.264 streams and adds it last, with the onvif block', async () => {
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H264_MAIN, H264_SUB, H265_MAIN]), eventTopics: ['RuleEngine/CellMotionDetector/Motion', 'RuleEngine/MyRuleDetector/Visitor'] }),
      [ONVIF_PATHS.addresses]: () => ({ ok: true, streams: { Profile_1: 'rtsp://192.168.1.24:554/h264Preview_01_main', Profile_2: 'rtsp://192.168.1.24:554/h264Preview_01_sub' }, snapshot: 'http://192.168.1.24/cgi-bin/api.cgi?cmd=Snap&channel=0' }),
    }
    await open()
    // S07: the search starts by itself, and cameras show as they answer.
    expect(page.root.textContent).toContain(t.searching)
    found(FOUND)
    found(ADDED)
    expect(page.root.textContent).toContain('Reolink RLC-410W')
    await act(async () => finishSearch({ ok: true, devices: [FOUND, ADDED], interfaces: 1 }))
    await settle()
    expect(page.root.textContent).toContain(t.foundCount(2))
    const rows = [...page.root.querySelectorAll('.cf-onvif-device')]
    expect(rows.map(row => row.textContent)).toEqual([
      `Reolink RLC-410W192.168.1.24${FOUND.address}`,
      `IP Camera${t.alreadyAdded}192.168.1.21${ADDED.address}`,
    ])
    expect(page.root.textContent).toContain(t.notListed)

    // S09: the steps show as the server says them.
    await page.click(rows[0] as HTMLElement)
    expect(page.root.textContent).toContain('Reolink RLC-410W \u00B7 192.168.1.24')
    expect(page.field(t.username).placeholder).toBe(t.usernamePlaceholder)
    expect(page.field(t.password).type).toBe('password')
    await signIn('admin', PASSWORD)
    const connect = requests.find(([path]) => path === ONVIF_PATHS.connect)![1]
    expect(connect).toEqual({ ticket: expect.any(String), address: FOUND.address, username: 'admin', password: PASSWORD })

    // S10: H.264 chosen for both streams; the H.265 one says what it costs.
    expect(page.root.textContent).toContain(t.mainTitle)
    expect(radio('Profile_1').checked).toBe(true)
    expect(page.root.textContent).toContain('H.264 \u00B7 1920 \u00D7 1080 \u00B7 25 fps \u00B7 4096 kbit/s')
    expect(page.root.textContent).toContain('AAC \u00B7 16 kHz')
    expect([...page.root.querySelectorAll('.cf-choice')].filter(card => card.textContent?.includes(t.h265Note)).map(card => card.textContent?.slice(0, 9))).toEqual(['Profile_3', 'Profile_3'])
    const small = [...page.root.querySelectorAll<HTMLInputElement>('fieldset')[1]!.querySelectorAll('input')]
    expect(small.map(input => input.checked)).toEqual([true, false, false])
    expect(checkbox(t.useSnapshot).checked).toBe(true)
    expect(page.store.changed.value).toBe(false)
    await page.click(page.button(t.continue)!)
    await settle()
    expect(requests.find(([path]) => path === ONVIF_PATHS.addresses)![1]).toEqual({ address: FOUND.address, username: 'admin', password: PASSWORD, profiles: ['Profile_1', 'Profile_2'], snapshot: 'Profile_1' })

    // S11: named after the camera, with what it offers turned on.
    expect(page.field(t.name).value).toBe('Reolink RLC-410W')
    expect(checkbox(t.sound).checked).toBe(true)
    expect(checkbox(t.motion).checked).toBe(true)
    expect(checkbox(t.doorbell).checked).toBe(true)
    expect(checkbox(t.recording).checked).toBe(false)
    expect(page.root.querySelector<HTMLInputElement>('input[name="cf-preview-mode"]:checked')!.value).toBe('camera')
    expect(page.store.changed.value).toBe(false)
    await page.click(page.button(addText.add)!)
    expect(JSON.stringify(page.store.draft.value.blocks[0])).toBe(JSON.stringify({
      ...CONFIG[0],
      // Not the camera's manufacturer, model, serial number or firmware: left empty, the Home app follows the camera.
      cameras: [...CONFIG[0].cameras, {
        name: 'Reolink RLC-410W',
        motion: true,
        doorbell: true,
        videoConfig: {
          source: `-rtsp_transport tcp -i rtsp://admin:${PASSWORD}@192.168.1.24:554/h264Preview_01_main`,
          subSource: `-rtsp_transport tcp -i rtsp://admin:${PASSWORD}@192.168.1.24:554/h264Preview_01_sub`,
          stillImageSource: 'http://192.168.1.24/cgi-bin/api.cgi?cmd=Snap&channel=0',
          audio: true,
        },
        onvif: { address: FOUND.address, username: 'admin', password: PASSWORD, deviceId: FOUND.id, profile: 'Profile_1', subProfile: 'Profile_2', events: true },
        template: 'reolink/rlc-410w',
      }],
    }))
    // The editor has the new camera open.
    expect(page.field(cameraTabText.name).value).toBe('Reolink RLC-410W')
    // Its empty details show what the camera reported, as the Home app will.
    await page.click(page.button(cameraTabText.homeApp)!)
    expect(page.field(cameraTabText.manufacturer).value).toBe('')
    expect(page.field(cameraTabText.manufacturer).placeholder).toBe('Reolink')
    expect(page.field(cameraTabText.serialNumber).placeholder).toBe('00112233')
    expect(page.field(cameraTabText.firmwareRevision).placeholder).toBe('3.0.0')
  })

  it('says why nothing answered, and checks a typed address instead', async () => {
    answers = {
      [ONVIF_PATHS.check]: ({ host }) => host === '192.168.1.50' ? { ok: true, address: 'http://192.168.1.50:8000/onvif/device_service' } : { ok: false, error: { kind: 'timeout', message: 'x' } },
      [ONVIF_PATHS.connect]: () => ({ ok: false, error: { kind: 'auth', message: 'The camera refused the user name or password.' } }),
    }
    await open({ docker: true })
    await act(async () => finishSearch({ ok: true, devices: [], interfaces: 2 }))
    await settle()
    // S08.
    expect(page.root.textContent).toContain(t.noneTitle)
    for (const reason of [...t.noneReasons, t.docker]) {
      expect(page.root.textContent).toContain(reason)
    }
    expect(page.button(t.checkAddress)!.className).toContain('btn-primary')
    await page.type(page.field(t.host), '192.168.1.51')
    await page.click(page.button(t.checkAddress)!)
    await settle()
    expect(page.root.textContent).toContain(t.noAnswer('192.168.1.51'))
    await page.type(page.field(t.host), 'http://192.168.1.50/')
    await page.click(page.button(t.checkAddress)!)
    expect(page.root.textContent).toContain(t.hostWrong)
    await page.type(page.field(t.host), '192.168.1.50')
    await page.type(page.field(t.port), '8000')
    await page.click(page.button(t.checkAddress)!)
    await settle()
    expect(requests.filter(([path]) => path === ONVIF_PATHS.check).map(([, body]) => body)).toEqual([{ host: '192.168.1.51' }, { host: '192.168.1.50', port: 8000 }])
    expect(page.root.textContent).toContain(`${t.unnamed} \u00B7 192.168.1.50`)

    // A refused password is said under the password.
    await signIn('admin', 'wrong')
    expect(page.root.querySelector('[role="alert"]')!.textContent).toBe(t.rejected)
    expect(page.field(t.password).getAttribute('aria-describedby')).toBeTruthy()
    // BACK keeps what was found.
    await page.click(page.button(t.back)!)
    expect(page.root.textContent).toContain(t.noneTitle)
    expect(requests.filter(([path]) => path === ONVIF_PATHS.search)).toHaveLength(1)
  })

  it('says how far off the camera\'s clock is before going on', async () => {
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H264_MAIN], { clockOffsetMs: (2 * 60 + 13) * 60_000 }), eventTopics: [] }),
    }
    await open()
    found(FOUND)
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    // The search still running is stopped.
    expect(requests.at(-1)).toEqual([ONVIF_PATHS.stopSearch, undefined])
    await signIn('admin', PASSWORD)
    expect(page.root.textContent).toContain(t.clock('2 h 13 min'))
    for (const step of Object.values(t.progress)) {
      expect(page.root.textContent).toContain(step[1])
    }
    await page.click(page.button(t.continue)!)
    expect(requests.filter(([path]) => path === ONVIF_PATHS.connect)).toHaveLength(1)
    // One stream: nothing to choose for the small one.
    expect(page.root.textContent).toContain(t.oneStream)
    expect(page.root.textContent).not.toContain(t.smallTitle)
  })

  it('states what an H.265-only camera means, and previews what HomeKit gets', async () => {
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H265_MAIN, H265_SUB], { services: { media: false, media2: true, events: false } }), eventTopics: [] }),
      [ONVIF_PATHS.addresses]: () => ({ ok: true, streams: { Profile_3: 'rtsp://10.0.0.5:554/main', Profile_4: 'rtsp://10.0.0.5:554/sub' } }),
    }
    await open()
    // The answer came from another address than the one the camera gives for its service.
    found({ ...FOUND, host: '192.168.1.99' })
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await signIn('', '')
    expect(requests.find(([path]) => path === ONVIF_PATHS.connect)![1]).toEqual({ ticket: expect.any(String), address: FOUND.address })
    expect(page.root.textContent).toContain(t.onlyH265)
    expect(page.root.textContent).not.toContain(t.h265Note)
    expect(radio('Profile_3').checked).toBe(true)
    await page.click(page.button(t.continue)!)
    await settle()
    expect(page.root.textContent).toContain(t.previewH265)
    expect(page.root.textContent).not.toContain(t.copy)
    expect(page.root.textContent).toContain(t.givenHost('10.0.0.5', '192.168.1.24'))
    expect(page.root.textContent).toContain(t.noSnapshot)
    expect(page.root.querySelector<HTMLInputElement>('input[name="cf-preview-mode"]:checked')!.value).toBe('homekit')
    // Without an event service there is no motion from the camera; recording needs a trigger.
    expect(page.root.textContent).not.toContain(t.motion)
    expect(checkbox(t.recording).disabled).toBe(true)
    await page.click(page.button(addText.add)!)
    expect(page.camera(1)).toEqual({
      name: 'Reolink RLC-410W',
      videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.24:554/main', subSource: '-rtsp_transport tcp -i rtsp://192.168.1.24:554/sub', audio: true },
      onvif: { address: FOUND.address, deviceId: FOUND.id, profile: 'Profile_3', subProfile: 'Profile_4' },
      template: 'reolink/rlc-410w',
    })
  })

  it('takes from the camera\'s model what ONVIF does not give, and keeps ONVIF\'s addresses', async () => {
    const doorbird = { manufacturer: 'DoorBird', model: 'D2101V', firmwareVersion: '', serialNumber: '', hardwareId: '' }
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H264_MAIN], { device: doorbird }), eventTopics: ['RuleEngine/CellMotionDetector/Motion'] }),
      [ONVIF_PATHS.addresses]: () => ({ ok: true, streams: { Profile_1: 'rtsp://192.168.1.24:554/mpeg/media.amp' } }),
    }
    await open()
    found(FOUND)
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await signIn('admin', PASSWORD)
    await page.click(page.button(t.continue)!)
    await settle()
    // The camera's events have no doorbell; its model is a doorbell.
    expect(page.root.querySelector('.cf-onvif-known')?.textContent).toBe(`${modelText.known(`DoorBird ${modelText.anyModel}`)}${catalogText.hints.doorbirdUser}`)
    expect(checkbox(t.doorbell).checked).toBe(true)
    await page.click(page.button(addText.add)!)
    expect(page.camera(1)).toEqual({
      name: 'DoorBird D2101V',
      motion: true,
      doorbell: true,
      videoConfig: { source: `-rtsp_transport tcp -i rtsp://admin:${PASSWORD}@192.168.1.24:554/mpeg/media.amp`, audio: true },
      onvif: { address: FOUND.address, username: 'admin', password: PASSWORD, deviceId: FOUND.id, profile: 'Profile_1', events: true },
      template: 'doorbird/generic',
    })
  })

  it('takes no stream or snapshot address its readers could take for another host than the camera\'s', async () => {
    let streams: Record<string, string> = { Profile_1: 'rtsp://192.168.1.24\\@evil.invalid:554/live' }
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H264_MAIN], { device: { manufacturer: 'Acme', model: 'X1', firmwareVersion: '', serialNumber: '', hardwareId: '' } }), eventTopics: [] }),
      [ONVIF_PATHS.addresses]: () => ({ ok: true, streams, snapshot: 'http://192.168.1.24\\@evil.invalid/snap.jpg' }),
    }
    await open()
    found(FOUND)
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await signIn('', '')
    await page.click(page.button(t.continue)!)
    await settle()
    expect(page.root.querySelector('[role="alert"]')!.textContent).toContain(t.unusableStream)
    expect(page.button(addText.add)).toBeUndefined()
    // A usable stream, with the same snapshot address: the camera is added without that address.
    streams = { Profile_1: 'rtsp://192.168.1.24:554/live' }
    await page.click(page.button(t.continue)!)
    await settle()
    await page.click(page.button(addText.add)!)
    expect(page.camera(1)).toMatchObject({ videoConfig: { source: '-rtsp_transport tcp -i rtsp://192.168.1.24:554/live' } })
    expect(page.camera(1).videoConfig).not.toHaveProperty('stillImageSource')
  })

  it('adds a camera whose model the catalogue does not have as ONVIF gives it', async () => {
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H264_MAIN], { device: { manufacturer: 'Acme', model: 'X1', firmwareVersion: '', serialNumber: '', hardwareId: '' } }), eventTopics: [] }),
      [ONVIF_PATHS.addresses]: () => ({ ok: true, streams: { Profile_1: 'rtsp://192.168.1.24:554/live' } }),
    }
    await open()
    found(FOUND)
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await signIn('', '')
    await page.click(page.button(t.continue)!)
    await settle()
    expect(page.root.querySelector('.cf-onvif-known')).toBeNull()
    expect(checkbox(t.doorbell).checked).toBe(false)
    await page.click(page.button(addText.add)!)
    expect(page.camera(1)).not.toHaveProperty('template')
  })

  it('recommends passing H.264 through, and does so when that is ticked', async () => {
    answers = {
      [ONVIF_PATHS.connect]: () => ({ ok: true, session: session([H264_MAIN]), eventTopics: [] }),
      [ONVIF_PATHS.addresses]: () => ({ ok: true, streams: { Profile_1: 'rtsp://192.168.1.24:554/live' } }),
    }
    await open()
    found(FOUND)
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await signIn('', '')
    await page.click(page.button(t.continue)!)
    await settle()
    expect(page.root.textContent).toContain(t.copyHint)
    expect(checkbox(t.copy).checked).toBe(false)
    await page.click(checkbox(t.copy))
    await page.click(page.button(addText.add)!)
    expect(page.camera(1).videoConfig).toEqual({ source: '-rtsp_transport tcp -i rtsp://192.168.1.24:554/live', audio: true, vcodec: 'copy' })
  })

  it('drops an answer that comes after the user went back', async () => {
    let signedIn!: (answer: unknown) => void
    let read!: (answer: unknown) => void
    answers = {
      [ONVIF_PATHS.connect]: async () => new Promise((resolve) => {
        signedIn = resolve
      }),
      [ONVIF_PATHS.addresses]: async () => new Promise((resolve) => {
        read = resolve
      }),
    }
    await open()
    found(FOUND)
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await signIn('admin', PASSWORD)
    await page.click(page.button(t.back)!)
    await act(async () => signedIn({ ok: true, session: session([H264_MAIN, H264_SUB]), eventTopics: [] }))
    await settle()
    expect(page.root.textContent).toContain(t.notListed)
    expect(page.root.textContent).not.toContain(t.mainTitle)

    // The same while the stream addresses are read.
    await page.click(page.root.querySelector<HTMLElement>('.cf-onvif-device')!)
    await page.click(page.button(t.continue)!)
    await act(async () => signedIn({ ok: true, session: session([H264_MAIN, H264_SUB]), eventTopics: [] }))
    await settle()
    expect(page.root.textContent).toContain(t.mainTitle)
    await page.click(page.button(t.continue)!)
    await page.click(page.button(t.back)!)
    await act(async () => read({ ok: true, streams: { Profile_1: 'rtsp://192.168.1.24/main', Profile_2: 'rtsp://192.168.1.24/sub' } }))
    await settle()
    expect(page.root.textContent).toContain(t.accountHint)
    expect(page.root.textContent).not.toContain(t.sound)
    expect(page.store.changed.value).toBe(false)
  })

  it('says when the page\'s server is not running', async () => {
    await open()
    await act(async () => finishSearch(undefined))
    await settle()
    expect(page.root.textContent).toContain(t.noServer)
  })
})
