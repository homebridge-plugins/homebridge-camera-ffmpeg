/**
 * How each camera is doing, from the running plugin to its settings page, in
 * `<storage>/camera-ffmpeg/status.json`: where the Home app's snapshots come from, the last motion
 * and doorbell press, whether the camera's ONVIF events arrive, and how recordings go.
 *
 * It holds kinds, counts and times only, never an address or a message of FFmpeg's, as both can
 * carry a password. The file is written after a change, at most every WRITE_GAP, and removed when
 * Homebridge stops. A missing or unreadable file means "unknown", never an error.
 */
import type { CameraStatus, SnapshotKind } from './cameraStatusTypes.js'
import type { EventLoopState } from './onvif/eventLoop.js'

import { rmSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'

export type { CameraStatus, SnapshotKind } from './cameraStatusTypes.js'

export const CAMERA_STATUS_SCHEMA = 1

/** How long a change waits for others to be written with it. */
export const WRITE_DELAY = 1000
/** The shortest time between two writes: the storage is often a memory card. */
export const WRITE_GAP = 15 * 1000

export interface StatusFile {
  schema: typeof CAMERA_STATUS_SCHEMA
  pid: number
  startedAt: string
  writtenAt: string
  cameras: Record<string, CameraStatus>
}

/** What the parts of the plugin tell of one camera. None of them throws. */
export interface CameraStatusReport {
  /** A snapshot for the Home app came from there, or failed without a kind. */
  snapshot: (from?: SnapshotKind) => void
  motion: () => void
  doorbell: () => void
  events: (state: EventLoopState) => void
  recording: (outcome: 'recorded' | 'empty') => void
  /** The video of one recording or live view arrived broken; told once for each. */
  broken: () => void
}

/**
 * Whether a line of FFmpeg's says that a decoder found parts of a picture missing or damaged. That
 * is what lost packets look like, unlike the messages of a decoder that waits for a first keyframe.
 */
export function saysBroken(line: string): boolean {
  return /error while decoding MB|concealing \d+ DC/.test(line)
}

export function cameraStatusPath(storagePath: string): string {
  return join(storagePath, 'camera-ffmpeg', 'status.json')
}

export class CameraStatusKeeper {
  private readonly cameras: Record<string, CameraStatus> = Object.create(null)
  private readonly startedAt = new Date().toISOString()
  private readonly path?: string
  private timer?: NodeJS.Timeout
  private lastWrite = Number.NEGATIVE_INFINITY
  private writing: Promise<void> = Promise.resolve()
  private stopped = false

  /** Without a storage folder nothing is written. */
  constructor(storagePath?: string, private readonly onError?: (error: Error) => void) {
    this.path = storagePath ? cameraStatusPath(storagePath) : undefined
  }

  /** Writes the first file, which replaces that of a Homebridge that did not stop by itself. */
  start(): void {
    this.changed()
  }

  camera(name: string): CameraStatusReport {
    const status = this.cameras[name] ??= {}
    const now = (): string => new Date().toISOString()
    return {
      snapshot: (from) => {
        const last = status.snapshot
        if (!from) {
          if (!last?.failing) {
            status.snapshot = { ...last, failing: now() }
            this.changed()
          }
        } else if (last?.from !== from || last.failing) {
          status.snapshot = { from, since: last?.from === from ? last.since : now() }
          this.changed()
        }
      },
      motion: () => {
        status.motion = now()
        this.changed()
      },
      doorbell: () => {
        status.doorbell = now()
        this.changed()
      },
      events: (state) => {
        status.events = { state, since: now(), losses: (status.events?.losses ?? 0) + (state === 'lost' ? 1 : 0) }
        this.changed()
      },
      recording: (outcome) => {
        const counts = status.recordings ?? { recorded: 0, empty: 0 }
        status.recordings = outcome === 'recorded'
          ? { ...counts, recorded: counts.recorded + 1, last: now() }
          : { ...counts, empty: counts.empty + 1, lastEmpty: now() }
        this.changed()
      },
      broken: () => {
        status.broken = { runs: (status.broken?.runs ?? 0) + 1, last: now() }
        this.changed()
      },
    }
  }

  private changed(): void {
    if (!this.path || this.stopped || this.timer) {
      return
    }
    const wait = Math.max(WRITE_DELAY, this.lastWrite + WRITE_GAP - performance.now())
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.lastWrite = performance.now()
      this.writing = this.writing.then(() => this.write()).catch((error: Error) => this.onError?.(error))
    }, wait)
    this.timer.unref()
  }

  /** Writes beside the file and renames, so that a reader never sees half of it. */
  private async write(): Promise<void> {
    const path = this.path!
    const temporary = `${path}.${process.pid}.tmp`
    const file: StatusFile = { schema: CAMERA_STATUS_SCHEMA, pid: process.pid, startedAt: this.startedAt, writtenAt: new Date().toISOString(), cameras: this.cameras }
    await mkdir(dirname(path), { recursive: true })
    try {
      await writeFile(temporary, `${JSON.stringify(file)}\n`)
      if (!this.stopped) {
        await rename(temporary, path)
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
      if (this.stopped) {
        this.remove()
      }
    }
  }

  private remove(): void {
    try {
      rmSync(this.path!, { force: true })
    } catch {}
  }

  /** Homebridge stops: what the file says is over. */
  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    if (this.path) {
      this.remove()
    }
  }
}

function running(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // A process of another user is there all the same.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The file of a plugin that still runs; undefined without one this version understands. */
export async function readCameraStatus(storagePath: string): Promise<StatusFile | undefined> {
  try {
    const file: any = JSON.parse(await readFile(cameraStatusPath(storagePath), 'utf8'))
    const valid = file?.schema === CAMERA_STATUS_SCHEMA && typeof file.startedAt === 'string' && typeof file.cameras === 'object' && file.cameras !== null
    return valid && running(file.pid) ? file : undefined
  } catch {
    return undefined
  }
}
