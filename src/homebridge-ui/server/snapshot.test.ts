import type { AddressInfo } from 'node:net'

import { Buffer } from 'node:buffer'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'
import { fileURLToPath } from 'node:url'

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { killAllFfmpeg, runningFfmpegCount } from '../../ffmpegRunner.js'
import { onvifClient } from '../../onvif/adapter.js'
import { startFakeDevice } from '../../onvif/fakeDevice.test.helper.js'
import { JPEG, startSnapshotCamera } from '../../snapshotServer.test.helper.js'
import { jpegSize, SnapshotRequestError, SnapshotTester } from './snapshot.js'

const jpeg = readFileSync(fileURLToPath(new URL('./fixtures/snapshot-320x180.jpg', import.meta.url)))

// A stand-in for FFmpeg: writes the picture for `-i fake://picture`, hangs for `fake://hang`, and
// fails like a camera that refuses the password otherwise.
function fakeFfmpeg(argsFile: string, picture: string): string {
  return `#!${execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args))
const source = args[args.indexOf('-i') + 1]
if (source === 'pipe:') {
  process.stdout.write(fs.readFileSync(0))
} else if (source === 'fake://picture') {
  process.stdout.write(fs.readFileSync(${JSON.stringify(picture)}))
} else if (source === 'fake://hang') {
  setInterval(() => {}, 1000)
} else {
  process.stderr.write('[rtsp @ 0x1] method DESCRIBE failed: 401 Unauthorized\\n')
  process.stderr.write(source + ': Server returned 401 Unauthorized (authorization failed)\\n')
  process.exit(1)
}
`
}

describe('test Snapshot', () => {
  let dir: string
  let ffmpeg: string
  let argsFile: string
  let server: ReturnType<typeof createServer>
  let address: string
  let tester: SnapshotTester

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-snapshot-'))
    argsFile = join(dir, 'args.json')
    ffmpeg = join(dir, 'ffmpeg')
    const picture = join(dir, 'picture.jpg')
    writeFileSync(picture, jpeg)
    writeFileSync(ffmpeg, fakeFfmpeg(argsFile, picture))
    chmodSync(ffmpeg, 0o755)
    server = createServer((request, response) => {
      if (request.url === '/picture.jpg') {
        response.writeHead(200, { 'Content-Type': 'image/jpeg' })
        response.end(jpeg)
      } else if (request.url === '/login') {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.end('<html>Sign in</html>')
      } else {
        response.writeHead(404)
        response.end()
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    address = `127.0.0.1:${(server.address() as AddressInfo).port}`
    tester = new SnapshotTester({ ffmpegPath: async () => ffmpeg })
  })

  afterEach(async () => {
    killAllFfmpeg()
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(0))
  })

  afterAll(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads the size of a JPEG from its frame header', () => {
    expect(jpegSize(jpeg)).toEqual({ width: 320, height: 180 })
    expect(jpegSize(Buffer.from('not a picture'))).toBeUndefined()
    expect(jpegSize(jpeg.subarray(0, 20))).toBeUndefined()
  })

  it('downloads a picture address directly, as the plugin does', async () => {
    const answer = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://${address}/picture.jpg` } })
    expect(answer).toEqual({ ok: true, ms: expect.any(Number), how: 'address', host: address, image: jpeg.toString('base64'), type: 'image/jpeg', bytes: jpeg.length, width: 320, height: 180 })
  })

  it('says what went wrong with a picture address', async () => {
    const answer = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://${address}/missing.jpg` } })
    expect(answer).toMatchObject({ ok: false, how: 'address', host: address, error: 'Failed to fetch snapshot, HTTP status: 404' })
  })

  it('takes a frame of the video stream through FFmpeg, with the video filters HomeKit\'s snapshots get', async () => {
    const answer = await tester.test({ videoConfig: { source: '-i fake://picture', videoFilter: 'hflip' } })
    expect(answer).toMatchObject({ ok: true, how: 'stream', bytes: jpeg.length, width: 320 })
    const args = JSON.parse(readFileSync(argsFile, 'utf8')) as Array<string>
    expect(args.slice(0, 7)).toEqual(['-threads', '1', '-i', 'fake://picture', '-frames:v', '1', '-filter:v'])
    expect(args[7]).toContain('hflip')
  })

  it('signs in to an address with a password, as the plugin does, and never shows the password', async () => {
    const camera = await startSnapshotCamera({ auth: { scheme: 'digest', algorithms: ['SHA-256'] }, password: 'S3ntinel' })
    try {
      const signedIn = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg` } })
      expect(signedIn).toMatchObject({ ok: true, how: 'address', host: `127.0.0.1:${camera.port}`, auth: 'digest', bytes: JPEG.length, width: 64, height: 48 })
      const refused = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://admin:Wr0ng@127.0.0.1:${camera.port}/snap.jpg` } })
      expect(refused).toMatchObject({ ok: false, how: 'address', error: 'The camera refused the user name or password for its snapshot.' })
      expect(JSON.stringify([signedIn, refused])).not.toMatch(/S3ntinel|Wr0ng/)
    } finally {
      await camera.close()
    }
  })

  it('signs in to an address on the camera\'s ONVIF host with the camera\'s ONVIF sign-in, never as Basic over http', async () => {
    const camera = await startSnapshotCamera({ auth: { scheme: 'digest' }, username: 'onvif', password: 'S3ntinel' })
    try {
      const onvif = { address: `http://127.0.0.1:${camera.port}/onvif/device_service`, username: 'onvif', password: 'S3ntinel' }
      expect(await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `${camera.base}/snap.jpg` }, onvif })).toMatchObject({ ok: true, how: 'address', auth: 'digest' })
      const elsewhere = { ...onvif, address: 'http://192.0.2.9/onvif/device_service' }
      expect(await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `${camera.base}/snap.jpg` }, onvif: elsewhere })).toMatchObject({ ok: false, how: 'address' })
      // Basic over plain http would send it in clear: a frame of the video, as the plugin then takes.
      camera.auth = { scheme: 'basic' }
      const basic = await tester.test({ videoConfig: { source: '-i fake://picture', stillImageSource: `${camera.base}/snap.jpg` }, onvif })
      expect(basic).toMatchObject({ ok: true, how: 'stream', fellBack: expect.stringContaining('Basic sign-in for its snapshot over plain http') })
      expect(camera.requests.filter(request => request.authorization?.startsWith('Basic'))).toEqual([])
    } finally {
      await camera.close()
    }
  })

  it('puts the camera\'s picture through FFmpeg for the video filters, reading it on stdin', async () => {
    const answer = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://${address}/picture.jpg`, videoFilter: 'hflip' } })
    expect(answer).toMatchObject({ ok: true, how: 'address', bytes: jpeg.length })
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(['-i', 'pipe:', '-frames:v', '1', '-filter:v', 'hflip', '-f', 'image2', '-'])
  })

  it('has FFmpeg fetch an address that is not the camera\'s snapshot, as the plugin then does, and says why', async () => {
    const answer = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://${address}/login` } })
    expect(answer).toMatchObject({ ok: false, how: 'ffmpeg', host: address, handedOver: 'The snapshot address answers with a web page (Content-Type: text/html), not a JPEG.' })
    expect(JSON.parse(readFileSync(argsFile, 'utf8')).slice(0, 4)).toEqual(['-threads', '1', '-i', `http://${address}/login`])
  })

  it('downloads an address in FFmpeg\'s form first, and has FFmpeg fetch it as written when that gives no picture', async () => {
    const picture = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `-f mjpeg -i http://${address}/picture.jpg -vframes 1 -r 1` } })
    expect(picture).toMatchObject({ ok: true, how: 'address', host: address, bytes: jpeg.length })
    const page = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `-f mjpeg -i http://${address}/login` } })
    expect(page).toMatchObject({ how: 'ffmpeg', host: address, handedOver: 'The snapshot address answers with a web page (Content-Type: text/html), not a JPEG.' })
    expect(JSON.parse(readFileSync(argsFile, 'utf8')).slice(0, 6)).toEqual(['-f', 'mjpeg', '-threads', '1', '-i', `http://${address}/login`])
    const missing = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `-i http://${address}/missing.jpg` } })
    expect(missing).toMatchObject({ how: 'ffmpeg', handedOver: 'Failed to fetch snapshot, HTTP status: 404' })
  })

  it('gives FFmpeg an http address on the camera\'s ONVIF host that is not the camera\'s snapshot without the ONVIF sign-in', async () => {
    const onvif = { address: `http://127.0.0.1/onvif/device_service`, username: 'onvif', password: 'S3ntinel' }
    const answer = await tester.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://${address}/login` }, onvif })
    expect(answer).toMatchObject({ ok: false, how: 'ffmpeg', host: address })
    expect(JSON.stringify(answer)).not.toContain('S3ntinel')
    // FFmpeg answers a Basic challenge as well as Digest, so it gets no ONVIF password over plain http.
    expect(JSON.parse(readFileSync(argsFile, 'utf8')).slice(2, 4)).toEqual(['-i', `http://${address}/login`])
  })

  describe('of a camera linked to ONVIF without a stillImageSource', () => {
    const PASSWORD = 'S3ntinel-pw'

    it('takes the picture address the camera gives through ONVIF, signed in as the plugin signs in', async () => {
      const camera = await startSnapshotCamera({ auth: { scheme: 'digest' }, username: 'admin', password: PASSWORD })
      camera.respond = (request, response) => {
        if (!request.url?.startsWith('/onvif/snapshot')) {
          return false
        }
        response.writeHead(200, { 'Content-Type': 'image/jpeg' })
        response.end(JPEG)
      }
      const device = await startFakeDevice({ password: PASSWORD, snapshot: true, snapshotPort: camera.port })
      try {
        const withOnvif = new SnapshotTester({ ffmpegPath: async () => ffmpeg, client: onvifClient })
        const onvif = { address: device.address, username: 'admin', password: PASSWORD }
        const answer = await withOnvif.test({ videoConfig: { source: '-i fake://picture' }, onvif })
        expect(answer).toMatchObject({ ok: true, how: 'onvif', host: `127.0.0.1:${camera.port}`, auth: 'digest', bytes: JPEG.length })
        expect(camera.requests.some(request => request.path.startsWith('/onvif/snapshot'))).toBe(true)
        // Turned off: a frame of the video, and the camera is not asked.
        const asked = device.requests.length
        const ignored = await withOnvif.test({ videoConfig: { source: '-i fake://picture' }, onvif: { ...onvif, ignoreSnapshot: true } })
        expect(ignored).toMatchObject({ ok: true, how: 'stream' })
        expect(ignored).not.toHaveProperty('fellBack')
        expect(device.requests).toHaveLength(asked)
      } finally {
        await device.close()
        await camera.close()
      }
    })

    it('takes a frame of the video when the camera gives none, or it cannot be asked, and says why', async () => {
      const device = await startFakeDevice({ password: PASSWORD, snapshot: false })
      try {
        const withOnvif = new SnapshotTester({ ffmpegPath: async () => ffmpeg, client: onvifClient })
        const none = await withOnvif.test({ videoConfig: { source: '-i fake://picture' }, onvif: { address: device.address, username: 'admin', password: PASSWORD } })
        expect(none).toMatchObject({ ok: true, how: 'stream', fellBack: 'The camera gives no picture address through ONVIF.' })
        const refused = await withOnvif.test({ videoConfig: { source: '-i fake://picture' }, onvif: { address: device.address, username: 'admin', password: 'wrong-pw' } })
        expect(refused).toMatchObject({ ok: true, how: 'stream', fellBack: expect.stringContaining('The camera could not be asked for its picture address through ONVIF') })
        expect(JSON.stringify(refused)).not.toContain('wrong-pw')
      } finally {
        await device.close()
      }
    })
  })

  it('answers a second click with the test that runs, and leaves no FFmpeg behind', async () => {
    const quick = new SnapshotTester({ ffmpegPath: async () => ffmpeg })
    const body = { videoConfig: { source: '-i fake://hang' } }
    const first = quick.test(body)
    expect(quick.test(body)).toBe(first)
    await vi.waitFor(() => expect(runningFfmpegCount()).toBe(1))
    killAllFfmpeg()
    expect(await first).toMatchObject({ ok: false, how: 'stream' })
  })

  it('gives another camera its own answer while one test still runs', async () => {
    const both = new SnapshotTester({ ffmpegPath: async () => ffmpeg })
    const slow = both.test({ videoConfig: { source: '-i fake://hang' } })
    const other = await both.test({ videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `http://${address}/picture.jpg` } })
    expect(other).toMatchObject({ ok: true, how: 'address', host: address })
    killAllFfmpeg()
    expect(await slow).toMatchObject({ ok: false, how: 'stream' })
  })

  it('takes only requests it can run', () => {
    expect(() => tester.test(undefined)).toThrow(SnapshotRequestError)
    expect(() => tester.test({ videoConfig: { source: ' ' } })).toThrow('no video source')
  })
})
