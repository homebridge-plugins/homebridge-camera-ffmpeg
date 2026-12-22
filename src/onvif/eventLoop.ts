/**
 * Keeps a pull point on a camera and passes on what arrives: the plugin runs one per camera with
 * ONVIF events on, and the settings page's server a short one while the page listens.
 *
 * | What happens                          | What the loop does                                         |
 * | ------------------------------------- | ---------------------------------------------------------- |
 * | Start                                 | Signs in, makes a pull point for 10 minutes, asks for the  |
 * |                                       | current states once (an error there is ignored)            |
 * | Listening                             | Waits up to 60 s for at most 100 events, again and again   |
 * | Answers with events come at once, ten | Waits 1 s before each next one, until one takes longer: a  |
 * | in a row                              | burst comes through, an endless stream does not take over  |
 * | 80 % of the granted lifetime is gone  | Renews; a failed renewal makes a new pull point            |
 * | The camera cuts a wait short twice    | Halves the wait (not below 5 s) for 10 minutes, as some    |
 * |                                       | cameras cut idle connections                               |
 * | The connection fails otherwise        | Signs in and makes a new pull point: after 1 to 2 s when   |
 * |                                       | it had listened for a minute or more, as after a moment's  |
 * |                                       | loss; else after 60 s, as asking too often upsets some     |
 * |                                       | cameras                                                    |
 * | The camera refuses (a SOAP fault, as  | Ends the old pull point and makes a new one, not sooner    |
 * | after it restarted)                   | than 1 s after the last; when that fails, waits 1 s, 2 s,  |
 * |                                       | 4 s … up to 60 s, with jitter                              |
 * | The camera refuses the password       | Waits 10 minutes: cameras lock out after a few refusals    |
 * | No event service                      | Says so, and stops                                         |
 * | Stop                                  | Ends the wait, ends the pull point (5 s at most), closes   |
 *
 * Nothing here throws to the caller, and nothing logs: the caller hears of each change of state.
 */
import type { OnvifClient, OnvifConnection, OnvifSubscription, OnvifTarget } from './client.js'
import type { CameraEventMessage } from './match.js'

import { OnvifFailure } from './client.js'

export type EventLoopState = 'connecting' | 'listening' | 'lost' | 'no-events' | 'stopped'

export interface EventLoopOptions {
  client: OnvifClient
  target: OnvifTarget
  /** The lifetime asked for each pull point. */
  lifetimeMs?: number
  /** How long each request waits for events. */
  pullMs?: number
  /** The most events one request returns. */
  limit?: number
  onEvents: (messages: Array<CameraEventMessage>) => void
  /** Each change of state, with the failure behind a loss. */
  onState?: (state: EventLoopState, failure?: OnvifFailure) => void
  /** Each time the loop signed in to the camera. */
  onConnected?: () => void
  /** A clock that only goes forward, in milliseconds; for the tests. */
  now?: () => number
  /** For the jitter; for the tests. */
  random?: () => number
}

export const EVENT_LOOP = {
  lifetimeMs: 10 * 60_000,
  pullMs: 60_000,
  limit: 100,
  /** Renew when this share of the lifetime is gone. */
  renewAt: 0.8,
  /** The shortest wait that halving leaves. */
  shortestPullMs: 5000,
  /** How long a halved wait lasts. */
  halvedForMs: 10 * 60_000,
  /** The pause before the next request after the camera cut one short, or answered at once with nothing. */
  againMs: 1000,
  /** An answer with events that took no longer than this came at once. */
  quickMs: 200,
  /** How many of those in a row before the pause applies to them too. */
  quickAnswers: 10,
  /** The pause after the connection failed. */
  lostWaitMs: 60_000,
  /** The pause after it failed once it had held for `healthyMs`: no events are heard meanwhile. */
  soonWaitMs: 2000,
  healthyMs: 60_000,
  /** The pause after the camera refused the password. */
  authWaitMs: 10 * 60_000,
  firstBackoffMs: 1000,
  longestBackoffMs: 60_000,
}

function asFailure(error: unknown): OnvifFailure {
  return error instanceof OnvifFailure ? error : new OnvifFailure('unknown', 'The camera\'s events failed.')
}

export class EventLoop {
  private state?: EventLoopState
  private stopped = false
  private readonly abort = new AbortController()
  private readonly wakers = new Set<() => void>()
  private connection?: OnvifConnection
  private subscription?: OnvifSubscription
  private running?: Promise<void>
  private stopping?: Promise<void>
  private pullMs: number
  private restoreAt?: number
  private readonly now: () => number

  constructor(private readonly options: EventLoopOptions) {
    this.pullMs = options.pullMs ?? EVENT_LOOP.pullMs
    this.now = options.now ?? (() => performance.now())
  }

  /** The camera as signing in found it, once signed in. */
  get session(): OnvifConnection['session'] | undefined {
    return this.connection?.session
  }

  /** The event topics the camera offers, once signed in; none before, or when it will not say. */
  async topics(): Promise<Array<string>> {
    return (await this.connection?.eventTopics().catch(() => [])) ?? []
  }

  start(): void {
    if (!this.running && !this.stopped) {
      this.running = this.run().catch(() => {})
    }
  }

  stop(): Promise<void> {
    if (!this.stopping) {
      this.stopped = true
      this.abort.abort()
      for (const wake of this.wakers) {
        wake()
      }
      this.stopping = (async () => {
        await this.running
        await this.release()
        await this.disconnect()
        this.setState('stopped')
      })()
    }
    return this.stopping
  }

  /** Asks the camera to send its current states again; false when there is no pull point or it refused. */
  async synchronize(): Promise<boolean> {
    const subscription = this.subscription
    if (!subscription) {
      return false
    }
    try {
      await subscription.synchronize()
      return true
    } catch {
      return false
    }
  }

  private setState(state: EventLoopState, failure?: OnvifFailure): void {
    if (state !== this.state) {
      this.state = state
      try {
        this.options.onState?.(state, failure)
      } catch {}
    }
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopped) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined
      const done = (): void => {
        clearTimeout(timer)
        this.wakers.delete(done)
        resolve()
      }
      timer = setTimeout(done, ms)
      this.wakers.add(done)
    })
  }

  private jitter(ms: number): number {
    return Math.round(ms * (0.5 + (this.options.random ?? Math.random)() / 2))
  }

  private async release(): Promise<void> {
    const subscription = this.subscription
    this.subscription = undefined
    await subscription?.unsubscribe().catch(() => {})
  }

  private async disconnect(): Promise<void> {
    const connection = this.connection
    this.connection = undefined
    await connection?.close().catch(() => {})
  }

  private async run(): Promise<void> {
    let backoff = EVENT_LOOP.firstBackoffMs
    this.setState('connecting')
    while (!this.stopped) {
      let subscription: OnvifSubscription | undefined
      try {
        if (!this.connection) {
          const connection = await this.options.client.connect(this.options.target)
          if (this.stopped) {
            await connection.close().catch(() => {})
            return
          }
          this.connection = connection
          try {
            this.options.onConnected?.()
          } catch {}
        }
        if (!this.connection.session.services.events) {
          this.setState('no-events')
          await this.disconnect()
          return
        }
        subscription = await this.connection.subscribe(this.options.lifetimeMs ?? EVENT_LOOP.lifetimeMs)
      } catch (error) {
        if (this.stopped) {
          return
        }
        const failure = asFailure(error)
        this.setState('lost', failure)
        await this.disconnect()
        await this.sleep(failure.kind === 'auth' ? EVENT_LOOP.authWaitMs : this.jitter(backoff))
        backoff = Math.min(backoff * 2, EVENT_LOOP.longestBackoffMs)
        continue
      }
      if (this.stopped) {
        await subscription.unsubscribe().catch(() => {})
        return
      }
      this.subscription = subscription
      const began = this.now()
      const { failure, pulled } = await this.listen(subscription)
      if (this.stopped || !failure) {
        return
      }
      this.setState('lost', failure)
      await this.release()
      if (failure.kind === 'unreachable' || failure.kind === 'timeout') {
        await this.disconnect()
        if (pulled && this.now() - began >= EVENT_LOOP.healthyMs) {
          backoff = EVENT_LOOP.firstBackoffMs
          await this.sleep(this.jitter(EVENT_LOOP.soonWaitMs))
        } else {
          await this.sleep(EVENT_LOOP.lostWaitMs)
        }
      } else if (failure.kind === 'auth') {
        await this.disconnect()
        await this.sleep(EVENT_LOOP.authWaitMs)
      } else if (pulled) {
        // It listened before it refused, as a camera that restarted does: a new pull point.
        backoff = EVENT_LOOP.firstBackoffMs
        const early = EVENT_LOOP.againMs - (this.now() - began)
        if (early > 0) {
          await this.sleep(early)
        }
      } else {
        await this.sleep(this.jitter(backoff))
        backoff = Math.min(backoff * 2, EVENT_LOOP.longestBackoffMs)
      }
    }
  }

  /** Pulls until a failure the pull point does not survive, or a stop. */
  private async listen(subscription: OnvifSubscription): Promise<{ failure?: OnvifFailure, pulled: boolean }> {
    const lifetimeMs = this.options.lifetimeMs ?? EVENT_LOOP.lifetimeMs
    let renewAt = this.now() + subscription.lifetimeMs * EVENT_LOOP.renewAt
    let cuts = 0
    let quick = 0
    let pulled = false
    this.setState('listening')
    await subscription.synchronize().catch(() => {})
    while (!this.stopped) {
      if (this.restoreAt !== undefined && this.now() >= this.restoreAt) {
        this.pullMs = this.options.pullMs ?? EVENT_LOOP.pullMs
        this.restoreAt = undefined
      }
      if (this.now() >= renewAt) {
        try {
          renewAt = this.now() + await subscription.renew(lifetimeMs) * EVENT_LOOP.renewAt
        } catch (error) {
          return { failure: this.stopped ? undefined : asFailure(error), pulled }
        }
      }
      // A wait never runs past the renewal, so the pull point cannot end during one.
      const wait = Math.max(1000, Math.min(this.pullMs, renewAt - this.now()))
      const started = this.now()
      try {
        const messages = await subscription.pull(wait, this.options.limit ?? EVENT_LOOP.limit, this.abort.signal)
        if (this.stopped) {
          break
        }
        pulled = true
        cuts = 0
        if (messages.length > 0) {
          quick = this.now() - started <= EVENT_LOOP.quickMs ? quick + 1 : 0
          try {
            this.options.onEvents(messages)
          } catch {}
          if (quick >= EVENT_LOOP.quickAnswers) {
            await this.sleep(EVENT_LOOP.againMs)
          }
        } else if (this.now() - started < wait / 2) {
          // An answer at once with nothing in it: the camera ignores the wait. Do not ask in a loop.
          await this.sleep(EVENT_LOOP.againMs)
        }
      } catch (error) {
        if (this.stopped) {
          break
        }
        const failure = asFailure(error)
        const took = this.now() - started
        // A connection that was open and waiting, then closed by the camera before the wait was up.
        if (failure.kind === 'unreachable' && took >= 1000 && took < wait * 0.9) {
          cuts += 1
          if (cuts >= 2 && this.pullMs > EVENT_LOOP.shortestPullMs) {
            this.pullMs = Math.max(EVENT_LOOP.shortestPullMs, Math.floor(this.pullMs / 2))
            this.restoreAt = this.now() + EVENT_LOOP.halvedForMs
            cuts = 0
          }
          await this.sleep(EVENT_LOOP.againMs)
          continue
        }
        return { failure, pulled }
      }
    }
    return { pulled }
  }
}
