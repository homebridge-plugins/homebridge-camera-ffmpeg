/**
 * Whether an ONVIF event counts for a camera's motion or doorbell, and how. The plugin and the
 * settings page's dry run both judge events here, so that the page shows what the plugin does.
 *
 * Plain data and functions only: the settings page imports this file.
 */
import type { OnvifTopicRule } from './topics.js'

import { knownTopic, normalizeTopic } from './topics.js'

/** A name and value of an event's Source or Data, such as IsMotion = true. */
export interface EventItem {
  name: string
  value: string
}

/** An event as the camera sent it. */
export interface CameraEventMessage {
  /** The topic as the camera wrote it, prefixes and all, such as tns1:RuleEngine/CellMotionDetector/Motion. */
  topic: string
  /** The camera's time of the event, in UTC, when it gave a valid one. */
  time?: string
  /** Initialized for a state the camera repeats (on subscribing, or when asked), Changed for news. */
  operation?: 'Initialized' | 'Changed' | 'Deleted'
  source: Array<EventItem>
  data: Array<EventItem>
}

/** What an event means for a rule: a start (motion on, a press), an end (motion off), or neither. */
export type EventState = 'start' | 'end' | 'none'

export interface RuleHit {
  /** The place of the rule that matched, in the list it was given. */
  rule: number
  state: EventState
  /** The item the state was read from, if any. */
  item?: string
  /** Whether the event says on or off, so that an end can follow a start; not so for a line crossing. */
  stops: boolean
  /** The camera repeated a state rather than reporting news: never a start. */
  initialized: boolean
}

export interface EventVerdict {
  motion?: RuleHit
  doorbell?: RuleHit
}

const TRUE = new Set(['true', '1', 'on', 'active'])
const FALSE = new Set(['false', '0', 'off', 'inactive'])

function booleanOf(value: string): boolean | undefined {
  const text = value.trim().toLowerCase()
  return TRUE.has(text) ? true : FALSE.has(text) ? false : undefined
}

/** Whether a rule's topic is the event's topic: the same path, or a part of it for `contains`. */
export function topicMatches(rule: OnvifTopicRule, topic: string): boolean {
  const path = normalizeTopic(topic)
  const wanted = normalizeTopic(rule.topic)
  if (wanted === '') {
    return false
  }
  return rule.match === 'contains' ? path.includes(wanted) : path === wanted
}

/**
 * The part of a camera an event comes from: its topic and source. Two events of one detector have
 * the same, whatever their data.
 */
export function eventOrigin(message: CameraEventMessage): string {
  return JSON.stringify([normalizeTopic(message.topic), ...message.source.map(item => item.value)])
}

/**
 * What an event says for a rule. The state is read from the rule's item, else the one the topic is
 * known to use, else the event's only on/off item. An event with no on/off item is a start each
 * time it comes, as a line crossing is. So is a figure of the device's, such as its processor load:
 * 0 and 1 are figures there, not off and on.
 */
export function stateFor(rule: OnvifTopicRule, message: CameraEventMessage): { state: EventState, item?: string, stops: boolean } {
  if (normalizeTopic(message.topic).startsWith('Monitoring/')) {
    return { state: 'start', stops: false }
  }
  const named = rule.item ?? knownTopic(message.topic)?.item
  const found = named === undefined ? undefined : message.data.find(item => item.name === named)
  const switches = message.data.filter(item => booleanOf(item.value) !== undefined)
  const item = found ?? (switches.length === 1 ? switches[0] : undefined)
  if (item === undefined) {
    return { state: switches.length === 0 ? 'start' : 'none', stops: false }
  }
  const on = booleanOf(item.value)
  return { state: on === false ? 'end' : 'start', item: item.name, stops: on !== undefined }
}

/** The first rule that an event matches, with what it says; undefined when none matches. */
export function matchRules(rules: ReadonlyArray<OnvifTopicRule>, message: CameraEventMessage): RuleHit | undefined {
  for (const [index, rule] of rules.entries()) {
    if (!topicMatches(rule, message.topic)) {
      continue
    }
    if (rule.source !== undefined && !message.source.some(item => item.value === rule.source)) {
      continue
    }
    return { rule: index, ...stateFor(rule, message), initialized: message.operation === 'Initialized' }
  }
  return undefined
}

/** How an event counts for a camera, given its motion and doorbell rules; undefined for one that is off. */
export function judgeEvent(message: CameraEventMessage, rules: { motion?: ReadonlyArray<OnvifTopicRule>, doorbell?: ReadonlyArray<OnvifTopicRule> }): EventVerdict {
  if (message.operation === 'Deleted') {
    return {}
  }
  const motion = rules.motion ? matchRules(rules.motion, message) : undefined
  const doorbell = rules.doorbell ? matchRules(rules.doorbell, message) : undefined
  return { ...(motion && { motion }), ...(doorbell && { doorbell }) }
}

/** Whether a doorbell hit is a press: news that says on, never a repeated state or an end. */
export function isPress(hit: RuleHit | undefined): boolean {
  return hit !== undefined && hit.state === 'start' && !hit.initialized
}
