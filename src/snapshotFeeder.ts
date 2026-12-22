/**
 * The snapshot feed: one FFmpeg that stays connected to the camera while the Homebridge UI shows
 * its tile, decodes only its keyframes, and keeps the newest as a JPEG in memory. A snapshot then
 * costs nothing more, and comes at once, also from a camera whose own snapshots take longer than
 * the UI waits.
 */
import type { Logger } from './logger.js'

import { Buffer } from 'node:buffer'

import * as args from './ffmpeg/args.js'
import { knownCapabilities, passthroughOption } from './ffmpeg/capabilities.js'
import { FfmpegRun } from './ffmpegRunner.js'
import { MAX_SNAPSHOT_BYTES } from './snapshotFetch.js'

// Wait this long before restarting a feed that stopped, doubling after each quick failure, as
// FFmpeg motion detection does.
export const FEED_RESTART_DELAY = 10 * 1000
export const FEED_MAX_RESTART_DELAY = 5 * 60 * 1000
// A run this long counts as healthy, so the next restart waits the shortest delay again.
const FEED_HEALTHY_RUN = 60 * 1000
// Restart a feed that gives no picture for this long, as the prebuffer does without video. Each time
// it does, the feed waits twice as long, up to FEED_MAX_RESTART_DELAY, for a camera whose keyframes
// are further apart.
export const FEED_STALL_TIMEOUT = 30 * 1000

/** A picture of the feed, and when it came. */
export interface FeedPicture {
  image: Buffer
  time: number
}

/** Where the JPEG that starts at `start` ends, or -1 while it has not all arrived. */
function jpegEnd(data: Buffer, start: number): number {
  let at = start + 2
  while (at + 2 <= data.length) {
    if (data[at] !== 0xFF) {
      throw new Error('FFmpeg wrote something that is not a JPEG.')
    }
    const marker = data[at + 1]
    if (marker === 0xFF) {
      at++ // A fill byte.
    } else if (marker === 0xD9) {
      return at + 2
    } else if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
      at += 2
    } else {
      if (at + 4 > data.length) {
        return -1
      }
      at += 2 + data.readUInt16BE(at + 2)
      if (marker === 0xDA) {
        // The picture itself runs until the next marker: an 0xFF that is not followed by 0x00,
        // which stands for an 0xFF in the data, or by a restart marker.
        for (;;) {
          const next = data.indexOf(0xFF, at)
          if (next < 0 || next + 1 >= data.length) {
            return -1
          }
          const after = data[next + 1]
          at = next
          if (after !== 0x00 && (after < 0xD0 || after > 0xD7)) {
            break
          }
          at += 2
        }
      }
    }
  }
  return -1
}

/**
 * Splits the whole JPEGs off FFmpeg's output, each as soon as its end has arrived, and returns
 * them with the rest: the start of the next one. Bytes before a JPEG's start are skipped.
 */
export function takeJpegs(data: Buffer): { images: Array<Buffer>, rest: Buffer } {
  const images: Array<Buffer> = []
  let start = 0
  for (;;) {
    if (data[start] !== 0xFF || data[start + 1] !== 0xD8) {
      const next = data.indexOf(Buffer.from([0xFF, 0xD8]), start)
      if (next < 0) {
        // Keep a last 0xFF, which may be the start of one.
        return { images, rest: data.subarray(data.at(-1) === 0xFF ? data.length - 1 : data.length) }
      }
      start = next
    }
    const end = jpegEnd(data, start)
    if (end < 0) {
      return { images, rest: data.subarray(start) }
    }
    images.push(data.subarray(start, end))
    start = end
  }
}

export interface SnapshotFeederOptions {
  log: Logger
  cameraName: string
  /** The FFmpeg to run. */
  videoProcessor: string
  /** FFmpeg's input options, with -i: see {@link args.snapshotFeedInput}. */
  input: string
  /**
   * Whether the input may be a still image, as `stillImageSource` can be; `source` and `subSource`
   * are video, and end after one picture only when the connection does.
   */
  mayBeStill?: boolean
  /** The filters every picture gets, for its size and the user's videoFilter. */
  filter?: string
  /** Logs everything FFmpeg says. */
  debug?: boolean
}

export class SnapshotFeeder {
  /** The newest picture. */
  latest?: FeedPicture
  /** Set when the input turned out to be a still image, which ends after one picture. */
  notVideo = false
  readonly filter?: string
  /** Where it reads the camera. */
  readonly input: string
  private readonly options: SnapshotFeederOptions
  private run?: FfmpegRun
  private restartTimer?: NodeJS.Timeout
  private watchdog?: NodeJS.Timeout
  private restartDelay = FEED_RESTART_DELAY
  private stallTimeout = FEED_STALL_TIMEOUT
  private stopped = true

  constructor(options: SnapshotFeederOptions) {
    this.options = options
    this.filter = options.filter
    this.input = options.input
  }

  /** Whether it was started and not stopped, though FFmpeg may be waiting to restart. */
  get started(): boolean {
    return !this.stopped
  }

  start(): void {
    if (!this.stopped || this.notVideo) {
      return
    }
    this.stopped = false
    this.launch()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.restartTimer)
    clearInterval(this.watchdog)
    this.restartTimer = undefined
    this.watchdog = undefined
    this.latest = undefined
    const run = this.run
    this.run = undefined
    run?.stop()
  }

  private launch(): void {
    const { log, cameraName } = this.options
    // The plugin asks FFmpeg what it can do at start-up, long before the UI asks for snapshots.
    const ffmpegArgs = args.snapshotFeed(this.options.input, this.filter, passthroughOption(knownCapabilities(this.options.videoProcessor)))
    log.debug(`Snapshot feed command: ${this.options.videoProcessor} ${ffmpegArgs.join(' ')}`, cameraName, this.options.debug)

    let lastMessage: string | undefined
    const run = new FfmpegRun({
      path: this.options.videoProcessor,
      args: ffmpegArgs,
      onStderrLine: (line: string) => {
        if (line.trim().length > 0) {
          lastMessage = line.trim()
          if (this.options.debug) {
            log.error(line, `${cameraName}] [Snapshot feed`)
          }
        }
      },
    })
    this.run = run
    const startTime = Date.now()
    let lastPicture = startTime
    let pictures = 0
    let pending: Buffer = Buffer.alloc(0)
    let problem: string | undefined

    run.process.stdout!.on('data', (data: Buffer) => {
      if (this.run !== run) {
        return
      }
      try {
        const { images, rest } = takeJpegs(pending.length > 0 ? Buffer.concat([pending, data]) : data)
        pending = rest.length > 0 ? Buffer.from(rest) : Buffer.alloc(0)
        const image = images.at(-1)
        if (image) {
          pictures += images.length
          lastPicture = Date.now()
          // A copy, so the picture does not hold on to the rest of FFmpeg's output.
          this.latest = { image: Buffer.from(image), time: lastPicture }
        }
        if (pending.length > MAX_SNAPSHOT_BYTES) {
          throw new Error(`A picture is larger than ${MAX_SNAPSHOT_BYTES / 1024 / 1024} MB.`)
        }
      } catch (error) {
        problem ??= (error as Error).message
        run.kill()
      }
    })

    this.watchdog = setInterval(() => {
      if (this.run === run && !problem && Date.now() - lastPicture > this.stallTimeout) {
        problem = `no picture for ${this.stallTimeout / 1000} seconds`
        this.stallTimeout = Math.min(this.stallTimeout * 2, FEED_MAX_RESTART_DELAY)
        run.kill()
      }
    }, FEED_STALL_TIMEOUT / 3)
    this.watchdog.unref()

    run.exited.then(({ code, signal, error }) => {
      if (this.run !== run) {
        return
      }
      this.run = undefined
      clearInterval(this.watchdog)
      this.watchdog = undefined
      if (this.stopped) {
        return
      }
      // A still image, such as a stillImageSource that FFmpeg fetches, ends after its one picture.
      if (this.options.mayBeStill && code === 0 && !problem && !error && pictures <= 1) {
        this.notVideo = true
        this.stopped = true
        this.latest = undefined
        log.debug('The snapshot source is a still image, not video, so there is no snapshot feed; each snapshot is fetched.', cameraName, this.options.debug)
        return
      }
      if (Date.now() - startTime > FEED_HEALTHY_RUN) {
        this.restartDelay = FEED_RESTART_DELAY
      }
      const delay = this.restartDelay
      this.restartDelay = Math.min(this.restartDelay * 2, FEED_MAX_RESTART_DELAY)
      const why = error ? `FFmpeg could not be started: ${error.message}` : problem ?? `FFmpeg exited with code ${code} and signal ${signal}`
      log.debug(`The snapshot feed stopped (${why}${lastMessage ? `; FFmpeg said: ${lastMessage}` : ''}). Snapshots are fetched until it restarts in ${delay / 1000} seconds.`, cameraName, this.options.debug)
      this.restartTimer = setTimeout(() => {
        this.restartTimer = undefined
        if (!this.stopped) {
          this.launch()
        }
      }, delay)
      this.restartTimer.unref()
    })
  }
}
