import type { JSX } from 'preact'

import type { TierStreamKey } from '../../../config/modernForm.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { Place } from './rows.js'

import { cameraAt, CONTROLS, isLinked, MQTT_KEYS, valueIn } from '../../../config/controls.js'
import { homekitFormOf } from '../../../config/modernForm.js'
import { softwareVideoFilters } from '../../../ffmpeg/videoFilters.js'
import { Icon } from '../icons.js'
import { recordingTabText as t } from '../strings.js'
import { ModernCameraChoice } from './ModernCamera.js'
import { GoTo, Need, SwitchRow } from './rows.js'

/**
 * Whether something in the config can trigger the camera's motion sensor or doorbell: an MQTT
 * topic, the HTTP server, video analysis, switches in the Home app, or the camera's own detection.
 */
export function hasTrigger(block: unknown, camera: unknown): boolean {
  const mqtt = valueIn(block, ['mqtt']) && [MQTT_KEYS.motion[0], MQTT_KEYS.doorbell[0]].some(key => valueIn(camera, ['mqtt', key]))
  const http = valueIn(block, ['porthttp'])
  const analysis = valueIn(camera, ['ffmpegMotionDetection']) === true && valueIn(camera, ['videoConfig', 'subSource']) !== undefined
  const onvif = isLinked(camera) && valueIn(camera, ['onvif', 'events']) === true
    && ['motion', 'doorbell'].some((kind) => {
      const topics = valueIn(camera, ['onvif', kind, 'topics'])
      return valueIn(camera, [kind]) === true && !(Array.isArray(topics) && topics.length === 0)
    })
  return Boolean(mqtt || http || analysis || onvif || valueIn(camera, ['switches']) === true)
}

/** The Recording tab: HomeKit Secure Video, with what it needs checked as the user goes. */
export function RecordingTab({ store, host, index, onGo, onCheckStream }: {
  store: Store
  host: Host
  index: number
  onGo: (place: Place) => void
  /** Shows one of the camera's streams in the preview, as it is. */
  onCheckStream?: (stream: TierStreamKey) => void
}): JSX.Element {
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const recording = CONTROLS['recording.recording']
  const prebuffer = CONTROLS['recording.prebuffer']
  const copy = CONTROLS['recording.recordingCopy']
  const videoFilter = valueIn(camera, ['videoConfig', 'videoFilter'])
  const filtered = typeof videoFilter === 'string' && softwareVideoFilters(videoFilter) !== ''
  const on = recording.read(camera)
  const sensor = valueIn(camera, ['motion']) === true || valueIn(camera, ['doorbell']) === true
  const triggered = hasTrigger(draft.blocks[0], camera)
  const states = { met: t.met, notMet: t.notMet, unknown: t.outside }
  return (
    <div class="cf-rows">
      <SwitchRow
        label={t.recording}
        checked={on}
        disabled={!recording.usable(camera)}
        onChange={value => store.edit(next => recording.write(next, index, value))}
      />
      <ul class="cf-needs" aria-label={t.needs}>
        <Need met={sensor} label={t.sensor} missing={t.sensorMissing} states={states}>{!sensor && <GoTo place="motion" onGo={onGo} />}</Need>
        <Need met={triggered} label={t.trigger} missing={t.triggerMissing} states={states}>{sensor && !triggered && <GoTo place="motion" onGo={onGo} />}</Need>
        <Need met={undefined} label={t.hub} states={states} />
        <Need met={undefined} label={t.icloud} states={states} />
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
      {/* The newer form always sends the camera's own video. */}
      {on && homekitFormOf(camera) === 'legacy' && (
        <SwitchRow
          label={t.recordingCopy}
          hint={filtered ? t.recordingCopyFilter : t.recordingCopyHint}
          checked={copy.read(camera)}
          disabled={!copy.usable(camera) || (filtered && !copy.read(camera))}
          onChange={value => store.edit(next => copy.write(next, index, value))}
        />
      )}
      {on && (
        <div class="cf-info-line cf-note-line">
          <Icon name="info" />
          <span>{t.afterSaving}</span>
        </div>
      )}
      <ModernCameraChoice store={store} host={host} index={index} onGo={onGo} onCheckStream={onCheckStream} />
    </div>
  )
}
