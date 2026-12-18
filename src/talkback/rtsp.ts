/**
 * RTSP over TCP as the talk-back clients speak it: the camera's address without its user name and
 * password, requests, and a reader for what the camera sends back on the connection, where its
 * answers and interleaved binary data ($, channel, length) come mixed, even within one chunk.
 *
 * The answers of HTTP/1.x look the same, so the TP-Link and Hikvision clients read theirs here too.
 */
import { Buffer } from 'node:buffer'

import { TalkbackFailure } from './sink.js'

/** The most a message's head and body may take; an SDP is a few hundred bytes. */
const MAX_HEAD_BYTES = 16 * 1024
const MAX_BODY_BYTES = 64 * 1024

/** An answer from the camera, or a request the camera sent. */
export interface RtspMessage {
  /** The status code of an answer; undefined for a request. */
  status?: number
  /** The method of a request. */
  method?: string
  headers: Array<[name: string, value: string]>
  body: Buffer
}

/** A header's value, whatever its case; the first when there are several. */
export function headerOf(message: RtspMessage, name: string): string | undefined {
  const lower = name.toLowerCase()
  return message.headers.find(([key]) => key.toLowerCase() === lower)?.[1]
}

/** Every value of a header, as WWW-Authenticate can come more than once. */
export function headersOf(message: RtspMessage, name: string): Array<string> {
  const lower = name.toLowerCase()
  return message.headers.filter(([key]) => key.toLowerCase() === lower).map(([, value]) => value)
}

/**
 * The message at the start of `buffer`: undefined until it has all arrived, and 'invalid' when
 * the bytes there are not one. With `headOnly`, the head is all there is to it, whatever its
 * Content-Length says, as for the answer that starts an endless HTTP stream.
 */
export function readMessage(buffer: Buffer, headOnly = false): { message: RtspMessage, used: number } | 'invalid' | undefined {
  const text = buffer.subarray(0, MAX_HEAD_BYTES + 4).toString('latin1')
  const end = /\r?\n\r?\n/.exec(text)
  if (!end) {
    return buffer.length > MAX_HEAD_BYTES ? 'invalid' : undefined
  }
  const [first = '', ...lines] = text.slice(0, end.index).split(/\r?\n/)
  const answer = /^(?:RTSP|HTTP)\/\d\.\d (\d{3})(?: .*)?$/.exec(first)
  const request = answer ? undefined : /^([A-Z][\w-]*) \S+ (?:RTSP|HTTP)\/\d\.\d$/.exec(first)
  if (!answer && !request) {
    return 'invalid'
  }
  const headers: Array<[string, string]> = []
  for (const line of lines) {
    const colon = line.indexOf(':')
    if (colon > 0) {
      headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()])
    }
  }
  const message: RtspMessage = { status: answer ? Number(answer[1]) : undefined, method: request?.[1], headers, body: Buffer.alloc(0) }
  const start = end.index + end[0].length
  if (headOnly) {
    return { message, used: start }
  }
  const length = Number(headerOf(message, 'Content-Length') ?? 0)
  if (!Number.isInteger(length) || length < 0 || length > MAX_BODY_BYTES) {
    return 'invalid'
  }
  if (buffer.length < start + length) {
    return undefined
  }
  message.body = buffer.subarray(start, start + length)
  return { message, used: start + length }
}

/**
 * Splits what the camera sends into messages and interleaved data. Bytes that are neither are
 * skipped up to the next `$` or `RTSP/`.
 */
export class RtspReader {
  private buffer: Buffer = Buffer.alloc(0)

  constructor(private readonly on: {
    message: (message: RtspMessage) => void
    interleaved?: (channel: number, data: Buffer) => void
  }) {}

  push(chunk: Buffer): void {
    this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, chunk]) : chunk
    while (this.buffer.length > 0) {
      if (this.buffer[0] === 0x24) {
        if (this.buffer.length < 4) {
          return
        }
        const length = this.buffer.readUInt16BE(2)
        if (this.buffer.length < 4 + length) {
          return
        }
        const channel = this.buffer[1]!
        const data = this.buffer.subarray(4, 4 + length)
        this.buffer = this.buffer.subarray(4 + length)
        this.on.interleaved?.(channel, data)
        continue
      }
      const read = /^[A-Z]/.test(String.fromCharCode(this.buffer[0]!)) ? readMessage(this.buffer) : 'invalid'
      if (read === undefined) {
        return
      }
      if (read === 'invalid') {
        this.skip()
        continue
      }
      this.buffer = this.buffer.subarray(read.used)
      this.on.message(read.message)
    }
  }

  /** Drops bytes up to where a message or interleaved data may start. */
  private skip(): void {
    const dollar = this.buffer.indexOf(0x24, 1)
    const answer = this.buffer.indexOf('RTSP/', 1, 'latin1')
    const next = Math.min(...[dollar, answer].filter(index => index > 0))
    this.buffer = Number.isFinite(next) ? this.buffer.subarray(next) : Buffer.alloc(0)
  }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Where an rtsp:// address leads, with its user name and password taken out. */
export interface RtspTarget {
  /** The host to connect to, an IPv6 address without brackets. */
  host: string
  port: number
  /** The address for request lines: no user name or password. */
  url: string
  username?: string
  password?: string
}

/** Reads an rtsp:// address; the port is 554 unless it says otherwise. */
export function rtspTarget(address: string): RtspTarget {
  let url: URL
  try {
    url = new URL(address.trim())
  } catch {
    throw new TalkbackFailure('unreachable', 'The camera\'s talk address is not an rtsp:// address.')
  }
  if (url.protocol !== 'rtsp:') {
    throw new TalkbackFailure('unsupported', 'The camera\'s talk address must start with rtsp:// (RTSP over TLS is not supported).')
  }
  if (!url.hostname) {
    throw new TalkbackFailure('unreachable', 'The camera\'s talk address has no host.')
  }
  const username = url.username ? decoded(url.username) : undefined
  const password = url.password ? decoded(url.password) : undefined
  url.username = ''
  url.password = ''
  return { host: url.hostname.replace(/^\[(.*)\]$/, '$1'), port: url.port ? Number(url.port) : 554, url: url.href, username, password }
}

/** An address as it may go into a request line: any user name and password taken out. */
export function withoutUserInfo(address: string): string {
  return address.replace(/^([a-z][\w+.-]*:\/\/)[^/?#]*@/i, '$1')
}

/**
 * The address of a stream's control, from its a=control and the base (Content-Base, else
 * Content-Location, else the address that was described). `*` or nothing means the base itself.
 * A relative control is put after the base with one slash between, query and all, as cameras
 * expect and the usual RTSP clients do; resolving it as a web link would replace the base's last
 * path segment.
 */
export function resolveControl(control: string | undefined, base: string): string {
  const value = control?.trim()
  if (!value || value === '*') {
    return withoutUserInfo(base)
  }
  if (/^[a-z][\w+.-]*:\/\//i.test(value)) {
    return withoutUserInfo(value)
  }
  const clean = withoutUserInfo(base)
  if (value.startsWith('/')) {
    const origin = /^[a-z][\w+.-]*:\/\/[^/?#]*/i.exec(clean)?.[0] ?? clean
    return `${origin}${value}`
  }
  return clean.endsWith('/') ? `${clean}${value}` : `${clean}/${value}`
}

/** A request, with Content-Length when it has a body. */
export function formatRequest(method: string, url: string, headers: ReadonlyArray<[string, string | number]>, body?: string): Buffer {
  const lines = [`${method} ${url} RTSP/1.0`, ...headers.map(([name, value]) => `${name}: ${value}`)]
  if (body !== undefined) {
    lines.push(`Content-Length: ${Buffer.byteLength(body)}`)
  }
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n${body ?? ''}`, 'utf8')
}
