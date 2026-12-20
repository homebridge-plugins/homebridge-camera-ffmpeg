import type { JSX } from 'preact'

import type { OnvifProfile } from '../../../../onvif/client.js'
import type { OnvifAddressesAnswer, OnvifError } from '../../../protocol.js'
import type { Host } from '../../host.js'
import type { Addresses, SignedIn, Streams, Target } from './OnvifAdd.js'

import { useId, useState } from 'preact/hooks'

import { atReachedHost, isH264, isH265, onlyH265, pickMain, pickSmall, pinnedSnapshotAddress } from '../../../../onvif/streams.js'
import { ONVIF_PATHS } from '../../../protocol.js'
import { ChoiceCard } from '../../editor/rows.js'
import { Icon } from '../../icons.js'
import { ask, problemText } from '../../onvifRequests.js'
import { profileSoundText, profileVideoText, onvifAddText as t } from '../../strings.js'
import { useMounted } from '../../useMounted.js'

function ProfileHint({ profile, warn }: { profile: OnvifProfile, warn: boolean }): JSX.Element {
  return (
    <>
      <span class="cf-onvif-profile-video">{profileVideoText(profile.video!)}</span>
      <span class="cf-onvif-profile-sound">{profileSoundText(profile.audio)}</span>
      {warn && (
        <span class="cf-info-line cf-warning-line">
          <Icon name="warning" />
          <span>{t.h265Note}</span>
        </span>
      )}
    </>
  )
}

/** S10: which of the camera's profiles is the main stream, which the small one, and its snapshots. */
export function StreamsStep({ host, target, signedIn, streams, onBack, onStreams }: {
  host: Host
  target: Target
  signedIn: SignedIn
  streams: Streams | undefined
  onBack: () => void
  onStreams: (streams: Streams, addresses: Addresses) => void
}): JSX.Element {
  const id = useId()
  const profiles = signedIn.session.profiles.filter(profile => profile.video)
  const [main, setMain] = useState(streams?.main ?? pickMain(profiles)!)
  const [small, setSmall] = useState(streams ? streams.small : pickSmall(profiles, main))
  const [snapshot, setSnapshot] = useState(streams?.snapshot ?? true)
  const [reading, setReading] = useState(false)
  const [failure, setFailure] = useState<OnvifError>()
  const mounted = useMounted()
  // An H.265 stream gets a note only where the camera has an H.264 one to choose instead.
  const warnH265 = profiles.some(isH264)
  const smallChoices = profiles.filter(profile => profile.token !== main)
  const name = (profile: OnvifProfile): string => profile.name || profile.token

  const chooseMain = (token: string): void => {
    setMain(token)
    if (small === token) {
      setSmall(pickSmall(profiles, token))
    }
  }

  const next = async (): Promise<void> => {
    setReading(true)
    setFailure(undefined)
    const answer = await ask<Extract<OnvifAddressesAnswer, { ok: true }>>(host, ONVIF_PATHS.addresses, {
      address: target.address,
      ...(signedIn.username !== '' && { username: signedIn.username, password: signedIn.password }),
      profiles: small ? [main, small] : [main],
      ...(snapshot && { snapshot: main }),
    })
    if (!mounted.current) {
      return
    }
    setReading(false)
    if (!answer.ok) {
      setFailure(answer.error)
      return
    }
    const mainUri = answer.streams[main]
    const smallUri = small ? answer.streams[small] : undefined
    if (!mainUri) {
      setFailure({ kind: 'refused', message: t.noVideo })
      return
    }
    // Each at the host the camera was reached at, or not used: the camera's sign-in goes with them.
    const mainAt = atReachedHost(mainUri, target.address)
    const smallAt = smallUri ? atReachedHost(smallUri, target.address) : undefined
    if (!mainAt || (smallUri && !smallAt)) {
      setFailure({ kind: 'refused', message: t.unusableStream })
      return
    }
    const picture = answer.snapshot ? pinnedSnapshotAddress(answer.snapshot, target.address) : undefined
    onStreams({ main, small, snapshot }, {
      main: mainAt,
      ...(smallAt && { small: smallAt }),
      ...(picture && { snapshot: picture }),
    })
  }

  return (
    <>
      {onlyH265(profiles) && (
        <div class="cf-info-line cf-warning-line" role="note">
          <Icon name="warning" />
          <span>{t.onlyH265}</span>
        </div>
      )}
      <fieldset class="cf-onvif-streams">
        <legend class="cf-group-title">{t.mainTitle}</legend>
        <div class="cf-onvif-cards">
          {profiles.map(profile => (
            <ChoiceCard
              key={profile.token}
              name={`${id}-main`}
              checked={main === profile.token}
              title={name(profile)}
              hint={<ProfileHint profile={profile} warn={warnH265 && isH265(profile)} />}
              onSelect={() => chooseMain(profile.token)}
            />
          ))}
        </div>
      </fieldset>
      {smallChoices.length > 0
        ? (
            <fieldset class="cf-onvif-streams">
              <legend class="cf-group-title">{t.smallTitle}</legend>
              <div class="cf-onvif-cards">
                {smallChoices.map(profile => (
                  <ChoiceCard
                    key={profile.token}
                    name={`${id}-small`}
                    checked={small === profile.token}
                    title={name(profile)}
                    hint={<ProfileHint profile={profile} warn={warnH265 && isH265(profile)} />}
                    onSelect={() => setSmall(profile.token)}
                  />
                ))}
                <ChoiceCard name={`${id}-small`} checked={small === undefined} title={t.none} onSelect={() => setSmall(undefined)} />
              </div>
            </fieldset>
          )
        : <div class="cf-info-line"><Icon name="info" /><span>{t.oneStream}</span></div>}
      <div class="form-check cf-check">
        <input class="form-check-input" type="checkbox" id={`${id}-snapshot`} checked={snapshot} onChange={event => setSnapshot(event.currentTarget.checked)} />
        <label class="form-check-label" for={`${id}-snapshot`}>{t.useSnapshot}</label>
      </div>
      {reading && (
        <div class="cf-onvif-status" role="status">
          <div class="spinner-border spinner-border-sm" aria-hidden="true" />
          <span>{t.readingAddresses}</span>
        </div>
      )}
      {failure && <div class="alert alert-danger cf-alert cf-onvif-alert" role="alert">{problemText(failure, target.host)}</div>}
      <hr class="cf-divider" />
      <div class="cf-add-actions">
        <button type="button" class="btn btn-control cf-button" onClick={onBack}>{t.back}</button>
        <button type="button" class="btn btn-primary cf-button cf-add-go" disabled={reading} onClick={() => void next()}>{t.continue}</button>
      </div>
    </>
  )
}
