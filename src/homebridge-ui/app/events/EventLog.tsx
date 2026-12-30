import type { JSX } from 'preact'

import type { ArrivedEvent } from '../../protocol.js'
import type { CameraRules, MotionEnding } from './judge.js'

import { useId, useState } from 'preact/hooks'

import { Collapsible } from '../editor/rows.js'
import { onvifEventsText as t } from '../strings.js'
import { kindOf, sameEvent, stopsWithMotion, timeText, topicName, verdictOf, wouldText } from './judge.js'

/** An event with its place in what came, which no other event has. */
export interface LoggedEvent {
  id: number
  event: ArrivedEvent
}

type Filter = 'all' | 'motion' | 'doorbell' | 'other'

/** Every event as it came, the newest first, with what each would do; to look at, not to choose in. */
export function EventLog({ events, rules, ending, askStates, askRefused, onClear }: {
  events: ReadonlyArray<LoggedEvent>
  rules: CameraRules
  ending: MotionEnding
  /** Asks the camera for the state of each event; undefined while it cannot. */
  askStates?: () => void
  askRefused: boolean
  onClear: () => void
}): JSX.Element {
  const id = useId()
  const [filter, setFilter] = useState<Filter>('all')
  const [hideRepeats, setHideRepeats] = useState(false)
  const [open, setOpen] = useState<number>()
  // What the log shows while it is paused.
  const [held, setHeld] = useState<ReadonlyArray<LoggedEvent>>()
  const shown = held ?? events
  const missed = held ? events.filter(({ id }) => id > (held.at(-1)?.id ?? -1)).length : 0

  const rows: Array<LoggedEvent & { count: number }> = []
  for (const entry of shown) {
    const previous = rows.at(-1)
    if (hideRepeats && previous && sameEvent(previous.event, entry.event)) {
      previous.count += 1
    } else {
      rows.push({ ...entry, count: 1 })
    }
  }
  const goesOn = stopsWithMotion(shown.map(({ event }) => event), rules, ending.hold)
  const matching = rows.filter(row => filter === 'all' || kindOf(row.event, verdictOf(row.event, rules)) === filter)

  return (
    <Collapsible title={t.log(events.length)}>
      <div class="cf-events-tools">
        <div class="btn-group cf-segmented" role="radiogroup" aria-label={t.filterLabel}>
          {(['all', 'motion', 'doorbell', 'other'] as const).map(choice => (
            <label key={choice} class={`btn ${filter === choice ? 'btn-primary' : 'btn-control'}`}>
              <input type="radio" class="cf-hidden" name={`${id}-filter`} value={choice} checked={filter === choice} onChange={() => setFilter(choice)} />
              {t.filters[choice]}
            </label>
          ))}
        </div>
        <div class="form-check cf-check">
          <input class="form-check-input" type="checkbox" id={`${id}-repeats`} checked={hideRepeats} onChange={event => setHideRepeats(event.currentTarget.checked)} />
          <label class="form-check-label" for={`${id}-repeats`}>{t.hideRepeats}</label>
        </div>
        <div class="cf-inline-buttons">
          <button type="button" class="btn btn-control cf-button" onClick={() => setHeld(held ? undefined : events)}>{held ? t.resume : t.pause}</button>
          <button
            type="button"
            class="btn btn-control cf-button"
            onClick={() => {
              setHeld(held && [])
              onClear()
            }}
          >
            {t.clear}
          </button>
          <button type="button" class="btn btn-control cf-button" disabled={askRefused || !askStates} title={askRefused ? t.askStatesRefused : undefined} onClick={askStates}>{t.askStates}</button>
        </div>
      </div>
      {held && <div class="cf-info-line" role="status">{t.pausedCount(missed)}</div>}
      {matching.length === 0
        ? !held && <div class="cf-row-hint">{t.logEmpty}</div>
        : (
            <table class="cf-events-table">
              <thead>
                <tr>
                  <th>{t.columns.time}</th>
                  <th>{t.columns.event}</th>
                  <th>{t.columns.data}</th>
                  <th>{t.columns.would}</th>
                </tr>
              </thead>
              <tbody>
                {matching.reverse().map(({ id: place, event, count }) => {
                  const verdict = verdictOf(event, rules)
                  const hit = verdict.motion !== undefined || verdict.doorbell !== undefined
                  return (
                    <tr key={place} class={hit ? 'cf-event-hit' : undefined}>
                      <td class="cf-mono" title={event.time}>{timeText(event.at)}</td>
                      <td>
                        <button type="button" class="cf-link-button" aria-expanded={open === place} onClick={() => setOpen(open === place ? undefined : place)}>{topicName(event.topic)}</button>
                        {event.operation === 'Initialized' && <span class="cf-tag">{t.initialized}</span>}
                        {count > 1 && <span class="cf-tag">{t.repeated(count)}</span>}
                        <div class="cf-mono cf-event-topic">{event.topic}</div>
                        {open === place && <pre class="cf-mono cf-event-details">{JSON.stringify({ topic: event.topic, time: event.time, operation: event.operation, source: event.source, data: event.data }, null, 2)}</pre>}
                      </td>
                      <td>
                        {event.data.map(item => `${item.name} ${item.value}`).join(', ')}
                        <div class="cf-event-source" title={t.columns.source}>{event.source.map(item => item.value).join(', ')}</div>
                      </td>
                      <td>{wouldText(verdict, ending, goesOn.has(event))}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
    </Collapsible>
  )
}
