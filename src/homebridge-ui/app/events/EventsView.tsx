import type { JSX } from 'preact'

import type { MotionEndChoice } from '../../../config/controls.js'
import type { OnvifTopicRule } from '../../../onvif/topics.js'
import type { ArrivedEvent, OnvifError, OnvifListenEnd, OnvifListening } from '../../protocol.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { CameraRules } from './judge.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, isLinked, MOTION_ENDS, valueIn } from '../../../config/controls.js'
import { originalAt } from '../../../config/patch.js'
import { CLOCK_NOTICE_MS } from '../../../onvif/client.js'
import { stateFor } from '../../../onvif/match.js'
import { normalizeTopic } from '../../../onvif/topics.js'
import { ONVIF_EVENT, ONVIF_PATHS } from '../../protocol.js'
import { triggerReadiness, TriggerResult, useTriggerTest } from '../editor/TriggerTest.js'
import { ask, newTicket, problemText } from '../onvifRequests.js'
import { useQuestionFocus } from '../questionFocus.js'
import { clockOffText, onvifEventsText as t, triggerText } from '../strings.js'
import { useMounted } from '../useMounted.js'
import { cameraRules, kindOf, lastSeen, ruleCondition, ruleFrom, sameEvent, stopTimes, timeText, topicName, verdictOf, wouldText } from './judge.js'

/** The most events the view keeps; older ones go. */
const MAX_EVENTS = 200
const HEARTBEAT_MS = 5000
const QUIET_MS = 30_000
/** A page in the background this long stops listening. */
const HIDDEN_MS = 10_000

type Phase = 'connecting' | 'listening' | 'lost' | 'confirm' | 'ended'
type Filter = 'all' | 'motion' | 'doorbell' | 'other'

interface Ended {
  reason: OnvifListenEnd | 'hidden' | 'no-events' | 'error'
  message?: string
}

/** Whether the saved config has the running plugin listening to this camera's events. */
function pluginListens(camera: unknown): boolean {
  return isLinked(camera) && valueIn(camera, ['onvif', 'events']) === true && (valueIn(camera, ['motion']) === true || valueIn(camera, ['doorbell']) === true)
}

function endedText(ended: Ended): string {
  switch (ended.reason) {
    case 'limit':
      return t.limit
    case 'no-events':
      return t.noEvents
    case 'error':
    case 'failed':
      return ended.message ?? t.stoppedListening
    default:
      return t.stoppedListening
  }
}

function errorText(error: OnvifError, host: string): string {
  return error.kind === 'auth' ? t.auth : error.kind === 'refused' && /subscription/i.test(error.message) ? t.refusedSubscription : problemText(error, host)
}

/** S18: what the camera sends, live, and which events count for motion and the doorbell. */
export function EventsView({ store, host, index, onDone }: { store: Store, host: Host, index: number, onDone: () => void }): JSX.Element {
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const name = typeof camera.name === 'string' && camera.name !== '' ? camera.name : '?'
  const address = String(valueIn(camera, ['onvif', 'address']) ?? '')
  const hostName = (() => {
    try {
      return new URL(address).hostname
    } catch {
      return address
    }
  })()
  const [phase, setPhase] = useState<Phase>('connecting')
  // The plugin listens to this camera already: the question takes focus, on its safe answer.
  const { safe: notNow } = useQuestionFocus(phase === 'confirm')
  const [ended, setEnded] = useState<Ended>()
  const [lost, setLost] = useState<string>()
  const [clock, setClock] = useState<string>()
  const [offered, setOffered] = useState<Array<string>>([])
  const [events, setEvents] = useState<Array<ArrivedEvent>>([])
  const [held, setHeld] = useState<Array<ArrivedEvent>>([])
  const [paused, setPaused] = useState(false)
  const [quiet, setQuiet] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [hideRepeats, setHideRepeats] = useState(false)
  const [syncRefused, setSyncRefused] = useState(false)
  const [proven, setProven] = useState(false)
  const [open, setOpen] = useState<ArrivedEvent>()
  const ticket = useRef<string | undefined>(undefined)
  const pausedRef = useRef(false)
  const mounted = useMounted()

  const stopListening = (): void => {
    if (ticket.current) {
      void ask(host, ONVIF_PATHS.listenStop, { ticket: ticket.current })
      ticket.current = undefined
    }
  }

  const listen = async (anyway = false): Promise<void> => {
    stopListening()
    const mine = newTicket()
    ticket.current = mine
    setPhase('connecting')
    setEnded(undefined)
    setLost(undefined)
    setQuiet(false)
    const current = cameraAt(store.draft.value, index)
    const answer = await ask<OnvifListening>(host, ONVIF_PATHS.listen, {
      ticket: mine,
      address: String(valueIn(current, ['onvif', 'address']) ?? ''),
      username: valueIn(current, ['onvif', 'username']) as string | undefined,
      password: valueIn(current, ['onvif', 'password']) as string | undefined,
      pluginListens: pluginListens(originalAt(store.draft.value, ['cameras', index])),
      anyway,
    })
    if (!mounted.current || ticket.current !== mine) {
      return
    }
    if (!answer.ok) {
      ticket.current = undefined
      setPhase('ended')
      setEnded({ reason: 'error', message: errorText(answer.error, hostName) })
      return
    }
    if (answer.state === 'confirm') {
      ticket.current = undefined
      setPhase('confirm')
      return
    }
    if (answer.state === 'no-events') {
      ticket.current = undefined
      setPhase('ended')
      setEnded({ reason: 'no-events' })
      return
    }
    setOffered(answer.topics)
    setClock(answer.clockOffsetMs !== undefined && Math.abs(answer.clockOffsetMs) > CLOCK_NOTICE_MS ? t.clock(clockOffText(answer.clockOffsetMs)) : undefined)
    setPhase(phase => (phase === 'connecting' ? 'listening' : phase))
  }

  useEffect(() => {
    const off = host.onEvent(ONVIF_EVENT, (data) => {
      const event = data as { ticket?: string, t?: string } & Record<string, unknown>
      if (!event || event.ticket !== ticket.current) {
        return
      }
      switch (event.t) {
        case 'listening':
          setPhase('listening')
          setLost(undefined)
          break
        case 'lost':
          setPhase('lost')
          setLost(errorText(event.error as OnvifError, hostName))
          break
        case 'events': {
          const arrived = event.events as Array<ArrivedEvent>
          const keep = (list: Array<ArrivedEvent>): Array<ArrivedEvent> => [...list, ...arrived].slice(-MAX_EVENTS)
          if (pausedRef.current) {
            setHeld(keep)
          } else {
            setEvents(keep)
          }
          break
        }
        case 'ended': {
          ticket.current = undefined
          const error = event.error as OnvifError | undefined
          setPhase('ended')
          setEnded({ reason: event.reason as OnvifListenEnd, message: error && errorText(error, hostName) })
          break
        }
      }
    })
    void listen()
    void ask<{ proven: boolean }>(host, ONVIF_PATHS.motionEnd, { name }).then((answer) => {
      if (mounted.current && answer.ok) {
        setProven(answer.proven)
      }
    })
    const beat = setInterval(() => {
      const mine = ticket.current
      if (mine) {
        void ask<{ listening: boolean }>(host, ONVIF_PATHS.listenBeat, { ticket: mine })
      }
    }, HEARTBEAT_MS)
    let hidden: ReturnType<typeof setTimeout> | undefined
    const visibility = (): void => {
      clearTimeout(hidden)
      if (document.visibilityState === 'hidden') {
        hidden = setTimeout(() => {
          if (ticket.current) {
            stopListening()
            setPhase('ended')
            setEnded({ reason: 'hidden' })
          }
        }, HIDDEN_MS)
      }
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      off()
      clearInterval(beat)
      clearTimeout(hidden)
      document.removeEventListener('visibilitychange', visibility)
      stopListening()
    }
  }, [])

  useEffect(() => {
    if (phase !== 'listening' || events.length > 0 || held.length > 0) {
      setQuiet(false)
      return
    }
    const timer = setTimeout(setQuiet, QUIET_MS, true)
    return () => clearTimeout(timer)
  }, [phase, events.length, held.length])

  const readiness = triggerReadiness(store.draft.value, index)
  const trigger = useTriggerTest(host, readiness)
  const rules: CameraRules = cameraRules(camera, offered)
  const end = CONTROLS['motion.onvif.end'].read(camera)
  const trusted = end === 'camera' || (end === 'auto' && proven)
  const all = [...events, ...held]
  const seen = lastSeen(all, rules)
  const stops = stopTimes(all, rules)
  const edit = (key: 'motion.onvif.motionTopics' | 'motion.onvif.doorbellTopics', value: Array<OnvifTopicRule> | undefined): void => {
    store.edit(next => CONTROLS[key].write(next, index, value))
  }
  const useAs = (event: ArrivedEvent, kind: 'motion' | 'doorbell'): void => {
    const key = kind === 'motion' ? 'motion.onvif.motionTopics' : 'motion.onvif.doorbellTopics'
    const rule = ruleFrom(event, stateFor({ topic: event.topic }, event).item)
    const current = CONTROLS[key].read(cameraAt(store.draft.value, index)) ?? []
    if (!current.some(existing => normalizeTopic(existing.topic) === rule.topic && existing.match !== 'contains')) {
      edit(key, [...current, rule])
    }
  }

  const rows = (() => {
    const shown: Array<{ event: ArrivedEvent, count: number }> = []
    for (const event of events) {
      const previous = shown[shown.length - 1]
      if (hideRepeats && previous && sameEvent(previous.event, event)) {
        previous.count += 1
      } else {
        shown.push({ event, count: 1 })
      }
    }
    return shown.filter(row => filter === 'all' || kindOf(row.event, verdictOf(row.event, rules)) === filter)
  })()

  const triggerList = (kind: 'motion' | 'doorbell'): JSX.Element => {
    const list = rules[kind]
    const auto = kind === 'motion' ? rules.autoMotion : rules.autoDoorbell
    const key = kind === 'motion' ? 'motion.onvif.motionTopics' : 'motion.onvif.doorbellTopics'
    if (!list) {
      return <div class="cf-muted">{kind === 'motion' ? t.motionOff : t.doorbellOff}</div>
    }
    const usable = auto && kind === 'doorbell' && !offered.some(topic => normalizeTopic(topic).includes(list[0]?.topic ?? '\u0000'))
      ? []
      : list
    if (usable.length === 0) {
      return <div class="cf-muted">{kind === 'motion' ? t.noMotionYet : t.noDoorbellYet}</div>
    }
    return (
      <ul class="cf-event-rules">
        {usable.map((rule, place) => {
          const at = seen.get(`${kind} ${place}`)
          return (
            <li key={`${rule.topic}-${place}`} class={at !== undefined ? 'cf-event-rule cf-event-rule-seen' : 'cf-event-rule'}>
              <span class="cf-event-rule-name">{topicName(rule.topic)}</span>
              <span class="cf-muted">{ruleCondition(rule)}</span>
              {auto && <span class="cf-tag">{t.chosenAutomatically}</span>}
              <span class="cf-muted cf-event-rule-seen-at">{at !== undefined ? t.lastSeen(timeText(at)) : t.notSeen}</span>
              {!auto && (
                <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => edit(key, list.filter((_rule, other) => other !== place))}>{t.remove}</button>
              )}
              <button
                type="button"
                class="btn btn-control cf-button cf-small-button"
                disabled={readiness.blocked !== undefined || readiness[kind] !== undefined || trigger.shown[kind]?.state === 'sending'}
                title={readiness.blocked ?? readiness[kind] ?? triggerText.hint}
                onClick={() => trigger.send(kind)}
              >
                {triggerText.sendToHomeKit}
              </button>
            </li>
          )
        })}
        {!auto && <li><button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => edit(key, undefined)}>{t.useUsual}</button></li>}
        {trigger.shown[kind] && <li><TriggerResult shown={trigger.shown[kind]} /></li>}
      </ul>
    )
  }

  const stateLabel = paused ? t.state.paused : phase === 'ended' || phase === 'confirm' ? t.state.stopped : t.state[phase]
  const info = phase === 'connecting'
    ? t.connecting
    : phase === 'lost'
      ? lost ?? t.lost
      : phase === 'ended' && ended
        ? endedText(ended)
        : paused
          ? t.pausedCount(held.length)
          : events.length === 0 && phase === 'listening'
            ? quiet ? t.quiet : t.waiting
            : undefined

  return (
    <div class="cf-events">
      <div class="cf-events-head">
        <h5 class="cf-events-title">{t.eventsFrom(name)}</h5>
        <span class={`cf-events-state cf-events-${paused ? 'paused' : phase}`} role="status">{stateLabel}</span>
        <div class="cf-events-actions">
          {phase !== 'ended' && phase !== 'confirm' && (
            <button
              type="button"
              class="btn btn-control cf-button"
              onClick={() => {
                const next = !paused
                pausedRef.current = next
                setPaused(next)
                if (!next) {
                  setEvents(list => [...list, ...held].slice(-MAX_EVENTS))
                  setHeld([])
                }
              }}
            >
              {paused ? t.resume : t.pause}
            </button>
          )}
          {phase === 'ended' && <button type="button" class="btn btn-control cf-button" onClick={() => void listen()}>{t.listenAgain}</button>}
          <button type="button" class="btn btn-control cf-button" onClick={() => {
            setEvents([])
            setHeld([])
          }}
          >
            {t.clear}
          </button>
          <button type="button" class="btn btn-primary cf-button" onClick={() => {
            stopListening()
            onDone()
          }}
          >
            {t.done}
          </button>
        </div>
      </div>
      <p class="cf-row-hint">{t.intro}</p>
      {clock && <div class="alert alert-info cf-alert cf-onvif-alert" role="status">{clock}</div>}
      {phase === 'confirm' && (
        <div class="alert alert-warning cf-alert cf-onvif-alert" role="alert">
          <p>{t.confirm}</p>
          <div class="cf-inline-buttons">
            <button type="button" class="btn btn-primary cf-button" onClick={() => void listen(true)}>{t.listenAnyway}</button>
            <button type="button" class="btn btn-control cf-button" ref={notNow} onClick={() => onDone()}>{t.cancel}</button>
          </div>
        </div>
      )}
      <section class="cf-events-triggers">
        <h6 class="cf-group-title">{t.triggers}</h6>
        <div class="cf-event-trigger">
          <span class="cf-event-trigger-kind">{t.motion}</span>
          {triggerList('motion')}
        </div>
        {rules.motion && (
          <div class="cf-event-trigger">
            <label class="cf-event-trigger-kind" for={`cf-ends-${index}`}>{t.motionEnds}</label>
            <div>
              <select
                id={`cf-ends-${index}`}
                class="form-select cf-select cf-short-select"
                value={end}
                onChange={event => store.edit(next => CONTROLS['motion.onvif.end'].write(next, index, event.currentTarget.value as MotionEndChoice))}
              >
                {MOTION_ENDS.map(choice => <option key={choice} value={choice}>{t.ends[choice]}</option>)}
              </select>
              <div class="cf-row-hint">{stops.length > 0 ? t.stopsSeen(stops) : t.noStopsYet}</div>
              {stops.length > 0 && end !== 'camera' && (
                <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => store.edit(next => CONTROLS['motion.onvif.end'].write(next, index, 'camera'))}>{t.useStops}</button>
              )}
              {end === 'camera' && <div class="cf-row-hint">{t.usingStops}</div>}
            </div>
          </div>
        )}
        <div class="cf-event-trigger">
          <span class="cf-event-trigger-kind">{t.doorbell}</span>
          {triggerList('doorbell')}
        </div>
      </section>
      <div class="cf-events-tools">
        <div class="btn-group cf-segmented" role="radiogroup" aria-label={t.filterLabel}>
          {(['all', 'motion', 'doorbell', 'other'] as const).map(choice => (
            <label key={choice} class={`btn ${filter === choice ? 'btn-primary' : 'btn-control'}`}>
              <input type="radio" class="cf-hidden" name={`cf-filter-${index}`} value={choice} checked={filter === choice} onChange={() => setFilter(choice)} />
              {t.filters[choice]}
            </label>
          ))}
        </div>
        <div class="form-check cf-check">
          <input class="form-check-input" type="checkbox" id={`cf-repeats-${index}`} checked={hideRepeats} onChange={event => setHideRepeats(event.currentTarget.checked)} />
          <label class="form-check-label" for={`cf-repeats-${index}`}>{t.hideRepeats}</label>
        </div>
        <button
          type="button"
          class="btn btn-control cf-button"
          disabled={syncRefused || phase !== 'listening'}
          title={syncRefused ? t.askStatesRefused : undefined}
          onClick={() => {
            const mine = ticket.current
            if (mine) {
              void ask<{ done: boolean }>(host, ONVIF_PATHS.listenSync, { ticket: mine }).then((answer) => {
                if (mounted.current && (!answer.ok || !answer.done)) {
                  setSyncRefused(true)
                }
              })
            }
          }}
        >
          {t.askStates}
        </button>
      </div>
      {info && <div class="cf-info-line" role="status">{info}</div>}
      {rows.length > 0 && (
        <table class="cf-events-table">
          <thead>
            <tr>
              <th>{t.columns.time}</th>
              <th>{t.columns.event}</th>
              <th>{t.columns.data}</th>
              <th>{t.columns.would}</th>
              <th><span class="cf-hidden">{t.useAs}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.slice().reverse().map(({ event, count }) => {
              const verdict = verdictOf(event, rules)
              const hit = verdict.motion !== undefined || verdict.doorbell !== undefined
              const label = topicName(event.topic)
              return (
                <tr key={`${event.at}-${event.topic}-${count}`} class={hit ? 'cf-event-hit' : undefined}>
                  <td class="cf-mono" title={event.time}>{timeText(event.at)}</td>
                  <td>
                    <button type="button" class="cf-link-button" aria-expanded={open === event} onClick={() => setOpen(open === event ? undefined : event)}>{label}</button>
                    {event.operation === 'Initialized' && <span class="cf-tag">{t.initialized}</span>}
                    {count > 1 && <span class="cf-tag">{t.repeated(count)}</span>}
                    <div class="cf-mono cf-event-topic">{event.topic}</div>
                    {open === event && <pre class="cf-mono cf-event-details">{JSON.stringify({ topic: event.topic, time: event.time, operation: event.operation, source: event.source, data: event.data }, null, 2)}</pre>}
                  </td>
                  <td>
                    {event.data.map(item => `${item.name} ${item.value}`).join(', ')}
                    <div class="cf-event-source" title={t.columns.source}>{event.source.map(item => item.value).join(', ')}</div>
                  </td>
                  <td>{wouldText(verdict, trusted)}</td>
                  <td>
                    <select
                      class="form-select cf-select cf-use-as"
                      aria-label={t.useAsLabel(label)}
                      value=""
                      onChange={(change) => {
                        const kind = change.currentTarget.value
                        change.currentTarget.value = ''
                        if (kind === 'motion' || kind === 'doorbell') {
                          useAs(event, kind)
                        }
                      }}
                    >
                      <option value="">{t.useAs}</option>
                      <option value="motion">{t.useAsMotion}</option>
                      <option value="doorbell">{t.useAsDoorbell}</option>
                    </select>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <p class="cf-row-hint">{t.digitalInputHint} {t.peopleHint}</p>
    </div>
  )
}
