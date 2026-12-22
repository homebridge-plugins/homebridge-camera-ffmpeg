import type { Logger } from '../logger.js'
import type { FakeSnapshotCamera } from '../snapshotServer.test.helper.js'
import type { OnvifClient } from './client.js'
import type { FakeDevice } from './fakeDevice.test.helper.js'
import type { OnvifSignIn } from './snapshotLookup.js'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CameraSnapshot } from '../cameraSnapshot.js'
import { JPEG, startSnapshotCamera } from '../snapshotServer.test.helper.js'
import { SnapshotService } from '../snapshotService.js'
import { onvifClient } from './adapter.js'
import { OnvifFailure } from './client.js'
import { MAIN_H264, startFakeDevice, SUB_H264 } from './fakeDevice.test.helper.js'
import { LOOKUP_RETRY, OnvifStartupLookup, wantsOnvifSnapshot } from './snapshotLookup.js'

const PASSWORD = 'S3ntinel-pw'

describe('which cameras ask for their snapshot address through ONVIF', () => {
  const address = 'http://192.0.2.40/onvif/device_service'

  it('those linked to ONVIF without a stillImageSource, unless the camera says to ignore it', () => {
    expect(wantsOnvifSnapshot({ onvif: { address } })).toBe(true)
    expect(wantsOnvifSnapshot({ videoConfig: { stillImageSource: ' ' }, onvif: { address, ignoreSnapshot: false } })).toBe(true)
    expect(wantsOnvifSnapshot({ onvif: { address, ignoreSnapshot: true } })).toBe(false)
    expect(wantsOnvifSnapshot({ videoConfig: { stillImageSource: 'http://192.0.2.40/snap.jpg' }, onvif: { address } })).toBe(false)
    expect(wantsOnvifSnapshot({ videoConfig: { stillImageSource: '-i rtsp://192.0.2.40/sub' }, onvif: { address } })).toBe(false)
  })

  it('not those without a link, as the block the classic form writes', () => {
    expect(wantsOnvifSnapshot({})).toBe(false)
    expect(wantsOnvifSnapshot({ onvif: { events: false } })).toBe(false)
    expect(wantsOnvifSnapshot({ onvif: { address: 'camera' } })).toBe(false)
    expect(wantsOnvifSnapshot({ onvif: 'http://192.0.2.40/onvif/device_service' })).toBe(false)
  })
})

describe('the snapshot address a camera gives through ONVIF', () => {
  let log: Logger
  let picture: FakeSnapshotCamera
  let device: FakeDevice | undefined
  const lookups: Array<OnvifStartupLookup> = []
  const services: Array<SnapshotService> = []

  beforeEach(async () => {
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    // The camera's picture, behind the same sign-in as its ONVIF service.
    picture = await startSnapshotCamera({ auth: { scheme: 'digest' }, username: 'admin', password: PASSWORD })
    picture.respond = (request, response) => {
      if (!request.url?.startsWith('/onvif/snapshot')) {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(JPEG)
    }
  })

  afterEach(async () => {
    vi.useRealTimers()
    for (const lookup of lookups.splice(0)) {
      await lookup.stop()
    }
    for (const service of services.splice(0)) {
      service.stop()
    }
    await device?.close()
    device = undefined
    await picture.close()
  })

  function camera(onvif: Record<string, unknown> = {}): { snapshots: SnapshotService, config: Record<string, unknown> } {
    const config = { name: 'Porch', videoConfig: { source: '-i rtsp://127.0.0.1:9/stream' }, onvif: { address: device?.address ?? 'http://192.0.2.40/onvif/device_service', username: 'admin', password: PASSWORD, ...onvif } }
    const snapshots = new SnapshotService({ log, cameraName: 'Porch', videoConfig: config.videoConfig, videoProcessor: '/usr/bin/false', onvif: config.onvif })
    services.push(snapshots)
    return { snapshots, config }
  }

  async function lookUp(snapshot: CameraSnapshot, config: Record<string, unknown>, client: OnvifClient = onvifClient): Promise<OnvifStartupLookup> {
    const lookup = new OnvifStartupLookup({ camera: config, client, snapshot, log })
    lookups.push(lookup)
    lookup.start()
    await vi.waitFor(() => expect((lookup as any).running).toBeDefined())
    await lookup.settled
    return lookup
  }

  it('is asked of the camera at start-up, and used once a JPEG came from it, signed in with the camera\'s ONVIF sign-in', async () => {
    device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port })
    const { snapshots, config } = camera()
    expect(snapshots.camera.available()).toBe(false)
    await lookUp(snapshots.camera, config)

    const address = `http://127.0.0.1:${picture.port}/onvif/snapshot?channel=Profile_1`
    expect(snapshots.camera.origin).toBe('onvif')
    expect(log.info).toHaveBeenCalledWith(`Taking snapshots from the camera's own snapshot address, which it gives through ONVIF: ${address}`, 'Porch')
    expect(await snapshots.handleRequest({ width: 640, height: 360 } as any)).toEqual(JPEG)
    expect(picture.requests.some(request => request.authorization?.startsWith('Digest username="admin"'))).toBe(true)
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain(PASSWORD)
    expect(device.requests.filter(request => request.operation === 'GetSnapshotUri')).toHaveLength(1)
  })

  it('is asked for the profile the camera\'s onvif block names, at the host the camera was reached at', async () => {
    device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port, reportedHost: '192.0.2.77', profiles: [MAIN_H264, SUB_H264] })
    const { snapshots, config } = camera({ profile: 'Profile_2' })
    await lookUp(snapshots.camera, config)
    expect(snapshots.camera.address).toBe(`http://127.0.0.1:${picture.port}/onvif/snapshot?channel=Profile_2`)
  })

  it('is not asked again of a camera that gives none', async () => {
    device = await startFakeDevice({ password: PASSWORD, snapshot: false })
    const { snapshots, config } = camera()
    const lookup = await lookUp(snapshots.camera, config)
    expect(snapshots.camera.origin).toBeUndefined()
    expect(log.debug).toHaveBeenCalledWith('The camera gives no snapshot address through ONVIF: snapshots come from the video.', 'Porch', undefined)
    expect((lookup as any).timer.hasRef()).toBe(false)
    expect(vi.mocked(log.debug).mock.calls.some(([message]) => String(message).includes('Trying again'))).toBe(false)
  })

  it('is not used when it answers with something that is not a JPEG, and the log says so once', async () => {
    picture.respond = (request, response) => {
      if (!request.url?.startsWith('/onvif/snapshot')) {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html>Sign in</html>')
    }
    device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port })
    const { snapshots, config } = camera()
    await lookUp(snapshots.camera, config)
    expect(snapshots.camera.origin).toBeUndefined()
    expect(log.info).toHaveBeenCalledWith('The snapshot address the camera gives through ONVIF answers with a web page, not a JPEG: snapshots come from the video.', 'Porch')
    expect(log.info).toHaveBeenCalledTimes(1)
  })

  it('is not used, nor asked again, when its readers could take it for another host', async () => {
    // The camera puts a host in its address that the WHATWG parser and FFmpeg would end in different places.
    device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port, reportedHost: '127.0.0.1\\@evil.invalid' })
    const { snapshots, config } = camera()
    const lookup = await lookUp(snapshots.camera, config)
    expect(snapshots.camera.origin).toBeUndefined()
    expect(log.info).toHaveBeenCalledWith('The camera gives a picture address through ONVIF that is not one http or https address the plugin can read as the camera\'s host, so it is not used. Snapshots come from the video.', 'Porch')
    expect((lookup as any).timer.hasRef()).toBe(false)
    expect(picture.requests).toEqual([])
  })

  it('is used only on the camera\'s ONVIF host, and does not follow a redirect to another', async () => {
    const elsewhere = await startSnapshotCamera({ auth: { scheme: 'digest' }, username: 'admin', password: PASSWORD })
    try {
      // The picture moves to another host.
      picture.respond = (request, response) => {
        if (!request.url?.startsWith('/onvif/snapshot')) {
          return false
        }
        response.writeHead(302, { Location: `http://localhost:${elsewhere.port}/snap.jpg` })
        response.end()
      }
      device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port })
      const { snapshots, config } = camera()
      await lookUp(snapshots.camera, config)
      expect(snapshots.camera.origin).toBeUndefined()
      expect(elsewhere.requests).toHaveLength(0)
      expect(log.info).toHaveBeenCalledWith('The snapshot address the camera gives through ONVIF sends the request on to another host: snapshots come from the video.', 'Porch')

      // An address on another host is neither signed in to nor used, however it is handed in.
      const download = vi.fn()
      const snapshot = new CameraSnapshot({ log, cameraName: 'Porch', onvif: config.onvif, download })
      expect(await snapshot.tryOnvif(`http://localhost:${picture.port}/onvif/snapshot`)).toEqual({ result: 'not-snapshot' })
      expect(snapshot.useOnvif(`http://localhost:${picture.port}/onvif/snapshot`)).toBe(false)
      expect(snapshot.useOnvif(`http://admin:x@127.0.0.1:${picture.port}/onvif/snapshot`)).toBe(false)
      expect(download).not.toHaveBeenCalled()
      expect(log.info).toHaveBeenCalledWith('The snapshot address the camera gives through ONVIF is not on the host of its ONVIF address: snapshots come from the video.', 'Porch')
    } finally {
      await elsewhere.close()
    }
  })

  it('is asked again after a failure, waiting twice as long each time, and never logs the password', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const connect = vi.fn(async () => {
      throw new OnvifFailure('unreachable', `The camera refused the user name or password (${PASSWORD}).`)
    })
    const { snapshots, config } = camera()
    const lookup = new OnvifStartupLookup({ camera: config, client: { check: vi.fn(), connect }, snapshot: snapshots.camera, log })
    lookups.push(lookup)
    lookup.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(log.debug).toHaveBeenLastCalledWith('Could not take the camera\'s snapshot address from ONVIF (The camera refused the user name or password (••••••)). Trying again in 1 minute.', 'Porch', undefined)
    await vi.advanceTimersByTimeAsync(LOOKUP_RETRY - 1)
    expect(connect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(connect).toHaveBeenCalledTimes(2)
    expect(log.debug).toHaveBeenLastCalledWith(expect.stringContaining('Trying again in 2 minutes.'), 'Porch', undefined)
    await lookup.stop()
    await vi.advanceTimersByTimeAsync(10 * LOOKUP_RETRY)
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('is asked of a camera that listens to its ONVIF events only after its event source signed in, and not after a refused password', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const started = (signIn?: OnvifSignIn) => {
      const connect = vi.fn(async () => {
        throw new OnvifFailure('unreachable', 'Nothing answered.')
      })
      let settle!: (signIn: OnvifSignIn) => void
      const { snapshots, config } = camera()
      const lookup = new OnvifStartupLookup({ camera: config, client: { check: vi.fn(), connect }, snapshot: snapshots.camera, log, afterSignIn: new Promise(resolve => (settle = resolve)) })
      lookups.push(lookup)
      lookup.start()
      if (signIn) {
        settle(signIn)
      }
      return { connect, settle, lookup }
    }

    const waiting = started()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(waiting.connect).not.toHaveBeenCalled()
    waiting.settle('signed-in')
    await vi.advanceTimersByTimeAsync(0)
    expect(waiting.connect).toHaveBeenCalledTimes(1)

    // A camera that could not be reached is asked as before, which tries again by itself.
    const failed = started('failed')
    await vi.advanceTimersByTimeAsync(0)
    expect(failed.connect).toHaveBeenCalledTimes(1)

    vi.mocked(log.info).mockClear()
    const refused = started('refused')
    const stopped = started('stopped')
    await vi.advanceTimersByTimeAsync(60 * LOOKUP_RETRY)
    expect(refused.connect).not.toHaveBeenCalled()
    expect(stopped.connect).not.toHaveBeenCalled()
    expect(vi.mocked(log.info).mock.calls).toEqual([['The camera refused the ONVIF user name or password, so its snapshot address is not asked for, and snapshots come from the video. The plugin asks again when Homebridge restarts.', 'Porch']])

    // Nor once Homebridge shuts down while it waits.
    const shutDown = started()
    await shutDown.lookup.stop()
    shutDown.settle('signed-in')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shutDown.connect).not.toHaveBeenCalled()
  })

  it('is not asked again of a camera that refuses the sign-in, which might lock its account', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const connect = vi.fn(async () => {
      throw new OnvifFailure('auth', 'The camera refused the user name or password.')
    })
    const { snapshots, config } = camera()
    const lookup = new OnvifStartupLookup({ camera: config, client: { check: vi.fn(), connect }, snapshot: snapshots.camera, log })
    lookups.push(lookup)
    lookup.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(log.info).toHaveBeenCalledWith('The camera refused the ONVIF user name or password for its snapshot address, so snapshots come from the video. The plugin asks again when Homebridge restarts.', 'Porch')
    await vi.advanceTimersByTimeAsync(60 * LOOKUP_RETRY)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('is not used, nor asked again, when the picture refuses the camera\'s ONVIF sign-in', async () => {
    // The ONVIF service takes this password; the picture's server knows another.
    device = await startFakeDevice({ password: 'onvif-only', snapshot: true, snapshotPort: picture.port })
    const { snapshots, config } = camera({ password: 'onvif-only' })
    const lookup = await lookUp(snapshots.camera, config)
    expect(snapshots.camera.origin).toBeUndefined()
    expect(log.info).toHaveBeenCalledWith('The camera refused the ONVIF user name or password for its snapshot address, so snapshots come from the video. The plugin asks again when Homebridge restarts.', 'Porch')
    expect((lookup as any).timer.hasRef()).toBe(false)
    expect(vi.mocked(log.debug).mock.calls.some(([message]) => String(message).includes('Trying again'))).toBe(false)
  })

  it('is asked again when its picture could not be fetched', async () => {
    picture.respond = (request, response) => {
      if (!request.url?.startsWith('/onvif/snapshot')) {
        return false
      }
      response.writeHead(503)
      response.end()
    }
    device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port })
    const { snapshots, config } = camera()
    await lookUp(snapshots.camera, config)
    expect(snapshots.camera.origin).toBeUndefined()
    expect(log.debug).toHaveBeenLastCalledWith('Could not take the camera\'s snapshot address from ONVIF (Failed to fetch snapshot, HTTP status: 503). Trying again in 1 minute.', 'Porch', undefined)
  })

  it('changes nothing for a camera with a stillImageSource, which comes first', async () => {
    const configured = new CameraSnapshot({ log, cameraName: 'Porch', address: `${picture.base}/snap.jpg`, download: vi.fn() })
    expect(await configured.tryOnvif(`${picture.base}/onvif/snapshot`)).toEqual({ result: 'configured' })
    expect(configured.useOnvif(`${picture.base}/onvif/snapshot`)).toBe(false)
    expect(configured.origin).toBe('configured')
  })
})

describe('the details a camera gives through ONVIF at start-up', () => {
  let log: Logger
  let device: FakeDevice | undefined
  const lookups: Array<OnvifStartupLookup> = []

  beforeEach(() => {
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
  })

  afterEach(async () => {
    vi.useRealTimers()
    for (const lookup of lookups.splice(0)) {
      await lookup.stop()
    }
    await device?.close()
    device = undefined
  })

  function config(): Record<string, unknown> {
    return { name: 'Porch', videoConfig: { stillImageSource: 'http://192.0.2.40/snap.jpg' }, onvif: { address: device?.address ?? 'http://192.0.2.40/onvif/device_service', username: 'admin', password: PASSWORD } }
  }

  function started(options: Partial<ConstructorParameters<typeof OnvifStartupLookup>[0]>): { lookup: OnvifStartupLookup, onDevice: ReturnType<typeof vi.fn> } {
    const onDevice = vi.fn()
    const lookup = new OnvifStartupLookup({ camera: config(), client: onvifClient, onDevice, log, ...options })
    lookups.push(lookup)
    lookup.start()
    return { lookup, onDevice }
  }

  it('are read once, with one sign-in, of a camera that has a stillImageSource, and nothing else is asked', async () => {
    device = await startFakeDevice({ password: PASSWORD, snapshot: true })
    const { lookup, onDevice } = started({})
    await vi.waitFor(() => expect(onDevice).toHaveBeenCalledTimes(1))
    await lookup.settled
    expect(onDevice).toHaveBeenCalledWith({ manufacturer: 'Acme', model: 'Cam 1000', firmwareVersion: 'V5.7.3 build 230512', serialNumber: 'ACME0001', hardwareId: '88' })
    expect(device.requests.filter(request => request.operation === 'GetDeviceInformation')).toHaveLength(1)
    expect(device.requests.some(request => request.operation === 'GetSnapshotUri')).toBe(false)
    expect(log.info).not.toHaveBeenCalled()
  })

  it('come from the same sign-in as the snapshot address, for a camera that asks for both', async () => {
    const picture = await startSnapshotCamera({ auth: { scheme: 'digest' }, username: 'admin', password: PASSWORD })
    picture.respond = (request, response) => {
      if (!request.url?.startsWith('/onvif/snapshot')) {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(JPEG)
    }
    try {
      device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: picture.port })
      const videoConfig = { source: '-i rtsp://127.0.0.1:9/stream' }
      const camera: Record<string, unknown> = { ...config(), videoConfig }
      const snapshots = new SnapshotService({ log, cameraName: 'Porch', videoConfig, videoProcessor: '/usr/bin/false', onvif: camera.onvif })
      try {
        const { lookup, onDevice } = started({ camera, snapshot: snapshots.camera })
        await vi.waitFor(() => expect(snapshots.camera.origin).toBe('onvif'))
        await lookup.settled
        expect(onDevice).toHaveBeenCalledTimes(1)
        expect(device.requests.filter(request => request.operation === 'GetDeviceInformation')).toHaveLength(1)
        expect(device.requests.filter(request => request.operation === 'GetSnapshotUri')).toHaveLength(1)
      } finally {
        snapshots.stop()
      }
    } finally {
      await picture.close()
    }
  })

  it('are asked again of a camera that could not be reached, and never logs the password', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const connect = vi.fn(async () => {
      throw new OnvifFailure('unreachable', `Nothing answered (${PASSWORD}).`)
    })
    const { lookup, onDevice } = started({ client: { check: vi.fn(), connect } })
    await vi.advanceTimersByTimeAsync(0)
    expect(log.debug).toHaveBeenLastCalledWith('Could not read the camera\'s details from ONVIF (Nothing answered (••••••)). Trying again in 1 minute.', 'Porch', undefined)
    await vi.advanceTimersByTimeAsync(LOOKUP_RETRY)
    expect(connect).toHaveBeenCalledTimes(2)
    await lookup.stop()
    await vi.advanceTimersByTimeAsync(10 * LOOKUP_RETRY)
    expect(connect).toHaveBeenCalledTimes(2)
    expect(onDevice).not.toHaveBeenCalled()
  })

  it('are not asked again of a camera that refuses the sign-in, which might lock its account', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const connect = vi.fn(async () => {
      throw new OnvifFailure('auth', 'The camera refused the user name or password.')
    })
    started({ client: { check: vi.fn(), connect } })
    await vi.advanceTimersByTimeAsync(60 * LOOKUP_RETRY)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith('The camera refused the ONVIF user name or password, so the Home app shows the details from the settings or the plugin\'s defaults. The plugin asks again when Homebridge restarts.', 'Porch')
  })

  it('are not handed on once Homebridge shuts down while the camera answers', async () => {
    let answer!: () => void
    const connect = vi.fn(async () => {
      await new Promise<void>(resolve => (answer = resolve))
      return { session: { device: { manufacturer: 'Acme', model: '', firmwareVersion: '', serialNumber: '', hardwareId: '' } }, close: vi.fn(async () => {}) } as any
    })
    const { lookup, onDevice } = started({ client: { check: vi.fn(), connect } })
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
    const stopping = lookup.stop()
    answer()
    await stopping
    expect(onDevice).not.toHaveBeenCalled()
  })
})
