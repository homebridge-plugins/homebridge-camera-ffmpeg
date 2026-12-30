// @vitest-environment happy-dom
import type { OnvifSession } from '../../../onvif/client.js'
import type { Page } from './harness.test.helper.js'

import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CAMERA_STATUS_PATH, ONVIF_PATHS } from '../../protocol.js'
import { cameraTabText, onvifAddText, onvifPanelText as t } from '../strings.js'
import { mountPage } from './harness.test.helper.js'

const ADDRESS = 'http://192.168.1.21/onvif/device_service'
const LINKED = {
  name: 'Front Door',
  manufacturer: 'Acme',
  videoConfig: {
    source: '-rtsp_transport tcp -i rtsp://admin:old-pw@192.168.1.21:554/old-main',
    subSource: '-rtsp_transport tcp -i rtsp://admin:old-pw@192.168.1.21:554/sub',
    stillImageSource: 'http://admin:old-pw@192.168.1.21/snap.jpg',
  },
  onvif: { address: ADDRESS, username: 'admin', password: 'old-pw', profile: 'Profile_1', subProfile: 'Profile_2', events: true },
}
// The classic form leaves `events: false` in the block of every camera it saves.
const PLAIN = { name: 'Driveway', videoConfig: { source: '-rtsp_transport tcp -i rtsp://viewer:pw@192.168.1.22:554/sub' }, onvif: { events: false } }
const CONFIG = [{ platform: 'Camera-ffmpeg', cameras: [LINKED, PLAIN] }]

const SESSION: OnvifSession = {
  auth: 'digest',
  device: { manufacturer: 'Hikvision', model: 'DS-2CD2143G2-I', firmwareVersion: 'V5.7.3', serialNumber: 'DS-1', hardwareId: '88' },
  services: { media: true, media2: false, events: true },
  profiles: [
    { token: 'Profile_1', name: 'mainStream', video: { codec: 'H264', width: 2688, height: 1520 } },
    { token: 'Profile_2', name: 'subStream', video: { codec: 'H264', width: 640, height: 480 } },
  ],
}
const STREAMS = { Profile_1: 'rtsp://192.168.1.21:554/main', Profile_2: 'rtsp://192.168.1.21:554/sub' }

describe('the ONVIF panel', () => {
  let page: Page
  let requests: Array<[string, any]>

  async function open(name: string, answers: Partial<Record<string, (body: any) => unknown>> = {}, config: Array<Record<string, unknown>> = CONFIG): Promise<void> {
    requests = []
    page = await mountPage(config, (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string, body?: any) => {
        // What the running plugin wrote reaches no camera; the tests follow what does.
        if (path === '/runtime' || path === CAMERA_STATUS_PATH) {
          return answers[path]?.(body) ?? {}
        }
        requests.push([path, body])
        const answer = answers[path] ?? {
          [ONVIF_PATHS.check]: () => ({ ok: true, address: `http://${body.host}/onvif/device_service` }),
          [ONVIF_PATHS.connect]: () => ({ ok: true, session: SESSION, eventTopics: [] }),
          [ONVIF_PATHS.addresses]: (asked: any) => ({ ok: true, streams: Object.fromEntries(asked.profiles.map((token: string) => [token, STREAMS[token as keyof typeof STREAMS]])), ...(asked.snapshot && { snapshot: 'http://192.168.1.21/ISAPI/Streaming/channels/101/picture' }) }),
        }[path]
        return answer?.(body) ?? {}
      })
    })
    await page.open(name)
  }
  async function settle(): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
  const panel = (): HTMLElement => page.root.querySelector<HTMLElement>('.cf-onvif-panel')!
  const inPanel = (label: string): HTMLInputElement => panel().querySelector<HTMLInputElement>(`#${CSS.escape([...panel().querySelectorAll('label')].find(item => item.textContent === label)!.htmlFor)}`)!

  afterEach(async () => page.close())

  it('shows the link, refreshes from the camera, and applies only what the user accepts', async () => {
    await open('Front Door')
    expect(panel().textContent).toContain(t.linked)
    expect(panel().textContent).toContain('Acme \u00B7 192.168.1.21')
    expect(panel().textContent).toContain(t.profilesHint)
    await page.click(page.button(t.refresh)!)
    await settle()
    expect(requests.map(([path, body]) => [path, body.username, body.password])).toEqual([
      [ONVIF_PATHS.connect, 'admin', 'old-pw'],
      [ONVIF_PATHS.addresses, 'admin', 'old-pw'],
    ])
    // The differences, with the passwords hidden.
    const changes = panel().querySelector('.cf-onvif-changes')!.textContent!
    expect(changes).toContain('rtsp://admin:\u2022\u2022\u2022\u2022\u2022\u2022@192.168.1.21:554/main')
    expect(changes).not.toContain('old-pw')
    // Only the details the settings fill in otherwise: the empty ones already follow the camera.
    expect([...panel().querySelectorAll('.cf-onvif-change-label')].map(item => item.textContent)).toEqual(['Stream address:', 'Picture address:', 'Manufacturer:'])
    expect(changes).toContain(`Acme \u2192 Hikvision ${t.fromCamera}`)
    expect(page.store.changed.value).toBe(false)
    await page.click(page.button(t.apply)!)
    // The manufacturer is emptied, not written: the Home app goes on following the camera.
    expect(page.camera()).not.toHaveProperty('manufacturer')
    expect(page.camera()).not.toHaveProperty('firmwareRevision')
    expect(page.videoConfig()).toEqual({
      ...LINKED.videoConfig,
      source: '-rtsp_transport tcp -i rtsp://admin:old-pw@192.168.1.21:554/main',
      stillImageSource: 'http://admin:old-pw@192.168.1.21/ISAPI/Streaming/channels/101/picture',
    })
    expect(panel().textContent).toContain(t.matches)

    // With the camera's profiles read, the streams are chosen among them.
    const main = page.field(t.mainProfile) as unknown as HTMLSelectElement
    expect([...main.options].map(option => option.textContent)).toEqual(['mainStream (Profile_1)', 'subStream (Profile_2)'])
    await page.choose(main, 'Profile_2')
    expect((page.camera().onvif as Record<string, unknown>).profile).toBe('Profile_2')
    expect(panel().querySelector('.cf-onvif-changes')!.textContent).toContain('rtsp://admin:\u2022\u2022\u2022\u2022\u2022\u2022@192.168.1.21:554/sub')
    await page.click(page.button(t.keep)!)
    expect(page.videoConfig().source).toBe('-rtsp_transport tcp -i rtsp://admin:old-pw@192.168.1.21:554/main')
  })

  it.each([
    ['http://192.168.1.99/ISAPI/Streaming/channels/101/picture', 'http://192.168.1.21/ISAPI/Streaming/channels/101/picture'],
    ['-f mjpeg -i http://admin:old-pw@192.168.1.99/ISAPI/Streaming/channels/101/picture', '-f mjpeg -i http://admin:old-pw@192.168.1.21/ISAPI/Streaming/channels/101/picture'],
    // The camera's own already, whatever signs in to it and whether the port is written.
    ['http://admin:old-pw@192.168.1.21:80/ISAPI/Streaming/channels/101/picture', undefined],
    // From the video, or from something else FFmpeg reads.
    ['-rtsp_transport tcp -i rtsp://192.168.1.99/main', undefined],
    [undefined, undefined],
  ])('offers the camera\'s picture address in place of %s', async (stillImageSource, offered) => {
    const videoConfig = { source: `-rtsp_transport tcp -i rtsp://admin:old-pw@192.168.1.21:554/main`, ...(stillImageSource && { stillImageSource }) }
    await open('Front Door', {}, [{ platform: 'Camera-ffmpeg', cameras: [{ name: 'Front Door', videoConfig, onvif: { address: ADDRESS, username: 'admin', password: 'old-pw', profile: 'Profile_1' } }] }])
    await page.click(page.button(t.refresh)!)
    await settle()
    expect([...panel().querySelectorAll('.cf-onvif-change-label')].map(item => item.textContent)).toEqual(offered ? ['Picture address:'] : [])
    expect(panel().textContent).not.toContain('old-pw')
    if (offered) {
      await page.click(page.button(t.apply)!)
      expect(page.videoConfig()).toEqual({ ...videoConfig, stillImageSource: offered })
    }
  })

  it('offers to put a new ONVIF password in the stream addresses that have the old one', async () => {
    await open('Front Door')
    expect(panel().textContent).not.toContain(t.passwordOffer)
    await page.type(page.field(t.password), 'new-pw')
    expect((page.camera().onvif as Record<string, unknown>).password).toBe('new-pw')
    expect(page.videoConfig().source).toContain('old-pw')
    expect(panel().textContent).toContain(t.passwordOffer)
    await page.click(page.button(t.passwordUpdate)!)
    expect(page.videoConfig()).toEqual({
      source: '-rtsp_transport tcp -i rtsp://admin:new-pw@192.168.1.21:554/old-main',
      subSource: '-rtsp_transport tcp -i rtsp://admin:new-pw@192.168.1.21:554/sub',
      stillImageSource: 'http://admin:new-pw@192.168.1.21/snap.jpg',
    })
    expect(panel().textContent).not.toContain(t.passwordOffer)
  })

  it('unlinks only after the user says so, and leaves the stream addresses', async () => {
    await open('Front Door')
    page.store.setPending(0, 'motion.onvif.hold', { text: 'x', problem: 'x', label: 'x' })
    await page.click(page.button(t.unlink)!)
    expect(panel().textContent).toContain(t.unlinkConfirm)
    expect(document.activeElement?.textContent).toBe(t.cancel)
    await page.click(page.button(t.cancel)!)
    expect(page.camera().onvif).toEqual(LINKED.onvif)
    expect(document.activeElement).toBe(page.button(t.unlink))
    await page.click(page.button(t.unlink)!)
    await page.click([...panel().querySelectorAll<HTMLElement>('.cf-onvif-offer button')].find(item => item.textContent === t.unlink)!)
    expect(page.camera().onvif).toBeUndefined()
    expect(page.camera().videoConfig).toEqual(LINKED.videoConfig)
    // The fields of the link went with it, and what they held back.
    expect(page.store.problems.value).toEqual([])
    expect(panel().textContent).toContain(t.link)
  })

  it('holds an address that is empty or none, so that only Unlink unlinks', async () => {
    await open('Front Door')
    for (const [text, problem] of [['', t.addressMissing], ['192.168.1.50', t.addressWrong]] as const) {
      await page.type(page.field(t.address), text)
      expect(panel().textContent).toContain(problem)
      expect(panel().textContent).toContain(t.linked)
      expect([...page.store.pending.value.values()].map(held => held.label)).toEqual([t.address])
      expect(page.camera().onvif).toEqual(LINKED.onvif)
    }
    await page.type(page.field(t.address), ' http://192.168.1.50/onvif/device_service ')
    expect(page.store.problems.value).toEqual([])
    expect(page.camera().onvif).toEqual({ ...LINKED.onvif, address: 'http://192.168.1.50/onvif/device_service' })
  })

  it.each([
    ['the same camera', '192.168.1.21', { deviceId: 'urn:uuid:1', events: true, motion: { hold: 20 }, doorbell: { topics: [] } }],
    ['another camera', '192.168.1.50', {}],
  ])('keeps the events chosen when %s is linked again', async (_, host, kept) => {
    const chosen = { deviceId: 'urn:uuid:1', events: true, motion: { hold: 20 }, doorbell: { topics: [] } }
    await open('Front Door', {}, [{ platform: 'Camera-ffmpeg', cameras: [{ ...LINKED, onvif: { ...LINKED.onvif, ...chosen } }] }])
    await page.click(page.button(t.unlink)!)
    await page.click([...panel().querySelectorAll<HTMLElement>('.cf-onvif-offer button')][0]!)
    expect(page.camera()).not.toHaveProperty('onvif')
    await page.click(page.button(t.link)!)
    await page.type(inPanel(onvifAddText.host), host)
    await page.click(page.button(t.linkGo)!)
    await settle()
    expect(page.camera().onvif).toMatchObject({ address: `http://${host}/onvif/device_service`, username: 'admin', ...kept })
    expect(Object.keys(page.camera().onvif as object).sort()).toEqual(['address', 'password', 'username', 'profile', 'subProfile', ...Object.keys(kept)].sort())
  })

  it('keeps the events of a camera whose link lost its address', async () => {
    const onvif = { username: 'admin', password: 'x', profile: 'P9', events: true, motion: { end: 'timer' } }
    await open('Front Door', {}, [{ platform: 'Camera-ffmpeg', cameras: [{ ...LINKED, onvif }] }])
    await page.click(page.button(t.link)!)
    await page.click(page.button(t.linkGo)!)
    await settle()
    expect(page.camera().onvif).toEqual({ address: ADDRESS, username: 'admin', password: 'old-pw', profile: 'Profile_1', subProfile: 'Profile_2', events: true, motion: { end: 'timer' } })
  })

  it('links a camera from its own address, to the profile its stream already reads', async () => {
    await open('Driveway')
    expect(panel().textContent).toContain(t.notLinkedHint)
    await page.click(page.button(t.link)!)
    expect(inPanel(onvifAddText.host).value).toBe('192.168.1.22')
    expect(inPanel(onvifAddText.username).value).toBe('viewer')
    expect(inPanel(onvifAddText.password).value).toBe('pw')
    await page.click(page.button(t.linkGo)!)
    await settle()
    expect(requests.map(([path]) => path)).toEqual([ONVIF_PATHS.check, ONVIF_PATHS.connect, ONVIF_PATHS.addresses])
    expect(requests[2]![1].profiles).toEqual(['Profile_1', 'Profile_2'])
    // The stream reads Profile_2's address, and the empty details follow the camera: nothing differs.
    expect(page.camera(1).onvif).toEqual({ address: 'http://192.168.1.22/onvif/device_service', username: 'viewer', password: 'pw', profile: 'Profile_2' })
    expect([...panel().querySelectorAll('.cf-onvif-change-label')]).toEqual([])
    expect(page.videoConfig(1)).toEqual(PLAIN.videoConfig)
    expect(panel().textContent).toContain(t.linked)
    // The empty fields show what the camera reports, as the Home app will.
    await page.click(page.button(cameraTabText.homeApp)!)
    expect(page.field(cameraTabText.manufacturer).placeholder).toBe('Hikvision')
    expect(page.field(cameraTabText.firmwareRevision).placeholder).toBe('5.7.3')
    expect(page.camera(1)).not.toHaveProperty('manufacturer')
  })

  it('shows what the running plugin heard from a camera whose details are left empty, at its link only', async () => {
    const followed = Object.fromEntries(Object.entries(LINKED).filter(([key]) => key !== 'manufacturer'))
    const heard = { manufacturer: 'Hikvision', model: 'DS-2CD2143G2-I', serialNumber: 'DS-1', firmwareRevision: '5.7.3' }
    const asked: Array<string> = []
    page = await mountPage([{ platform: 'Camera-ffmpeg', cameras: [followed] }], (homebridge) => {
      vi.spyOn(homebridge, 'request').mockImplementation(async (path: string) => {
        asked.push(path)
        return path === '/runtime' ? { pluginVersion: '4.5.0', restartPending: false, cameraDetails: { 'Front Door': { address: ADDRESS, details: heard, heardAt: '2026-12-21T08:00:00.000Z' } } } : {}
      })
    })
    await page.open('Front Door')
    await settle()
    // Named as the camera reported itself, and nothing reached the camera.
    expect(panel().textContent).toContain('Hikvision DS-2CD2143G2-I \u00B7 192.168.1.21')
    expect(asked).toEqual([CAMERA_STATUS_PATH, '/runtime'])
    await page.click(page.button(cameraTabText.homeApp)!)
    expect(page.field(cameraTabText.manufacturer).placeholder).toBe('Hikvision')
    expect(page.field(cameraTabText.serialNumber).placeholder).toBe('DS-1')
    // Linked to another address, the plugin heard nothing of it: the defaults.
    await page.type(inPanel(t.address), 'http://192.168.1.99/onvif/device_service')
    expect(page.field(cameraTabText.manufacturer).placeholder).toBe('Homebridge')
    expect(page.field(cameraTabText.serialNumber).placeholder).toBe('SerialNumber')
  })

  it('writes no link when the user cancels while it is read', async () => {
    let answer!: (value: unknown) => void
    await open('Driveway', {
      [ONVIF_PATHS.connect]: async () => new Promise((resolve) => {
        answer = resolve
      }),
    })
    await page.click(page.button(t.link)!)
    await page.click(page.button(t.linkGo)!)
    await settle()
    expect(panel().textContent).toContain(t.linking)
    await page.click(page.button(t.cancel)!)
    await act(async () => answer({ ok: true, session: SESSION, eventTopics: [] }))
    await settle()
    expect(page.camera(1)).toEqual(PLAIN)
    expect(page.store.changed.value).toBe(false)
  })

  it('says why a link failed, without the password', async () => {
    await open('Driveway', { [ONVIF_PATHS.connect]: () => ({ ok: false, error: { kind: 'auth', message: 'The camera refused the user name or password.' } }) })
    await page.click(page.button(t.link)!)
    await page.click(page.button(t.linkGo)!)
    await settle()
    expect(panel().querySelector('[role="alert"]')!.textContent).toBe(onvifAddText.rejected)
    expect(page.camera(1)).toEqual(PLAIN)
  })

  it('has the Home app follow the camera\'s details, and takes the snapshot address from the camera', async () => {
    await open('Front Door')
    await page.click(page.button(cameraTabText.homeApp)!)
    expect(page.field(cameraTabText.manufacturer).value).toBe('Acme')
    expect(page.field(cameraTabText.manufacturer).placeholder).toBe('Homebridge')
    await page.click(page.button(t.useCameraDetails)!)
    await settle()
    // Emptied, so that a firmware update shows without editing anything; the fields show what the camera reports.
    expect(page.camera()).not.toHaveProperty('manufacturer')
    expect(page.field(cameraTabText.manufacturer).value).toBe('')
    expect(page.field(cameraTabText.manufacturer).placeholder).toBe('Hikvision')
    expect(page.field(cameraTabText.model).placeholder).toBe('DS-2CD2143G2-I')
    expect(page.field(cameraTabText.serialNumber).placeholder).toBe('DS-1')
    expect(page.field(cameraTabText.firmwareRevision).placeholder).toBe('5.7.3')
    expect(page.root.querySelector('.cf-actions [role="status"]')!.textContent).toBe(t.followsCamera)
    expect(page.videoConfig()).toEqual(LINKED.videoConfig)
    await page.tab('Snapshots')
    await page.click(page.button(t.useCameraAddress)!)
    await settle()
    expect(requests.at(-1)![1]).toMatchObject({ profiles: ['Profile_1'], snapshot: 'Profile_1' })
    // Plain: the plugin signs in with the camera's ONVIF user name and password, as the note says.
    expect(page.videoConfig().stillImageSource).toBe('http://192.168.1.21/ISAPI/Streaming/channels/101/picture')
    expect(page.root.querySelector('.cf-actions [role="status"]')!.textContent).toBe(t.snapshotSignIn)
  })

  it('offers a linked camera\'s small stream for the smaller stream it has none of yet', async () => {
    const camera = { ...LINKED, videoConfig: { source: LINKED.videoConfig.source }, onvif: { ...LINKED.onvif, subProfile: undefined } }
    await open('Front Door', {}, [{ platform: 'Camera-ffmpeg', cameras: [JSON.parse(JSON.stringify(camera)), PLAIN] }])
    expect(page.button(t.useSmallStream)).toBeUndefined()
    await page.click(page.field(cameraTabText.smallStream))
    await page.click(page.button(t.useSmallStream)!)
    await settle()
    expect(requests.at(-1)![1]).toMatchObject({ profiles: ['Profile_2'] })
    expect(page.videoConfig().subSource).toBe('-rtsp_transport tcp -i rtsp://admin:old-pw@192.168.1.21:554/sub')
    expect(page.camera().onvif).toMatchObject({ profile: 'Profile_1', subProfile: 'Profile_2' })
    expect(page.button(t.useSmallStream)).toBeUndefined()
    await page.close()

    // One profile only: there is no smaller stream to offer.
    await open('Front Door', { [ONVIF_PATHS.connect]: () => ({ ok: true, session: { ...SESSION, profiles: SESSION.profiles.slice(0, 1) }, eventTopics: [] }) }, [{ platform: 'Camera-ffmpeg', cameras: [JSON.parse(JSON.stringify(camera))] }])
    await page.click(page.field(cameraTabText.smallStream))
    await page.click(page.button(t.useSmallStream)!)
    await settle()
    expect(panel().parentElement!.textContent).toContain(t.noSmallStream)
    expect(page.store.changed.value).toBe(false)
  })

  it('writes no snapshot address its readers could take for another host than the camera\'s', async () => {
    await open('Front Door', {
      [ONVIF_PATHS.addresses]: (asked: any) => ({ ok: true, streams: Object.fromEntries(asked.profiles.map((token: string) => [token, STREAMS[token as keyof typeof STREAMS]])), snapshot: 'http://192.168.1.21\\@evil.invalid/picture' }),
    })
    await page.tab('Snapshots')
    const before = page.videoConfig().stillImageSource
    await page.click(page.button(t.useCameraAddress)!)
    await settle()
    expect(page.videoConfig().stillImageSource).toBe(before)
    expect(page.root.querySelector('.cf-actions [role="status"]')!.textContent).toBe(t.unusableSnapshot)
  })
})
