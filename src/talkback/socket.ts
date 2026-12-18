/**
 * The connection side that the talk-back openers share: connecting over TCP or TLS within a time
 * limit, socket errors as TalkbackFailures, and reading a handshake's answers off a socket.
 */
import type { Socket } from 'node:net'

import { Buffer } from 'node:buffer'
import { createConnection, isIP } from 'node:net'
import { connect as connectTls } from 'node:tls'

import { TalkbackFailure } from './sink.js'

/** The most a handshake reads before the camera is taken to be something else. */
const MAX_HANDSHAKE_BYTES = 64 * 1024

/** host:port as messages show it, with an IPv6 address in brackets. */
export function hostPort(host: string, port: number): string {
  return `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`
}

/** A system error's code, such as ECONNREFUSED, cut to the characters a code has. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code.replace(/\W/g, '').slice(0, 40) : ''
}

/** A socket error as a failure. Built here, never copied: an error can carry the address it was about. */
export function socketFailure(error: unknown, at: string): TalkbackFailure {
  if (error instanceof TalkbackFailure) {
    return error
  }
  const code = codeOf(error)
  return code === 'ETIMEDOUT'
    ? new TalkbackFailure('timeout', `The camera did not answer at ${at}.`)
    : new TalkbackFailure('unreachable', `Nothing answered at ${at}${code ? ` (${code})` : ''}.`)
}

export interface ConnectTarget {
  host: string
  port: number
  /** Over TLS, as https is. */
  tls?: boolean
  timeoutMs: number
}

/** Connects within the time limit; Nagle is off, as 20 ms audio frames should leave at once. */
export function connectTo(target: ConnectTarget): Promise<Socket> {
  const host = target.host.replace(/^\[(.*)\]$/, '$1')
  const at = hostPort(host, target.port)
  return new Promise((resolve, reject) => {
    const socket: Socket = target.tls
      // Cameras sign their own certificates, so there is nothing to check one against.
      ? connectTls({ host, port: target.port, rejectUnauthorized: false, servername: isIP(host) ? undefined : host })
      : createConnection({ host, port: target.port })
    let timer: NodeJS.Timeout | undefined
    const fail = (failure: TalkbackFailure): void => {
      clearTimeout(timer)
      socket.destroy()
      reject(failure)
    }
    timer = setTimeout(() => fail(new TalkbackFailure('timeout', `The camera did not answer at ${at}.`)), target.timeoutMs)
    // An error after this is the caller's to hear through 'close'; without a listener it would end the process.
    socket.on('error', () => {})
    socket.once('error', error => fail(socketFailure(error, at)))
    socket.once(target.tls ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer)
      socket.setNoDelay(true)
      resolve(socket)
    })
  })
}

/** What a finder found in the bytes so far, and how many of them it used. */
export type Found<T> = { value: T, used: number } | undefined

interface Waiting {
  find: (buffer: Buffer) => Found<unknown>
  resolve: (value: unknown) => void
  reject: (failure: TalkbackFailure) => void
  timer: NodeJS.Timeout
}

/**
 * Reads a socket during a handshake. Each wait() looks through what has arrived and resolves once
 * its finder finds something; it fails when the connection ends first or the time is up.
 */
export class SocketInput {
  private buffer = Buffer.alloc(0)
  private waiting?: Waiting
  private ended?: TalkbackFailure
  private lastError?: unknown
  private ignoring = false

  constructor(socket: Socket, private readonly at: string, private readonly timeoutMs: number) {
    socket.on('data', (chunk: Buffer) => {
      if (this.ignoring) {
        return
      }
      this.buffer = Buffer.concat([this.buffer, chunk])
      if (this.buffer.length > MAX_HANDSHAKE_BYTES) {
        this.end(new TalkbackFailure('unsupported', `The camera at ${at} did not answer as expected.`))
        socket.destroy()
        return
      }
      this.check()
    })
    socket.on('error', (error) => {
      this.lastError = error
    })
    socket.on('close', () => {
      this.end(this.lastError === undefined ? new TalkbackFailure('unreachable', `The camera at ${at} closed the connection.`) : socketFailure(this.lastError, at))
    })
  }

  /** Waits for what `find` finds, within the time limit; `what` names it in a timeout's message. */
  wait<T>(find: (buffer: Buffer) => Found<T>, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined
        reject(new TalkbackFailure('timeout', `The camera at ${this.at} did not answer ${what}.`))
      }, this.timeoutMs)
      this.waiting = { find, resolve: resolve as (value: unknown) => void, reject, timer }
      this.check()
    })
  }

  /** From now on, what arrives is dropped unread. */
  ignore(): void {
    this.ignoring = true
    this.buffer = Buffer.alloc(0)
  }

  private check(): void {
    const waiting = this.waiting
    if (!waiting) {
      return
    }
    const found = waiting.find(this.buffer)
    if (found) {
      this.buffer = this.buffer.subarray(found.used)
      this.settle()
      waiting.resolve(found.value)
    } else if (this.ended) {
      this.settle()
      waiting.reject(this.ended)
    }
  }

  private settle(): void {
    clearTimeout(this.waiting?.timer)
    this.waiting = undefined
  }

  private end(failure: TalkbackFailure): void {
    this.ended ??= failure
    this.check()
  }
}
