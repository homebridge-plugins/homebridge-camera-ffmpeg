import type { JSX } from 'preact'

import type { Camera } from '../../../config/controls.js'
import type { CheckedStream, HomekitForm, StreamTier, TierStreamKey } from '../../../config/modernForm.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { Place } from './rows.js'

import { useEffect, useId, useRef, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, valueIn } from '../../../config/controls.js'
import { homekitFormOf, modernPlan, plannedTiers, tierAdvice, tiersDiffer, tiersFromStreams } from '../../../config/modernForm.js'
import { originalAt } from '../../../config/patch.js'
import { talkbackRoute } from '../../../config/talkback.js'
import { softwareVideoFilters, writtenVideoFilters } from '../../../ffmpeg/videoFilters.js'
import { checkedStream, knownEncoders, loadRuntime, modernCameraShown, runningVersions } from '../facts.js'
import { Icon } from '../icons.js'
import { codecName, modernFormText as t } from '../strings.js'
import { ChoiceCard, GoTo, Need } from './rows.js'

/** The oldest Node.js HAP-NodeJS 2.4 runs the newer camera form on. */
const NODE_NEEDED = [22, 20] as const

/** Whether a Node.js version, such as `v22.20.0`, is 22.20 or later; undefined when it cannot be read. */
export function nodeIsRecent(version: string | undefined): boolean | undefined {
  const match = /^v?(\d+)\.(\d+)/.exec(version ?? '')
  if (!match) {
    return undefined
  }
  const [major, minor] = [Number(match[1]), Number(match[2])]
  return major > NODE_NEEDED[0] || (major === NODE_NEEDED[0] && minor >= NODE_NEEDED[1])
}

/** Whether the camera is in HomeKit's newer form as far as the page can tell: it asks for it, and the running plugin offers it. */
export function inModernForm(camera: unknown): boolean {
  return modernCameraShown() && homekitFormOf(camera) === 'modern'
}

/** Whether the camera takes HomeKit's newer form when Homebridge restarts: it is in it, and its config lets it. */
export function takesModernForm(camera: unknown): boolean {
  return inModernForm(camera) && modernPlan(camera).refusal === undefined
}

function size(width: number, height: number): string {
  return `${width} × ${height}`
}

function fpsText(fps: number): string {
  return `${Number(fps.toFixed(2))} fps`
}

/** What the preview found in a stream, in a line: codec, size, frame rate and bitrate, as far as it knows them. */
function streamLine(found: CheckedStream): string {
  return [
    codecName(found.codec),
    found.width && found.height ? size(found.width, found.height) : undefined,
    found.fps ? fpsText(found.fps) : undefined,
    found.bitrate ? t.kbits(found.bitrate) : undefined,
  ].filter(Boolean).join(' · ')
}

/** Why a stream gives no tier, when the user can do something about it; read as the page draws, in its language. */
function skippedNote(skipped: StreamTier['skipped']): string | undefined {
  switch (skipped) {
    case 'notHevc':
      return t.notUsed
    case 'sizeUnknown':
      return t.sizeUnknown
    case 'fpsUnknown':
      return t.fpsUnknown
    case 'bitrateUnknown':
      return t.bitrateUnknown
    default:
      return undefined
  }
}

/** One of the camera's streams: what the preview found in it, whether it gives a tier, and a button that checks it. */
function StreamRow({ stream, found, made, onCheck }: { stream: TierStreamKey, found: CheckedStream | undefined, made: StreamTier, onCheck?: () => void }): JSX.Element {
  const note = skippedNote(made.skipped)
  const icon = made.tier ? 'check' : made.skipped === 'notHevc' ? 'warning' : 'info'
  const state = made.tier ? t.met : made.skipped === 'notHevc' ? t.notMet : t.unknown
  return (
    <li class={`cf-stream-check${made.tier ? ' cf-stream-check-tier' : ''}`}>
      <Icon name={icon} />
      <span class="cf-stream-check-text">
        <span>
          {t.streamRow(t.streamNames[stream], found ? streamLine(found) : t.notChecked)}
          <span class="visually-hidden">{`: ${state}`}</span>
        </span>
        {note && <span class="cf-row-hint">{note}</span>}
      </span>
      {onCheck && (
        <button type="button" class="btn btn-control cf-button cf-button-small" aria-label={t.checkStream[stream]} onClick={onCheck}>
          {t.check}
        </button>
      )}
    </li>
  )
}

/**
 * The form the camera takes in HomeKit, at the end of the Recording tab: the standard one, or
 * HomeKit's newer camera form for iOS 27, which the page offers only when the running plugin says
 * this Homebridge has it. The newer form passes the camera's H.265 through in tiers, which the page
 * writes from what the preview found in the camera's streams; a camera whose streams are all H.264
 * is not offered it. Choosing a form other than the one loaded asks first.
 */
export function ModernCameraChoice({ store, host, index, onGo, onCheckStream }: {
  store: Store
  host: Host
  index: number
  onGo: (place: Place) => void
  /** Shows one of the camera's streams in the preview, as it is. */
  onCheckStream?: (stream: TierStreamKey) => void
}): JSX.Element | null {
  useEffect(() => loadRuntime(host), [])
  const id = useId()
  const group = useRef<HTMLDivElement>(null)
  const safe = useRef<HTMLButtonElement>(null)
  /** The form a question is open for. */
  const [asking, setAsking] = useState<HomekitForm>()
  // When the question opens, the focus goes to CANCEL; when it closes, to the form now chosen.
  const wasAsking = useRef(false)
  useEffect(() => {
    if (asking) {
      safe.current?.focus()
    } else if (wasAsking.current && (document.activeElement === null || document.activeElement === document.body)) {
      group.current?.querySelector<HTMLInputElement>('input:checked')?.focus()
    }
    wasAsking.current = asking !== undefined
  }, [asking])

  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const filters = videoFiltersOf(camera)
  const formControl = CONTROLS['recording.homekitForm']
  const tiersControl = CONTROLS['recording.tiers']
  const form = formControl.read(camera)

  if (!formControl.usable(camera) || !tiersControl.usable(camera)) {
    // A value of a later version, kept as it was found.
    return null
  }
  if (!modernCameraShown()) {
    return form === 'modern'
      ? (
          <section class="cf-modern" aria-labelledby={`${id}-title`}>
            <hr class="cf-divider" />
            <h6 class="cf-group-title" id={`${id}-title`}>{t.title}</h6>
            <div class="cf-info-line">
              <Icon name="info" />
              <span>{t.notOffered}</span>
            </div>
          </section>
        )
      : null
  }

  const original = originalAt(draft, ['cameras', index])
  const loaded: Camera = typeof original === 'object' && original !== null && !Array.isArray(original) ? original as Camera : {}
  const loadedForm = homekitFormOf(loaded)
  const name = typeof camera.name === 'string' ? camera.name : ''
  const streams: Array<TierStreamKey> = typeof valueIn(camera, ['videoConfig', 'subSource']) === 'string' && String(valueIn(camera, ['videoConfig', 'subSource'])).trim() !== ''
    ? ['source', 'subSource']
    : ['source']
  const found: Partial<Record<TierStreamKey, CheckedStream>> = {}
  for (const stream of streams) {
    const checked = checkedStream(valueIn(camera, ['videoConfig', stream]))
    if (checked) {
      found[stream] = checked
    }
  }
  const currentTiers = tiersControl.read(camera)
  const made = tiersFromStreams(found, currentTiers, streams)
  const checked = Object.values(found)
  const hevc = checked.length === 0 ? undefined : checked.some(stream => stream.codec === 'hevc')
  const usableNow = plannedTiers(camera).tiers.length > 0
  const canSwitch = made.tiers.length > 0 || usableNow
  const shown = asking ?? form

  // A camera that sends H.264 alone is not offered the form: it would have to convert the video.
  const otherCodec = hevc === false
    ? checked[0]!.codec
    : hevc === undefined && modernPlan({ ...camera, homekitForm: 'modern' }).refusal === 'needsHevc' ? 'h264' : undefined
  if (otherCodec !== undefined && form === 'legacy' && asking === undefined) {
    return (
      <section class="cf-modern" aria-labelledby={`${id}-title`}>
        <hr class="cf-divider" />
        <h6 class="cf-group-title" id={`${id}-title`}>{t.title}</h6>
        <div class="cf-info-line">
          <Icon name="info" />
          <span>{t.needsHevc(codecName(otherCodec))}</span>
        </div>
      </section>
    )
  }

  const apply = (next: HomekitForm): void => {
    setAsking(undefined)
    store.edit((before) => {
      const written = formControl.write(before, index, next)
      if (next === 'legacy') {
        // Back to a camera loaded in the standard form: the tiers go as well, as they were loaded.
        return loadedForm === 'legacy' ? tiersControl.write(written, index, tiersControl.read(loaded)) : written
      }
      return !usableNow && made.tiers.length > 0 ? tiersControl.write(written, index, made.tiers) : written
    })
  }
  const choose = (next: HomekitForm): void => {
    if (next === form) {
      setAsking(undefined)
    } else if (next === loadedForm && (next === 'legacy' || usableNow)) {
      // Back to the form the camera was loaded with: nothing changes in the home.
      apply(next)
    } else {
      setAsking(next)
    }
  }

  const question = asking !== undefined && (
    <div class="alert alert-warning cf-alert cf-confirm cf-modern-confirm" role="group" aria-labelledby={`${id}-ask`}>
      <div class="cf-confirm-text">
        <div class="cf-confirm-title" id={`${id}-ask`}>{asking === 'modern' ? t.confirmModern(name) : t.confirmStandard(name)}</div>
        <ul class="cf-confirm-list">
          {(asking === 'modern' ? [t.hidesRecordings, t.everyDevice, ...(filters ? [(filters.inSnapshots ? t.filtersSnapshotsOnly : t.filtersNowhere)(filters.filters)] : []), t.staysPaired] : [t.hidesModernRecordings, t.staysPaired]).map(line => <li key={line}>{line}</li>)}
        </ul>
        {asking === 'modern' && !canSwitch && <div class="cf-row-hint">{t.needsTier}</div>}
      </div>
      <div class="cf-confirm-buttons">
        <button type="button" class="btn btn-control cf-button" ref={safe} onClick={() => setAsking(undefined)}>{t.cancel}</button>
        <button type="button" class="btn btn-primary cf-button" disabled={asking === 'modern' && !canSwitch} onClick={() => apply(asking!)}>
          {asking === 'modern' ? t.switchToModern : t.switchToStandard}
        </button>
      </div>
    </div>
  )

  return (
    <section class="cf-modern" aria-labelledby={`${id}-title`}>
      <hr class="cf-divider" />
      <h6 class="cf-group-title" id={`${id}-title`}>{t.title}</h6>
      <div class="cf-choices" role="radiogroup" aria-labelledby={`${id}-title`} ref={group}>
        <ChoiceCard name={`${id}-form`} checked={shown === 'legacy'} title={t.standard} hint={t.standardHint} onSelect={() => choose('legacy')}>
          {asking === 'legacy' ? question : undefined}
        </ChoiceCard>
        <ChoiceCard name={`${id}-form`} checked={shown === 'modern'} title={t.modern} hint={t.modernHint} onSelect={() => choose('modern')}>
          {asking === 'modern' && question}
          <Needs camera={camera} hevc={hevc} streams={streams} found={found} made={made} onGo={onGo} onCheckStream={onCheckStream} />
          {form === 'modern' && asking === undefined && (
            <Tiers
              camera={camera}
              differs={made.tiers.length > 0 && tiersDiffer(made.tiers, camera)}
              onUseChecked={() => store.edit(before => tiersControl.write(before, index, made.tiers))}
            />
          )}
        </ChoiceCard>
      </div>
      {(form !== loadedForm || JSON.stringify(currentTiers) !== JSON.stringify(tiersControl.read(loaded))) && (
        <div class="cf-info-line cf-note-line">
          <Icon name="info" />
          <span>{t.afterSaving}</span>
        </div>
      )}
    </section>
  )
}

/**
 * The camera's video filters, which the newer form, passing the video through, leaves out of live
 * view and recordings, and whether snapshots still apply them: not when they need the graphics
 * chip. Undefined without any.
 */
function videoFiltersOf(camera: unknown): { filters: string, inSnapshots: boolean } | undefined {
  const videoFilter = valueIn(camera, ['videoConfig', 'videoFilter'])
  const filters = typeof videoFilter === 'string' ? writtenVideoFilters(videoFilter) : ''
  return filters ? { filters, inSnapshots: softwareVideoFilters(filters) !== '' } : undefined
}

/** What the newer form needs, each checked where the page can see it, with the camera's streams. */
function Needs({ camera, hevc, streams, found, made, onGo, onCheckStream }: {
  camera: Camera
  hevc: boolean | undefined
  streams: Array<TierStreamKey>
  found: Partial<Record<TierStreamKey, CheckedStream>>
  made: ReturnType<typeof tiersFromStreams>
  onGo: (place: Place) => void
  onCheckStream?: (stream: TierStreamKey) => void
}): JSX.Element {
  const states = { met: t.met, notMet: t.notMet, unknown: t.unknown }
  const versions = runningVersions()
  const node = nodeIsRecent(versions.node)
  const sound = valueIn(camera, ['videoConfig', 'audio']) === true
  const encoders = knownEncoders()
  const opus = !sound ? true : encoders === undefined ? undefined : encoders.includes('libopus')
  const sensor = valueIn(camera, ['motion']) === true || valueIn(camera, ['doorbell']) === true
  const filters = videoFiltersOf(camera)
  return (
    <ul class="cf-needs" aria-label={t.needs}>
      <Need met label={t.hap} hint={versions.hap && t.hapRunning(versions.hap)} states={states} />
      <Need met={node} label={t.node} hint={versions.node && t.nodeRunning(versions.node)} missing={versions.node && t.nodeOld(versions.node)} states={states} />
      <Need met={hevc} label={t.hevc} hint={hevc === undefined ? t.startPreview : undefined} missing={t.hevcMissing} states={states}>
        <ul class="cf-stream-checks" aria-label={t.streams}>
          {streams.map(stream => (
            <StreamRow
              key={stream}
              stream={stream}
              found={found[stream]}
              made={made.streams[stream]}
              onCheck={onCheckStream && (() => onCheckStream(stream))}
            />
          ))}
        </ul>
      </Need>
      <Need met={opus} label={t.opus} hint={sound ? t.opusHint : t.noSound} missing={t.opusMissing} states={states} />
      <Need met={undefined} label={t.devices} hint={t.devicesHint} states={states} />
      <Need met={sensor} label={t.trigger} missing={t.triggerMissing} states={states}>{!sensor && <GoTo place="motion" onGo={onGo} />}</Need>
      {filters && <Need met={false} label={t.videoFilter} missing={(filters.inSnapshots ? t.videoFilterMissing : t.videoFilterNowhere)(filters.filters)} states={states} />}
    </ul>
  )
}

/** The tiers the camera offers HomeKit as the config writes them, why it would stay standard, and what to know. */
function Tiers({ camera, differs, onUseChecked }: { camera: Camera, differs: boolean, onUseChecked: () => void }): JSX.Element {
  const plan = modernPlan(camera)
  const advice = tierAdvice(camera)
  const leftOut = plan.problems.filter(problem => problem.dropped)
  const route = talkbackRoute(camera)
  const speakerRate = route.way === 'ffmpeg' && !/(?:^|\s)-ar(?::a)?\s/.test(` ${route.options} `)
  return (
    <div class="cf-modern-tiers">
      <div class="cf-modern-subtitle">{t.tiers}</div>
      {plan.tiers.length > 0 && (
        <ul class="cf-tier-list">
          {plan.tiers.map(tier => (
            <li key={tier.id}>
              {[t.streamNames[tier.stream], size(tier.width, tier.height), fpsText(tier.fps), t.kbits(tier.bitrate), t.uses[tier.use]].join(' · ')}
            </li>
          ))}
        </ul>
      )}
      {plan.refusal && (
        <div class="cf-info-line cf-warning-line" role="status">
          <Icon name="warning" />
          <span>{t.refusals[plan.refusal]}</span>
        </div>
      )}
      {leftOut.map(problem => (
        <div class="cf-info-line cf-warning-line" key={`left-${problem.index}`}>
          <Icon name="warning" />
          <span>{t.tierLeftOut(problem.index + 1)}</span>
        </div>
      ))}
      {advice.map((item) => {
        const tier = plan.tiers.find(planned => planned.id === item.id)!
        return item.code === 'aboveApple'
          ? (
              <div class="cf-info-line cf-warning-line" key={`apple-${item.id}`}>
                <Icon name="warning" />
                <span>{t.aboveApple(t.streamNames[item.stream], item.bitrate, item.maximum, size(tier.width, tier.height))}</span>
              </div>
            )
          : (
              <div class="cf-info-line" key={`watch-${item.id}`}>
                <Icon name="info" />
                <span>{t.watchAway(t.streamNames[item.stream], item.bitrate)}</span>
              </div>
            )
      })}
      {differs && (
        <div class="cf-modern-use">
          <button type="button" class="btn btn-control cf-button" onClick={onUseChecked}>{t.useChecked}</button>
          <span class="cf-row-hint">{t.useCheckedHint}</span>
        </div>
      )}
      {(route.way === 'off' || route.way === 'unusable') && (
        <div class="cf-info-line">
          <Icon name="info" />
          <span>{t.speakerNone}</span>
        </div>
      )}
      {speakerRate && (
        <div class="cf-info-line">
          <Icon name="info" />
          <span>{t.speakerRate}</span>
        </div>
      )}
    </div>
  )
}

/** The word beside the camera's name while it is in HomeKit's newer form. */
export function ModernBadge({ host, camera }: { host: Host, camera: unknown }): JSX.Element | null {
  const asks = homekitFormOf(camera) === 'modern'
  // Opening a camera asks the page's server nothing, unless the camera asks for the newer form.
  useEffect(() => {
    if (asks) {
      loadRuntime(host)
    }
  }, [asks])
  return inModernForm(camera) ? <span class="cf-tag cf-tag-modern" title={t.badgeHint}>{t.badge}</span> : null
}
