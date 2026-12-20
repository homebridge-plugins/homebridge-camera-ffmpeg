import type { SnapshotRequest } from 'homebridge'

import type { Logger } from './logger.js'
import type { PrebufferKeyframe } from './prebuffer.js'
import type { VideoConfig } from './settings.js'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { snapshotFeedInput } from './ffmpeg/args.js'
import { knownCapabilities } from './ffmpeg/capabilities.js'
import { takeJpegs } from './snapshotFeeder.js'
import { FETCHED_SNAPSHOT_KEEP, RUNNING_VIDEO_MAX_AGE, SnapshotService } from './snapshotService.js'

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
let failKeyframes = false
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
    } else {
      setImmediate(finish)
    }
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

  it('answers every request from a keyframe up to the age the camera allows, such as one HomeKit holds', async () => {
    const snapshots = new SnapshotService({ log, cameraName: 'Cam', videoConfig: { source: '-i rtsp://camera/stream', debug: true }, videoProcessor: 'ffmpeg', keyframe: () => keyframe, keyframeMaxAge: RUNNING_VIDEO_MAX_AGE, keyframeFrom: 'the newest keyframe HomeKit holds' })
    keyframe = keyframeOf(RUNNING_VIDEO_MAX_AGE - 1000)
    expect(await ask(snapshots, { reason: PERIODIC })).toBe(`keyframe ${scale}`)
    expect(log.debug).toHaveBeenLastCalledWith(expect.stringContaining('(the newest keyframe HomeKit holds, 9.0 seconds old)'), 'Cam', true)

    spawned.splice(0)
    keyframe = keyframeOf(RUNNING_VIDEO_MAX_AGE + 1000)
    expect(await ask(snapshots, { reason: PERIODIC })).toBe(`resize ${scale}`)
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

  it('has no feed for a still image over HTTP, or an input a videoProcessor script picks', () => {
    expect(snapshotFeedInput({ source: '-i rtsp://camera/main', stillImageSource: 'http://camera/snap.jpg' })).toBeUndefined()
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

  it('answers the Home app from it only with a picture no older than a fetched snapshot can be, at the size asked', async () => {
    const snapshots = service()
    await ask(snapshots)
    await wait(15000)
    await ask(snapshots)
    feeds()[0]!.stdout.write(jpeg('picture'))
    await wait(1000)

    expect(await ask(snapshots, { reason: 0 })).toEqual(jpeg('picture'))
    expect((await ask(snapshots, { reason: 0, width: 1280, height: 720 })).toString()).toContain('resize')
    // The camera's next keyframe is late.
    await wait(FETCHED_SNAPSHOT_KEEP, false)
    expect((await ask(snapshots, { reason: 1 })).toString()).toBe(`resize ${scale}`)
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

  it('does not run for a still image over HTTP, or while the prebuffer answers', async () => {
    const http = service({ stillImageSource: 'http://camera/snap.jpg' })
    keyframe = { time: Date.now(), fragment: { type: 'moof', header: Buffer.alloc(0), data: Buffer.alloc(0), length: 0 }, mp4: () => Buffer.from('mp4') }
    const recording = service()
    for (let poll = 0; poll < 3; poll++) {
      await ask(http).catch(() => {})
      await ask(recording)
      await wait(15000)
      keyframe!.time = Date.now()
    }
    expect(feeds()).toHaveLength(0)
  })
})
