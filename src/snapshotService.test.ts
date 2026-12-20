import type { SnapshotRequest } from 'homebridge'

import type { Logger } from './logger.js'
import type { PrebufferKeyframe } from './prebuffer.js'
import type { VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FETCHED_SNAPSHOT_KEEP, RUNNING_VIDEO_MAX_AGE, SnapshotService } from './snapshotService.js'

// Stands in for FFmpeg: a snapshot fetched from the camera, a keyframe decoded from the prebuffer,
// or a resize, each answering with what it is and the filter it was given.
interface FakeProcess extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
  args: Array<string>
  input: string
}
const spawned: Array<FakeProcess> = []
let failKeyframes = false

function kind(args: Array<string>): 'keyframe' | 'resize' | 'fetch' {
  return args.includes('mp4') ? 'keyframe' : args.includes('pipe:') ? 'resize' : 'fetch'
}

vi.mock('node:child_process', () => ({
  spawn: vi.fn((_command: string, args: Array<string>) => {
    const process = new EventEmitter() as FakeProcess
    process.stdin = new PassThrough()
    process.stdout = new PassThrough()
    process.stderr = new PassThrough()
    process.args = args
    process.input = ''
    process.stdin.on('data', (data: Buffer) => {
      process.input += data.toString()
    })
    process.kill = vi.fn(() => {
      setImmediate(() => process.emit('close', null, 'SIGKILL'))
      return true
    })
    spawned.push(process)
    setImmediate(() => {
      const filter = args.includes('-filter:v') ? args[args.indexOf('-filter:v') + 1] : 'none'
      if (kind(args) === 'keyframe' && failKeyframes) {
        process.stderr.end('[mov,mp4] moov atom not found\n')
        process.stdout.end()
        process.emit('close', 1, null)
        return
      }
      process.stdout.end(Buffer.from(`${kind(args)} ${filter}`))
      process.stderr.end()
      process.emit('close', 0, null)
    })
    return process
  }),
}))

const PERIODIC = 0

describe('snapshots from the prebuffer', () => {
  let log: Logger
  let keyframe: PrebufferKeyframe | undefined

  beforeEach(() => {
    spawned.splice(0)
    failKeyframes = false
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    keyframe = undefined
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function service(videoConfig: VideoConfig = {}): SnapshotService {
    return new SnapshotService({
      log,
      cameraName: 'Cam',
      videoConfig: { source: '-i rtsp://camera/stream', ...videoConfig },
      videoProcessor: 'ffmpeg',
      keyframe: () => keyframe,
    })
  }

  /** A keyframe the camera sent `age` milliseconds ago. */
  function keyframeOf(age: number): PrebufferKeyframe {
    return { time: Date.now() - age, fragment: { type: 'moof', header: Buffer.alloc(0), data: Buffer.alloc(0), length: 0 }, mp4: () => Buffer.from('fragmented mp4') }
  }

  async function ask(snapshots: SnapshotService, request: Partial<SnapshotRequest> = {}): Promise<string> {
    return (await snapshots.handleRequest({ width: 640, height: 360, ...request } as SnapshotRequest)).toString()
  }

  const scale = `scale='min(640,iw)':'min(360,ih)':force_original_aspect_ratio=decrease`

  it('answers a request without a reason from the newest keyframe, filtered and sized in one pass', async () => {
    keyframe = keyframeOf(4000)
    const snapshots = service({ videoFilter: 'hflip' })

    expect(await ask(snapshots)).toBe(`keyframe hflip,${scale}`)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.input).toBe('fragmented mp4')
    expect(spawned[0]!.args).not.toContain('rtsp://camera/stream')
  })

  it('decodes each keyframe once for each size', async () => {
    keyframe = keyframeOf(1000)
    const snapshots = service()

    await ask(snapshots)
    await ask(snapshots)
    await ask(snapshots, { width: 1280, height: 720 })
    expect(spawned.map(process => kind(process.args))).toEqual(['keyframe', 'keyframe'])

    // The next keyframe is decoded again.
    keyframe = keyframeOf(0)
    await ask(snapshots)
    expect(spawned).toHaveLength(3)
  })

  it('answers the Home app from the prebuffer only with a keyframe no older than a fetched snapshot can be', async () => {
    keyframe = keyframeOf(FETCHED_SNAPSHOT_KEEP - 1000)
    expect(await ask(service(), { reason: PERIODIC })).toBe(`keyframe ${scale}`)

    // Older: a fresh snapshot from the camera, as before.
    spawned.splice(0)
    keyframe = keyframeOf(FETCHED_SNAPSHOT_KEEP + 1000)
    expect(await ask(service(), { reason: PERIODIC })).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])
    expect(spawned[0]!.args).toContain('rtsp://camera/stream')
  })

  it('fetches a snapshot when the newest keyframe is older than a snapshot the Homebridge UI keeps', async () => {
    keyframe = keyframeOf(RUNNING_VIDEO_MAX_AGE + 1000)

    expect(await ask(service())).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])
  })

  it('fetches a snapshot while there is no prebuffer', async () => {
    expect(await ask(service())).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])
  })

  it('leaves the snapshots of a camera with a stillImageSource to it', async () => {
    keyframe = keyframeOf(0)

    await ask(service({ stillImageSource: '-i http://camera/snap.jpg' }))
    expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])
    expect(spawned[0]!.args).toContain('http://camera/snap.jpg')
  })

  it('answers with a posted image before the prebuffer', async () => {
    keyframe = keyframeOf(0)
    const snapshots = service()
    snapshots.useSnapshot(Buffer.from('posted'))

    expect(await ask(snapshots)).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['resize'])
    expect(spawned[0]!.input).toBe('posted')
  })

  it('fetches a snapshot when the keyframe cannot be decoded, and does not try that keyframe again', async () => {
    keyframe = keyframeOf(0)
    failKeyframes = true
    const snapshots = service()

    expect(await ask(snapshots)).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['keyframe', 'fetch', 'resize'])
    expect(vi.mocked(log.debug).mock.calls.some(([message]) => String(message).includes('moov atom not found'))).toBe(true)

    // Within the time a fetched snapshot is kept, the same keyframe is not decoded again.
    await ask(snapshots)
    expect(spawned).toHaveLength(3)
  })
})
