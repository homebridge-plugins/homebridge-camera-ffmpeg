import type { JSX } from 'preact'

import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { cameraAt, CONTROLS, MQTT_KEYS, valueIn } from '../../../config/controls.js'
import { Icon } from '../icons.js'
import { recordingTabText as t } from '../strings.js'
import { ModernCameraSlot } from './ModernCameraSlot.js'
import { SwitchRow } from './rows.js'

/**
 * Whether something in the config can trigger the camera's motion sensor or doorbell: an MQTT
 * topic, the HTTP server, video analysis, or switches in the Home app.
 */
export function hasTrigger(block: unknown, camera: unknown): boolean {
  const mqtt = valueIn(block, ['mqtt']) && [MQTT_KEYS.motion[0], MQTT_KEYS.doorbell[0]].some(key => valueIn(camera, ['mqtt', key]))
  const http = valueIn(block, ['porthttp'])
  const analysis = valueIn(camera, ['ffmpegMotionDetection']) === true && valueIn(camera, ['videoConfig', 'subSource']) !== undefined
  return Boolean(mqtt || http || analysis || valueIn(camera, ['switches']) === true)
}

function Need({ met, label, missing }: { met: boolean | undefined, label: string, missing?: string }): JSX.Element {
  // Met, missing, or not something the page can see.
  const icon = met === undefined ? 'info' : met ? 'check' : 'warning'
  const state = met === undefined ? t.outside : met ? t.met : t.notMet
  return (
    <li class={`cf-need${met === false ? ' cf-need-missing' : ''}${met ? ' cf-need-met' : ''}`}>
      <Icon name={icon} />
      <span>
        {label}
        <span class="visually-hidden">{`: ${state}`}</span>
        {met === false && missing && <span class="cf-row-hint">{missing}</span>}
      </span>
    </li>
  )
}

/** The Recording tab: HomeKit Secure Video, with what it needs checked as the user goes. */
export function RecordingTab({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element {
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const recording = CONTROLS['recording.recording']
  const prebuffer = CONTROLS['recording.prebuffer']
  const on = recording.read(camera)
  const sensor = valueIn(camera, ['motion']) === true || valueIn(camera, ['doorbell']) === true
  return (
    <div class="cf-rows">
      <ModernCameraSlot host={host} place="recording" />
      <SwitchRow
        label={t.recording}
        checked={on}
        disabled={!recording.usable(camera)}
        onChange={value => store.edit(next => recording.write(next, index, value))}
      />
      <ul class="cf-needs" aria-label={t.needs}>
        <Need met={sensor} label={t.sensor} missing={t.sensorMissing} />
        <Need met={hasTrigger(draft.blocks[0], camera)} label={t.trigger} missing={t.triggerMissing} />
        <Need met={undefined} label={t.hub} />
        <Need met={undefined} label={t.icloud} />
      </ul>
      {on && (
        <SwitchRow
          label={t.prebuffer}
          hint={t.prebufferHint}
          checked={prebuffer.read(camera)}
          disabled={!prebuffer.usable(camera)}
          onChange={value => store.edit(next => prebuffer.write(next, index, value))}
        />
      )}
      {on && (
        <div class="cf-info-line cf-note-line">
          <Icon name="info" />
          <span>{t.afterSaving}</span>
        </div>
      )}
    </div>
  )
}
