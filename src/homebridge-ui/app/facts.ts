/**
 * What the page knows about this machine and the cameras without asking the user: the FFmpeg the
 * running plugin uses, and what the preview found in each stream address. Nothing here connects to
 * a camera; a report comes only from a preview the user started.
 */
import type { CheckedStream } from '../../config/modernForm.js'
import type { StreamLine, StreamReport } from '../../ffmpeg/probeTypes.js'
import type { Host } from './host.js'

import { signal } from '@preact/signals'

/** The part of the server's `/runtime` answer the page uses. */
interface RuntimeInfo {
  running?: { ffmpeg?: { encoders?: Array<string> } }
  /** The running plugin is the page's version and offers HomeKit's newer camera form. */
  modernCamera?: boolean
}

/**
 * Whether this release has HomeKit's newer camera form (HKSV3) to offer. It comes in 4.5.0; until
 * then the place kept for it stays empty, whatever the running plugin says.
 */
export const MODERN_CAMERA_FORM = false

let asked = false
const runtime = signal<RuntimeInfo | undefined>(undefined)
const reports = signal<ReadonlyMap<string, StreamReport>>(new Map())
const bitrates = signal<ReadonlyMap<string, number>>(new Map())

/** Asks the page's server once what the running plugin wrote when Homebridge started. */
export function loadRuntime(host: Host): void {
  if (asked) {
    return
  }
  asked = true
  host.request<RuntimeInfo>('/runtime').then((answer) => {
    runtime.value = answer
  }, () => {})
}

/** The encoders of the FFmpeg the running plugin uses; undefined when that is not known. */
export function knownEncoders(): ReadonlyArray<string> | undefined {
  return runtime.value?.running?.ffmpeg?.encoders
}

/**
 * Whether the page shows the place kept for HomeKit's newer camera form: only in a release that has
 * it, and only when the running plugin says it offers it.
 */
export function modernCameraShown(released: boolean = MODERN_CAMERA_FORM): boolean {
  return released && runtime.value?.modernCamera === true
}

/** Keeps what a preview found in a stream address. */
export function rememberReport(source: unknown, report: StreamReport): void {
  if (typeof source === 'string' && report.streams.some(line => line.direction === 'input')) {
    reports.value = new Map(reports.value).set(source, report)
  }
}

/** What a preview found in this stream address, if one was started for it. */
export function reportFor(source: unknown): StreamReport | undefined {
  return typeof source === 'string' ? reports.value.get(source) : undefined
}

/** The first stream of a kind a preview found in this stream address, if one was started for it. */
export function inputStream(source: unknown, kind: StreamLine['kind']): StreamLine | undefined {
  return typeof source === 'string'
    ? reports.value.get(source)?.streams.find(line => line.direction === 'input' && line.kind === kind)
    : undefined
}

/** The streams of a kind a preview found in this stream address. */
export function inputStreams(source: unknown, kind: StreamLine['kind']): Array<StreamLine> {
  return typeof source === 'string'
    ? reports.value.get(source)?.streams.filter(line => line.direction === 'input' && line.kind === kind) ?? []
    : []
}

/** Keeps the bitrate a preview measured while it passed the video of a stream address through, in kbit/s. */
export function rememberBitrate(source: unknown, kbps: number): void {
  if (typeof source === 'string' && kbps > 0 && bitrates.value.get(source) !== kbps) {
    bitrates.value = new Map(bitrates.value).set(source, kbps)
  }
}

/**
 * What a preview found in the video of a stream address: its codec, size and frame rate, and its
 * bitrate, FFmpeg's own figure or else the one measured. Undefined until a preview read it.
 */
export function checkedStream(source: unknown): CheckedStream | undefined {
  const video = inputStream(source, 'video')
  if (!video) {
    return undefined
  }
  const bitrate = video.bitrate ?? bitrates.value.get(source as string)
  return {
    codec: video.codec,
    ...(video.width !== undefined && { width: video.width }),
    ...(video.height !== undefined && { height: video.height }),
    ...(video.fps !== undefined && { fps: video.fps }),
    ...(bitrate !== undefined && { bitrate }),
  }
}

/** Forgets everything; for tests. */
export function forgetFacts(): void {
  asked = false
  runtime.value = undefined
  reports.value = new Map()
  bitrates.value = new Map()
}
