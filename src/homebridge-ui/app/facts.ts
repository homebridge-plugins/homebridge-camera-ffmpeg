/**
 * What the page knows about this machine and the cameras without asking the user: the FFmpeg the
 * running plugin uses, and what the preview found in each stream address. Nothing here connects to
 * a camera; a report comes only from a preview the user started.
 */
import type { StreamLine, StreamReport } from '../../ffmpeg/probeTypes.js'
import type { Host } from './host.js'

import { signal } from '@preact/signals'

/** The part of the server's `/runtime` answer the page uses. */
interface RuntimeInfo {
  running?: { ffmpeg?: { encoders?: Array<string> } }
}

let asked = false
const runtime = signal<RuntimeInfo | undefined>(undefined)
const reports = signal<ReadonlyMap<string, StreamReport>>(new Map())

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

/** Forgets everything; for tests. */
export function forgetFacts(): void {
  asked = false
  runtime.value = undefined
  reports.value = new Map()
}
