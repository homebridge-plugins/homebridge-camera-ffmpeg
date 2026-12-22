/**
 * A camera's own motion detection and doorbell, through ONVIF events: one per camera with
 * `onvif.events` on. It listens through the event loop, judges each event by the camera's rules
 * (the picked topics, or the built-in ones), and reports motion and presses through CameraEvents,
 * with the end of motion decided by MotionEnd.
 *
 * A camera that cannot be reached never holds up Homebridge or the camera's stream: the loop
 * tries again by itself, and the log gets one line for each change (listening, lost, back).
 */
import type { OnvifClient, OnvifDeviceInfo, OnvifFailure } from '../onvif/client.js'
import type { EventLoopState } from '../onvif/eventLoop.js'
import type { CameraEventMessage } from '../onvif/match.js'
import type { OnvifSignIn } from '../onvif/snapshotLookup.js'
import type { OnvifTopicRule } from '../onvif/topics.js'
import type { CameraEvents, EventSource } from './cameraEvents.js'
import type { MotionEndMode, ProvenStore } from './motionEnd.js'

import { hidePasswords } from '../config/secrets.js'
import { EventLoop } from '../onvif/eventLoop.js'
import { eventOrigin, isPress, judgeEvent } from '../onvif/match.js'
import { autoRules, configuredRules, isStatusTopic, normalizeTopic } from '../onvif/topics.js'
import { DEFAULT_HOLD_SECONDS, DEFAULT_JOIN_SECONDS, MotionEnd } from './motionEnd.js'

/** The most of an event the debug log shows; a camera can put anything in one. */
const LOGGED_LENGTH = 1000

/** The doorbell rings once for presses closer together than this, as a button can bounce. */
const PRESS_GAP_MS = 5000

export interface EventSourceLog {
  info: (message: string, device?: string) => void
  warn: (message: string, device?: string) => void
  debug: (message: string, device?: string) => void
}

/** What the source reads of a camera's config. */
export interface OnvifEventsCamera {
  name?: string
  motion?: boolean
  doorbell?: boolean
  onvif?: unknown
}

function section(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * Whether a camera asks for its ONVIF events: a link with an address, events on, and the motion
 * sensor or the doorbell to report them to. The classic form writes `"onvif": { "events": false }`
 * into every camera; that is no link.
 */
export function wantsOnvifEvents(camera: OnvifEventsCamera): boolean {
  const onvif = section(camera.onvif)
  return onvif.events === true && typeof onvif.address === 'string' && onvif.address.trim() !== '' && (camera.motion === true || camera.doorbell === true)
}

export interface OnvifEventSourceOptions {
  camera: OnvifEventsCamera
  events: CameraEvents
  client: OnvifClient
  store: ProvenStore
  log: EventSourceLog
  /** Told what the camera says of itself, each time the source signed in. */
  onDevice?: (device: OnvifDeviceInfo) => void
  /** Told each change of state, for the settings page. */
  onState?: (state: EventLoopState) => void
}

export class OnvifEventSource implements EventSource {
  private readonly loop: EventLoop
  private readonly motionEnd: MotionEnd
  private readonly picked: { motion?: Array<OnvifTopicRule>, doorbell?: Array<OnvifTopicRule> }
  private rules: { motion?: Array<OnvifTopicRule>, doorbell?: Array<OnvifTopicRule> }
  private readonly lastPress = new Map<number, number>()
  private listened = false
  private settleSignIn?: (signIn: OnvifSignIn) => void
  /**
   * How the first sign-in went, for the snapshot lookup of the same camera to wait for: see
   * OnvifSignIn.
   */
  readonly signedIn = new Promise<OnvifSignIn>(resolve => (this.settleSignIn = resolve))

  constructor(private readonly options: OnvifEventSourceOptions) {
    const onvif = section(options.camera.onvif)
    const motion = section(onvif.motion)
    const hold = typeof motion.hold === 'number' && Number.isFinite(motion.hold) && motion.hold > 0 ? motion.hold : DEFAULT_HOLD_SECONDS
    const join = typeof motion.join === 'number' && Number.isFinite(motion.join) && motion.join >= 0 ? motion.join : DEFAULT_JOIN_SECONDS
    const mode: MotionEndMode = motion.end === 'camera' || motion.end === 'timer' ? motion.end : 'auto'
    this.picked = {
      motion: configuredRules(motion.topics),
      doorbell: configuredRules(section(onvif.doorbell).topics),
    }
    this.rules = this.rulesFor([])
    this.motionEnd = new MotionEnd({
      mode,
      holdSeconds: hold,
      joinSeconds: join,
      events: options.events,
      store: options.store,
      log: line => options.log.info(line, options.events.name),
    })
    this.loop = new EventLoop({
      client: options.client,
      target: {
        address: String(onvif.address).trim(),
        username: typeof onvif.username === 'string' && onvif.username !== '' ? onvif.username : undefined,
        password: typeof onvif.password === 'string' ? onvif.password : undefined,
      },
      onEvents: messages => this.handle(messages),
      onState: (state, failure) => this.changed(state, failure),
      onConnected: () => {
        this.signIn('signed-in')
        const device = this.loop.session?.device
        if (device) {
          try {
            options.onDevice?.(device)
          } catch {}
        }
      },
    })
  }

  private signIn(signIn: OnvifSignIn): void {
    this.settleSignIn?.(signIn)
    this.settleSignIn = undefined
  }

  start(): void {
    this.warnAboutStatus()
    this.loop.start()
  }

  /** Says once which of the config's events are about the camera's own state, which no one meant to count. */
  private warnAboutStatus(): void {
    const { camera, events, log } = this.options
    for (const kind of ['motion', 'doorbell'] as const) {
      const topics = camera[kind] === true ? (this.picked[kind] ?? []).filter(rule => isStatusTopic(rule.topic)).map(rule => rule.topic) : []
      if (topics.length > 0) {
        log.warn(`onvif.${kind}.topics counts ${[...new Set(topics)].join(' and ')} as ${kind === 'motion' ? 'motion' : 'a press of the doorbell'}. That event says how the camera is doing, not what it sees, and some cameras send it every minute. Take it out on the settings page, under Motion & Doorbell.`, events.name)
      }
    }
  }

  async stop(): Promise<void> {
    this.motionEnd.stop()
    await this.loop.stop().catch(() => {})
  }

  private rulesFor(offered: ReadonlyArray<string>): { motion?: Array<OnvifTopicRule>, doorbell?: Array<OnvifTopicRule> } {
    const camera = this.options.camera
    return {
      ...(camera.motion === true && { motion: this.picked.motion ?? autoRules('motion', offered) }),
      ...(camera.doorbell === true && { doorbell: this.picked.doorbell ?? autoRules('doorbell', offered) }),
    }
  }

  private changed(state: EventLoopState, failure?: OnvifFailure): void {
    const { log, events } = this.options
    this.options.onState?.(state)
    const password = section(this.options.camera.onvif).password
    const why = failure ? hidePasswords(typeof password === 'string' && password !== '' ? failure.message.split(password).join('••••••') : failure.message, '••••••') : ''
    switch (state) {
      case 'listening':
        log.info(this.listened ? 'Listening to the camera\'s ONVIF events again.' : 'Listening to the camera\'s ONVIF events.', events.name)
        if (!this.listened && (!this.picked.motion || !this.picked.doorbell)) {
          // The built-in rules take the topics the camera offers, once it says which.
          void this.loop.topics().then((topics) => {
            this.rules = this.rulesFor(topics)
            log.debug(`ONVIF topics offered: ${topics.join(', ') || 'none named'}.`, events.name)
          })
        }
        this.listened = true
        break
      case 'lost':
        this.signIn(failure?.kind === 'auth' ? 'refused' : 'failed')
        log.warn(`Lost the camera's ONVIF events: ${why} Trying again.`, events.name)
        break
      case 'stopped':
        this.signIn('stopped')
        log.debug(`ONVIF events: ${state}.`, events.name)
        break
      case 'no-events':
        log.warn('The camera offers no ONVIF events, so its own motion detection and doorbell are not used.', events.name)
        break
      default:
        log.debug(`ONVIF events: ${state}.`, events.name)
    }
  }

  private handle(messages: Array<CameraEventMessage>): void {
    const { events, log } = this.options
    for (const message of messages) {
      const verdict = judgeEvent(message, this.rules)
      log.debug(`ONVIF event ${message.topic} ${message.operation ?? ''} ${message.data.map(item => `${item.name}=${item.value}`).join(' ')}`.trim().slice(0, LOGGED_LENGTH), events.name)
      if (verdict.motion) {
        const { state, stops, initialized } = verdict.motion
        const event = { topic: normalizeTopic(message.topic), key: eventOrigin(message), stops }
        if (state === 'start' && !initialized) {
          this.motionEnd.start(event)
        } else if (state === 'end') {
          this.motionEnd.end(event, initialized)
        }
      }
      if (verdict.doorbell && isPress(verdict.doorbell)) {
        const now = Date.now()
        const last = this.lastPress.get(verdict.doorbell.rule)
        if (last === undefined || now - last >= PRESS_GAP_MS) {
          this.lastPress.set(verdict.doorbell.rule, now)
          events.ringDoorbell()
        }
      }
    }
  }
}
