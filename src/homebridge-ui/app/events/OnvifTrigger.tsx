import type { JSX } from 'preact'

import type { Control, MotionEndChoice, TopicRules } from '../../../config/controls.js'
import type { Place } from '../editor/rows.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, isLinked, MOTION_ENDS, valueIn } from '../../../config/controls.js'
import { isStatusTopic } from '../../../onvif/topics.js'
import { ONVIF_PATHS } from '../../protocol.js'
import { GoTo, letGo, TextField, wholeNumber } from '../editor/rows.js'
import { ask } from '../onvifRequests.js'
import { onvifEventsText as t } from '../strings.js'
import { useMounted } from '../useMounted.js'
import { ruleCondition, topicName } from './judge.js'

/** The triggers of one kind as the summary shows them: the picked ones, or the usual ones. */
function triggerSummary(rules: ReadonlyArray<{ topic: string, item?: string }> | undefined): string {
  return !rules ? t.usual : rules.length === 0 ? t.noEvent : rules.map(rule => `${topicName(rule.topic)} (${ruleCondition(rule)})`).join(', ')
}

/**
 * The camera's own detection on the Motion & Doorbell tab: the switch, what counts, how motion
 * ends, and the way into the live event view.
 */
export function OnvifTrigger({ store, host, index, onChoose, onGo }: { store: Store, host: Host, index: number, onChoose: () => void, onGo: (place: Place) => void }): JSX.Element {
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const name = typeof camera.name === 'string' ? camera.name : ''
  const motion = valueIn(camera, ['motion']) === true
  const doorbell = valueIn(camera, ['doorbell']) === true
  const events = CONTROLS['motion.onvif.events']
  const on = events.read(camera)
  const end = CONTROLS['motion.onvif.end'].read(camera)
  const hold = CONTROLS['motion.onvif.hold']
  const join = CONTROLS['motion.onvif.join']
  const seconds = hold.read(camera) ?? 30
  const [proven, setProven] = useState<boolean>()
  const [note, setNote] = useState<string>()
  const mounted = useMounted()

  useEffect(() => {
    if (!isLinked(camera) || !on || end !== 'auto' || name === '') {
      return
    }
    void ask<{ proven: boolean }>(host, ONVIF_PATHS.motionEnd, { name }).then((answer) => {
      if (mounted.current && answer.ok) {
        setProven(answer.proven)
      }
    })
  }, [name, on, end])

  if (!isLinked(camera)) {
    return (
      <div class="cf-missing">
        <div class="cf-row-hint">{t.needsLink}</div>
        <GoTo place="camera" onGo={onGo} />
      </div>
    )
  }
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  /** The events about the camera's own state that count for a sensor, and a way to take them out. */
  const statusWarning = (control: Control<TopicRules>): JSX.Element | undefined => {
    const rules = control.read(camera)
    const wrong = control.usable(camera) ? rules?.filter(rule => isStatusTopic(rule.topic)) ?? [] : []
    return wrong.length === 0
      ? undefined
      : (
          <div class="cf-info-line cf-warning-line">
            <span>{t.statusCounts([...new Set(wrong.map(rule => topicName(rule.topic)))].join(', '))}</span>
            <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => edit(control, rules!.filter(rule => !wrong.includes(rule)))}>{t.statusTakeOut}</button>
          </div>
        )
  }

  return (
    <div class="cf-onvif-trigger">
      <div class="cf-switch-row">
        <div class="cf-row cf-row-switch">
          <div class="cf-row-label">
            <label for={`${id}-events`}>{t.useIt}</label>
            <div class="cf-row-hint">{on && !motion && !doorbell ? t.needsSensor : t.useItHint}</div>
          </div>
          <div class="form-check form-switch cf-switch">
            <input
              class="form-check-input"
              type="checkbox"
              role="switch"
              id={`${id}-events`}
              checked={on}
              disabled={!events.usable(camera)}
              onChange={(event) => {
                letGo(store, index, 'motion.onvif.hold')
                edit(events, event.currentTarget.checked)
              }}
            />
          </div>
        </div>
      </div>
      {on && (
        <>
          <dl class="cf-onvif-triggers">
            {motion && (
              <>
                <dt>{t.motionTrigger}</dt>
                <dd>
                  {triggerSummary(CONTROLS['motion.onvif.motionTopics'].read(camera))}
                  {statusWarning(CONTROLS['motion.onvif.motionTopics'])}
                </dd>
              </>
            )}
            {doorbell && (
              <>
                <dt>{t.doorbellTrigger}</dt>
                <dd>
                  {triggerSummary(CONTROLS['motion.onvif.doorbellTopics'].read(camera))}
                  {statusWarning(CONTROLS['motion.onvif.doorbellTopics'])}
                </dd>
              </>
            )}
          </dl>
          <div class="cf-inline-buttons">
            <button type="button" class="btn btn-control cf-button" onClick={onChoose}>{t.chooseEvents}</button>
            <span class="cf-row-hint">{t.chooseHint}</span>
          </div>
          {motion && (
            <div class="cf-row">
              <div class="cf-row-label">
                <label for={`${id}-ends`}>{t.motionEnds}</label>
                <div class="cf-row-hint">{t.endsHint[end]!(seconds)}</div>
              </div>
              <div class="cf-row-control cf-inline-fields">
                <select
                  id={`${id}-ends`}
                  class="form-select cf-select"
                  value={end}
                  disabled={!CONTROLS['motion.onvif.end'].usable(camera)}
                  onChange={(event) => {
                    letGo(store, index, 'motion.onvif.hold')
                    edit(CONTROLS['motion.onvif.end'], event.currentTarget.value as MotionEndChoice)
                  }}
                >
                  {MOTION_ENDS.map(choice => <option key={choice} value={choice}>{t.ends[choice]}</option>)}
                </select>
              </div>
            </div>
          )}
          {motion && end !== 'camera' && (
            <div class="cf-row">
              <div class="cf-row-label">
                <label for={`${id}-hold`}>{t.hold}</label>
              </div>
              <div class="cf-row-control">
                <TextField
                  store={store}
                  index={index}
                  field="motion.onvif.hold"
                  label={t.hold}
                  value={hold.read(camera)}
                  format={value => value === undefined || value === 30 ? '' : String(value)}
                  parse={text => wholeNumber(text, 1, 86_400, t.holdProblem)}
                  write={value => edit(hold, value)}
                  options={{ id: `${id}-hold`, numeric: true, short: true, placeholder: '30', disabled: !hold.usable(camera) }}
                />
              </div>
            </div>
          )}
          {motion && end !== 'timer' && (
            <div class="cf-row">
              <div class="cf-row-label">
                <label for={`${id}-join`}>{t.join}</label>
                <div class="cf-row-hint">{t.joinHint}</div>
              </div>
              <div class="cf-row-control">
                <TextField
                  store={store}
                  index={index}
                  field="motion.onvif.join"
                  label={t.join}
                  value={join.read(camera)}
                  format={value => value === undefined || value === 10 ? '' : String(value)}
                  parse={text => wholeNumber(text, 0, 3600, t.joinProblem)}
                  write={value => edit(join, value)}
                  options={{ id: `${id}-join`, numeric: true, short: true, placeholder: '10', disabled: !join.usable(camera) }}
                />
              </div>
            </div>
          )}
          {motion && end === 'auto' && proven !== undefined && (
            <div class="cf-info-line">
              <span>{proven ? t.proven : t.notProven}</span>
              {proven && (
                <button
                  type="button"
                  class="btn btn-control cf-button cf-small-button"
                  title={t.resetHint}
                  onClick={() => void ask<{ reset: boolean }>(host, ONVIF_PATHS.motionEndReset, { name }).then((answer) => {
                    if (mounted.current) {
                      setNote(answer.ok ? t.resetDone : t.resetFailed)
                      setProven(answer.ok ? false : proven)
                    }
                  })}
                >
                  {t.reset}
                </button>
              )}
            </div>
          )}
          {note && <div class="cf-row-hint" role="status">{note}</div>}
        </>
      )}
    </div>
  )
}
