import type { JSX } from 'preact'

import type { TopicRules } from '../../../config/controls.js'
import type { ArrivedEvent } from '../../protocol.js'
import type { Store } from '../store.js'
import type { SensorKind } from './judge.js'

import { useId, useRef, useState } from 'preact/hooks'

import { cameraAt, CONTROLS } from '../../../config/controls.js'
import { stateFor } from '../../../onvif/match.js'
import { isStatusTopic, normalizeTopic } from '../../../onvif/topics.js'
import { onvifEventsText as t } from '../strings.js'
import { cameraRules, counts, isDetection, listedTopics, rulesWith, timeText, topicName } from './judge.js'

const KINDS = ['motion', 'doorbell'] as const
const TOPICS = { motion: 'motion.onvif.motionTopics', doorbell: 'motion.onvif.doorbellTopics' } as const
const SENSORS = { motion: 'motion.motion', doorbell: 'motion.doorbell' } as const

/** The last event of a topic, and the last that was news rather than a state the camera repeated. */
export interface SeenEvent {
  last: ArrivedEvent
  news?: { id: number, event: ArrivedEvent }
}

function hintFor(topic: string): string | undefined {
  return isStatusTopic(topic) ? t.statusHint : topic.startsWith('Device/Trigger/DigitalInput') ? t.digitalInputHint : /People/.test(topic) ? t.peopleHint : undefined
}

/**
 * Which events count for motion and the doorbell: a row for each kind of event, with a box for each
 * sensor that shows whether the event counts. Rows keep their places and only come in at the end,
 * so that none moves under the pointer as events arrive. An event about the camera's own state, such
 * as its processor load, comes in only when asked for, or when it counts.
 */
export function EventChoices({ store, index, offered, seen }: {
  store: Store
  index: number
  /** The topics the camera says it can send. */
  offered: ReadonlyArray<string>
  /** By topic without prefixes, in the order they first came. */
  seen: ReadonlyMap<string, SeenEvent>
}): JSX.Element {
  const id = useId()
  const [all, setAll] = useState(false)
  // The sensors that a tick here turned on, with the rules they had before.
  const [turnedOn, setTurnedOn] = useState<Partial<Record<SensorKind, { before: TopicRules }>>>({})
  const order = useRef<Array<string>>([])
  const kept = useRef(new Set<string>())
  const camera = cameraAt(store.draft.value, index)
  const rules = cameraRules(camera, offered)
  const listed = listedTopics(rules, offered, seen.keys())

  // What counts, what the camera detects, and what came; the rest of what it offers when asked for.
  const place = (topics: ReadonlyArray<string>, keep: boolean): void => {
    for (const topic of topics) {
      if (!order.current.includes(topic)) {
        order.current.push(topic)
      }
      if (keep) {
        kept.current.add(topic)
      }
    }
  }
  place(listed.filter(topic => counts(rules, 'motion', topic)), true)
  place(listed.filter(topic => counts(rules, 'doorbell', topic)), true)
  place(offered.map(normalizeTopic).filter(isDetection), true)
  place([...seen].filter(([topic, event]) => event.news && !isStatusTopic(topic)).map(([topic]) => topic), true)
  if (all) {
    place(listed.filter(topic => !isStatusTopic(topic)), false)
    place(listed, false)
  }
  const rows = order.current.filter(topic => listed.includes(topic) && (all || kept.current.has(topic)))
  const more = listed.filter(topic => !kept.current.has(topic)).length

  const sensorOn = (kind: SensorKind): boolean => rules[kind] !== undefined
  const usable = (kind: SensorKind): boolean => CONTROLS[TOPICS[kind]].usable(camera) && (sensorOn(kind) || CONTROLS[SENSORS[kind]].usable(camera))
  const tick = (kind: SensorKind, topic: string, on: boolean): void => {
    const latest = new Map([...seen].map(([path, event]) => [path, event.last]))
    const picked = CONTROLS[TOPICS[kind]].read(camera)
    const next = rulesWith(kind, topic, on, { rules, picked, listed, latest })
    const write = (value: TopicRules, sensor?: boolean): void => store.edit((draft) => {
      const written = CONTROLS[TOPICS[kind]].write(draft, index, value)
      return sensor === undefined ? written : CONTROLS[SENSORS[kind]].write(written, index, sensor)
    })
    const turned = turnedOn[kind]
    if (!sensorOn(kind)) {
      write(next, true)
      setTurnedOn(kinds => ({ ...kinds, [kind]: { before: picked } }))
    } else if (turned && !on && JSON.stringify(next) === JSON.stringify(turned.before ?? [])) {
      // Ticked by mistake: the sensor goes off again, and the camera is as it was.
      write(turned.before, false)
      setTurnedOn(kinds => ({ ...kinds, [kind]: undefined }))
    } else {
      write(next)
    }
  }

  const row = (topic: string, place: number): JSX.Element => {
    const name = topicName(topic)
    const news = seen.get(topic)?.news
    const state = news && stateFor({ topic }, news.event)
    const hint = hintFor(topic)
    const wrong = isStatusTopic(topic) && KINDS.some(kind => counts(rules, kind, topic))
    return (
      <div key={topic} role="listitem" class={news ? 'cf-event-choice cf-event-choice-seen' : 'cf-event-choice'}>
        {/* A new one for each arrival, so that its light plays again. */}
        {news && <span key={news.id} class="cf-event-light" aria-hidden="true" />}
        <div class="cf-event-choice-what">
          <span class="cf-event-choice-name" id={`${id}-${place}`}>{name}</span>
          {name !== topic && <span class="cf-mono cf-event-topic">{topic}</span>}
          {hint && <span class={wrong ? 'cf-row-hint cf-warning-line' : 'cf-row-hint'}>{hint}</span>}
        </div>
        <div class="cf-event-choice-when">
          {news ? t.lastSeen(timeText(news.event.at)) : t.notSeen}
          {state?.item !== undefined && <span class="cf-tag">{state.state === 'start' ? t.on : t.off}</span>}
        </div>
        <div class="cf-event-choice-uses" role="group" aria-labelledby={`${id}-${place}`}>
          {KINDS.map((kind) => {
            const on = counts(rules, kind, topic)
            return (
              <label key={kind} class={on ? 'cf-event-use cf-event-use-on' : 'cf-event-use'}>
                <input
                  type="checkbox"
                  class="form-check-input"
                  aria-label={t.tick(t[kind], name)}
                  checked={on}
                  disabled={!usable(kind)}
                  onChange={event => tick(kind, topic, event.currentTarget.checked)}
                />
                <span aria-hidden="true">{t[kind]}</span>
              </label>
            )
          })}
        </div>
      </div>
    )
  }

  const summary = (kind: SensorKind): JSX.Element => {
    if (!usable(kind)) {
      return <span class="cf-muted">{t.byHand}</span>
    }
    const list = rules[kind]
    if (!list) {
      return <span class="cf-muted">{t.sensorOff[kind]}</span>
    }
    const auto = kind === 'motion' ? rules.autoMotion : rules.autoDoorbell
    const names = [...new Set(auto
      ? listed.filter(topic => counts(rules, kind, topic)).map(topicName)
      : list.map(rule => rule.source ? `${topicName(rule.topic)} (${rule.source})` : topicName(rule.topic)))]
    return (
      <>
        <span>{names.length > 0 ? names.join(', ') : auto ? t.usualWhenSeen : t.noneCounts[kind]}</span>
        {auto && <span class="cf-tag">{t.automatic}</span>}
        {!auto && (
          <button
            type="button"
            class="btn btn-control cf-button cf-small-button"
            aria-label={t.useUsualLabel(t[kind])}
            onClick={() => store.edit(next => CONTROLS[TOPICS[kind]].write(next, index, undefined))}
          >
            {t.useUsual}
          </button>
        )}
        {turnedOn[kind] && <span class="cf-event-summary-note">{t.turnedOn[kind]}</span>}
      </>
    )
  }

  return (
    <>
      {rows.length > 0 && <div class="cf-event-choices" role="list" aria-label={t.eventList}>{rows.map(row)}</div>}
      {more > 0 && (
        <button type="button" class="cf-link-button cf-event-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t.showFewer : t.showMore(more)}</button>
      )}
      <section class="cf-event-summary" aria-labelledby={`${id}-summary`}>
        <h6 class="cf-group-title" id={`${id}-summary`}>{t.summary}</h6>
        <dl aria-live="polite">
          {KINDS.map(kind => (
            <div key={kind}>
              <dt>{t[kind]}</dt>
              <dd>{summary(kind)}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  )
}
