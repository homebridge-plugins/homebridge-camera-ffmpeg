/**
 * A camera's snapshot address for tests, on 127.0.0.1: a JPEG at /snap.jpg, behind no sign-in,
 * Basic, or Digest (MD5, SHA-256, their -sess forms, with qop=auth or without), whose nonces a
 * test can let go of. A test can answer a path its own way. Every request is noted, with its
 * Authorization header.
 */
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

// The smallest JPEG worth the name, as the plugin checks one: SOI, a frame header of 64x48, a scan
// header with a few bytes of its data, EOI.
export const JPEG = Buffer.from([
  0xFF, 0xD8,
  0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00, 0x12, 0x34, 0xFF, 0x00, 0x56,
  0xFF, 0xD9,
])

export type CameraAuth
  = | { scheme: 'basic' }
    | { scheme: 'digest', algorithms?: Array<'MD5' | 'MD5-sess' | 'SHA-256' | 'SHA-256-sess'>, qop?: boolean, oneHeader?: boolean }

export interface CameraRequest {
  path: string
  host?: string
  authorization?: string
}

export interface FakeSnapshotCamera {
  port: number
  /** http://127.0.0.1:port */
  base: string
  requests: Array<CameraRequest>
  /** The sign-in it asks for; none by default. */
  auth?: CameraAuth
  username: string
  password: string
  /** Answers a path its own way; return false to leave it to the camera. */
  respond?: (request: IncomingMessage, response: ServerResponse) => boolean | void
  /** Lets go of every nonce given so far: the next answer with one is refused, with stale=true if `stale`. */
  forgetNonces: (stale: boolean) => void
  /** The picture at /snap.jpg. */
  image: Buffer
  close: () => Promise<void>
}

function hash(algorithm: string, text: string): string {
  return createHash(algorithm.startsWith('SHA-256') ? 'sha256' : 'md5').update(text).digest('hex')
}

function params(header: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const match of header.matchAll(/(\w+)=(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) {
    found[match[1]!.toLowerCase()] = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3]!
  }
  return found
}

export async function startSnapshotCamera(options: { username?: string, password?: string, auth?: CameraAuth } = {}): Promise<FakeSnapshotCamera> {
  const nonces = new Map<string, 'valid' | 'gone' | 'stale'>()
  const camera = {
    requests: [] as Array<CameraRequest>,
    auth: options.auth,
    username: options.username ?? 'admin',
    password: options.password ?? 'S3ntinel',
    image: JPEG,
  } as FakeSnapshotCamera

  const challenge = (response: ServerResponse, stale = false): void => {
    const auth = camera.auth!
    if (auth.scheme === 'basic') {
      response.setHeader('WWW-Authenticate', 'Basic realm="camera"')
    } else {
      const headers = (auth.algorithms ?? ['MD5']).map((algorithm) => {
        const nonce = randomBytes(12).toString('base64')
        nonces.set(nonce, 'valid')
        return `Digest realm="Login to camera, \\"front\\"", ${auth.qop === false ? '' : 'qop="auth,auth-int", '}algorithm=${algorithm}, nonce="${nonce}", opaque="0pa4ue"${stale ? ', stale=TRUE' : ''}`
      })
      response.setHeader('WWW-Authenticate', auth.oneHeader ? headers.join(', ') : headers)
    }
    response.writeHead(401, { 'Content-Type': 'text/html' })
    response.end('<html>401 Unauthorized</html>')
  }

  const signedIn = (request: IncomingMessage, response: ServerResponse): boolean => {
    const auth = camera.auth
    if (!auth) {
      return true
    }
    const header = request.headers.authorization ?? ''
    if (auth.scheme === 'basic') {
      if (header === `Basic ${Buffer.from(`${camera.username}:${camera.password}`).toString('base64')}`) {
        return true
      }
      challenge(response)
      return false
    }
    if (!header.startsWith('Digest ')) {
      challenge(response)
      return false
    }
    const given = params(header.slice(7))
    const algorithm = given.algorithm ?? 'MD5'
    const state = nonces.get(given.nonce ?? '')
    let ha1 = hash(algorithm, `${camera.username}:${given.realm}:${camera.password}`)
    if (algorithm.endsWith('-sess')) {
      ha1 = hash(algorithm, `${ha1}:${given.nonce}:${given.cnonce}`)
    }
    const ha2 = hash(algorithm, `${request.method}:${given.uri}`)
    const expected = given.qop
      ? hash(algorithm, `${ha1}:${given.nonce}:${given.nc}:${given.cnonce}:${given.qop}:${ha2}`)
      : hash(algorithm, `${ha1}:${given.nonce}:${ha2}`)
    if (state === 'valid' && given.username === camera.username && given.uri === request.url && given.response === expected && given.opaque === '0pa4ue') {
      return true
    }
    challenge(response, state === 'stale')
    return false
  }

  const server: Server = createServer((request, response) => {
    camera.requests.push({ path: request.url ?? '', host: request.headers.host, authorization: request.headers.authorization })
    if (!signedIn(request, response)) {
      return
    }
    if (camera.respond && camera.respond(request, response) !== false) {
      return
    }
    if (request.url?.split('?')[0] === '/snap.jpg') {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' })
      response.end(camera.image)
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  camera.port = (server.address() as { port: number }).port
  camera.base = `http://127.0.0.1:${camera.port}`
  camera.forgetNonces = (stale: boolean) => {
    for (const nonce of nonces.keys()) {
      nonces.set(nonce, stale ? 'stale' : 'gone')
    }
  }
  camera.close = async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  return camera
}
