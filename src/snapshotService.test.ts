import type { SnapshotRequest } from 'homebridge'

import type { Logger } from './logger.js'
import type { PrebufferKeyframe } from './prebuffer.js'
import type { VideoConfig } from './settings.js'
import type { FakeSnapshotCamera } from './snapshotServer.test.helper.js'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CAMERA_SNAPSHOT_BACKOFF, CAMERA_SNAPSHOT_KEEP, CameraSnapshot, ffmpegAddress, handsToFfmpeg } from './cameraSnapshot.js'
import { snapshotFeedInput } from './ffmpeg/args.js'
import { knownCapabilities } from './ffmpeg/capabilities.js'
import { redactCredentials } from './logger.js'
import { SnapshotDownloadError } from './snapshotDownload.js'
import { takeJpegs } from './snapshotFeeder.js'
import { JPEG, startSnapshotCamera } from './snapshotServer.test.helper.js'
import { CAMERA_SNAPSHOT_LIMIT, CAMERA_SNAPSHOT_WAIT, FETCHED_SNAPSHOT_KEEP, RUNNING_VIDEO_MAX_AGE, SIZES_PER_PICTURE, SNAPSHOT_FFMPEG_LIMIT, SnapshotAbandoned, SnapshotService } from './snapshotService.js'

// Stands in for FFmpeg: a snapshot fetched from the camera, a keyframe decoded from the prebuffer,
// or a resize, each answering with what it is and the filter it was given; or a snapshot feed,
// which runs until it is stopped and writes what each test gives it.
interface FakeProcess extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
  args: Array<string>
  input: string
  closed: boolean
}
const spawned: Array<FakeProcess> = []
// The most FFmpegs that filter, resize or decode a picture that ran at once.
let mostAtOnce = 0
// How long those take, in (fake) milliseconds.
let pictureTime = 0
let failKeyframes = false
let failFilters = false
// How long a fetch takes, in (fake) milliseconds.
let fetchTime = 0

function kind(args: Array<string>): 'feed' | 'keyframe' | 'resize' | 'fetch' {
  return args.includes('image2pipe') ? 'feed' : args.includes('mp4') ? 'keyframe' : args.includes('pipe:') ? 'resize' : 'fetch'
}

function feeds(): Array<FakeProcess> {
  return spawned.filter(process => kind(process.args) === 'feed')
}

// What the FFmpeg can do is unknown unless a test says, as when it has not answered yet.
vi.mock('./ffmpeg/capabilities.js', async importOriginal => ({ ...(await importOriginal<object>()), knownCapabilities: vi.fn(() => undefined) }))

vi.mock('node:child_process', () => ({
  spawn: vi.fn((_command: string, args: Array<string>) => {
    const process = new EventEmitter() as FakeProcess
    process.stdin = new PassThrough()
    process.stdout = new PassThrough()
    process.stderr = new PassThrough()
    process.args = args
    process.input = ''
    process.closed = false
    process.on('close', () => {
      process.closed = true
    })
    process.stdin.on('data', (data: Buffer) => {
      process.input += data.toString()
    })
    process.kill = vi.fn(() => {
      setImmediate(() => process.emit('close', null, 'SIGKILL'))
      return true
    })
    spawned.push(process)
    if (kind(args) === 'resize' || kind(args) === 'keyframe') {
      mostAtOnce = Math.max(mostAtOnce, spawned.filter(other => (kind(other.args) === 'resize' || kind(other.args) === 'keyframe') && !other.closed).length)
    }
    if (kind(args) === 'feed') {
      // FFmpeg quits on "q".
      process.stdin.on('data', (data: Buffer) => {
        if (data.toString().startsWith('q')) {
          setImmediate(() => process.emit('close', 0, null))
        }
      })
      return process
    }
    const finish = (): void => {
      const filter = args.includes('-filter:v') ? args[args.indexOf('-filter:v') + 1] : 'none'
      if (kind(args) === 'resize' && failFilters) {
        process.stderr.end('[mjpeg] invalid data\n')
        process.stdout.end()
        process.emit('close', 1, null)
        return
      }
      if (kind(args) === 'keyframe' && failKeyframes) {
        process.stderr.end('[mov,mp4] moov atom not found\n')
        process.stdout.end()
        process.emit('close', 1, null)
        return
      }
      process.stdout.end(Buffer.from(`${kind(args)} ${filter}`))
      process.stderr.end()
      process.emit('close', 0, null)
    }
    if (kind(args) === 'fetch' && fetchTime > 0) {
      setTimeout(finish, fetchTime)
    } else if (kind(args) !== 'fetch' && pictureTime > 0) {
      setTimeout(finish, pictureTime)
    } else {
      setImmediate(finish)
    }
    return process
  }),
}))

const PERIODIC = 0
const EVENT = 1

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

  it('answers an event, and a request without a reason that is not the UI\'s, from the prebuffer only with a keyframe no older than a fetched snapshot can be', async () => {
    for (const request of [{ reason: EVENT }, { width: 1280, height: 720 }]) {
      spawned.splice(0)
      keyframe = keyframeOf(FETCHED_SNAPSHOT_KEEP - 1000)
      expect(await ask(service(), request), JSON.stringify(request)).toMatch(/^keyframe /)

      // Older: a fresh snapshot from the camera, as before.
      spawned.splice(0)
      keyframe = keyframeOf(FETCHED_SNAPSHOT_KEEP + 1000)
      expect(await ask(service(), request), JSON.stringify(request)).toMatch(/^resize /)
      expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])
      expect(spawned[0]!.args).toContain('rtsp://camera/stream')
    }
  })

  it('answers the Home app\'s periodic requests from a keyframe up to RUNNING_VIDEO_MAX_AGE old, as the UI\'s', async () => {
    const snapshots = new SnapshotService({ log, cameraName: 'Cam', videoConfig: { source: '-i rtsp://camera/stream', debug: true }, videoProcessor: 'ffmpeg', keyframe: () => keyframe, keyframeFrom: 'the newest keyframe HomeKit holds' })
    keyframe = keyframeOf(RUNNING_VIDEO_MAX_AGE - 1000)
    expect(await ask(snapshots, { reason: PERIODIC })).toBe(`keyframe ${scale}`)
    expect(log.debug).toHaveBeenLastCalledWith(expect.stringContaining('(the newest keyframe HomeKit holds, 9.0 seconds old)'), 'Cam', true)
    // An event's, at the same age, is fetched.
    spawned.splice(0)
    expect(await ask(snapshots, { reason: EVENT })).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])

    spawned.splice(0)
    keyframe = keyframeOf(RUNNING_VIDEO_MAX_AGE + 1000)
    expect(await ask(service(), { reason: PERIODIC })).toBe(`resize ${scale}`)
    expect(spawned.map(process => kind(process.args))).toEqual(['fetch', 'resize'])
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

  it('leaves the snapshots of a camera with a stillImageSource that FFmpeg fetches to it', async () => {
    keyframe = keyframeOf(0)

    await ask(service({ stillImageSource: '-user_agent Mozilla -i http://camera/snap.jpg' }))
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

/** A small JPEG, as FFmpeg's encoder writes them: a comment, a scan with a stuffed 0xFF and a restart marker. */
function jpeg(label: string | Buffer): Buffer {
  const comment = Buffer.from(label)
  const length = Buffer.alloc(2)
  length.writeUInt16BE(comment.length + 2)
  return Buffer.concat([
    Buffer.from([0xFF, 0xD8]),
    Buffer.from([0xFF, 0xFE]),
    length,
    comment,
    Buffer.from([0xFF, 0xDA, 0x00, 0x08, 1, 1, 0, 0, 0x3F, 0]),
    Buffer.from([0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56]),
    Buffer.from([0xFF, 0xD9]),
  ])
}

describe('splitting the snapshot feed into pictures', () => {
  it('takes each picture as soon as its end has arrived', () => {
    const first = jpeg('first')
    const second = jpeg(Buffer.from([0xFF, 0xD9, 0xFF, 0xD8]))
    const third = jpeg('third')
    const { images, rest } = takeJpegs(Buffer.concat([first, second, third.subarray(0, 12)]))

    expect(images).toEqual([first, second])
    expect(rest).toEqual(third.subarray(0, 12))
  })

  it('gives the same pictures however the output is cut', () => {
    const output = Buffer.concat([Buffer.from('noise'), jpeg('one'), jpeg('two')])
    for (let cut = 0; cut <= output.length; cut++) {
      const head = takeJpegs(output.subarray(0, cut))
      const tail = takeJpegs(Buffer.concat([head.rest, output.subarray(cut)]))
      expect([...head.images, ...tail.images], `cut at ${cut}`).toEqual([jpeg('one'), jpeg('two')])
      expect(tail.rest.length).toBe(0)
    }
  })
})

describe('where the snapshot feed reads the camera', () => {
  it('reads the stillImageSource when it is video, else the small stream, else the source', () => {
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main', subSource: '-i rtsp://camera/small' })).toBe('-i rtsp://camera/small')
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main' })).toBe('-i rtsp://camera/main')
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main', subSource: '-i rtsp://camera/small', stillImageSource: '-rtsp_transport tcp -i rtsp://camera/still' })).toBe('-rtsp_transport tcp -i rtsp://camera/still')
  })

  it('reads the video of a camera whose own snapshot address is the stillImageSource, for while that fails', () => {
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main', subSource: '-i rtsp://camera/small', stillImageSource: 'http://camera/snap.jpg' })).toBe('-i rtsp://camera/small')
  })

  it('has no feed for a still image over HTTP that FFmpeg fetches, or an input a videoProcessor script picks', () => {
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main', stillImageSource: '-i https://admin:secret@camera/snap.jpg' })).toBeUndefined()
    expect(snapshotFeedInput({ source: 'still' })).toBeUndefined()
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main', stillImageSource: 'still' })).toBeUndefined()
  })
})

describe('the snapshot feed', () => {
  let log: Logger
  let keyframe: PrebufferKeyframe | undefined
  const scale = `scale='min(640,iw)':'min(360,ih)':force_original_aspect_ratio=decrease`

  beforeEach(() => {
    spawned.splice(0)
    failKeyframes = false
    fetchTime = 0
    keyframe = undefined
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    // The fake FFmpeg still answers through setImmediate.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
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

  /** Asks as the Homebridge UI does, or with a reason as the Home app does, and lets the fake time pass that the answer takes. */
  async function ask(snapshots: SnapshotService, request: Partial<SnapshotRequest> = {}): Promise<Buffer> {
    const answer = snapshots.handleRequest({ width: 640, height: 360, ...request } as SnapshotRequest)
    await vi.advanceTimersByTimeAsync(fetchTime)
    return answer
  }

  const quit = (process: FakeProcess): boolean => process.input.startsWith('q')

  /** Lets time pass, while the camera sends a keyframe every 2 seconds to each feed, or none. */
  async function wait(milliseconds: number, keyframes = true): Promise<void> {
    for (let left = milliseconds; left > 0; left -= 2000) {
      for (const feed of feeds().filter(process => keyframes && !process.closed && !quit(process))) {
        feed.stdout.write(jpeg('picture'))
      }
      await vi.advanceTimersByTimeAsync(Math.min(left, 2000))
    }
    await vi.advanceTimersByTimeAsync(0)
  }

  it('starts on the second request without a reason within 30 seconds, and answers from it at once', async () => {
    const snapshots = service({ subSource: '-rtsp_transport tcp -i rtsp://camera/small', videoFilter: 'hflip' })
    await ask(snapshots)
    await wait(15000)
    expect(feeds()).toHaveLength(0)

    // The first is fetched, as the feed has no picture yet.
    expect((await ask(snapshots)).toString()).toBe(`resize ${scale}`)
    expect(feeds()).toHaveLength(1)
    const feed = feeds()[0]!
    expect(feed.args.slice(0, 8)).toEqual(['-rtsp_transport', 'tcp', '-skip_frame', 'nokey', '-threads', '1', '-i', 'rtsp://camera/small'])
    expect(feed.args[feed.args.indexOf('-filter:v') + 1]).toBe(`hflip,${scale}`)

    feed.stdout.write(jpeg('picture'))
    await wait(15000)
    const before = spawned.length
    expect(await ask(snapshots)).toEqual(jpeg('picture'))
    expect(spawned).toHaveLength(before)
  })

  it('writes one picture for each keyframe with -vsync on an FFmpeg older than 5.1, which has no -fps_mode', async () => {
    vi.mocked(knownCapabilities).mockReturnValue({ fpsMode: false, vsync: true, sdpLocalAddress: false })
    try {
      const snapshots = service()
      await ask(snapshots)
      await wait(15000)
      await ask(snapshots)
      const feed = feeds()[0]!
      expect(vi.mocked(knownCapabilities)).toHaveBeenCalledWith('ffmpeg')
      expect(feed.args).not.toContain('-fps_mode')
      expect(feed.args.slice(feed.args.indexOf('-vsync'), feed.args.indexOf('-vsync') + 2)).toEqual(['-vsync', 'passthrough'])
      snapshots.stop()
    } finally {
      vi.mocked(knownCapabilities).mockReturnValue(undefined)
    }
  })

  it('counts requests within 3 seconds as one, as HomeKit asks for several sizes at once', async () => {
    const snapshots = service()
    await ask(snapshots)
    await ask(snapshots, { width: 1280, height: 720 })
    await wait(2000)
    await ask(snapshots, { width: 320, height: 180 })
    await ask(snapshots)
    expect(feeds()).toHaveLength(0)

    await wait(10000)
    await ask(snapshots)
    expect(feeds()).toHaveLength(1)
  })

  it('takes a request without a reason of another size for the Home app\'s: fetched each time, and starting no feed', async () => {
    const snapshots = service()
    // The Home app may give no reason for a camera that does not record; it asks for other sizes than the UI's 640x360.
    for (let poll = 0; poll < 4; poll++) {
      expect((await ask(snapshots, { width: 1280, height: 720 })).toString()).toContain('min(1280,iw)')
      await wait(15000)
    }
    expect(feeds()).toHaveLength(0)

    // The UI's requests still start the feed, and a request of another size still gets a fetched snapshot.
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    expect(feeds()).toHaveLength(1)
    expect(feeds()[0]!.args.join(' ')).toContain('min(640,iw)')
    await wait(4000)
    expect(await ask(snapshots)).toEqual(jpeg('picture'))
    expect((await ask(snapshots, { width: 1280, height: 720 })).toString()).toContain('min(1280,iw)')
  })

  it('stops 45 seconds after the last request without a reason, and at shutdown', async () => {
    const snapshots = service()
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    const feed = feeds()[0]!
    feed.stdout.write(jpeg('picture'))

    // A request with a reason does not keep it going.
    await wait(30000)
    await ask(snapshots, { reason: 0 })
    await wait(14000)
    expect(quit(feed)).toBe(false)
    await wait(1000)
    expect(quit(feed)).toBe(true)

    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    expect(feeds()).toHaveLength(2)
    snapshots.stop()
    expect(quit(feeds()[1]!)).toBe(true)

    // Not again after shutdown.
    await wait(15000)
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    expect(feeds()).toHaveLength(2)
  })

  it('starts after one slow answer, after which the Homebridge UI waits 30, then 60 seconds', async () => {
    const snapshots = service()
    fetchTime = 4000
    await ask(snapshots)
    expect(feeds()).toHaveLength(1)
    feeds()[0]!.stdout.write(jpeg('picture'))

    // The UI asks again 30 seconds after the slow answer: at once from the feed.
    await wait(30000)
    const before = spawned.length
    expect(await ask(snapshots)).toEqual(jpeg('picture'))
    expect(spawned).toHaveLength(before)

    // Then not for 60 seconds: the feed stops after 45, and the next slow answer starts it again.
    await wait(45000)
    expect(quit(feeds()[0]!)).toBe(true)
    await wait(15000)
    await ask(snapshots)
    expect(feeds()).toHaveLength(2)
  })

  it('answers the Home app from it only at the size asked, and an event only with a picture no older than a fetched snapshot can be', async () => {
    const snapshots = service()
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    feeds()[0]!.stdout.write(jpeg('picture'))
    await wait(1000)

    expect(await ask(snapshots, { reason: 0 })).toEqual(jpeg('picture'))
    expect((await ask(snapshots, { reason: 0, width: 1280, height: 720 })).toString()).toContain('resize')
    // The camera's next keyframe is late: an event's request is fetched, a periodic one is not.
    await wait(FETCHED_SNAPSHOT_KEEP, false)
    expect((await ask(snapshots, { reason: 1 })).toString()).toBe(`resize ${scale}`)
    expect(await ask(snapshots, { reason: 0 })).toEqual(jpeg('picture'))
    await wait(RUNNING_VIDEO_MAX_AGE - FETCHED_SNAPSHOT_KEEP, false)
    expect((await ask(snapshots, { reason: 0 })).toString()).toBe(`resize ${scale}`)
  })

  it('restarts after a failure, waiting longer each time, and never runs twice at once', async () => {
    const snapshots = service()
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    feeds()[0]!.emit('close', 1, null)
    await wait(0)

    // Meanwhile snapshots are fetched, and no second feed starts.
    await wait(5000)
    expect((await ask(snapshots)).toString()).toBe(`resize ${scale}`)
    await wait(4999)
    expect(feeds()).toHaveLength(1)
    await wait(1)
    expect(feeds()).toHaveLength(2)

    feeds()[1]!.emit('close', 1, null)
    await wait(10000)
    await ask(snapshots)
    await wait(9999)
    expect(feeds()).toHaveLength(2)
    await wait(1)
    expect(feeds()).toHaveLength(3)
  })

  it('restarts when it gives no picture for 30 seconds', async () => {
    const snapshots = service()
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    const feed = feeds()[0]!
    await wait(20000, false)
    await ask(snapshots)
    await wait(10000, false)
    expect(feed.kill).not.toHaveBeenCalled()
    await wait(10000, false)
    expect(feed.kill).toHaveBeenCalledWith('SIGKILL')
    await ask(snapshots)
    await wait(10000, false)
    expect(feeds()).toHaveLength(2)
  })

  it('waits twice as long for a picture after each time it got none, for a camera whose keyframes are far apart', async () => {
    const snapshots = service()
    const keepAsking = async (milliseconds: number, keyframes: boolean): Promise<void> => {
      for (let left = milliseconds; left > 0; left -= 10000) {
        await wait(Math.min(left, 10000), keyframes)
        await ask(snapshots)
      }
    }
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    await keepAsking(40000, false)
    expect(feeds()[0]!.kill).toHaveBeenCalled()

    // The next one is given 60 seconds.
    await keepAsking(10000, false)
    expect(feeds()).toHaveLength(2)
    await keepAsking(60000, false)
    expect(feeds()[1]!.kill).not.toHaveBeenCalled()
    await keepAsking(10000, false)
    expect(feeds()[1]!.kill).toHaveBeenCalled()

    // And the one after it 120: a keyframe every 90 seconds keeps it going.
    await keepAsking(20000, false)
    expect(feeds()).toHaveLength(3)
    for (let keyframe = 0; keyframe < 3; keyframe++) {
      await keepAsking(80000, false)
      feeds()[2]!.stdout.write(jpeg('picture'))
      await keepAsking(10000, false)
    }
    expect(feeds()[2]!.kill).not.toHaveBeenCalled()
    expect(feeds()).toHaveLength(3)
  })

  it('stops for good when its source turns out to be a still image', async () => {
    const snapshots = service({ stillImageSource: '-f image2 -i /var/lib/camera/latest.jpg' })
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    const feed = feeds()[0]!
    expect(feed.args).toContain('/var/lib/camera/latest.jpg')
    // FFmpeg's output is read before it exits.
    feed.stdout.end(jpeg('the only picture'))
    await new Promise(resolve => setImmediate(resolve))
    feed.emit('close', 0, null)

    for (let poll = 0; poll < 4; poll++) {
      await wait(15000)
      expect((await ask(snapshots)).toString()).toBe(`resize ${scale}`)
    }
    expect(feeds()).toHaveLength(1)
  })

  it('starts again when a camera closes the connection to its video after one picture', async () => {
    const snapshots = service()
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    const feed = feeds()[0]!
    expect(feed.args).toContain('rtsp://camera/stream')
    feed.stdout.end(jpeg('the first picture'))
    await new Promise(resolve => setImmediate(resolve))
    feed.emit('close', 0, null)
    await wait(10000)
    expect(feeds()).toHaveLength(2)
  })

  it('does not run while the camera\'s own snapshot or the prebuffer answers', async () => {
    const camera = await startSnapshotCamera()
    try {
      const own = service({ stillImageSource: `${camera.base}/snap.jpg` })
      keyframe = { time: Date.now(), fragment: { type: 'moof', header: Buffer.alloc(0), data: Buffer.alloc(0), length: 0 }, mp4: () => Buffer.from('mp4') }
      const recording = service()
      for (let poll = 0; poll < 3; poll++) {
        expect(await ask(own)).toEqual(JPEG)
        await ask(recording)
        await wait(15000)
        keyframe!.time = Date.now()
      }
      own.stop()
    } finally {
      await camera.close()
    }
    expect(feeds()).toHaveLength(0)
  })
})

describe('the camera\'s own snapshot', () => {
  let log: Logger
  let keyframe: PrebufferKeyframe | undefined
  let camera: FakeSnapshotCamera
  const scale = `scale='min(640,iw)':'min(360,ih)':force_original_aspect_ratio=decrease`
  // How the fake camera answers /snap.jpg: with its picture, an error, or slowly.
  let answer: 'picture' | 'error' | 'slow'
  const services: Array<SnapshotService> = []

  beforeEach(async () => {
    spawned.splice(0)
    failKeyframes = false
    failFilters = false
    fetchTime = 0
    keyframe = undefined
    answer = 'picture'
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    camera = await startSnapshotCamera()
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg' || answer === 'picture') {
        return false
      }
      if (answer === 'error') {
        response.writeHead(500)
        response.end()
        return
      }
      setTimeout(() => {
        response.writeHead(200, { 'Content-Type': 'image/jpeg' })
        response.end(JPEG)
      }, 300)
    }
  })

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.stop()
    }
    vi.useRealTimers()
    await camera.close()
  })

  function service(videoConfig: VideoConfig = {}, cameraWait?: number, onvif?: unknown, cameraLimit?: number): SnapshotService {
    const snapshots = new SnapshotService({
      log,
      cameraName: 'Cam',
      videoConfig: { source: '-i rtsp://camera/stream', stillImageSource: `${camera.base}/snap.jpg`, ...videoConfig },
      videoProcessor: 'ffmpeg',
      keyframe: () => keyframe,
      cameraWait,
      cameraLimit,
      onvif,
    })
    services.push(snapshots)
    return snapshots
  }

  const ask = async (snapshots: SnapshotService, request: Partial<SnapshotRequest> = {}): Promise<Buffer> => await snapshots.handleRequest({ width: 640, height: 360, ...request } as SnapshotRequest)
  const fresh = { time: 0, fragment: { type: 'moof', header: Buffer.alloc(0), data: Buffer.alloc(0), length: 0 }, mp4: () => Buffer.from('fragmented mp4') }
  const downloads = (): number => camera.requests.filter(request => request.path === '/snap.jpg').length

  it('comes before the prebuffer, and is sent as the camera gives it, without FFmpeg', async () => {
    keyframe = { ...fresh, time: Date.now() }
    const snapshots = service()
    expect(await ask(snapshots)).toEqual(JPEG)
    expect(await ask(snapshots, { width: 1280, height: 720, reason: PERIODIC })).toEqual(JPEG)
    expect(spawned).toHaveLength(0)
    // HomeKit's several sizes at once share one download.
    expect(downloads()).toBe(1)
  })

  it('tells where each one the Home app asked for came from, and when none came', async () => {
    const told = async (snapshots: SnapshotService, request: Partial<SnapshotRequest> = {}): Promise<Array<string | undefined>> => {
      const kinds: Array<string | undefined> = []
      snapshots.onAnswer = kind => void kinds.push(kind)
      await ask(snapshots, { reason: PERIODIC, ...request }).catch(() => {})
      return kinds
    }
    expect(await told(service())).toEqual(['address'])
    expect(await told(service({ stillImageSource: '-i /tmp/still.jpg' }))).toEqual(['still'])
    expect(await told(service({ stillImageSource: undefined }))).toEqual(['video'])
    keyframe = { ...fresh, time: Date.now() }
    expect(await told(service({ stillImageSource: undefined }))).toEqual(['running'])
    const posted = service()
    posted.useSnapshot(JPEG)
    expect(await told(posted)).toEqual(['posted'])
    // The Homebridge UI's tiles are not the Home app's, and one whose asker left did not fail.
    expect(await told(service(), { reason: undefined })).toEqual([])
    keyframe = undefined
    vi.spyOn(SnapshotService.prototype as any, 'fromOthers').mockRejectedValueOnce(new Error('Failed to fetch snapshot.')).mockRejectedValueOnce(new SnapshotAbandoned())
    expect(await told(service({ stillImageSource: undefined }))).toEqual([undefined])
    expect(await told(service({ stillImageSource: undefined }))).toEqual([])
    vi.restoreAllMocks()
  })

  it('goes through one FFmpeg for videoFilter, with the filter and the size, reading the picture on stdin', async () => {
    const snapshots = service({ videoFilter: 'hflip' })
    expect((await ask(snapshots)).toString()).toBe(`resize hflip,${scale}`)
    expect(spawned.map(process => process.args)).toEqual([['-i', 'pipe:', '-frames:v', '1', '-filter:v', `hflip,${scale}`, '-f', 'image2', '-']])
    expect(spawned[0]!.input).toBe(JPEG.toString())
  })

  it('leaves out filters that need the GPU, and sends the picture as it is without others', async () => {
    expect(await ask(service({ videoFilter: 'scale_vaapi=w=640:h=360' }))).toEqual(JPEG)
    expect(await ask(service({ videoFilter: 'none' }))).toEqual(JPEG)
    expect(spawned).toHaveLength(0)
  })

  it('falls back when the filter fails, rather than send an unfiltered picture', async () => {
    failFilters = true
    keyframe = { ...fresh, time: Date.now() }
    expect((await ask(service({ videoFilter: 'hflip' }))).toString()).toBe(`keyframe hflip,${scale}`)
  })

  it('falls back to the prebuffer, then to a snapshot from the video, when it fails', async () => {
    answer = 'error'
    keyframe = { ...fresh, time: Date.now() }
    expect((await ask(service())).toString()).toBe(`keyframe ${scale}`)
    keyframe = undefined
    expect((await ask(service())).toString()).toBe(`resize ${scale}`)
    expect(spawned.filter(process => kind(process.args) === 'fetch')[0]!.args).toContain('rtsp://camera/stream')
  })

  it('gives way to a picture that is at hand when it is slow, and else is waited for, without a connection to the video', async () => {
    answer = 'slow'
    keyframe = { ...fresh, time: Date.now() }
    const snapshots = service({}, 50)
    expect((await ask(snapshots)).toString()).toBe(`keyframe ${scale}`)
    spawned.splice(0)
    keyframe = undefined
    for (let request = 0; request < 4; request++) {
      // As if the last download were longer ago than it is kept.
      Object.assign(snapshots.camera, { pending: undefined })
      expect(await ask(snapshots)).toEqual(JPEG)
    }
    // However often it is slow, it stays the camera's snapshot, and nothing else is asked.
    expect(spawned).toHaveLength(0)
    expect(snapshots.camera.available()).toBe(true)
    expect(log.info).not.toHaveBeenCalled()
  })

  it('has the video asked as well once it takes too long, and goes to it when it fails late', async () => {
    answer = 'slow'
    const snapshots = service({}, 20, undefined, 60)
    expect((await ask(snapshots)).toString()).toBe(`resize ${scale}`)
    expect(spawned.filter(process => kind(process.args) === 'fetch')).toHaveLength(1)

    spawned.splice(0)
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg') {
        return false
      }
      setTimeout(() => {
        response.writeHead(500)
        response.end()
      }, 100)
    }
    expect((await ask(service({}, 20))).toString()).toBe(`resize ${scale}`)
    expect(spawned.filter(process => kind(process.args) === 'fetch')).toHaveLength(1)
  })

  it('is left alone after 3 failures in a row, tried once after a minute, then after twice as long, with one line each way', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    answer = 'error'
    const snapshots = service()
    for (let failure = 0; failure < 3; failure++) {
      await ask(snapshots)
    }
    expect(downloads()).toBe(3)
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenLastCalledWith('The camera\'s own snapshot failed 3 times in a row (last: Failed to fetch snapshot, HTTP status: 500). Taking snapshots from the video for now, and trying the camera\'s again in 1 minute.', 'Cam')

    // Left alone for a minute.
    await ask(snapshots)
    vi.setSystemTime(Date.now() + CAMERA_SNAPSHOT_BACKOFF - 1000)
    await ask(snapshots)
    expect(downloads()).toBe(3)

    // One try, which fails: two minutes.
    vi.setSystemTime(Date.now() + 1000)
    await ask(snapshots)
    expect(downloads()).toBe(4)
    vi.setSystemTime(Date.now() + 2 * CAMERA_SNAPSHOT_BACKOFF - 1000)
    await ask(snapshots)
    expect(downloads()).toBe(4)
    expect(log.info).toHaveBeenCalledTimes(1)

    // It works again.
    answer = 'picture'
    vi.setSystemTime(Date.now() + 1000)
    expect(await ask(snapshots)).toEqual(JPEG)
    expect(log.info).toHaveBeenLastCalledWith('The camera\'s own snapshot works again.', 'Cam')
  })

  it('has failed once for each download that another picture answered in place of, however it ends', async () => {
    vi.useFakeTimers()
    let fails = false
    const own = new CameraSnapshot({
      log,
      cameraName: 'Cam',
      address: 'http://192.0.2.1/snap.jpg',
      download: () => new Promise((resolve, reject) => setTimeout(() => fails ? reject(new Error('Too late.')) : resolve({ image: JPEG, type: 'image/jpeg', address: 'http://192.0.2.1/snap.jpg' }), 200)),
    })
    const once = async (replaced: boolean): Promise<void> => {
      const { image, replaced: tell } = own.take()
      image.catch(() => {})
      await vi.advanceTimersByTimeAsync(150)
      if (replaced) {
        // Two requests share it.
        tell()
        own.take().replaced()
      }
      await vi.advanceTimersByTimeAsync(50 + CAMERA_SNAPSHOT_KEEP)
    }
    await once(true)
    await once(true)
    // One that is only slow is the camera's picture, and it works.
    await once(false)
    await once(true)
    fails = true
    await once(true)
    expect(own.available()).toBe(true)
    await once(true)
    expect(own.available()).toBe(false)
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenLastCalledWith('The camera\'s own snapshot failed 3 times in a row (last: no picture after 0.1 seconds). Taking snapshots from the video for now, and trying the camera\'s again in 1 minute.', 'Cam')
  })

  it('starts no feed for the Homebridge UI while it works, and the feed of the video while it is left alone', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const snapshots = service({ subSource: '-i rtsp://camera/small' })
    for (let poll = 0; poll < 4; poll++) {
      expect(await ask(snapshots)).toEqual(JPEG)
      await vi.advanceTimersByTimeAsync(15000)
    }
    expect(feeds()).toHaveLength(0)

    answer = 'error'
    for (let poll = 0; poll < 5; poll++) {
      await ask(snapshots)
      await vi.advanceTimersByTimeAsync(15000)
    }
    expect(feeds().length).toBeGreaterThan(0)
    expect(feeds()[0]!.args).toContain('rtsp://camera/small')
  })

  it('starts the feed for the Homebridge UI when it takes longer than the UI waits, and only then', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    let takes = 4000
    const own = async (): Promise<any> => await new Promise(resolve => setTimeout(resolve, takes, { image: JPEG, type: 'image/jpeg' }))
    const poll = async (snapshots: SnapshotService, request: Partial<SnapshotRequest> = {}): Promise<void> => {
      const asked = ask(snapshots, request)
      await vi.advanceTimersByTimeAsync(takes)
      expect(await asked).toEqual(JPEG)
      await vi.advanceTimersByTimeAsync(15000)
    }
    const snapshots = service()
    Object.assign(snapshots.camera, { download: own })
    await poll(snapshots)
    await poll(snapshots)
    takes = 6000
    await poll(snapshots, { reason: PERIODIC })
    expect(feeds()).toHaveLength(0)
    await poll(snapshots)
    expect(feeds()).toHaveLength(1)
    expect(spawned).toHaveLength(1)
  })

  it('is not used once it answers with something that is not a JPEG: FFmpeg fetches the address, as before', async () => {
    keyframe = { ...fresh, time: Date.now() }
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg') {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' })
      response.write('--frame\r\n')
    }
    const snapshots = service()
    expect((await ask(snapshots)).toString()).toBe(`resize ${scale}`)
    expect(spawned[0]!.args.slice(0, 4)).toEqual(['-threads', '1', '-i', `${camera.base}/snap.jpg`])
    expect(log.info).toHaveBeenCalledWith('Still Image Source answers with an MJPEG video stream, not a JPEG: FFmpeg fetches it from now on.', 'Cam')
    expect(snapshots.camera.available()).toBe(false)
  })

  it('hands FFmpeg an address on the camera\'s ONVIF host that is not a JPEG, with the ONVIF sign-in over https only', async () => {
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg') {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html>Sign in</html>')
    }
    const onvif = { address: 'http://127.0.0.1/onvif/device_service', username: 'admin', password: 'S3ntinel' }
    const snapshots = service({}, undefined, onvif)
    await ask(snapshots)
    expect(snapshots.camera.handedToFfmpeg).toBe(true)
    // FFmpeg answers a Basic challenge too: over plain http it gets no ONVIF password.
    expect(snapshots.fetchInput()).toBe(`-i ${camera.base}/snap.jpg`)
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('S3ntinel')
    const secure = 'https://127.0.0.1:8443/snap.jpg'
    expect(ffmpegAddress(secure, onvif)).toBe('https://admin:S3ntinel@127.0.0.1:8443/snap.jpg')
    // A password FFmpeg could not read there, and the log could not hide, is not put in.
    expect(ffmpegAddress(secure, { ...onvif, password: 'S3n/tinel' })).toBe(secure)
    expect(ffmpegAddress(secure, { ...onvif, password: 'S3n@ti:nel' })).toBe('https://admin:S3n@ti:nel@127.0.0.1:8443/snap.jpg')
    // The log hides the password of what is put in, as every line the plugin logs goes through redactCredentials.
    expect(redactCredentials(`Snapshot command: ffmpeg -i ${ffmpegAddress(secure, { ...onvif, password: 'S3n@ti:nel' })}`)).not.toMatch(/S3ntinel|S3n@ti|ti:nel/)
  })

  it('takes snapshots from the video for an address on the camera\'s ONVIF host over http that asked for the ONVIF sign-in and is not a JPEG, or asks for Basic', async () => {
    const onvif = { address: 'http://127.0.0.1/onvif/device_service', username: 'admin', password: 'S3ntinel' }
    camera.auth = { scheme: 'digest' }
    camera.username = 'admin'
    camera.password = 'S3ntinel'
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg' || !request.headers.authorization) {
        return false
      }
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html>Sign in</html>')
    }
    const signedIn = service({}, undefined, onvif)
    await ask(signedIn)
    expect(signedIn.camera.handedToFfmpeg).toBe(false)
    expect(signedIn.camera.available()).toBe(false)
    expect(signedIn.fetchInput()).toBe('-i rtsp://camera/stream')
    expect(log.info).toHaveBeenCalledWith('Still Image Source answers with a web page, not a JPEG: snapshots come from the video, as the camera\'s ONVIF password is not sent over plain http, where FFmpeg answers a Basic sign-in in clear. With the user name and password in the address, FFmpeg fetches it.', 'Cam')

    camera.auth = { scheme: 'basic' }
    camera.respond = undefined
    const basic = service({}, undefined, onvif)
    await ask(basic)
    expect(basic.camera.handedToFfmpeg).toBe(false)
    expect(basic.camera.available()).toBe(false)
    expect(log.info).toHaveBeenCalledWith('Still Image Source asks for a Basic sign-in over plain http: snapshots come from the video, as the camera\'s ONVIF password is not sent in clear. With the user name and password in the address, the plugin signs in with them.', 'Cam')
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('S3ntinel')
  })

  it('does not take an ONVIF address that asks for Basic over http, and counts a Basic challenge after Digest as a failure', async () => {
    const onvif = { address: 'http://192.0.2.5/onvif/device_service', username: 'admin', password: 'S3ntinel' }
    const clear = async (): Promise<never> => {
      throw new SnapshotDownloadError('clear-sign-in', 'The camera asks for a Basic sign-in for its snapshot over plain http.')
    }
    const fromOnvif = new CameraSnapshot({ log, cameraName: 'Cam', onvif, download: clear })
    expect(await fromOnvif.tryOnvif('http://192.0.2.5/snap.jpg')).toEqual({ result: 'not-snapshot' })
    expect(log.info).toHaveBeenCalledWith('The snapshot address the camera gives through ONVIF asks for a Basic sign-in over plain http: snapshots come from the video.', 'Cam')
    const downgrade = async (): Promise<never> => {
      throw new SnapshotDownloadError('downgrade', 'The camera asked for a Basic sign-in for its snapshot where it asked for Digest before.')
    }
    const configured = new CameraSnapshot({ log, cameraName: 'Cam', address: 'http://admin:S3ntinel@192.0.2.5/snap.jpg', download: downgrade })
    await expect(configured.take().image).rejects.toThrow('Digest before')
    // A failure like any other: neither FFmpeg, which would answer Basic, nor the end of the address.
    expect(configured.handedToFfmpeg).toBe(false)
    expect(configured.available()).toBe(true)
    expect(log.debug).toHaveBeenCalledWith('The camera\'s own snapshot failed (The camera asked for a Basic sign-in for its snapshot where it asked for Digest before).', 'Cam', undefined)
  })

  it('does not use an ONVIF address that sends the request on to another host, nor hand FFmpeg one that sends it to this computer', async () => {
    const download = vi.fn(async (): Promise<never> => {
      throw new SnapshotDownloadError('refused-redirect', 'The snapshot address sent the request on to another host; it is not followed there.')
    })
    const onvif = { address: 'http://192.0.2.5/onvif/device_service', username: 'admin', password: 'S3ntinel' }
    const fromOnvif = new CameraSnapshot({ log, cameraName: 'Cam', onvif, download })
    expect(await fromOnvif.tryOnvif('http://192.0.2.5/snap.jpg')).toEqual({ result: 'not-snapshot' })
    expect(download).toHaveBeenCalledWith('http://192.0.2.5/snap.jpg', expect.objectContaining({ sameHost: true }))
    expect(log.info).toHaveBeenCalledWith('The snapshot address the camera gives through ONVIF sends the request on to another host: snapshots come from the video.', 'Cam')
    // FFmpeg would follow it.
    const configured = new CameraSnapshot({ log, cameraName: 'Cam', address: 'http://192.0.2.5/snap.jpg', form: 'ffmpeg', download })
    await expect(configured.take().image).rejects.toThrow('not followed')
    expect(download).toHaveBeenLastCalledWith('http://192.0.2.5/snap.jpg', expect.objectContaining({ sameHost: false }))
    expect(configured.handedToFfmpeg).toBe(false)
    expect(configured.available()).toBe(true)
  })

  it('does not hand FFmpeg the camera\'s ONVIF password for an address whose certificate Node did not trust', async () => {
    const untrusted = async (): Promise<never> => {
      throw new SnapshotDownloadError('certificate', 'The camera\'s certificate could not be verified (self-signed certificate).', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
    }
    const onvif = { address: 'http://192.0.2.5/onvif/device_service', username: 'admin', password: 'S3ntinel' }
    const signedByOnvif = new CameraSnapshot({ log, cameraName: 'Cam', address: 'https://192.0.2.5/snap.jpg', onvif, download: untrusted })
    await expect(signedByOnvif.take().image).rejects.toThrow('certificate')
    expect(signedByOnvif.handedToFfmpeg).toBe(false)
    expect(signedByOnvif.available()).toBe(false)
    expect(log.info).toHaveBeenCalledWith('Still Image Source has a certificate Node.js does not trust (self-signed certificate): snapshots come from the video, as the camera\'s ONVIF password is not sent to a host whose certificate could not be checked. With the user name and password in the address, FFmpeg fetches it.', 'Cam')
    // Its own user name and password, or none: FFmpeg fetches it, as before.
    const own = new CameraSnapshot({ log, cameraName: 'Cam', address: 'https://admin:S3ntinel@192.0.2.5/snap.jpg', onvif, download: untrusted })
    await expect(own.take().image).rejects.toThrow('certificate')
    expect(own.handedToFfmpeg).toBe(true)
  })

  it('counts an untrusted certificate as a failure, and never hands the address to FFmpeg, once a download there worked', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    let trusted = true
    const download = vi.fn(async () => {
      if (trusted) {
        return { image: JPEG, type: 'image/jpeg' }
      }
      throw new SnapshotDownloadError('certificate', 'The camera\'s certificate could not be verified (self-signed certificate).', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
    })
    const snapshot = new CameraSnapshot({ log, cameraName: 'Cam', address: 'https://admin:S3ntinel@192.0.2.5/snap.jpg', download: download as any })
    expect(await snapshot.take().image).toEqual(JPEG)
    trusted = false
    for (let index = 0; index < 3; index++) {
      vi.advanceTimersByTime(CAMERA_SNAPSHOT_KEEP)
      await expect(snapshot.take().image).rejects.toThrow('certificate')
    }
    expect(snapshot.handedToFfmpeg).toBe(false)
    // Three in a row: the address waits, as for any failure.
    expect(snapshot.available()).toBe(false)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledWith('The camera\'s snapshot address now has a certificate Node.js does not trust, where it was trusted before: the certificate changed, or something else answers there. Snapshots come from the video until it is trusted again; the plugin keeps trying, less often.', 'Cam')
    expect(log.info).toHaveBeenCalledWith('The camera\'s own snapshot failed 3 times in a row (last: The camera\'s certificate could not be verified (self-signed certificate)). Taking snapshots from the video for now, and trying the camera\'s again in 1 minute.', 'Cam')
    // Trusted again after the wait: it works, and a later change is told again.
    vi.advanceTimersByTime(CAMERA_SNAPSHOT_BACKOFF)
    trusted = true
    expect(snapshot.available()).toBe(true)
    expect(await snapshot.take().image).toEqual(JPEG)
    trusted = false
    vi.advanceTimersByTime(CAMERA_SNAPSHOT_KEEP)
    await expect(snapshot.take().image).rejects.toThrow('certificate')
    expect(log.warn).toHaveBeenCalledTimes(2)
    expect(snapshot.handedToFfmpeg).toBe(false)

    // One never trusted since start-up, as a camera with its own certificate, goes to FFmpeg as before.
    const selfSigned = new CameraSnapshot({ log, cameraName: 'Cam', address: 'https://admin:S3ntinel@192.0.2.5/snap.jpg', download: download as any })
    await expect(selfSigned.take().image).rejects.toThrow('certificate')
    expect(selfSigned.handedToFfmpeg).toBe(true)
  })

  it('keeps an address from ONVIF that worked when its certificate is no longer trusted, as a failure', async () => {
    let trusted = true
    const download = vi.fn(async () => {
      if (trusted) {
        return { image: JPEG, type: 'image/jpeg' }
      }
      throw new SnapshotDownloadError('certificate', 'The camera\'s certificate could not be verified (certificate has expired).', { code: 'CERT_HAS_EXPIRED' })
    })
    const onvif = { address: 'http://192.0.2.5/onvif/device_service', username: 'admin', password: 'S3ntinel' }
    const snapshot = new CameraSnapshot({ log, cameraName: 'Cam', onvif, download: download as any })
    expect(await snapshot.tryOnvif('https://192.0.2.5/snap.jpg')).toEqual({ result: 'used' })
    trusted = false
    await expect(snapshot.take().image).rejects.toThrow('certificate')
    expect(snapshot.origin).toBe('onvif')
    expect(snapshot.available()).toBe(true)
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('stays the camera\'s snapshot once it gave one, whatever it answers later, and is used again after a wait', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let body: Buffer | string | undefined
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg' || body === undefined) {
        return false
      }
      response.writeHead(200, { 'Content-Type': typeof body === 'string' ? 'text/html' : 'image/jpeg' })
      response.end(body)
    }
    for (const stillImageSource of [`${camera.base}/snap.jpg`, `-i ${camera.base}/snap.jpg`]) {
      body = undefined
      vi.mocked(log.info).mockClear()
      const snapshots = service({ stillImageSource })
      expect(await ask(snapshots)).toEqual(JPEG)
      const later = async (answered: Buffer | string | undefined, wait = CAMERA_SNAPSHOT_KEEP): Promise<string> => {
        body = answered
        // As if the last download were longer ago than it is kept.
        Object.assign(snapshots.camera, { pending: undefined })
        vi.setSystemTime(Date.now() + wait)
        return (await ask(snapshots)).toString()
      }
      // A picture cut off, and the page of a camera that restarts: from the video, this once.
      expect(await later(JPEG.subarray(0, JPEG.length - 2))).toBe(`resize ${scale}`)
      expect(await later('<html>Starting</html>')).toBe(`resize ${scale}`)
      expect(snapshots.camera.handedToFfmpeg).toBe(false)
      expect(snapshots.camera.available()).toBe(true)
      expect(await later(undefined)).toBe(JPEG.toString())
      expect(log.info).not.toHaveBeenCalled()
      // Three in a row, and it waits as after any failure.
      for (let time = 0; time < 3; time++) {
        await later('<html>Starting</html>')
      }
      expect(snapshots.camera.available()).toBe(false)
      expect(snapshots.camera.handedToFfmpeg).toBe(false)
      expect(snapshots.fetchInput()).toBe('-i rtsp://camera/stream')
      expect(await later(undefined, CAMERA_SNAPSHOT_BACKOFF)).toBe(JPEG.toString())
      expect(log.info).toHaveBeenLastCalledWith('The camera\'s own snapshot works again.', 'Cam')
    }
  })

  describe('in FFmpeg\'s form', () => {
    const form = (options = ''): string => `${options} -i http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`.trim()

    it('is downloaded by the plugin first, signed in with the user name and password in it', async () => {
      camera.auth = { scheme: 'digest', algorithms: ['SHA-256'] }
      keyframe = { ...fresh, time: Date.now() }
      const snapshots = service({ stillImageSource: form('-f mjpeg') })
      expect(await ask(snapshots)).toEqual(JPEG)
      expect(spawned).toEqual([])
      expect(camera.requests.at(-1)!.authorization).toMatch(/^Digest username="admin", realm=.*algorithm=SHA-256/)
      expect(snapshots.camera.origin).toBe('configured')
    })

    it('goes back to FFmpeg, as written, once the camera sends an MJPEG stream, and asks the camera no more itself', async () => {
      let closed = 0
      camera.respond = (request, response) => {
        if (request.url !== '/snap.jpg') {
          return false
        }
        response.on('close', () => (closed += 1))
        response.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' })
        response.write('--frame\r\n')
      }
      const still = form('-f mjpeg')
      const snapshots = service({ stillImageSource: still })
      expect((await ask(snapshots)).toString()).toBe(`resize ${scale}`)
      // Not read past its headers: the stream is closed at once.
      await vi.waitFor(() => expect(closed).toBe(1))
      expect(spawned[0]!.args.slice(0, 6)).toEqual(['-f', 'mjpeg', '-threads', '1', '-i', `http://admin:S3ntinel@127.0.0.1:${camera.port}/snap.jpg`])
      expect(log.info).toHaveBeenCalledTimes(1)
      expect(log.info).toHaveBeenCalledWith('Still Image Source answers with an MJPEG video stream, not a JPEG: FFmpeg fetches it from now on.', 'Cam')
      expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('S3ntinel')
      const asked = camera.requests.length
      expect(snapshots.fetchInput()).toBe(still)
      expect(snapshots.camera.available()).toBe(false)
      await ask(snapshots, { width: 1280, height: 720 })
      expect(camera.requests).toHaveLength(asked)
      expect(log.info).toHaveBeenCalledTimes(1)
    })

    it('goes back to FFmpeg for an HTTP status, where a plain address falls back to the video', async () => {
      answer = 'error'
      const snapshots = service({ stillImageSource: form() })
      await ask(snapshots)
      expect(snapshots.camera.handedToFfmpeg).toBe(true)
      expect(log.info).toHaveBeenCalledWith('Still Image Source gave Node.js no picture (Failed to fetch snapshot, HTTP status: 500): FFmpeg fetches it from now on.', 'Cam')
      const plain = service({ stillImageSource: `${camera.base}/snap.jpg` })
      await ask(plain)
      expect(plain.camera.handedToFfmpeg).toBe(false)
      expect(plain.fetchInput()).toBe('-i rtsp://camera/stream')
    })

    it('stays with FFmpeg for any other option, or input, and the plugin does not ask the camera', async () => {
      for (const still of [form('-user_agent Mozilla'), form('-rtsp_transport tcp'), `${form()} -i rtsp://camera/still`, `-i rtsp://127.0.0.1:${camera.port}/snap.jpg`]) {
        spawned.splice(0)
        const snapshots = service({ stillImageSource: still })
        await ask(snapshots)
        expect(snapshots.camera.origin, still).toBeUndefined()
        // As written, with the one decoder thread the plugin puts before the first input.
        const args = spawned[0]!.args
        const withoutThreads = args.filter((arg, i) => arg !== '-threads' && args[i - 1] !== '-threads')
        expect(withoutThreads.slice(0, still.split(' ').length), still).toEqual(still.split(' '))
      }
      expect(camera.requests).toEqual([])
    })

    it('does not sign in with the camera\'s ONVIF user name and password, which only a plain address does', async () => {
      camera.auth = { scheme: 'basic' }
      const onvif = { address: 'http://127.0.0.1/onvif/device_service', username: 'admin', password: 'S3ntinel' }
      const snapshots = service({ stillImageSource: `-i ${camera.base}/snap.jpg` }, undefined, onvif)
      await ask(snapshots)
      expect(camera.requests.every(request => request.authorization === undefined)).toBe(true)
      // No user name and password of its own to send: a failure, not FFmpeg's.
      expect(snapshots.camera.handedToFfmpeg).toBe(false)
    })
  })

  it('hands an address back to FFmpeg as its form says', () => {
    const failure = (kind: any, details = {}): SnapshotDownloadError => new SnapshotDownloadError(kind, 'Why.', details)
    const own = 'http://admin:S3ntinel@192.0.2.5/snap.jpg'
    const bare = 'http://192.0.2.5/snap.jpg'
    for (const form of ['plain', 'ffmpeg'] as const) {
      expect(handsToFfmpeg(failure('not-jpeg'), form, bare), form).toBe(true)
      expect(handsToFfmpeg(failure('certificate'), form, bare), form).toBe(true)
      expect(handsToFfmpeg(failure('network'), form, own), form).toBe(false)
      expect(handsToFfmpeg(failure('timeout', { received: 0 }), form, own), form).toBe(false)
      expect(handsToFfmpeg(failure('aborted'), form, own), form).toBe(false)
      expect(handsToFfmpeg(failure('auth'), form, bare), form).toBe(false)
    }
    for (const kind of ['status', 'too-large', 'redirects']) {
      expect(handsToFfmpeg(failure(kind), 'ffmpeg', bare), kind).toBe(true)
      expect(handsToFfmpeg(failure(kind), 'plain', bare), kind).toBe(false)
    }
    // Still sending at the timeout, as a stream labelled as a picture does.
    expect(handsToFfmpeg(failure('timeout', { received: 4096 }), 'ffmpeg', bare)).toBe(true)
    expect(handsToFfmpeg(failure('timeout', { received: 4096 }), 'plain', bare)).toBe(false)
    // A refused user name and password of its own: FFmpeg signs in its own way.
    expect(handsToFfmpeg(failure('auth'), 'ffmpeg', own)).toBe(true)
    expect(handsToFfmpeg(failure('auth'), 'plain', own)).toBe(false)
  })

  it('waits 3 seconds for the camera by default, and 8 before it asks the video', () => {
    expect([CAMERA_SNAPSHOT_WAIT, CAMERA_SNAPSHOT_LIMIT]).toEqual([3000, 8000])
  })
})

describe('the FFmpegs a camera\'s snapshots start', () => {
  let log: Logger
  let camera: FakeSnapshotCamera
  const services: Array<SnapshotService> = []

  beforeEach(async () => {
    spawned.splice(0)
    mostAtOnce = 0
    pictureTime = 0
    fetchTime = 0
    failKeyframes = false
    failFilters = false
    log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any
    camera = await startSnapshotCamera()
  })

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.stop()
    }
    vi.useRealTimers()
    await camera.close()
  })

  function service(videoConfig: VideoConfig = {}, keyframe?: () => PrebufferKeyframe | undefined): SnapshotService {
    const snapshots = new SnapshotService({ log, cameraName: 'Cam', videoConfig: { source: '-i rtsp://camera/stream', ...videoConfig }, videoProcessor: 'ffmpeg', keyframe })
    services.push(snapshots)
    return snapshots
  }
  const sizes = Array.from({ length: 40 }, (_, index) => ({ width: 320 + 8 * index, height: 180 + 2 * index }))
  const scaleOf = (width: number, height: number): string => `scale='min(${width},iw)':'min(${height},ih)':force_original_aspect_ratio=decrease`
  const working = (): Array<FakeProcess> => spawned.filter(process => kind(process.args) === 'resize' || kind(process.args) === 'keyframe')

  it('filter the camera\'s own snapshot in a few sizes, a few at a time, and never send it unfiltered', async () => {
    pictureTime = 20
    const snapshots = service({ stillImageSource: `${camera.base}/snap.jpg`, videoFilter: 'hflip' })
    const answers = await Promise.all(sizes.map(async size => (await snapshots.handleRequest(size as SnapshotRequest)).toString()))
    expect(working()).toHaveLength(SIZES_PER_PICTURE)
    expect(mostAtOnce).toBe(SNAPSHOT_FFMPEG_LIMIT)
    expect(answers.every(answer => answer.startsWith('resize hflip,scale='))).toBe(true)
    // The first sizes asked are made; a larger one takes the largest of them, a smaller the nearest above it.
    expect(answers[0]).toBe(`resize hflip,${scaleOf(320, 180)}`)
    expect(answers[39]).toBe(`resize hflip,${scaleOf(344, 186)}`)
    expect((await snapshots.handleRequest({ width: 100, height: 50 } as SnapshotRequest)).toString()).toBe(`resize hflip,${scaleOf(320, 180)}`)
  })

  it('resize a fetched snapshot and decode a keyframe in a few sizes, a few at a time', async () => {
    pictureTime = 20
    const fetched = service()
    await Promise.all(sizes.map(async size => await fetched.handleRequest(size as SnapshotRequest)))
    expect(spawned.filter(process => kind(process.args) === 'fetch')).toHaveLength(1)
    expect(working()).toHaveLength(SIZES_PER_PICTURE)
    expect(mostAtOnce).toBe(SNAPSHOT_FFMPEG_LIMIT)

    spawned.splice(0)
    mostAtOnce = 0
    const keyframe = { time: Date.now(), fragment: {}, mp4: () => Buffer.from('fragmented mp4') } as any
    const decoded = service({}, () => keyframe)
    const answers = await Promise.all(sizes.map(async size => (await decoded.handleRequest(size as SnapshotRequest)).toString()))
    expect(spawned).toHaveLength(SIZES_PER_PICTURE)
    expect(mostAtOnce).toBe(SNAPSHOT_FFMPEG_LIMIT)
    expect(answers.every(answer => answer.startsWith('keyframe scale='))).toBe(true)
  })

  it('answer a request whose asker is gone at once, and stop the work nobody else waits on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    fetchTime = 10_000
    const snapshots = service()
    const gone = new AbortController()
    const asked = snapshots.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest, { signal: gone.signal })
    await vi.advanceTimersByTimeAsync(0)
    const fetch = spawned.find(process => kind(process.args) === 'fetch')!
    expect(fetch.kill).not.toHaveBeenCalled()
    gone.abort()
    await expect(asked).rejects.toBeInstanceOf(SnapshotAbandoned)
    // The fetch was its alone: FFmpeg is stopped, and the next request fetches anew.
    expect(fetch.kill).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    const next = snapshots.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest)
    await vi.advanceTimersByTimeAsync(fetchTime)
    expect((await next).toString()).toMatch(/^resize scale=/)
    expect(spawned.filter(process => kind(process.args) === 'fetch')).toHaveLength(2)

    // Shared with a request that still waits: it goes on.
    spawned.splice(0)
    const other = new AbortController()
    const shared = service()
    const leaving = shared.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest, { signal: other.signal })
    const staying = shared.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest)
    await vi.advanceTimersByTimeAsync(0)
    other.abort()
    await expect(leaving).rejects.toBeInstanceOf(SnapshotAbandoned)
    await vi.advanceTimersByTimeAsync(fetchTime)
    expect((await staying).toString()).toMatch(/^resize scale=/)
    expect(spawned.find(process => kind(process.args) === 'fetch')!.kill).not.toHaveBeenCalled()

    // One already gone is not started at all.
    spawned.splice(0)
    await expect(shared.handleRequest({ width: 640, height: 360 } as SnapshotRequest, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(SnapshotAbandoned)
    expect(spawned).toHaveLength(0)
  })

  it('fetch anew for a request that comes while a fetch everyone left is being stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    fetchTime = 10_000
    const snapshots = service()
    const gone = new AbortController()
    const leaving = snapshots.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest, { signal: gone.signal })
    await vi.advanceTimersByTimeAsync(0)
    gone.abort()
    // FFmpeg has not ended yet.
    const next = snapshots.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest)
    await expect(leaving).rejects.toBeInstanceOf(SnapshotAbandoned)
    await vi.advanceTimersByTimeAsync(fetchTime)
    expect((await next).toString()).toMatch(/^resize scale=/)
    expect(spawned.filter(process => kind(process.args) === 'fetch')).toHaveLength(2)
  })

  it('do not fetch from the video for a request whose asker left while the camera\'s own snapshot failed', async () => {
    const gone = new AbortController()
    camera.respond = (request, response) => {
      if (request.url !== '/snap.jpg') {
        return false
      }
      gone.abort()
      setTimeout(() => {
        response.writeHead(500)
        response.end()
      }, 20)
    }
    const snapshots = service({ stillImageSource: `${camera.base}/snap.jpg` })
    await expect(snapshots.handleRequest({ width: 640, height: 360 } as SnapshotRequest, { signal: gone.signal })).rejects.toBeInstanceOf(SnapshotAbandoned)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(spawned).toHaveLength(0)
  })

  it('do not start a filter, resize or decode that waits its turn once nobody waits on it', async () => {
    pictureTime = 50
    const keyframe = { time: Date.now(), fragment: {}, mp4: () => Buffer.from('fragmented mp4') } as any
    const snapshots = service({}, () => keyframe)
    const kept = [snapshots.handleRequest({ width: 320, height: 180 } as SnapshotRequest), snapshots.handleRequest({ width: 480, height: 270 } as SnapshotRequest)]
    const gone = new AbortController()
    const waiting = snapshots.handleRequest({ width: 640, height: 360 } as SnapshotRequest, { signal: gone.signal })
    await new Promise(resolve => setImmediate(resolve))
    expect(spawned).toHaveLength(SNAPSHOT_FFMPEG_LIMIT)
    gone.abort()
    await expect(waiting).rejects.toBeInstanceOf(SnapshotAbandoned)
    await Promise.all(kept)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(spawned).toHaveLength(SNAPSHOT_FFMPEG_LIMIT)
    // Asked again, it is made.
    expect((await snapshots.handleRequest({ width: 640, height: 360 } as SnapshotRequest)).toString()).toBe(`keyframe ${scaleOf(640, 360)}`)
  })

  it('fetch a size from a smaller stream known to cover it, each input once for the requests that come together', async () => {
    const snapshots = new SnapshotService({
      log,
      cameraName: 'Cam',
      videoConfig: { source: '-i rtsp://camera/main', subSource: '-i rtsp://camera/sub' },
      videoProcessor: 'ffmpeg',
      fetchInputFor: (width, height) => width <= 640 && height <= 360 ? '-i rtsp://camera/sub' : undefined,
    })
    services.push(snapshots)
    await Promise.all([
      snapshots.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest),
      snapshots.handleRequest({ width: 320, height: 180, reason: PERIODIC } as SnapshotRequest),
      snapshots.handleRequest({ width: 1920, height: 1080, reason: PERIODIC } as SnapshotRequest),
    ])
    const fetches = spawned.filter(process => kind(process.args) === 'fetch').map(process => process.args[process.args.indexOf('-i') + 1])
    expect(fetches).toEqual(['rtsp://camera/sub', 'rtsp://camera/main'])
    expect(snapshots.fetchInput()).toBe('-i rtsp://camera/main')
    expect(snapshots.fetchInput({ width: 640, height: 360 })).toBe('-i rtsp://camera/sub')
  })

  it('take the keyframe that comes with a request in place of their own', async () => {
    const own = vi.fn(() => undefined)
    const snapshots = service({}, own)
    const handed = { time: Date.now(), fragment: {}, mp4: () => Buffer.from('fragmented mp4') } as any
    expect((await snapshots.handleRequest({ width: 640, height: 360, reason: PERIODIC } as SnapshotRequest, { keyframe: () => handed })).toString()).toBe(`keyframe ${scaleOf(640, 360)}`)
    expect(own).not.toHaveBeenCalled()
  })
})
