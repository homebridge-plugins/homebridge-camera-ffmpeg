import type { JSX } from 'preact'

import type { Host } from '../../host.js'
import type { PlayerOptions } from '../../player/client.js'
import type { Store } from '../../store.js'
import type { Addresses, SignedIn, Streams, Target } from './OnvifAdd.js'

import { useId, useState } from 'preact/hooks'

import { detailsFromOnvif } from '../../../../cameraDetails.js'
import { addCamera, cameraList } from '../../../../config/patch.js'
import { isH265, offersDoorbell, offersMotion, onvifCamera, snapshotSource, streamSource, suggestedName } from '../../../../onvif/streams.js'
import { templateName, useCatalog } from '../../catalog/load.js'
import { templateForDevice } from '../../catalog/search.js'
import { Field } from '../../editor/rows.js'
import { rememberDetails } from '../../facts.js'
import { Icon } from '../../icons.js'
import { PreviewPanel } from '../../PreviewPanel.js'
import { addText, catalogText, modelText, onvifAddText as t } from '../../strings.js'
import { addProblems } from '../problems.js'

/** One thing HomeKit gets from the camera, as a box to tick. */
export function Check({ label, hint, checked, disabled = false, onChange }: { label: string, hint?: string, checked: boolean, disabled?: boolean, onChange: (checked: boolean) => void }): JSX.Element {
  const id = useId()
  return (
    <div class="form-check cf-check">
      <input class="form-check-input" type="checkbox" id={id} checked={checked} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} onChange={event => onChange(event.currentTarget.checked)} />
      <label class="form-check-label" for={id}>{label}</label>
      {hint && <div class="cf-row-hint" id={`${id}-hint`}>{hint}</div>}
    </div>
  )
}

/** S11: the camera's picture, its name, and what HomeKit gets from it; then ADD CAMERA. */
export function CheckStep({ store, host, playerOptions, target, signedIn, streams, addresses, onBack, onAdded }: {
  store: Store
  host: Host
  playerOptions?: PlayerOptions
  target: Target
  signedIn: SignedIn
  streams: Streams
  addresses: Addresses
  onBack: () => void
  onAdded: (index: number) => void
}): JSX.Element {
  const id = useId()
  const { session, eventTopics, username, password } = signedIn
  const main = session.profiles.find(profile => profile.token === streams.main)!
  const events = session.services.events
  const [name, setName] = useState(() => suggestedName(session.device, target) || t.unnamed)
  const [sound, setSound] = useState(main.audio !== undefined)
  const [motion, setMotion] = useState(events && offersMotion(eventTopics))
  // The camera's model in the catalogue gives what ONVIF does not: that it is a doorbell, and
  // what to know about it. The stream and snapshot addresses stay as ONVIF gives them.
  const catalog = useCatalog()
  const known = typeof catalog === 'object' ? templateForDevice(catalog.templates, session.device.manufacturer, session.device.model) : undefined
  const [doorbellChoice, setDoorbell] = useState<boolean>()
  const doorbell = doorbellChoice ?? ((events && offersDoorbell(eventTopics)) || known?.kind === 'doorbell')
  const [recording, setRecording] = useState(false)
  const [copy, setCopy] = useState(false)
  const [tried, setTried] = useState(false)
  const cameras = cameraList(store.draft.value) as ReadonlyArray<Record<string, unknown>>
  const problems = addProblems(cameras, name, addresses.main.uri)
  const h265 = isH265(main)
  const h264 = main.video?.codec === 'H264'
  const given = [addresses.main, addresses.small].find(address => address?.given)
  const camera = {
    name: name || addText.title,
    videoConfig: {
      source: streamSource(addresses.main.uri, username, password),
      ...(addresses.small && { subSource: streamSource(addresses.small.uri, username, password) }),
      ...(addresses.snapshot && { stillImageSource: snapshotSource(addresses.snapshot) }),
    },
    // Test Snapshot signs in to the snapshot address with these, as the plugin does.
    onvif: { address: target.address, ...(username && { username, password }), profile: streams.main, ...(!streams.snapshot && { ignoreSnapshot: true }) },
  }

  const add = (): void => {
    setTried(true)
    if (problems.name) {
      return
    }
    const index = cameras.length
    const triggers = recording && (motion || doorbell)
    const added = onvifCamera({
      name,
      address: target.address,
      username: username || undefined,
      password: username ? password : undefined,
      deviceId: target.id,
      main: { profile: streams.main, uri: addresses.main.uri },
      ...(addresses.small && streams.small && { small: { profile: streams.small, uri: addresses.small.uri } }),
      snapshot: addresses.snapshot,
      ignoreSnapshot: !streams.snapshot,
      sound,
      motion: events && motion,
      doorbell,
      recording: triggers,
      events: events && (motion || (doorbell && offersDoorbell(eventTopics))),
    })
    store.editCameras(draft => addCamera(draft, {
      ...added,
      ...(copy && { videoConfig: { ...added.videoConfig as object, vcodec: 'copy' } }),
      ...(known && { template: known.id }),
    }))
    // Its details are not written: the Camera tab shows what the camera reported, as the Home app will.
    rememberDetails({ address: target.address, deviceId: target.id }, detailsFromOnvif(session.device))
    onAdded(index)
  }

  return (
    <>
      {given?.given && (
        <div class="cf-info-line">
          <Icon name="info" />
          <span>{t.givenHost(given.given, new URL(target.address).hostname)}</span>
        </div>
      )}
      {known && (
        <div class="cf-info-line cf-onvif-known">
          <Icon name="info" />
          <span>
            {modelText.known(templateName([known], known.id, modelText.anyModel))}
            {(known.hints ?? []).map(key => catalogText.hints[key]).filter(Boolean).map(hint => <span class="cf-row-hint" key={hint}>{hint}</span>)}
          </span>
        </div>
      )}
      {streams.snapshot && !addresses.snapshot && (
        <div class="cf-info-line">
          <Icon name="info" />
          <span>{t.noSnapshot}</span>
        </div>
      )}
      <div class="cf-add-check">
        <PreviewPanel host={host} camera={camera} playerOptions={playerOptions} initialMode={h265 ? 'homekit' : 'camera'} />
        {h265 && (
          <div class="cf-info-line cf-onvif-wide">
            <Icon name="info" />
            <span>{t.previewH265}</span>
          </div>
        )}
        <div class="cf-field cf-add-name">
          <label for={`${id}-name`}>{t.name}</label>
          <Field
            value={name}
            format={text => text}
            parse={text => ({ value: text })}
            write={setName}
            held={undefined}
            hold={() => {}}
            options={{ id: `${id}-name`, placeholder: addText.namePlaceholder }}
          />
          {(tried || name !== '') && problems.name && <div class="cf-info-line cf-warning-line" role="alert">{problems.name}</div>}
        </div>
        <div class="cf-onvif-features">
          {h264 && <Check label={t.copy} hint={t.copyHint} checked={copy} onChange={setCopy} />}
          {main.audio && <Check label={t.sound} checked={sound} onChange={setSound} />}
          {events && <Check label={t.motion} checked={motion} onChange={setMotion} />}
          <Check label={t.doorbell} checked={doorbell} onChange={setDoorbell} />
          <Check
            label={t.recording}
            hint={motion || doorbell ? t.recordingHint : t.recordingNeedsTrigger}
            checked={recording && (motion || doorbell)}
            disabled={!(motion || doorbell)}
            onChange={setRecording}
          />
        </div>
      </div>
      <hr class="cf-divider" />
      <div class="cf-add-actions">
        <button type="button" class="btn btn-control cf-button" onClick={onBack}>{t.back}</button>
        {tried && problems.name && <span class="cf-muted" role="status">{addText.fixFirst}</span>}
        <button type="button" class="btn btn-primary cf-button cf-add-go" onClick={add}>
          <Icon name="plus" />
          {addText.add}
        </button>
      </div>
    </>
  )
}
