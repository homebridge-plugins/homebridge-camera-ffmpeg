import type { JSX } from 'preact'

import type { Control, Speaker } from '../../../config/controls.js'
import type { TalkbackSettings, TalkbackType } from '../../../config/talkback.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { useId } from 'preact/hooks'

import { cameraAt, CONTROLS, speakerOf, SPEAKERS, TALKBACK_TEMPLATES, talkbackOptions, useBuiltInTalkback, valueIn } from '../../../config/controls.js'
import { defaultPort, streamAddress, talkbackFromTarget, talkbackRoute, targetAddress } from '../../../config/talkback.js'
import { pendingKey } from '../store.js'
import { soundTabText as t } from '../strings.js'
import { Collapsible, SettingRow, SwitchRow, TextField, wholeNumber } from './rows.js'
import { ToneTest } from './ToneTest.js'

/** The fields of the camera speaker that hold text back while it does not make sense. */
export const SPEAKER_FIELDS = ['sound.speaker', 'sound.speakerHost', 'sound.speakerPort', 'sound.speakerUsername', 'sound.speakerPassword', 'sound.speakerChannel'] as const

/** Lets go of what the speaker's fields hold back, when the speaker changes or talking back goes off. */
export function dropSpeakerFields(store: Store, index: number): void {
  for (const field of SPEAKER_FIELDS) {
    store.setPending(index, field, undefined)
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** The camera speaker, under the Talk back switch: which one, and how to reach it. */
export function CameraSpeaker({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element {
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const chosen = speakerOf(camera)
  const choice = CONTROLS['sound.speakerType']
  const type = valueIn(camera, ['videoConfig', 'talkback', 'type'])
  return (
    <>
      <SettingRow label={t.speakerType} hint={t.speakerTypeHint} htmlFor={`${id}-type`}>
        <select
          id={`${id}-type`}
          class="form-select cf-narrow"
          value={chosen ?? ''}
          onChange={(event) => {
            dropSpeakerFields(store, index)
            edit(choice, event.currentTarget.value as Speaker)
          }}
        >
          {chosen === undefined && <option value="">{t.speakerChoose}</option>}
          {SPEAKERS.map(speaker => <option key={speaker} value={speaker}>{t.speakerTypes[speaker]}</option>)}
        </select>
        {chosen === undefined && <div class="cf-info-line cf-warning-line" role="status">{t.speakerUnknown(String(type))}</div>}
      </SettingRow>
      {chosen === 'other' && <SpeakerOutput store={store} host={host} index={index} />}
      {chosen !== undefined && chosen !== 'other' && <BuiltInSpeaker store={store} host={host} index={index} type={chosen} />}
    </>
  )
}

/** Other: FFmpeg output options, with a way to the built-in speaker for what a script did. */
function SpeakerOutput({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element {
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const speaker = CONTROLS['sound.speaker']
  const script = talkbackFromTarget(camera) as (TalkbackSettings & { type: TalkbackType }) | undefined
  return (
    <>
      <SettingRow label={t.speaker} hint={t.speakerHint} htmlFor={`${id}-speaker`}>
        <TextField
          store={store}
          index={index}
          field="sound.speaker"
          label={t.speaker}
          value={speaker.read(camera)}
          format={value => value}
          parse={value => value.trim() === '' ? { problem: t.speakerMissing } : { value }}
          write={value => edit(speaker, value)}
          options={{ id: `${id}-speaker`, mono: true, multiline: true, disabled: !speaker.usable(camera) }}
        />
        <select
          class="form-select cf-narrow cf-below"
          aria-label={t.template}
          value=""
          onChange={(event) => {
            const template = TALKBACK_TEMPLATES.find(entry => entry.id === event.currentTarget.value)
            if (template) {
              store.setPending(index, 'sound.speaker', undefined)
              edit(speaker, talkbackOptions(camera, template.options))
            }
          }}
        >
          <option value="">{t.template}</option>
          {TALKBACK_TEMPLATES.map(entry => <option key={entry.id} value={entry.id}>{t.templates[entry.id]}</option>)}
        </select>
        {script && (
          <div class="cf-row-actions">
            <span class="cf-row-hint" role="status">{t.fromScript(script.type === 'hikvision' ? t.speakerTypes.hikvision : t.speakerTypes.tplink)}</span>
            <button
              type="button"
              class="btn btn-control cf-button"
              onClick={() => {
                dropSpeakerFields(store, index)
                store.edit(next => useBuiltInTalkback(next, index, script))
              }}
            >
              {t.useBuiltIn(t.speakerTypes[script.type])}
            </button>
          </div>
        )}
      </SettingRow>
      <ToneTest
        host={host}
        body={{ returnAudioTarget: speaker.read(camera) }}
        disabled={speaker.read(camera).trim() === '' || store.pending.value.has(pendingKey(index, 'sound.speaker'))}
      />
    </>
  )
}

/**
 * A camera the plugin talks to itself: where it talks, as one line that never shows the password,
 * and the address and sign-in of its own, for a stream that comes through a recorder or a relay.
 */
function BuiltInSpeaker({ store, host, index, type }: { store: Store, host: Host, index: number, type: TalkbackType }): JSX.Element {
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const route = talkbackRoute(camera)
  const hostField = CONTROLS['sound.speakerHost']
  const port = CONTROLS['sound.speakerPort']
  const username = CONTROLS['sound.speakerUsername']
  const password = CONTROLS['sound.speakerPassword']
  const channel = CONTROLS['sound.speakerChannel']
  const https = CONTROLS['sound.speakerHttps']
  const hikvision = type === 'hikvision'
  const own = [hostField, username, password].some(control => control.read(camera) !== '')
    || port.read(camera) !== undefined
    || (hikvision && (channel.read(camera) !== 1 || https.read(camera)))
  const source = valueIn(camera, ['videoConfig', 'source'])
  const onvif = valueIn(camera, ['onvif'])
  const held = SPEAKER_FIELDS.some(field => store.pending.value.has(pendingKey(index, field)))
  const number = (value: number | undefined): string => value === undefined ? '' : String(value)

  let line: string
  if (route.way === 'built-in') {
    line = t.talksTo(targetAddress(route.target), route.target.signInFrom, route.target.channel, route.target.https)
  } else {
    line = route.way === 'unusable' && route.problem === 'not-rtsp' ? t.speakerNotRtsp : t.speakerNoHost
  }
  return (
    <>
      <div class={route.way === 'built-in' ? 'cf-info-line' : 'cf-info-line cf-warning-line'} role="status">{line}</div>
      <Collapsible title={t.overrides} open={own || route.way !== 'built-in'} state={{ on: own, label: own ? t.overridesInUse : t.overridesNotInUse }}>
        <div class="cf-row-hint">{t.overridesHint}</div>
        <SettingRow label={t.speakerHost} htmlFor={`${id}-host`}>
          <TextField
            store={store}
            index={index}
            field="sound.speakerHost"
            label={t.speakerHost}
            value={hostField.read(camera)}
            format={value => value}
            parse={value => ({ value: value.trim() })}
            write={value => edit(hostField, value)}
            options={{ id: `${id}-host`, placeholder: streamAddress(source)?.host, disabled: !hostField.usable(camera) }}
          />
        </SettingRow>
        <SettingRow label={t.speakerPort} htmlFor={`${id}-port`}>
          <TextField
            store={store}
            index={index}
            field="sound.speakerPort"
            label={t.speakerPort}
            value={port.read(camera)}
            format={number}
            parse={value => wholeNumber(value, 1, 65535, t.portProblem)}
            write={value => edit(port, value)}
            options={{ id: `${id}-port`, numeric: true, short: true, placeholder: route.way === 'built-in' ? String(route.target.port) : String(defaultPort(type)), disabled: !port.usable(camera) }}
          />
        </SettingRow>
        <SettingRow label={t.speakerUsername} htmlFor={`${id}-username`}>
          <TextField
            store={store}
            index={index}
            field="sound.speakerUsername"
            label={t.speakerUsername}
            value={username.read(camera)}
            format={value => value}
            parse={value => ({ value })}
            write={value => edit(username, value)}
            options={{ id: `${id}-username`, autoComplete: 'off', disabled: !username.usable(camera) }}
          />
        </SettingRow>
        <SettingRow label={t.speakerPassword} htmlFor={`${id}-password`}>
          <TextField
            store={store}
            index={index}
            field="sound.speakerPassword"
            label={t.speakerPassword}
            value={password.read(camera)}
            format={value => value}
            parse={value => ({ value })}
            write={value => edit(password, value)}
            options={{ id: `${id}-password`, secret: true, autoComplete: 'new-password', disabled: !password.usable(camera) }}
          />
        </SettingRow>
        {hikvision && (
          <>
            <SettingRow label={t.speakerChannel} htmlFor={`${id}-channel`}>
              <TextField
                store={store}
                index={index}
                field="sound.speakerChannel"
                label={t.speakerChannel}
                value={channel.read(camera) === 1 ? undefined : channel.read(camera)}
                format={number}
                parse={value => wholeNumber(value, 1, 999, t.channelProblem)}
                write={value => edit(channel, value ?? 1)}
                options={{ id: `${id}-channel`, numeric: true, short: true, placeholder: '1', disabled: !channel.usable(camera) }}
              />
            </SettingRow>
            <SwitchRow label={t.speakerHttps} checked={https.read(camera)} disabled={!https.usable(camera)} onChange={value => edit(https, value)} />
          </>
        )}
      </Collapsible>
      <ToneTest
        host={host}
        hint={t.testToneSpeakerHint}
        body={{
          talkback: valueIn(camera, ['videoConfig', 'talkback']) as TalkbackSettings,
          source: text(source),
          onvif: { address: text(valueIn(onvif, ['address'])), username: text(valueIn(onvif, ['username'])), password: text(valueIn(onvif, ['password'])) },
        }}
        disabled={route.way !== 'built-in' || held}
      />
    </>
  )
}
