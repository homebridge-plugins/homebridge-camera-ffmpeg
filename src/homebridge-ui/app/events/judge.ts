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
import { isPress, judgeEvent } from '../../../onvif/match.js'
import { autoRules, configuredRules, KNOWN_TOPICS, knownTopic, normalizeTopic } from '../../../onvif/topics.js'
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

/** What an event would do in the running plugin; `trusted` when its stop events end motion. */
export function wouldText(verdict: EventVerdict, trusted: boolean): string {
  const parts: Array<string> = []
  const motion = verdict.motion
  if (motion?.state === 'start') {
    parts.push(motion.initialized ? t.would.repeatedState : t.would.motionOn)
  } else if (motion?.state === 'end') {
    parts.push(trusted ? t.would.motionOff : motion.initialized ? t.would.repeatedState : t.would.timerEnds)
  }
  if (isPress(verdict.doorbell)) {
    parts.push(t.would.doorbell)
  } else if (verdict.doorbell?.state === 'start') {
    parts.push(t.would.repeatedState)
  }
  return parts.length > 0 ? [...new Set(parts)].join(' \u00B7 ') : t.would.none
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
    const key = `${normalizeTopic(event.topic)} ${event.source.map(item => item.value).join(' ')}`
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

/** The last time each rule matched, by kind and place. */
export function lastSeen(events: ReadonlyArray<ArrivedEvent>, rules: CameraRules): Map<string, number> {
  const seen = new Map<string, number>()
  for (const event of events) {
    const verdict = verdictOf(event, rules)
    if (verdict.motion) {
      seen.set(`motion ${verdict.motion.rule}`, event.at)
    }
    if (verdict.doorbell) {
      seen.set(`doorbell ${verdict.doorbell.rule}`, event.at)
    }
  }
  return seen
}

/** A rule for the config from an event: its whole topic, and the item its state was read from. */
export function ruleFrom(event: CameraEventMessage, item?: string): OnvifTopicRule {
  return { topic: normalizeTopic(event.topic), ...(item && { item }) }
}

/** Whether two events say the same: one topic, source and data. */
export function sameEvent(a: CameraEventMessage, b: CameraEventMessage): boolean {
  const items = (event: CameraEventMessage): string => JSON.stringify([event.source, event.data])
  return normalizeTopic(a.topic) === normalizeTopic(b.topic) && a.operation === b.operation && items(a) === items(b)
}
