/**
 * The live event view's reading of events: which rules count for the camera as it is in the draft,
 * what each event would do in the running plugin (the dry run, with the plugin's own functions),
 * and what the camera's stop events look like.
 */
import type { Camera } from '../../../config/controls.js'
import type { CameraEventMessage, EventVerdict } from '../../../onvif/match.js'
import type { OnvifTopicRule, TopicKind } from '../../../onvif/topics.js'
import type { ArrivedEvent } from '../../protocol.js'

import { CONTROLS, valueIn } from '../../../config/controls.js'
import { eventOrigin, isPress, judgeEvent, stateFor, topicMatches } from '../../../onvif/match.js'
import { autoRules, configuredRules, isStatusTopic, KNOWN_TOPICS, knownTopic, normalizeTopic } from '../../../onvif/topics.js'
import { onvifEventsText as t } from '../strings.js'

export interface CameraRules {
  /** Undefined while the sensor is off. */
  motion?: Array<OnvifTopicRule>
  doorbell?: Array<OnvifTopicRule>
  /** Whether each list is the built-in one. */
  autoMotion: boolean
  autoDoorbell: boolean
}

/** The rules the plugin would use for the camera as it is in the draft, given the topics the camera offers. */
export function cameraRules(camera: Camera, offered: ReadonlyArray<string>): CameraRules {
  const motion = configuredRules(CONTROLS['motion.onvif.motionTopics'].read(camera))
  const doorbell = configuredRules(CONTROLS['motion.onvif.doorbellTopics'].read(camera))
  return {
    ...(valueIn(camera, ['motion']) === true && { motion: motion ?? autoRules('motion', offered) }),
    ...(valueIn(camera, ['doorbell']) === true && { doorbell: doorbell ?? autoRules('doorbell', offered) }),
    autoMotion: motion === undefined,
    autoDoorbell: doorbell === undefined,
  }
}

export function verdictOf(event: CameraEventMessage, rules: CameraRules): EventVerdict {
  return judgeEvent(event, { motion: rules.motion, doorbell: rules.doorbell })
}

/** How motion ends for the camera as it is in the draft. */
export interface MotionEnding {
  /** Whether the camera's stop events end motion. */
  trusted: boolean
  /** Seconds after the last motion event, for what the stop events do not end. */
  hold: number
  /** Seconds after a stop event. */
  join: number
}

/** What an event would do in the running plugin; `goesOn` when another event keeps motion on after it. */
export function wouldText(verdict: EventVerdict, { trusted, hold, join }: MotionEnding, goesOn = false): string {
  const parts: Array<string> = []
  const motion = verdict.motion
  if (motion?.state === 'start') {
    parts.push(motion.initialized ? t.would.repeatedState : motion.stops ? t.would.motionOn : t.would.motionOnFor(hold))
  } else if (motion?.state === 'end') {
    parts.push(trusted ? goesOn ? t.would.motionGoesOn : t.would.motionOff(join) : motion.initialized ? t.would.repeatedState : t.would.timerEnds)
  }
  if (isPress(verdict.doorbell)) {
    parts.push(t.would.doorbell)
  } else if (verdict.doorbell?.state === 'start') {
    parts.push(t.would.repeatedState)
  }
  return parts.length > 0 ? [...new Set(parts)].join(' \u00B7 ') : t.would.none
}

/**
 * The stop events after which motion goes on, as the running plugin counts them: another event has
 * started and not stopped, or came without a stop less than `hold` seconds ago.
 */
export function stopsWithMotion(events: ReadonlyArray<ArrivedEvent>, rules: CameraRules, hold: number): Set<ArrivedEvent> {
  const open = new Map<string, string>()
  const goingOn = new Set<ArrivedEvent>()
  let pulse = Number.NEGATIVE_INFINITY
  for (const event of events) {
    const hit = rules.motion && judgeEvent(event, { motion: rules.motion }).motion
    const origin = eventOrigin(event)
    const topic = normalizeTopic(event.topic)
    if (hit?.state === 'start' && !hit.initialized) {
      if (hit.stops) {
        open.set(origin, topic)
      } else {
        pulse = event.at
      }
    } else if (hit?.state === 'end') {
      if (!open.delete(origin) && !hit.initialized) {
        for (const [key, started] of open) {
          if (started === topic) {
            open.delete(key)
          }
        }
      }
      if (open.size > 0 || event.at - pulse < hold * 1000) {
        goingOn.add(event)
      }
    }
  }
  return goingOn
}

/** The kind of an event for the filters: what it does for this camera, else what its topic is. */
export function kindOf(event: CameraEventMessage, verdict: EventVerdict): TopicKind {
  return verdict.motion ? 'motion' : verdict.doorbell ? 'doorbell' : knownTopic(event.topic)?.kind ?? 'other'
}

/** The page's name for a topic, or a rule's, or its path when it has none. */
export function topicName(topic: string): string {
  const path = normalizeTopic(topic)
  const known = knownTopic(path) ?? KNOWN_TOPICS.find(entry => entry.topic.endsWith(path) || entry.topic.includes(path))
  return (known && t.topicNames[known.topic]) ?? path
}

/** What makes a rule start: its item being true, or every event. */
export function ruleCondition(rule: OnvifTopicRule): string {
  const item = rule.item ?? (knownTopic(rule.topic) ?? KNOWN_TOPICS.find(entry => entry.topic.includes(normalizeTopic(rule.topic))))?.item
  return item ? t.isTrue(item) : t.everyEvent
}

/** The time an event arrived, as the browser's clock shows it. */
export function timeText(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

/**
 * The stop events seen for motion: each "off" that came after an "on" of the same topic and
 * source, as seconds after it; only those 2 s or more after, as a camera that says "off" at once
 * does not report the end of the motion.
 */
export function stopTimes(events: ReadonlyArray<ArrivedEvent>, rules: CameraRules): Array<number> {
  const open = new Map<string, number>()
  const times: Array<number> = []
  for (const event of events) {
    const hit = rules.motion && judgeEvent(event, { motion: rules.motion }).motion
    if (!hit || hit.initialized) {
      continue
    }
    const key = eventOrigin(event)
    if (hit.state === 'start' && !open.has(key)) {
      open.set(key, event.at)
    } else if (hit.state === 'end' && open.has(key)) {
      const took = event.at - open.get(key)!
      open.delete(key)
      if (took >= 2000) {
        times.push(Math.round(took / 1000))
      }
    }
  }
  return times
}

export type SensorKind = 'motion' | 'doorbell'

/** Whether an event counts for motion or the doorbell, as the camera is in the draft. */
export function counts(rules: CameraRules, kind: SensorKind, topic: string): boolean {
  return rules[kind]?.some(rule => topicMatches(rule, topic)) ?? false
}

/**
 * The kinds of event the page can list, as topics without prefixes: what the camera offers, what
 * came, and what the config names although the camera does neither, so that it can be taken out.
 */
export function listedTopics(rules: CameraRules, offered: ReadonlyArray<string>, seen: Iterable<string>): Array<string> {
  const topics = new Set([...offered, ...seen].map(normalizeTopic).filter(topic => topic !== ''))
  for (const [list, auto] of [[rules.motion, rules.autoMotion], [rules.doorbell, rules.autoDoorbell]] as const) {
    for (const rule of auto ? [] : list ?? []) {
      if (![...topics].some(topic => topicMatches(rule, topic))) {
        topics.add(rule.topic)
      }
    }
  }
  return [...topics]
}

/** Whether a topic is something the camera detects, rather than a fault of the picture or the camera. */
export function isDetection(topic: string): boolean {
  const known = knownTopic(topic)
  return known !== undefined && !isStatusTopic(topic) && (known.kind !== 'other' || (/^(?:RuleEngine|Device\/Trigger)\//.test(known.topic) && !known.topic.includes('Tamper')))
}

/** A rule for the config that takes one topic: its whole path, and the item that says on or off. */
function ruleFor(topic: string, event: CameraEventMessage | undefined): OnvifTopicRule {
  const item = event ? stateFor({ topic }, event).item : knownTopic(topic)?.item
  return { topic, ...(item && { item }) }
}

/** What the list knows when an event is picked or taken out. */
export interface ListedEvents {
  rules: CameraRules
  /** The rules as the config has them; undefined for the built-in ones. */
  picked: ReadonlyArray<OnvifTopicRule> | undefined
  listed: ReadonlyArray<string>
  /** The last event of each topic. */
  latest: ReadonlyMap<string, CameraEventMessage>
}

/**
 * The rules after an event is picked or taken out for motion or the doorbell, which say what the
 * list shows: in place of the built-in rules, each event that counted gets a rule of its own, and
 * so does each event that a rule for a part of a topic took, when one of them is taken out.
 */
export function rulesWith(kind: SensorKind, topic: string, on: boolean, { rules, picked, listed, latest }: ListedEvents): Array<OnvifTopicRule> {
  const start = picked ?? listed.filter(other => counts(rules, kind, other)).map(other => ruleFor(other, latest.get(other)))
  if (on) {
    return start.some(rule => topicMatches(rule, topic)) ? [...start] : [...start, ruleFor(topic, latest.get(topic))]
  }
  return start.flatMap((rule) => {
    if (!topicMatches(rule, topic)) {
      return [rule]
    }
    const others = rule.match === 'contains' ? listed.filter(other => other !== topic && topicMatches(rule, other)) : []
    return others.map(other => ({ ...ruleFor(other, latest.get(other)), ...(rule.item && { item: rule.item }), ...(rule.source && { source: rule.source }) }))
  })
}

/** Whether two events say the same: one topic, source and data. */
export function sameEvent(a: CameraEventMessage, b: CameraEventMessage): boolean {
  const items = (event: CameraEventMessage): string => JSON.stringify([event.source, event.data])
  return normalizeTopic(a.topic) === normalizeTopic(b.topic) && a.operation === b.operation && items(a) === items(b)
}
