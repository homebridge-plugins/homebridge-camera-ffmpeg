/**
 * The live event view's listening: the settings page's server opens its own short pull point on
 * the camera, so that a camera not saved yet, or a password just typed, can be tried. The camera
 * keeps it for a minute at a time and the server renews it while the page listens, so a pull point
 * the server could not end goes away by itself within about a minute.
 *
 * One listening at a time per server. It ends when the page says so, after 5 minutes, after 15
 * seconds without a heartbeat from the page, and when the server stops (2 seconds at most, as the
 * Homebridge UI ends the server soon after). Nothing is kept, apart from Reset, which takes back the
 * running plugin's finding about the camera's stop events (the plugin reads it at each motion).
 */
import type { OnvifClient, OnvifFailure } from '../../onvif/client.js'
import type { EventLoopState } from '../../onvif/eventLoop.js'
import type { CameraEventMessage, EventItem } from '../../onvif/match.js'
import type { ArrivedEvent, OnvifError, OnvifEvent, OnvifListenAnswer, OnvifListenEnd } from '../protocol.js'

import { fileProvenStore, forgetProven } from '../../automation/motionEnd.js'
import { EventLoop } from '../../onvif/eventLoop.js'
import { asError, record, target, textIn } from './onvif.js'

export const LISTENING = {
  /** The lifetime of the pull point, renewed while the page listens. */
  lifetimeMs: 60_000,
  pullMs: 20_000,
  limit: 50,
  /** How long the page may listen at once. */
  limitMs: 5 * 60_000,
  /** How long the server waits for the page's heartbeat. */
  heartbeatMs: 15_000,
  /** How long the server waits for the camera when it stops. */
  closeMs: 2000,
  /** The most items of an event, and characters of a value, sent to the page. */
  items: 50,
  valueChars: 200,
}

export interface OnvifListenerOptions {
  client: OnvifClient
  send: (event: OnvifEvent) => void
  /** The Homebridge storage folder, where the plugin keeps what it found. */
  storagePath: () => string
  limitMs?: number
  heartbeatMs?: number
}

interface Listening {
  ticket: string
  loop: EventLoop
  password?: string
  limit: NodeJS.Timeout
  heartbeat: NodeJS.Timeout
}

function trimmed(items: Array<EventItem>): Array<EventItem> {
  return items.slice(0, LISTENING.items).map(item => ({ name: item.name.slice(0, LISTENING.valueChars), value: item.value.slice(0, LISTENING.valueChars) }))
}

function arrived(message: CameraEventMessage, at: number): ArrivedEvent {
  return { ...message, topic: message.topic.slice(0, 500), source: trimmed(message.source), data: trimmed(message.data), at }
}

export class OnvifListener {
  private current?: Listening
  /** The listen request being answered, which a stop or a newer listen makes moot. */
  private pending?: { ticket: string, generation: number }
  private generation = 0

  constructor(private readonly options: OnvifListenerOptions) {}

  async listen(body: unknown): Promise<OnvifListenAnswer> {
    let password: string | undefined
    try {
      const request = record(body)
      const ticket = textIn(request, 'ticket', true)!
      const camera = target(request)
      password = camera.password
      const generation = ++this.generation
      this.pending = { ticket, generation }
      await this.end('replaced')
      const connection = await this.options.client.connect(camera)
      let topics: Array<string>
      try {
        if (!connection.session.services.events) {
          return { ok: true, state: 'no-events' }
        }
        const { maxPullPoints } = await connection.eventCapabilities()
        if (request.pluginListens === true && request.anyway !== true && maxPullPoints !== undefined && maxPullPoints < 2) {
          return { ok: true, state: 'confirm', maxPullPoints }
        }
        topics = await connection.eventTopics()
      } finally {
        await connection.close().catch(() => {})
      }
      if (this.generation !== generation) {
        return { ok: false, error: { kind: 'unknown', message: 'Listening was stopped before it began.' } }
      }
      this.pending = undefined
      const loop = new EventLoop({
        client: this.options.client,
        target: camera,
        lifetimeMs: LISTENING.lifetimeMs,
        pullMs: LISTENING.pullMs,
        limit: LISTENING.limit,
        onEvents: (messages) => {
          const at = Date.now()
          this.options.send({ ticket, t: 'events', events: messages.map(message => arrived(message, at)) })
        },
        onState: (state, failure) => this.changed(ticket, state, failure),
      })
      this.current = {
        ticket,
        loop,
        password,
        limit: setTimeout(() => void this.end('limit', ticket), this.options.limitMs ?? LISTENING.limitMs),
        heartbeat: setTimeout(() => void this.end('heartbeat', ticket), this.options.heartbeatMs ?? LISTENING.heartbeatMs),
      }
      loop.start()
      const offset = connection.session.clockOffsetMs
      return { ok: true, state: 'listening', topics, ...(offset !== undefined && { clockOffsetMs: offset }) }
    } catch (error) {
      return { ok: false, error: asError(error, password) }
    }
  }

  /** The page is still there; false when nothing listens under this ticket any more. */
  beat(body: unknown): { ok: true, listening: boolean } {
    const ticket = textIn(record(body), 'ticket', true)
    const current = this.current
    if (!current || current.ticket !== ticket) {
      return { ok: true, listening: false }
    }
    clearTimeout(current.heartbeat)
    current.heartbeat = setTimeout(() => void this.end('heartbeat', current.ticket), this.options.heartbeatMs ?? LISTENING.heartbeatMs)
    return { ok: true, listening: true }
  }

  /** Asks the camera to send its current states again; false when it would not. */
  async sync(body: unknown): Promise<{ ok: true, done: boolean }> {
    const ticket = textIn(record(body), 'ticket', true)
    const current = this.current
    return { ok: true, done: current !== undefined && current.ticket === ticket && await current.loop.synchronize() }
  }

  async stop(body: unknown): Promise<{ ok: true }> {
    const ticket = textIn(record(body), 'ticket', true)!
    if (this.pending?.ticket === ticket) {
      this.generation++
      this.pending = undefined
    }
    await this.end('stopped', ticket)
    return { ok: true }
  }

  motionEnd(body: unknown): { ok: true, proven: boolean } {
    const name = textIn(record(body), 'name', true)!
    return { ok: true, proven: fileProvenStore(this.options.storagePath()).isProven(name) }
  }

  motionEndReset(body: unknown): { ok: true, reset: boolean } | { ok: false, error: OnvifError } {
    try {
      const name = textIn(record(body), 'name', true)!
      return { ok: true, reset: forgetProven(this.options.storagePath(), name) }
    } catch (error) {
      return { ok: false, error: { kind: 'unknown', message: `The setting could not be reset: ${(error as Error).message}` } }
    }
  }

  /** Ends the listening as the server stops, waiting for the camera no longer than 2 seconds. */
  async close(): Promise<void> {
    this.generation++
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.end('stopped'), new Promise<void>(resolve => (timer = setTimeout(resolve, LISTENING.closeMs)))])
    clearTimeout(timer)
  }

  private changed(ticket: string, state: EventLoopState, failure?: OnvifFailure): void {
    const current = this.current
    if (!current || current.ticket !== ticket) {
      return
    }
    const error = failure && asError(failure, current.password)
    if (state === 'listening') {
      this.options.send({ ticket, t: 'listening' })
    } else if (state === 'lost' && failure?.kind === 'auth') {
      // Trying again would only lock the account on cameras that count refusals.
      void this.end('failed', ticket, error)
    } else if (state === 'lost') {
      this.options.send({ ticket, t: 'lost', error: error! })
    } else if (state === 'no-events') {
      void this.end('failed', ticket, { kind: 'refused', message: 'This camera does not offer ONVIF events.' })
    }
  }

  private async end(reason: OnvifListenEnd, ticket?: string, error?: OnvifError): Promise<void> {
    const current = this.current
    if (!current || (ticket !== undefined && current.ticket !== ticket)) {
      return
    }
    this.current = undefined
    clearTimeout(current.limit)
    clearTimeout(current.heartbeat)
    this.options.send({ ticket: current.ticket, t: 'ended', reason, ...(error && { error }) })
    await current.loop.stop()
  }
}
