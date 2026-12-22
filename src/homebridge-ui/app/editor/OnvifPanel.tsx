import type { JSX } from 'preact'

import type { OnvifBlock } from '../../../config/controls.js'
import type { ConfigDraft } from '../../../config/patch.js'
import type { OnvifProfile } from '../../../onvif/client.js'
import type { OnvifLink } from '../../../onvif/streams.js'
import type { OnvifError } from '../../protocol.js'
import type { Host } from '../host.js'
import type { CameraRead } from '../onvifRequests.js'
import type { Store } from '../store.js'
import type { Parsed } from './rows.js'

import { useId, useState } from 'preact/hooks'

import { DETAIL_KEYS, detailsFromOnvif } from '../../../cameraDetails.js'
import { cameraAt, CONTROLS, valueIn } from '../../../config/controls.js'
import { originalAt } from '../../../config/patch.js'
import { hidePasswords } from '../../../config/secrets.js'
import { parseSource } from '../../../config/sourceParser.js'
import { PLAIN_ADDRESS, stillAddress } from '../../../ffmpeg/stillAddress.js'
import { atReachedHost, linkOf, pickMain, pickSmall, pinnedSnapshotAddress, profileOfSource, readsStream, refreshedSource, snapshotSource, streamSource, suggestedName, withNewPassword } from '../../../onvif/streams.js'
import { ONVIF_PATHS } from '../../protocol.js'
import { rememberDetails, reportedDetails } from '../facts.js'
import { Icon } from '../icons.js'
import { ask, problemText, readCamera } from '../onvifRequests.js'
import { useQuestionFocus } from '../questionFocus.js'
import { onvifAddText, onvifPanelText as t } from '../strings.js'
import { useMounted } from '../useMounted.js'
import { Field, letGo, SettingRow, TextField, wholeNumber } from './rows.js'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'
type DeviceKey = typeof DETAIL_KEYS[number]

/**
 * A setting the camera says otherwise about, and what it says. A detail for the Home app is not
 * written with what the camera says but emptied (`follow`), so that it goes on following the camera.
 */
export interface CameraChange {
  key: 'source' | 'subSource' | 'stillImageSource' | DeviceKey
  from: string
  to: string
  follow?: true
}

function hostOf(address: string): string {
  try {
    return new URL(address).hostname
  } catch {
    return address
  }
}

/** Whether the settings take snapshots from a picture address, so that the camera's can be compared with it. */
function hasPictureAddress(camera: unknown): boolean {
  return valueIn(camera, ['onvif', 'ignoreSnapshot']) !== true && stillAddress(valueIn(camera, ['videoConfig', 'stillImageSource'])) !== undefined
}

/** One address without its user name and password, as a URL writes it. */
function withoutSignIn(address: string): string {
  try {
    const url = new URL(address)
    url.username = ''
    url.password = ''
    return url.href
  } catch {
    return address
  }
}

/**
 * The picture address in the settings with the camera's in its place, in the form it has, and with
 * the user name and password it has; undefined when it is the camera's already.
 */
function refreshedPicture(still: string, uri: string): string | undefined {
  const { address, form } = stillAddress(still)!
  const source = `-i ${address}`
  if (withoutSignIn(address) === withoutSignIn(uri) || parseSource(source).fields?.kind !== 'url') {
    return undefined
  }
  const refreshed = refreshedSource(source, uri).replace(/^-i /, '')
  return form === 'plain' ? refreshed : still.replace(address, () => refreshed)
}

/**
 * Where the camera's settings differ from what the camera says: its stream addresses, its picture
 * address when the settings have one, and the details for the Home app that the settings fill in
 * otherwise than the camera reports them. An empty detail is no difference: the Home app already
 * shows what the camera reports.
 */
export function cameraChanges(camera: unknown, link: OnvifLink, read: CameraRead): Array<CameraChange> {
  const found: Array<CameraChange> = []
  for (const [key, profile] of [['source', link.profile], ['subSource', link.subProfile]] as const) {
    const uri = profile ? read.streams[profile] : undefined
    const current = valueIn(camera, ['videoConfig', key])
    // An address not on the camera's host, as the page reads it, is never offered.
    const reached = uri ? atReachedHost(uri, link.address)?.uri : undefined
    if (!reached) {
      continue
    }
    if (!readsStream(current, reached)) {
      found.push({ key, from: typeof current === 'string' ? current : '', to: refreshedSource(current, reached, link.username, link.password) })
    }
  }
  const picture = read.snapshot && hasPictureAddress(camera) ? pinnedSnapshotAddress(read.snapshot, link.address) : undefined
  if (picture) {
    const still = valueIn(camera, ['videoConfig', 'stillImageSource']) as string
    const to = refreshedPicture(still, picture)
    if (to !== undefined) {
      found.push({ key: 'stillImageSource', from: still, to })
    }
  }
  const reported = detailsFromOnvif(read.session.device)
  for (const key of DETAIL_KEYS) {
    const said = reported[key]
    const current = CONTROLS[`camera.${key}`].read(camera as Record<string, unknown>)
    if (said !== undefined && current.trim() !== '' && current !== said) {
      found.push({ key, from: current, to: said, follow: true })
    }
  }
  return found
}

/** Writes what the camera says, through the controls that own the keys. */
export function applyChanges(draft: ConfigDraft, index: number, changes: ReadonlyArray<CameraChange>): ConfigDraft {
  return changes.reduce((next, change) => {
    switch (change.key) {
      case 'source':
        return CONTROLS['advanced.source'].write(next, index, change.to)
      case 'subSource':
        return CONTROLS['advanced.subSource'].write(next, index, change.to)
      case 'stillImageSource':
        return CONTROLS['snapshots.still'].write(next, index, change.to)
      default:
        return CONTROLS[`camera.${change.key}`].write(next, index, change.follow ? '' : change.to)
    }
  }, draft)
}

/** Puts a new ONVIF password in the stream and picture addresses that hold the old one. */
export function updatePasswords(draft: ConfigDraft, index: number, oldPassword: string, newPassword: string): ConfigDraft {
  const camera = cameraAt(draft, index)
  const keys = [['source', 'advanced.source'], ['subSource', 'advanced.subSource'], ['stillImageSource', 'snapshots.still']] as const
  return keys.reduce((next, [key, id]) => {
    const value = valueIn(camera, ['videoConfig', key])
    const updated = withNewPassword(value, oldPassword, newPassword)
    return updated === value ? next : CONTROLS[id].write(next, index, updated as string)
  }, draft)
}

/** Whether any address of the camera still holds the old password. */
export function holdsPassword(camera: unknown, oldPassword: string | undefined, newPassword: string): boolean {
  return oldPassword !== undefined && oldPassword !== '' && oldPassword !== newPassword
    && (['source', 'subSource', 'stillImageSource'] as const).some((key) => {
      const value = valueIn(camera, ['videoConfig', key])
      return withNewPassword(value, oldPassword, newPassword) !== value
    })
}

/** An empty address would unlink the camera without a word, and one that is no web address reaches none. */
function checkAddress(text: string): Parsed<string> {
  const address = text.trim()
  return address === '' ? { problem: t.addressMissing } : PLAIN_ADDRESS.test(address) ? { value: address } : { problem: t.addressWrong }
}

function profileLabel(profile: OnvifProfile): string {
  return profile.name && profile.name !== profile.token ? `${profile.name} (${profile.token})` : profile.token
}

function Changes({ changes, onApply, onKeep }: { changes: ReadonlyArray<CameraChange>, onApply: () => void, onKeep: () => void }): JSX.Element {
  if (changes.length === 0) {
    return <div class="cf-info-line cf-good-line" role="status"><Icon name="check" /><span>{t.matches}</span></div>
  }
  const shown = (text: string): string => text === '' ? t.empty : hidePasswords(text, MASK)
  return (
    <div class="cf-onvif-changes" role="status">
      <div>{t.differences}</div>
      <ul>
        {changes.map(change => (
          <li key={change.key}>
            <span class="cf-onvif-change-label">{t.changed(t.fields[change.key]!)}</span>
            <span class="cf-mono cf-onvif-change-from">{shown(change.from)}</span>
            <span aria-hidden="true">{' \u2192 '}</span>
            <span class="cf-mono">{shown(change.to)}</span>
            {change.follow && <span class="cf-onvif-change-note">{` ${t.fromCamera}`}</span>}
          </li>
        ))}
      </ul>
      <div class="cf-actions">
        <button type="button" class="btn btn-primary cf-button" onClick={onApply}>{t.apply}</button>
        <button type="button" class="btn btn-control cf-button" onClick={onKeep}>{t.keep}</button>
      </div>
    </div>
  )
}

/**
 * What a new link keeps of the block the camera had: the events chosen and how motion ends, and
 * for the same camera linked again, all but its sign-in and profiles, which are asked anew.
 */
function keptOfLink(before: OnvifBlock, address: string): Record<string, unknown> {
  const was = before?.address
  if (was !== undefined && was !== '' && was !== address) {
    return {}
  }
  const asked = ['address', 'username', 'password', 'profile', 'subProfile']
  // The classic form writes `events: false` into every camera's block; the device is known by its address.
  return Object.fromEntries(Object.entries(before ?? {}).filter(([key, value]) => !asked.includes(key) && (key !== 'events' || value === true) && (key !== 'deviceId' || was === address)))
}

/** Linking a camera that is not linked: where its ONVIF service is, and how to sign in to it. */
function LinkForm({ store, host, index, onLinked, onCancel }: {
  store: Store
  host: Host
  index: number
  onLinked: (read: CameraRead, changes: Array<CameraChange>) => void
  onCancel: () => void
}): JSX.Element {
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const own = CONTROLS['camera.source.host'].usable(camera)
    ? { host: CONTROLS['camera.source.host'].read(camera), username: CONTROLS['camera.source.username'].read(camera), password: CONTROLS['camera.source.password'].read(camera) }
    : { host: '', username: '', password: '' }
  const [address, setAddress] = useState(own.host)
  const [port, setPort] = useState<number>()
  const [portHeld, setPortHeld] = useState<{ text: string, problem: string }>()
  const [username, setUsername] = useState(own.username)
  const [password, setPassword] = useState(own.password)
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<string>()
  const mounted = useMounted()

  const link = async (): Promise<void> => {
    const typed = address.trim()
    if (!/^(?:[\w.-]+|\[[\da-f:.]+\])$/i.test(typed) || portHeld) {
      setFailure(onvifAddText.hostWrong)
      return
    }
    setRunning(true)
    setFailure(undefined)
    const checked = await ask<{ address: string }>(host, ONVIF_PATHS.check, { host: typed, ...(port !== undefined && { port }) })
    if (!mounted.current) {
      return
    }
    if (!checked.ok) {
      setRunning(false)
      setFailure(problemText(checked.error, port === undefined ? typed : `${typed}:${port}`))
      return
    }
    const target: OnvifLink = { address: checked.address, ...(username !== '' && { username, password }) }
    const read = await readCamera(host, target, session => ({ profiles: session.profiles.filter(profile => profile.video).map(profile => profile.token) }))
    // Cancel, another camera, or the camera deleted: the link is not written.
    if (!mounted.current) {
      return
    }
    setRunning(false)
    if (!read.ok) {
      setFailure(problemText(read.error, typed))
      return
    }
    rememberDetails(target, detailsFromOnvif(read.session.device))
    // The profiles the camera's addresses already read, or the ones the add flow would choose.
    const now = cameraAt(store.draft.value, index)
    const video = read.session.profiles.filter(profile => profile.video)
    const reached = Object.fromEntries(Object.entries(read.streams).flatMap(([token, uri]) => {
      const at = atReachedHost(uri, checked.address)
      return at ? [[token, at.uri]] : []
    }))
    const profile = profileOfSource(valueIn(now, ['videoConfig', 'source']), reached) ?? pickMain(video)
    const hasSmall = valueIn(now, ['videoConfig', 'subSource']) !== undefined
    const subProfile = profileOfSource(valueIn(now, ['videoConfig', 'subSource']), reached) ?? (hasSmall ? pickSmall(video, profile) : undefined)
    const before = CONTROLS['camera.onvif.link'].read(now) ?? store.remembered(index, 'camera.onvif.link') as OnvifBlock
    const block = {
      address: checked.address,
      ...(username !== '' && { username, password }),
      ...(profile && { profile }),
      ...(subProfile && { subProfile }),
      ...keptOfLink(before, checked.address),
    }
    store.edit(next => CONTROLS['camera.onvif.link'].write(next, index, block))
    const camera = cameraAt(store.draft.value, index)
    onLinked(read, cameraChanges(camera, linkOf(camera)!, read))
  }

  return (
    <div class="cf-onvif-link-form">
      <div class="cf-fields">
        <div class="cf-field cf-span-4">
          <label for={`${id}-host`}>{onvifAddText.host}</label>
          <Field value={address} format={text => text} parse={text => ({ value: text })} write={setAddress} held={undefined} hold={() => {}} options={{ id: `${id}-host`, placeholder: onvifAddText.hostPlaceholder }} />
        </div>
        <div class="cf-field cf-span-2">
          <label for={`${id}-port`}>{onvifAddText.port}</label>
          <Field
            value={port}
            format={value => value === undefined ? '' : String(value)}
            parse={text => wholeNumber(text, 1, 65535, onvifAddText.portRange)}
            write={setPort}
            held={portHeld}
            hold={setPortHeld}
            options={{ id: `${id}-port`, numeric: true, placeholder: onvifAddText.portPlaceholder }}
          />
        </div>
        <div class="cf-field cf-span-3">
          <label for={`${id}-user`}>{onvifAddText.username}</label>
          <Field value={username} format={text => text} parse={text => ({ value: text })} write={setUsername} held={undefined} hold={() => {}} options={{ id: `${id}-user`, placeholder: onvifAddText.usernamePlaceholder }} />
        </div>
        <div class="cf-field cf-span-3">
          <label for={`${id}-password`}>{onvifAddText.password}</label>
          <Field value={password} format={text => text} parse={text => ({ value: text })} write={setPassword} held={undefined} hold={() => {}} options={{ id: `${id}-password`, secret: true, autoComplete: 'new-password' }} />
        </div>
      </div>
      <div class="cf-row-hint">{onvifAddText.accountHint}</div>
      {failure && <div class="cf-info-line cf-warning-line" role="alert">{failure}</div>}
      <div class="cf-actions">
        <button type="button" class="btn btn-primary cf-button" disabled={running} onClick={() => void link()}>{running ? t.linking : t.linkGo}</button>
        <button type="button" class="btn btn-control cf-button" onClick={onCancel}>{t.cancel}</button>
      </div>
    </div>
  )
}

/**
 * The Camera tab's ONVIF panel: for a linked camera, its link, the profiles of its two streams,
 * a refresh that shows what the camera says otherwise, and unlinking; for another, linking it.
 */
export function OnvifPanel({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element | null {
  const id = useId()
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  // A block without an address links nothing, such as the `events: false` the classic form
  // writes into every camera's block; linking replaces it.
  const link = linkOf(camera)
  const [linking, setLinking] = useState(false)
  const [read, setRead] = useState<CameraRead>()
  const [changes, setChanges] = useState<Array<CameraChange>>()
  const [reading, setReading] = useState(false)
  const [failure, setFailure] = useState<OnvifError>()
  const [unlinking, setUnlinking] = useState(false)
  const { opener: unlinkButton, safe: keepLink } = useQuestionFocus(unlinking)
  const mounted = useMounted()

  if (!CONTROLS['camera.onvif.link'].usable(camera)) {
    return null
  }
  if (!link) {
    return (
      <section class="cf-onvif-panel" aria-labelledby={`${id}-title`}>
        <div class="cf-onvif-panel-head">
          <Icon name="broadcast" />
          <span class="cf-group-title" id={`${id}-title`}>{t.notLinked}</span>
          {!linking && <button type="button" class="btn btn-control cf-button cf-onvif-panel-go" onClick={() => setLinking(true)}>{t.link}</button>}
        </div>
        <div class="cf-row-hint">{t.notLinkedHint}</div>
        {linking && (
          <LinkForm
            store={store}
            host={host}
            index={index}
            onLinked={(found, differences) => {
              setLinking(false)
              setRead(found)
              setChanges(differences)
            }}
            onCancel={() => setLinking(false)}
          />
        )}
      </section>
    )
  }

  const refresh = async (target: OnvifLink = link): Promise<void> => {
    setReading(true)
    setFailure(undefined)
    setChanges(undefined)
    const answer = await readCamera(host, target, session => ({
      profiles: session.profiles.filter(profile => profile.video).map(profile => profile.token),
      ...(hasPictureAddress(camera) && { snapshot: target.profile ?? pickMain(session.profiles) }),
    }))
    if (!mounted.current) {
      return
    }
    setReading(false)
    if (!answer.ok) {
      setFailure(answer.error)
      return
    }
    rememberDetails(target, detailsFromOnvif(answer.session.device))
    setRead(answer)
    setChanges(cameraChanges(cameraAt(store.draft.value, index), target, answer))
  }
  const chooseProfile = (key: 'profile' | 'subProfile', token: string): void => {
    store.edit(next => CONTROLS[`camera.onvif.${key}`].write(next, index, token))
    const next = linkOf(cameraAt(store.draft.value, index))
    if (read && next) {
      setChanges(cameraChanges(cameraAt(store.draft.value, index), next, read))
    }
  }

  const unlink = (): void => {
    letGo(store, index, 'camera.onvif.', 'motion.onvif.')
    store.remember(index, 'camera.onvif.link', CONTROLS['camera.onvif.link'].read(camera))
    store.edit(next => CONTROLS['camera.onvif.link'].write(next, index, undefined))
  }

  const original = linkOf(originalAt(draft, ['cameras', index]))
  const password = CONTROLS['camera.onvif.password']
  const video = read?.session.profiles.filter(profile => profile.video) ?? []
  const reported = reportedDetails(valueIn(camera, ['onvif']))
  const name = read
    ? suggestedName(read.session.device)
    : (['manufacturer', 'model'] as const).map(key => CONTROLS[`camera.${key}`].read(camera) || reported?.[key]).filter(Boolean).join(' ')
  const textRow = (key: 'address' | 'username', label: string, hint?: string, parse: (text: string) => Parsed<string> = text => ({ value: text })): JSX.Element => {
    const control = CONTROLS[`camera.onvif.${key}`]
    return (
      <SettingRow label={label} hint={hint} htmlFor={`${id}-${key}`}>
        <TextField
          store={store}
          index={index}
          field={`camera.onvif.${key}`}
          label={label}
          value={control.read(camera)}
          format={text => text}
          parse={parse}
          write={text => store.edit(next => control.write(next, index, text))}
          options={{ id: `${id}-${key}`, disabled: !control.usable(camera), mono: key === 'address' }}
        />
      </SettingRow>
    )
  }
  const profileRow = (key: 'profile' | 'subProfile', label: string): JSX.Element => {
    const control = CONTROLS[`camera.onvif.${key}`]
    const value = control.read(camera)
    return (
      <SettingRow label={label} htmlFor={`${id}-${key}`}>
        {video.length > 0
          ? (
              <select id={`${id}-${key}`} class="form-select" value={value} onChange={event => chooseProfile(key, event.currentTarget.value)}>
                {key === 'subProfile' && <option value="">{t.none}</option>}
                {!video.some(profile => profile.token === value) && value !== '' && <option value={value}>{value}</option>}
                {video.map(profile => <option key={profile.token} value={profile.token}>{profileLabel(profile)}</option>)}
              </select>
            )
          : <span class="cf-mono" id={`${id}-${key}`}>{value || t.none}</span>}
      </SettingRow>
    )
  }

  return (
    <section class="cf-onvif-panel" aria-labelledby={`${id}-title`}>
      <div class="cf-onvif-panel-head">
        <Icon name="broadcast" />
        <span class="cf-group-title" id={`${id}-title`}>{t.linked}</span>
        <span class="cf-muted">{`${name || onvifAddText.unnamed} \u00B7 ${hostOf(link.address)}`}</span>
      </div>
      {textRow('address', t.address, t.addressHint, checkAddress)}
      {textRow('username', t.username)}
      <SettingRow label={t.password} htmlFor={`${id}-password`}>
        <TextField
          store={store}
          index={index}
          field="camera.onvif.password"
          label={t.password}
          value={password.read(camera)}
          format={text => text}
          parse={text => ({ value: text })}
          write={text => store.edit(next => password.write(next, index, text))}
          options={{ id: `${id}-password`, secret: true, autoComplete: 'new-password', disabled: !password.usable(camera) }}
        />
        {holdsPassword(camera, original?.password, password.read(camera)) && (
          <div class="cf-onvif-offer" role="status">
            <span>{t.passwordOffer}</span>
            <button type="button" class="btn btn-control cf-button" onClick={() => store.edit(next => updatePasswords(next, index, original!.password!, password.read(camera)))}>{t.passwordUpdate}</button>
          </div>
        )}
      </SettingRow>
      {profileRow('profile', t.mainProfile)}
      {profileRow('subProfile', t.smallProfile)}
      {video.length === 0 && <div class="cf-row-hint">{t.profilesHint}</div>}
      <div class="cf-actions">
        <button type="button" class="btn btn-control cf-button" disabled={reading} onClick={() => void refresh()}>{t.refresh}</button>
        <button type="button" class="btn btn-control cf-button cf-delete" ref={unlinkButton} disabled={unlinking} onClick={() => setUnlinking(true)}>{t.unlink}</button>
      </div>
      {unlinking && (
        <div class="cf-onvif-offer" role="alert">
          <span>{t.unlinkConfirm}</span>
          <button type="button" class="btn btn-control cf-button cf-delete" onClick={unlink}>{t.unlink}</button>
          <button type="button" class="btn btn-control cf-button" ref={keepLink} onClick={() => setUnlinking(false)}>{t.cancel}</button>
        </div>
      )}
      {reading && (
        <div class="cf-onvif-status" role="status">
          <div class="spinner-border spinner-border-sm" aria-hidden="true" />
          <span>{t.reading}</span>
        </div>
      )}
      {failure && <div class="cf-info-line cf-warning-line" role="alert">{problemText(failure, hostOf(link.address))}</div>}
      {changes && (
        <Changes
          changes={changes}
          onApply={() => {
            store.edit(next => applyChanges(next, index, changes))
            setChanges([])
          }}
          onKeep={() => setChanges(undefined)}
        />
      )}
    </section>
  )
}

/**
 * Use the Camera's Details, for Shown in the Home app: reads what the camera reports of its make,
 * model, serial number and firmware, and empties each field the camera reports, the same as it or
 * not, so that the Home app follows the camera from then on. A camera added through ONVIF before
 * 4.5.0 has the camera's details written in, which no longer follow its firmware.
 */
export function UseCameraDetails({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element | null {
  const link = linkOf(cameraAt(store.draft.value, index))
  const [reading, setReading] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [done, setDone] = useState(false)
  const mounted = useMounted()
  if (!link) {
    return null
  }
  const fill = async (): Promise<void> => {
    setReading(true)
    setFailure(undefined)
    setDone(false)
    const answer = await readCamera(host, link, () => ({ profiles: [] }))
    if (!mounted.current) {
      return
    }
    setReading(false)
    if (!answer.ok) {
      setFailure(problemText(answer.error, hostOf(link.address)))
      return
    }
    const reported = detailsFromOnvif(answer.session.device)
    rememberDetails(link, reported)
    const followed = DETAIL_KEYS.filter(key => reported[key] !== undefined && CONTROLS[`camera.${key}`].read(cameraAt(store.draft.value, index)) !== '')
    if (followed.length > 0) {
      store.edit(next => followed.reduce((draft, key) => CONTROLS[`camera.${key}`].write(draft, index, ''), next))
    }
    setDone(true)
  }
  return (
    <div class="cf-actions">
      <button type="button" class="btn btn-control cf-button" disabled={reading} onClick={() => void fill()}>{reading ? t.reading : t.useCameraDetails}</button>
      {failure && <span class="cf-info-line cf-warning-line" role="alert">{failure}</span>}
      {done && !failure && <span class="cf-info-line cf-good-line" role="status">{t.followsCamera}</span>}
    </div>
  )
}

/** Use the Camera's Small Stream, for a linked camera without one: the address of its small profile. */
export function UseCameraSmallStream({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element | null {
  const link = linkOf(cameraAt(store.draft.value, index))
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState<string>()
  const mounted = useMounted()
  if (!link) {
    return null
  }
  const use = async (): Promise<void> => {
    setReading(true)
    setNote(undefined)
    let profile: string | undefined
    const answer = await readCamera(host, link, (session) => {
      const known = session.profiles.find(profile => profile.video && profile.token === link.subProfile)?.token
      profile = known ?? pickSmall(session.profiles, link.profile ?? pickMain(session.profiles))
      return { profiles: profile ? [profile] : [] }
    })
    if (!mounted.current) {
      return
    }
    setReading(false)
    if (!answer.ok) {
      setNote(problemText(answer.error, hostOf(link.address)))
      return
    }
    const token = profile
    const uri = token && answer.streams[token]
    const reached = uri ? atReachedHost(uri, link.address)?.uri : undefined
    if (!token || !reached) {
      setNote(uri ? onvifAddText.unusableStream : t.noSmallStream)
      return
    }
    letGo(store, index, 'camera.small.')
    store.edit(next => CONTROLS['camera.onvif.subProfile'].write(CONTROLS['advanced.subSource'].write(next, index, streamSource(reached, link.username, link.password)), index, token))
  }
  return (
    <div class="cf-actions">
      <button type="button" class="btn btn-control cf-button" disabled={reading} onClick={() => void use()}>{reading ? t.reading : t.useSmallStream}</button>
      {note && <span class="cf-info-line" role="status">{note}</span>}
    </div>
  )
}

/** Use the Camera's Address, for the Snapshots tab: the snapshot address of the main stream's profile. */
export function UseCameraAddress({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element | null {
  const link = linkOf(cameraAt(store.draft.value, index))
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState<string>()
  const mounted = useMounted()
  if (!link) {
    return null
  }
  const use = async (): Promise<void> => {
    setReading(true)
    setNote(undefined)
    const answer = await readCamera(host, link, (session) => {
      const profile = link.profile ?? pickMain(session.profiles)
      return profile ? { profiles: [profile], snapshot: profile } : { profiles: [] }
    })
    if (!mounted.current) {
      return
    }
    setReading(false)
    if (!answer.ok) {
      setNote(problemText(answer.error, hostOf(link.address)))
      return
    }
    const pinned = answer.snapshot ? pinnedSnapshotAddress(answer.snapshot, link.address) : undefined
    if (!pinned) {
      setNote(answer.snapshot || answer.unusableSnapshot ? t.unusableSnapshot : t.noSnapshot)
      return
    }
    const address = snapshotSource(pinned)
    store.edit(next => CONTROLS['snapshots.still'].write(next, index, address))
    if (link.username) {
      setNote(t.snapshotSignIn)
    }
  }
  return (
    <div class="cf-actions">
      <button type="button" class="btn btn-control cf-button" disabled={reading} onClick={() => void use()}>{reading ? t.reading : t.useCameraAddress}</button>
      {note && <span class="cf-info-line" role="status">{note}</span>}
    </div>
  )
}
