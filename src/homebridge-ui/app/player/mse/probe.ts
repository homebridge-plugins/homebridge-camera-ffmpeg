/**
 * Whether this page can play the preview through Media Source Extensions, and how. The Homebridge
 * UI's content policy decides it: today it has no `media-src`, so `default-src 'self'` keeps a
 * media element from opening a MediaSource, and the probe fails within milliseconds, on the
 * policy's own violation event. Once a Homebridge UI allows `media-src blob:`, it passes, and the
 * Built-in player plays with no new release of this plugin.
 *
 * The ways to attach a MediaSource, tried in order: a Worker's `MediaSourceHandle` as the element's
 * `srcObject`, so that appending happens off the page; the MediaSource itself (or Safari's
 * ManagedMediaSource) as `srcObject`; then a `blob:` URL. One passes only when the element opens
 * the source within a second and a tiny init segment appends. The answer is kept for this page
 * only, never stored.
 */
import type { FromSourceWorker, ToSourceWorker } from './protocol.js'

import { SourceFeeder } from './feeder.js'

export type MseRoute = 'worker' | 'src-object' | 'blob-url'

/** The init segment's type: H.264 Constrained Baseline, level 1. */
export const PROBE_TYPE = 'video/mp4; codecs="avc1.42C00A"'

/** ftyp and moov of one 16 × 16 picture of H.264 Constrained Baseline, as FFmpeg writes them. */
export const PROBE_INIT = 'AAAAHGZ0eXBpc281AAACAGlzbzVpc282bXA0MQAAAsBtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAB53RyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAEAAAABAAAAAAAYNtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAEAAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAEubWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAA7nN0YmwAAACic3RzZAAAAAAAAAABAAAAkmF2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAEAAQAEgAAABIAAAAAAAAAAEMTGF2YyBsaWJ4MjY0AAAAAAAAAAAAAAAAAAAAAAAAAAAY//8AAAAsYXZjQwFCwAr/4QAVZ0LACtp7ARAAAAMAEAAAAwAg8SJqAQAEaM4PyAAAABBwYXNwAAAAAQAAAAEAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAChtdmV4AAAAIHRyZXgAAAAAAAAAAQAAAAEAAAAAAAAAAAAAAAAAAAA9dWR0YQAAADVtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAAhpbHN0'

/** How long the element has to open the source. */
export const PROBE_MS = 1000

/** What the probe needs from the browser; tests give it fakes. */
export interface ProbeEnvironment {
  MediaSource?: typeof MediaSource
  /** Safari's MediaSource for media elements, with the same API. */
  ManagedMediaSource?: typeof MediaSource
  createVideo: () => HTMLVideoElement
  createWorker: () => Worker
  createObjectURL: (source: MediaSource) => string
  revokeObjectURL: (url: string) => void
  /** Where the content policy reports what it blocked. */
  policy: EventTarget
}

function browserEnvironment(): ProbeEnvironment {
  const scope = globalThis as unknown as { MediaSource?: typeof MediaSource, ManagedMediaSource?: typeof MediaSource }
  return {
    MediaSource: scope.MediaSource,
    ManagedMediaSource: scope.ManagedMediaSource,
    createVideo: () => document.createElement('video'),
    createWorker: () => new Worker(new URL('./source.worker.ts', import.meta.url), { type: 'module' }),
    createObjectURL: source => URL.createObjectURL(source),
    revokeObjectURL: url => URL.revokeObjectURL(url),
    policy: document,
  }
}

export function probeInit(): ArrayBuffer {
  const binary = atob(PROBE_INIT)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

/**
 * Resolves with true once the source is open and the init segment is in; false as soon as the
 * policy blocks the element, the element fails, or the time is up.
 */
function attempt(env: ProbeEnvironment, video: HTMLVideoElement, start: (done: (passed: boolean) => void) => void): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const failed = (): void => {
      // eslint-disable-next-line ts/no-use-before-define -- the two end each other
      done(false)
    }
    const done = (passed: boolean): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        env.policy.removeEventListener('securitypolicyviolation', failed)
        video.removeEventListener('error', failed)
        resolve(passed)
      }
    }
    timer = setTimeout(done, PROBE_MS, false)
    env.policy.addEventListener('securitypolicyviolation', failed)
    video.addEventListener('error', failed)
    try {
      start(done)
    } catch {
      done(false)
    }
  })
}

/** Opens a source on the page, then appends the init segment to it. */
function feedOnPage(source: MediaSource, done: (passed: boolean) => void): void {
  source.addEventListener('sourceopen', () => {
    const feeder = new SourceFeeder(source, { appended: () => done(true), error: () => done(false) })
    feeder.open(PROBE_TYPE)
    feeder.append(0, true, probeInit())
  }, { once: true })
}

async function tryWorker(env: ProbeEnvironment): Promise<boolean> {
  const canConstruct = (env.MediaSource as unknown as { canConstructInDedicatedWorker?: boolean } | undefined)?.canConstructInDedicatedWorker
  if (canConstruct !== true) {
    return false
  }
  const video = env.createVideo()
  const worker = env.createWorker()
  const post = (message: ToSourceWorker) => worker.postMessage(message)
  try {
    return await attempt(env, video, (done) => {
      worker.addEventListener('message', (event: MessageEvent<FromSourceWorker>) => {
        const message = event.data
        if (message.t === 'handle') {
          // The DOM library this project compiles with does not list a handle here.
          (video as unknown as { srcObject: MediaSourceHandle }).srcObject = message.handle
        } else if (message.t === 'opened') {
          post({ t: 'source', type: PROBE_TYPE })
          post({ t: 'append', n: 0, key: true, data: probeInit() })
        } else {
          done(message.t === 'appended')
        }
      })
      worker.addEventListener('error', () => done(false))
      post({ t: 'open' })
    })
  } finally {
    worker.terminate()
    release(video)
  }
}

async function tryPage(env: ProbeEnvironment, route: 'src-object' | 'blob-url'): Promise<boolean> {
  const Source = env.ManagedMediaSource ?? env.MediaSource!
  const source = new Source()
  const video = env.createVideo()
  let url: string | undefined
  try {
    return await attempt(env, video, (done) => {
      feedOnPage(source, done)
      if (route === 'src-object') {
        // Chrome takes only a MediaStream or a MediaSourceHandle here, and throws.
        (video as unknown as { srcObject: unknown }).srcObject = source
      } else {
        url = env.createObjectURL(source)
        video.src = url
      }
    })
  } finally {
    release(video)
    if (url) {
      env.revokeObjectURL(url)
    }
  }
}

function release(video: HTMLVideoElement): void {
  try {
    video.srcObject = null
    video.removeAttribute('src')
    video.load()
  } catch {}
}

/** The first way this page can feed a media element, or undefined when there is none. */
export async function probeMse(env: ProbeEnvironment = browserEnvironment()): Promise<MseRoute | undefined> {
  const Source = env.ManagedMediaSource ?? env.MediaSource
  if (!Source || !Source.isTypeSupported(PROBE_TYPE)) {
    return undefined
  }
  if (await tryWorker(env)) {
    return 'worker'
  }
  if (await tryPage(env, 'src-object')) {
    return 'src-object'
  }
  if (await tryPage(env, 'blob-url')) {
    return 'blob-url'
  }
  return undefined
}

let answer: Promise<MseRoute | undefined> | undefined

/** The probe's answer, worked out once for this page. */
export function mseRoute(): Promise<MseRoute | undefined> {
  answer ??= probeMse().catch(() => undefined)
  return answer
}
