import type { Server } from 'node:http'

import type { AuthSession } from './snapshotDownload.js'
import type { FakeSnapshotCamera } from './snapshotServer.test.helper.js'

import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import dns from 'node:dns'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { decodeLeniently, digestAuthorization, downloadSnapshot, keepsSignIn, parseChallenges, pickDigest, SnapshotDownloadError, splitAddress } from './snapshotDownload.js'
import { JPEG, startSnapshotCamera } from './snapshotServer.test.helper.js'

async function failure(promise: Promise<unknown>): Promise<SnapshotDownloadError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(SnapshotDownloadError)
    return error as SnapshotDownloadError
  }
  throw new Error('The download did not fail.')
}

describe('the Digest answer', () => {
  // RFC 7616, section 3.9.1.
  const challenge = { realm: 'http-auth@example.org', nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v', opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS', qop: 'auth' as const }
  const signIn = { username: 'Mufasa', password: 'Circle of Life' }
  const cnonce = 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ'

  it('is the one RFC 7616 gives, for MD5 and SHA-256', () => {
    const md5 = digestAuthorization({ ...challenge, algorithm: 'MD5', algorithmAsGiven: 'MD5' }, signIn, 'GET', '/dir/index.html', 1, cnonce)
    expect(md5).toContain('response="8ca523f5e9506fed4657c9700eebdbec"')
    expect(md5).toContain('nc=00000001')
    expect(md5).toContain('qop=auth')
    expect(md5).toContain(`cnonce="${cnonce}"`)
    expect(md5).toContain('opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"')
    expect(md5).toContain('algorithm=MD5')
    const sha256 = digestAuthorization({ ...challenge, algorithm: 'SHA-256', algorithmAsGiven: 'SHA-256' }, signIn, 'GET', '/dir/index.html', 1, cnonce)
    expect(sha256).toContain('response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"')
  })

  it('counts each request signed with a nonce, in hex', () => {
    expect(digestAuthorization({ ...challenge, algorithm: 'MD5' }, signIn, 'GET', '/', 26, cnonce)).toContain('nc=0000001a')
  })

  it('quotes a user name with quotes, and names one that is not plain ASCII with username*', () => {
    expect(digestAuthorization({ ...challenge, algorithm: 'MD5' }, { username: 'a"b\\c', password: 'p' }, 'GET', '/', 1, cnonce)).toContain('username="a\\"b\\\\c"')
    expect(digestAuthorization({ ...challenge, algorithm: 'MD5' }, { username: 'J\u00E4s\u00F8n', password: 'p' }, 'GET', '/', 1, cnonce)).toContain('username*=UTF-8\'\'J%C3%A4s%C3%B8n')
  })
})

describe('the camera\'s challenges', () => {
  it('reads several in one header, with commas and quotes in their values', () => {
    const challenges = parseChallenges(['Digest realm="a, \\"b\\"", qop="auth,auth-int", nonce="n1", algorithm=MD5, Basic realm="cam", Digest realm="c", nonce="n2", algorithm=SHA-256'])
    expect(challenges).toEqual([
      { scheme: 'digest', params: { realm: 'a, "b"', qop: 'auth,auth-int', nonce: 'n1', algorithm: 'MD5' } },
      { scheme: 'basic', params: { realm: 'cam' } },
      { scheme: 'digest', params: { realm: 'c', nonce: 'n2', algorithm: 'SHA-256' } },
    ])
  })

  it('answers SHA-256 before MD5, and leaves out what it cannot answer', () => {
    expect(pickDigest(parseChallenges(['Digest realm="r", nonce="1", algorithm=MD5', 'Digest realm="r", nonce="2", algorithm=SHA-256']))).toMatchObject({ nonce: '2', algorithm: 'SHA-256' })
    expect(pickDigest(parseChallenges(['Digest realm="r", nonce="1", algorithm=SHA-512-256']))).toBeUndefined()
    expect(pickDigest(parseChallenges(['Digest realm="r", nonce="1", qop="auth-int"']))).toBeUndefined()
    expect(pickDigest(parseChallenges(['Digest realm="r", nonce="1"']))).toEqual({ realm: 'r', nonce: '1', algorithm: 'MD5' })
    expect(pickDigest(parseChallenges(['Negotiate YIIB==, Basic realm="r"']))).toBeUndefined()
  })
})

describe('the address', () => {
  it('reads the user info as FFmpeg does: the last @ ends it, escapes are decoded, the first colon splits it', () => {
    expect(splitAddress('http://admin:p@ss:w%rd@192.0.2.1/snap.jpg')).toMatchObject({ signIn: { username: 'admin', password: 'p@ss:w%rd' } })
    expect(splitAddress('http://admin:p%40ss%3A1@192.0.2.1/snap.jpg')).toMatchObject({ signIn: { username: 'admin', password: 'p@ss:1' } })
    expect(splitAddress('http://admin@192.0.2.1/snap.jpg')).toMatchObject({ signIn: { username: 'admin', password: '' } })
    expect(splitAddress('http://192.0.2.1/snap.jpg').signIn).toBeUndefined()
    expect(splitAddress('http://admin:pw@[fe80::1]:8080/snap.jpg?x=1#part').url.href).toBe('http://[fe80::1]:8080/snap.jpg?x=1')
  })

  it('decodes escapes leniently, and UTF-8 among them', () => {
    expect(decodeLeniently('a%zz%4')).toBe('a%zz%4')
    expect(decodeLeniently('%C3%A4\u00F6')).toBe('\u00E4\u00F6')
  })
})

describe('downloading the snapshot', () => {
  let camera: FakeSnapshotCamera

  beforeEach(async () => {
    camera = await startSnapshotCamera()
  })

  afterEach(async () => {
    await camera.close()
  })

  it('takes the JPEG, and signs in to nothing that does not ask', async () => {
    const downloaded = await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn: { username: 'admin', password: 'S3ntinel' } })
    expect(downloaded).toEqual({ image: JPEG, type: 'image/jpeg', address: `${camera.base}/snap.jpg` })
    expect(camera.requests).toEqual([{ path: '/snap.jpg', host: `127.0.0.1:${camera.port}`, authorization: undefined }])
  })

  it('signs in with Basic only when the camera asks', async () => {
    camera.auth = { scheme: 'basic' }
    const session: AuthSession = {}
    const downloaded = await downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session })
    expect(downloaded).toMatchObject({ image: JPEG, auth: 'basic', address: `${camera.base}/snap.jpg` })
    expect(camera.requests.map(request => request.authorization?.split(' ')[0])).toEqual([undefined, 'Basic'])
    // The next one signs in at once.
    await downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session })
    expect(camera.requests).toHaveLength(3)
  })

  it.each([
    [['MD5'], true],
    [['MD5-sess'], true],
    [['SHA-256'], true],
    [['SHA-256-sess'], true],
    [['MD5'], false],
  ] as const)('signs in with Digest %s, qop %s', async (algorithms, qop) => {
    camera.auth = { scheme: 'digest', algorithms: [...algorithms], qop }
    const downloaded = await downloadSnapshot(`${camera.base}/snap.jpg?channel=1`, { signIn: { username: 'admin', password: 'S3ntinel' } })
    expect(downloaded).toMatchObject({ auth: 'digest' })
    expect(camera.requests).toHaveLength(2)
    expect(camera.requests[1]!.authorization).toContain(`algorithm=${algorithms[0]}`)
    expect(camera.requests[1]!.authorization).toContain('uri="/snap.jpg?channel=1"')
  })

  it('answers SHA-256 when the camera offers it beside MD5, in one header or several', async () => {
    for (const oneHeader of [false, true]) {
      camera.requests.length = 0
      camera.auth = { scheme: 'digest', algorithms: ['MD5', 'SHA-256'], oneHeader }
      await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn: { username: 'admin', password: 'S3ntinel' } })
      expect(camera.requests[1]!.authorization).toContain('algorithm=SHA-256')
    }
  })

  it('keeps the challenge for the next download, counting the nonce up', async () => {
    camera.auth = { scheme: 'digest', algorithms: ['SHA-256'] }
    const session: AuthSession = {}
    const signIn = { username: 'admin', password: 'S3ntinel' }
    await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn, session })
    await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn, session })
    expect(camera.requests).toHaveLength(3)
    expect(camera.requests[2]!.authorization).toContain('nc=00000002')
  })

  it('asks again when the camera says its nonce is stale, and when it let go of one without saying', async () => {
    camera.auth = { scheme: 'digest' }
    const session: AuthSession = {}
    const signIn = { username: 'admin', password: 'S3ntinel' }
    await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn, session })
    camera.forgetNonces(true)
    camera.requests.length = 0
    expect(await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn, session })).toMatchObject({ auth: 'digest' })
    expect(camera.requests.map(request => request.authorization?.match(/nc=(\w+)/)?.[1])).toEqual(['00000002', '00000001'])
    camera.forgetNonces(false)
    camera.requests.length = 0
    expect(await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn, session })).toMatchObject({ auth: 'digest' })
    expect(camera.requests).toHaveLength(2)
  })

  it('takes a refused sign-in as final, after one try, and says so without the password', async () => {
    camera.auth = { scheme: 'digest' }
    const error = await failure(downloadSnapshot(`http://admin:Wr0ngPass@127.0.0.1:${camera.port}/snap.jpg`))
    expect(error.kind).toBe('auth')
    expect(error.message).toBe('The camera refused the user name or password for its snapshot.')
    expect(camera.requests).toHaveLength(2)
    camera.auth = { scheme: 'basic' }
    camera.requests.length = 0
    expect((await failure(downloadSnapshot(`http://admin:Wr0ngPass@127.0.0.1:${camera.port}/snap.jpg`))).kind).toBe('auth')
    expect(camera.requests).toHaveLength(2)
  })

  it('answers no Basic challenge where the camera asked for Digest before, and none with the ONVIF sign-in over http', async () => {
    const signIn = { username: 'admin', password: 'S3ntinel' }
    const session: AuthSession = {}
    camera.auth = { scheme: 'digest' }
    expect(await downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session })).toMatchObject({ auth: 'digest' })
    // The same address now offers only Basic, as something in front of the camera would.
    camera.auth = { scheme: 'basic' }
    camera.requests.length = 0
    const downgrade = await failure(downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session }))
    expect(downgrade).toMatchObject({ kind: 'downgrade', message: 'The camera asked for a Basic sign-in for its snapshot where it asked for Digest before, which would send the password in clear; it is not sent until Homebridge restarts.' })
    expect(camera.requests.map(request => request.authorization?.split(' ')[0])).toEqual(['Digest'])
    // A refused Digest sign-in before it does not undo that.
    camera.auth = { scheme: 'digest' }
    camera.password = 'Other'
    expect((await failure(downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session }))).kind).toBe('auth')
    camera.auth = { scheme: 'basic' }
    expect((await failure(downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session }))).kind).toBe('downgrade')
    // Another address on that host and port is pinned too; a fresh session is not.
    expect((await failure(downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/other.jpg`, { session }))).kind).toBe('downgrade')
    camera.password = 'S3ntinel'
    expect(await downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`, { session: {} })).toMatchObject({ auth: 'basic' })

    // The camera's ONVIF sign-in, beside an http address, is not sent as Basic at all.
    camera.requests.length = 0
    const clear = await failure(downloadSnapshot(`${camera.base}/snap.jpg`, { signIn }))
    expect(clear).toMatchObject({ kind: 'clear-sign-in', message: 'The camera asks for a Basic sign-in for its snapshot over plain http, which would send the camera\'s ONVIF password in clear; it is not sent. With a user name and password in the address, the plugin signs in with those.' })
    expect(camera.requests.map(request => request.authorization)).toEqual([undefined])
    // With Digest it is.
    camera.auth = { scheme: 'digest' }
    expect(await downloadSnapshot(`${camera.base}/snap.jpg`, { signIn })).toMatchObject({ auth: 'digest' })
  })

  it('says when the camera asks for a sign-in and none is set', async () => {
    camera.auth = { scheme: 'basic' }
    const error = await failure(downloadSnapshot(`${camera.base}/snap.jpg`))
    expect(error).toMatchObject({ kind: 'auth', message: 'The camera asks for a user name and password for its snapshot, and none is set.' })
  })

  it('signs in with the address\'s own user info before the one given beside it', async () => {
    camera.auth = { scheme: 'basic' }
    camera.password = 'p@ss:w%rd'
    await downloadSnapshot(`http://admin:p@ss:w%rd@127.0.0.1:${camera.port}/snap.jpg`, { signIn: { username: 'onvif', password: 'other' } })
    expect(Buffer.from(camera.requests[1]!.authorization!.slice(6), 'base64').toString()).toBe('admin:p@ss:w%rd')
  })

  it('follows a redirect on the camera with the sign-in, and one to another host without it', async () => {
    camera.auth = { scheme: 'digest' }
    camera.respond = (request, response) => {
      if (request.url === '/old.jpg') {
        response.writeHead(302, { Location: '/snap.jpg' })
        response.end()
        return
      }
      if (request.url === '/away') {
        response.writeHead(301, { Location: `http://localhost:${camera.port}/free.jpg` })
        response.end()
        return
      }
      return false
    }
    expect(await downloadSnapshot(`${camera.base}/old.jpg`, { signIn: { username: 'admin', password: 'S3ntinel' } })).toMatchObject({ address: `${camera.base}/snap.jpg`, auth: 'digest' })

    camera.requests.length = 0
    const error = await failure(downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/away`))
    expect(error.message).toBe('The snapshot address sent the request on to another host, which asks for a sign-in; the camera\'s is not sent there.')
    const moved = camera.requests.filter(request => request.host === `localhost:${camera.port}`)
    expect(moved).toEqual([{ path: '/free.jpg', host: `localhost:${camera.port}`, authorization: undefined }])
  })

  it('keeps the sign-in on the same host only, and never from https to http', () => {
    expect(keepsSignIn(new URL('http://192.0.2.1/a'), new URL('http://192.0.2.1:8080/b'))).toBe(true)
    expect(keepsSignIn(new URL('http://Camera.local/a'), new URL('https://camera.LOCAL/b'))).toBe(true)
    expect(keepsSignIn(new URL('https://192.0.2.1/a'), new URL('http://192.0.2.1/b'))).toBe(false)
    expect(keepsSignIn(new URL('http://192.0.2.1/a'), new URL('http://192.0.2.2/a'))).toBe(false)
  })

  it('follows a redirect to this computer only from an address on it, whatever name it goes by', async () => {
    let location = ''
    camera.respond = (request, response) => {
      if (request.url === '/snap.jpg') {
        return false
      }
      response.writeHead(302, { Location: location })
      response.end()
    }
    // The fake camera stands for one elsewhere: its name is looked up as this computer's address.
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_name: string, options: dns.LookupOptions, callback: (error: null, address: unknown, family?: number) => void) => {
      if (options.all) {
        callback(null, [{ address: '127.0.0.1', family: 4 }])
      } else {
        callback(null, '127.0.0.1', 4)
      }
    }) as any)
    try {
      const from = `http://camera.example:${camera.port}/old.jpg`
      for (const host of ['127.0.0.1', '127.1.2.3', '2130706433', 'localhost', 'LOCALHOST.', 'x.localhost', '[::1]', '[::ffff:127.0.0.1]', '0.0.0.0', 'this-computer.example']) {
        camera.requests.length = 0
        location = `http://${host}:${camera.port}/snap.jpg`
        const error = await failure(downloadSnapshot(from))
        expect([host, error.kind]).toEqual([host, 'refused-redirect'])
        expect(error.message).toBe('The snapshot address sent the request on to the computer Homebridge runs on; it is not followed there.')
        expect(camera.requests).toHaveLength(1)
      }
      // Its own host again is the camera, wherever that is.
      location = '/snap.jpg'
      expect(await downloadSnapshot(from)).toMatchObject({ address: `http://camera.example:${camera.port}/snap.jpg` })
      location = `http://localhost:${camera.port}/snap.jpg`
      expect(await downloadSnapshot(`${camera.base}/old.jpg`)).toMatchObject({ address: `http://localhost:${camera.port}/snap.jpg` })
    } finally {
      lookup.mockRestore()
    }
  })

  it('follows a redirect to the same host only, for an address the camera gave itself', async () => {
    camera.respond = (request, response) => {
      if (request.url === '/snap.jpg') {
        return false
      }
      response.writeHead(302, { Location: request.url === '/away' ? `http://localhost:${camera.port}/snap.jpg` : '/snap.jpg' })
      response.end()
    }
    expect(await downloadSnapshot(`${camera.base}/here`, { sameHost: true })).toMatchObject({ address: `${camera.base}/snap.jpg` })
    const error = await failure(downloadSnapshot(`${camera.base}/away`, { sameHost: true }))
    expect(error.kind).toBe('refused-redirect')
    expect(error.message).toBe('The snapshot address sent the request on to another host; it is not followed there.')
  })

  it('gives up after 3 redirects', async () => {
    camera.respond = (_request, response) => {
      response.writeHead(302, { Location: `/loop${(camera.requests.length)}` })
      response.end()
    }
    const error = await failure(downloadSnapshot(`${camera.base}/loop`))
    expect(error.kind).toBe('redirects')
    expect(camera.requests).toHaveLength(4)
  })

  it('refuses a login page, an MJPEG stream and another kind of image, as soon as each shows', async () => {
    let streaming: NodeJS.Timeout | undefined
    camera.respond = (request, response) => {
      if (request.url === '/login') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end('<!DOCTYPE html><html><body>Sign in</body></html>')
      } else if (request.url === '/video.mjpg') {
        response.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' })
        streaming = setInterval(() => response.write(Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\n\r\n'), JPEG])), 10)
        response.on('close', () => clearInterval(streaming))
      } else if (request.url === '/snap.png') {
        response.writeHead(200, { 'Content-Type': 'image/png' })
        response.end(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
      } else if (request.url === '/stream.mjpg') {
        // A stream without parts, labelled as video, as some cameras send one.
        response.writeHead(200, { 'Content-Type': 'video/x-motion-jpeg' })
        const frames = setInterval(() => response.write(JPEG), 10)
        response.on('close', () => clearInterval(frames))
      } else if (request.url === '/unlabelled.jpg') {
        response.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        response.end(JPEG)
      } else {
        return false
      }
    }
    expect(await failure(downloadSnapshot(`${camera.base}/login`))).toMatchObject({ kind: 'not-jpeg', details: { notJpeg: 'html' } })
    const started = Date.now()
    expect(await failure(downloadSnapshot(`${camera.base}/video.mjpg`))).toMatchObject({ kind: 'not-jpeg', details: { notJpeg: 'mjpeg' } })
    expect(Date.now() - started).toBeLessThan(1000)
    expect(await failure(downloadSnapshot(`${camera.base}/stream.mjpg`))).toMatchObject({ kind: 'not-jpeg', details: { notJpeg: 'mjpeg', contentType: 'video/x-motion-jpeg' } })
    expect(await failure(downloadSnapshot(`${camera.base}/snap.png`))).toMatchObject({ kind: 'not-jpeg', details: { notJpeg: 'other', contentType: 'image/png' } })
    expect(await downloadSnapshot(`${camera.base}/unlabelled.jpg`)).toMatchObject({ image: JPEG, type: 'image/jpeg' })
    clearInterval(streaming)
  })

  it('takes only a whole JPEG, whatever the content type says', async () => {
    const answers: Record<string, Buffer> = {
      '/labelled.html': Buffer.from('<!DOCTYPE html><html><body>Sign in</body></html>'),
      '/cut.jpg': JPEG.subarray(0, JPEG.length - 4),
      '/header.jpg': Buffer.concat([JPEG.subarray(0, 2), Buffer.from('<html></html>')]),
      '/padded.jpg': Buffer.concat([JPEG, Buffer.alloc(8)]),
    }
    camera.respond = (request, response) => {
      const body = answers[request.url!]
      if (!body) {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(body)
    }
    // Labelled as a JPEG, an HTML page is still refused at its first bytes.
    expect(await failure(downloadSnapshot(`${camera.base}/labelled.html`))).toMatchObject({ kind: 'not-jpeg', details: { notJpeg: 'html', contentType: 'image/jpeg' } })
    // One that starts as a JPEG but is not one goes the same way, when it has ended.
    expect(await failure(downloadSnapshot(`${camera.base}/cut.jpg`))).toMatchObject({ kind: 'not-jpeg', message: 'The snapshot address answers with a JPEG that is not whole (it does not end where a JPEG ends).', details: { notJpeg: 'broken' } })
    expect(await failure(downloadSnapshot(`${camera.base}/header.jpg`))).toMatchObject({ kind: 'not-jpeg', message: 'The snapshot address answers with a JPEG that is not whole (it has no frame header).', details: { notJpeg: 'broken' } })
    // A camera that pads its picture.
    expect(await downloadSnapshot(`${camera.base}/padded.jpg`)).toMatchObject({ image: answers['/padded.jpg'], type: 'image/jpeg' })
  })

  it('stops at the size limit, at the time limit, and when it is told to', async () => {
    camera.image = Buffer.concat([JPEG.subarray(0, 2), Buffer.alloc(5000)])
    expect(await failure(downloadSnapshot(`${camera.base}/snap.jpg`, { maxBytes: 1000 }))).toMatchObject({ kind: 'too-large', message: 'The snapshot is larger than 1000 bytes.' })

    camera.respond = (request, response) => {
      if (request.url === '/silent.jpg') {
        // Answers nothing.
        return
      }
      if (request.url !== '/slow.jpg') {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.write(JPEG.subarray(0, 4))
    }
    expect(await failure(downloadSnapshot(`${camera.base}/slow.jpg`, { timeout: 200 }))).toMatchObject({ kind: 'timeout', message: 'Fetching the snapshot did not finish within 0.2 seconds.', details: { received: 4 } })
    // Nothing came at all: none received.
    expect(await failure(downloadSnapshot(`${camera.base}/silent.jpg`, { timeout: 200 }))).toMatchObject({ kind: 'timeout', details: { received: 0 } })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    expect((await failure(downloadSnapshot(`${camera.base}/slow.jpg`, { signal: controller.signal }))).kind).toBe('aborted')
  })

  it('closes the connection of an error, a sign-in request or a redirect whose body never ends', async () => {
    const closed: Array<string> = []
    const timers = new Set<NodeJS.Timeout>()
    camera.respond = (request, response) => {
      const head: Record<string, [number, Record<string, string>]> = {
        '/error': [500, {}],
        '/sign-in': [401, { 'WWW-Authenticate': 'Basic realm="cam"' }],
        '/moved': [302, { Location: '/snap.jpg' }],
      }
      const answer = head[request.url!]
      if (!answer) {
        return false
      }
      response.writeHead(answer[0], answer[1])
      // A body that never ends, as an MJPEG stream behind an error status sends.
      const timer = setInterval(() => response.write(Buffer.alloc(16 * 1024)), 10)
      timers.add(timer)
      response.on('close', () => {
        clearInterval(timer)
        closed.push(request.url!)
      })
    }
    try {
      expect(await failure(downloadSnapshot(`${camera.base}/error`))).toMatchObject({ kind: 'status', details: { status: 500 } })
      await vi.waitFor(() => expect(closed).toContain('/error'), { timeout: 1000 })
      expect(await failure(downloadSnapshot(`http://admin:S3ntinel@127.0.0.1:${camera.port}/sign-in`))).toMatchObject({ kind: 'auth' })
      await vi.waitFor(() => expect(closed).toContain('/sign-in'), { timeout: 1000 })
      // The redirect is followed, and its own connection is closed.
      expect(await downloadSnapshot(`${camera.base}/moved`)).toMatchObject({ image: JPEG })
      await vi.waitFor(() => expect(closed).toContain('/moved'), { timeout: 1000 })
    } finally {
      for (const timer of timers) {
        clearInterval(timer)
      }
    }
  })

  it('reports HTTP errors and a camera that is not there', async () => {
    expect(await failure(downloadSnapshot(`${camera.base}/missing.jpg`))).toMatchObject({ kind: 'status', details: { status: 404 } })
    const port = camera.port
    await camera.close()
    expect(await failure(downloadSnapshot(`http://127.0.0.1:${port}/snap.jpg`))).toMatchObject({ kind: 'network' })
    camera = await startSnapshotCamera()
  })
})

// Node cannot make a certificate itself; openssl can, where it is installed.
function selfSignedCertificate(): { key: string, cert: string } | undefined {
  const directory = mkdtempSync(join(tmpdir(), 'camera-ffmpeg-tls-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
    return { key: readFileSync(join(directory, 'key.pem'), 'utf8'), cert: readFileSync(join(directory, 'cert.pem'), 'utf8') }
  } catch {
    return undefined
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe('a camera with a certificate Node does not trust', () => {
  const certificate = selfSignedCertificate()
  let server: Server | undefined

  afterAll(async () => {
    server?.closeAllConnections()
    await new Promise(resolve => server ? server.close(resolve) : resolve(undefined))
  })

  it.skipIf(!certificate)('is refused, and says why', async () => {
    let asked = false
    server = createServer(certificate!, (_request, response) => {
      asked = true
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(JPEG)
    })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const error = await failure(downloadSnapshot(`https://admin:S3ntinel@127.0.0.1:${port}/snap.jpg`))
    expect(error.kind).toBe('certificate')
    expect(error.message).toMatch(/^The camera's certificate could not be verified \(.+\)\.$/)
    expect(error.message).not.toContain('S3ntinel')
    expect(asked).toBe(false)
  })
})
