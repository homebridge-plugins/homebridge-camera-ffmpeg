import type { JSX } from 'preact'

import type { CameraStatus } from '../../../cameraStatusTypes.js'
import type { CameraStatusAnswer } from '../../protocol.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { useEffect, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, isOn, valueIn } from '../../../config/controls.js'
import { homekitFormOf } from '../../../config/modernForm.js'
import { originalAt } from '../../../config/patch.js'
import { BROKEN_RUNS, tcpMayHelp } from '../../../config/sourceParser.js'
import { CAMERA_STATUS_PATH } from '../../protocol.js'
import { editorText, statusText as t } from '../strings.js'
import { Collapsible } from './rows.js'

/** How often the page asks again: the plugin writes a change down within 15 seconds. */
export const STATUS_POLL_MS = 15_000

/** How the cameras are doing, asked while the page is in sight; undefined while that is not known. */
function useCameraStatus(host: Host): CameraStatusAnswer['status'] {
  const [status, setStatus] = useState<CameraStatusAnswer['status']>()
  useEffect(() => {
    let gone = false
    const ask = (): void => {
      if (!document.hidden) {
        host.request<CameraStatusAnswer>(CAMERA_STATUS_PATH).then(answer => gone || setStatus(answer?.status), () => {})
      }
    }
    ask()
    const timer = setInterval(ask, STATUS_POLL_MS)
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [host])
  return status
}

/** A time as the page's language writes it, with the day unless it is today. */
export function timeText(iso: string, now = new Date()): string {
  const time = new Date(iso)
  const today = time.toDateString() === now.toDateString()
  return time.toLocaleString(document.documentElement.lang || undefined, today
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface Line {
  label: string
  text: string
  wrong?: boolean
}

/** What there is to say of a camera, for the parts of it that its settings have on. */
function linesOf(camera: Record<string, unknown>, status: CameraStatus): Array<Line> {
  const { snapshot, events, recordings } = status
  const lines: Array<Line> = [{
    label: editorText.tabs.snapshots,
    text: snapshot?.failing
      ? t.snapshotFailing(timeText(snapshot.failing))
      : snapshot?.from ? t.snapshotFrom[snapshot.from] ?? t.noSnapshot : t.noSnapshot,
    wrong: snapshot?.failing !== undefined,
  }]
  for (const kind of ['motion', 'doorbell'] as const) {
    if (isOn(camera, [kind])) {
      const last = status[kind]
      lines.push({ label: t[kind], text: last ? t.last(timeText(last)) : t.never })
    }
  }
  if (events && valueIn(camera, ['onvif', 'events']) === true) {
    const state = t.events[events.state]?.(timeText(events.since)) ?? ''
    lines.push({ label: t.eventsLabel, text: events.losses > 0 ? `${state} ${t.losses(events.losses)}` : state, wrong: events.state === 'lost' || events.state === 'no-events' })
  }
  // In HomeKit's newer form the home hub records, and the plugin does not hear how it went.
  if (isOn(camera, ['videoConfig', 'recording']) && homekitFormOf(camera) === 'legacy') {
    const { recorded, empty, last, lastEmpty } = recordings ?? { recorded: 0, empty: 0 }
    const text = last ? t.recorded(recorded, timeText(last)) : t.never
    lines.push({ label: editorText.tabs.recording, text: lastEmpty ? `${text} ${t.empty(empty, timeText(lastEmpty))}` : text, wrong: lastEmpty !== undefined && (last === undefined || lastEmpty > last) })
  }
  return lines
}

/**
 * How the camera is doing, as the running plugin tells it: nothing while that is not known, as for
 * a camera that is new or renamed, or when Homebridge does not run.
 */
export function StatusPanel({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element | null {
  const status = useCameraStatus(host)
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const name = valueIn(originalAt(draft, ['cameras', index]), ['name'])
  if (!status || typeof name !== 'string' || !Object.hasOwn(status.cameras, name)) {
    return null
  }
  const own = status.cameras[name]!
  const lines = linesOf(camera, own)
  const source = CONTROLS['advanced.source'].read(camera)
  const broken = own.broken && own.broken.runs >= BROKEN_RUNS ? own.broken : undefined
  const wrong = broken !== undefined || lines.some(line => line.wrong)
  return (
    <Collapsible title={t.title} state={{ on: !wrong, label: wrong ? t.look : t.fine }}>
      <div class="cf-row-hint">{t.since(timeText(status.startedAt))}</div>
      <dl class="cf-status">
        {lines.map(line => (
          <div key={line.label}>
            <dt>{line.label}</dt>
            <dd class={line.wrong ? 'cf-warning-line' : undefined}>{line.text}</dd>
          </div>
        ))}
        {broken && (
          <div>
            <dt>{editorText.tabs.video}</dt>
            <dd>
              <div class="cf-warning-line">{t.broken(broken.runs, timeText(broken.last))}</div>
              {tcpMayHelp(source)
                ? (
                    <>
                      <div class="cf-row-hint">{t.tcpHint}</div>
                      <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => store.edit(next => CONTROLS['camera.source.transport'].write(next, index, 'tcp'))}>{t.useTcp}</button>
                    </>
                  )
                : <div class="cf-row-hint">{t.brokenHint}</div>}
            </dd>
          </div>
        )}
      </dl>
    </Collapsible>
  )
}
