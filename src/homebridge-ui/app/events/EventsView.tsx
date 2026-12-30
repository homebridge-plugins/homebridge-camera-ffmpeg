import type { JSX } from 'preact'

import type { ArrivedEvent, OnvifError, OnvifListenEnd, OnvifListening } from '../../protocol.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { SeenEvent } from './EventChoices.js'
import type { LoggedEvent } from './EventLog.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, isLinked, valueIn } from '../../../config/controls.js'
import { originalAt } from '../../../config/patch.js'
import { CLOCK_NOTICE_MS } from '../../../onvif/client.js'
import { normalizeTopic } from '../../../onvif/topics.js'
import { ONVIF_EVENT, ONVIF_PATHS } from '../../protocol.js'
import { Heartbeat } from '../heartbeat.js'
import { ask, newTicket, problemText } from '../onvifRequests.js'
import { useQuestionFocus } from '../questionFocus.js'
import { clockOffText, onvifEventsText as t } from '../strings.js'
import { useMounted } from '../useMounted.js'
import { EventChoices } from './EventChoices.js'
import { EventLog } from './EventLog.js'
import { cameraRules, stopTimes } from './judge.js'

/** The most events the log keeps; older ones go. */
const MAX_EVENTS = 200
const HEARTBEAT_MS = 5000
const QUIET_MS = 30_000
/** A page in the background this long stops listening. */
const HIDDEN_MS = 10_000

type Phase = 'connecting' | 'listening' | 'lost' | 'confirm' | 'ended'

interface Ended {
  reason: OnvifListenEnd | 'hidden' | 'interrupted' | 'no-events' | 'error'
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
    case 'interrupted':
      return t.interrupted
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

/** S18: which of the camera's events count for motion and the doorbell, chosen as they arrive, and a log of them. */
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
  const [events, setEvents] = useState<ReadonlyArray<LoggedEvent>>([])
  const [seen, setSeen] = useState<ReadonlyMap<string, SeenEvent>>(new Map())
  const [quiet, setQuiet] = useState(false)
  const [syncRefused, setSyncRefused] = useState(false)
  const [proven, setProven] = useState(false)
  const ticket = useRef<string | undefined>(undefined)
  const heartbeat = useRef<Heartbeat | undefined>(undefined)
  const arrivals = useRef(0)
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
    heartbeat.current = undefined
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
    // From here on the server listens under this ticket; until then it knows of no such listening.
    heartbeat.current = new Heartbeat(() => {
      if (mounted.current && ticket.current === mine) {
        stopListening()
        setPhase('ended')
        setEnded({ reason: 'interrupted' })
      }
    })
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
          const arrived = (event.events as Array<ArrivedEvent>).map(event => ({ id: ++arrivals.current, event }))
          setEvents(list => [...list, ...arrived].slice(-MAX_EVENTS))
          setSeen((before) => {
            const after = new Map(before)
            for (const one of arrived) {
              const topic = normalizeTopic(one.event.topic)
              // A state the camera repeats, or an event it takes back, is no news.
              const news = one.event.operation === undefined || one.event.operation === 'Changed' ? one : after.get(topic)?.news
              after.set(topic, { last: one.event, ...(news && { news }) })
            }
            return after
          })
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
        const running = ask<{ listening: boolean }>(host, ONVIF_PATHS.listenBeat, { ticket: mine }).then(answer => answer.ok ? answer.listening : undefined)
        heartbeat.current?.follow(running)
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

  const arrived = [...seen.values()].some(event => event.news)
  useEffect(() => {
    if (phase !== 'listening' || arrived) {
      setQuiet(false)
      return
    }
    const timer = setTimeout(setQuiet, QUIET_MS, true)
    return () => clearTimeout(timer)
  }, [phase, arrived])

  const rules = cameraRules(camera, offered)
  const end = CONTROLS['motion.onvif.end']
  const ends = end.read(camera)
  const ending = { trusted: ends === 'camera' || (ends === 'auto' && proven), hold: CONTROLS['motion.onvif.hold'].read(camera) ?? 30, join: CONTROLS['motion.onvif.join'].read(camera) ?? 10 }
  const stops = stopTimes(events.map(({ event }) => event), rules)

  const stateLabel = phase === 'ended' || phase === 'confirm' ? t.state.stopped : t.state[phase]
  const info = phase === 'connecting'
    ? t.connecting
    : phase === 'lost'
      ? lost ?? t.lost
      : phase === 'ended' && ended
        ? endedText(ended)
        : !arrived && phase === 'listening'
            ? quiet ? t.quiet : t.waiting
            : undefined

  return (
    <div class="cf-events">
      <div class="cf-events-head">
        <h5 class="cf-events-title">{t.eventsFrom(name)}</h5>
        <span class={`cf-events-state cf-events-${phase}`} role="status">{stateLabel}</span>
        <div class="cf-events-actions">
          {phase === 'ended' && <button type="button" class="btn btn-control cf-button" onClick={() => void listen()}>{t.listenAgain}</button>}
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
      {info && <div class="cf-info-line" role="status">{info}</div>}
      <EventChoices store={store} index={index} offered={offered} seen={seen} />
      {rules.motion && stops.length > 0 && (
        <div class="cf-info-line cf-event-stops" role="status">
          <span>{`${t.stopsSeen(stops)}${ends === 'camera' ? ` ${t.usingStops}` : ''}`}</span>
          {ends !== 'camera' && end.usable(camera) && (
            <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => store.edit(next => end.write(next, index, 'camera'))}>{t.useStops}</button>
          )}
        </div>
      )}
      <EventLog
        events={events}
        rules={rules}
        ending={ending}
        askRefused={syncRefused}
        askStates={phase !== 'listening'
          ? undefined
          : () => {
              const mine = ticket.current
              if (mine) {
                void ask<{ done: boolean }>(host, ONVIF_PATHS.listenSync, { ticket: mine }).then((answer) => {
                  if (mounted.current && (!answer.ok || !answer.done)) {
                    setSyncRefused(true)
                  }
                })
              }
            }}
        onClear={() => setEvents([])}
      />
    </div>
  )
}
