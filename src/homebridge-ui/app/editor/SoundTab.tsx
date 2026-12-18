import type { JSX } from 'preact'

import type { Control } from '../../../config/controls.js'
import type { StreamLine } from '../../../ffmpeg/probeTypes.js'
import type { PreviewMode } from '../../protocol.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { useEffect, useId } from 'preact/hooks'

import { cameraAt, CONTROLS, TALKBACK_TEMPLATES, talkbackOptions, valueIn } from '../../../config/controls.js'
import { inputStream, inputStreams, knownEncoders, loadRuntime, reportFor } from '../facts.js'
import { pendingKey } from '../store.js'
import { soundTabText as t } from '../strings.js'
import { Segmented, SettingRow, SwitchRow, TextField } from './rows.js'
import { ToneTest } from './ToneTest.js'

/** A stream's sound as the page says it: `AAC, 16 kHz, mono`. */
export function describeSound(line: StreamLine): string {
  return [
    t.codecs[line.codec] ?? line.codec.toUpperCase(),
    line.sampleRate ? t.kiloHertz(line.sampleRate) : undefined,
    line.channels ? t.channels(line.channels) : undefined,
  ].filter(Boolean).join(', ')
}

/** The Sound & Microphone tab: the camera's sound to HomeKit, and talking back through its speaker. */
export function SoundTab({ store, host, index, onTestSound }: {
  store: Store
  host: Host
  index: number
  /** Starts the preview in this mode and moves the focus to its sound meter. */
  onTestSound: (mode: PreviewMode) => void
}): JSX.Element {
  useEffect(() => loadRuntime(host), [])
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const source = valueIn(camera, ['videoConfig', 'source'])
  const sound = inputStream(source, 'audio')
  const tracks = inputStreams(source, 'audio')
  const audio = CONTROLS['sound.audio']
  const on = audio.read(camera)
  const format = CONTROLS['sound.format']
  const encoders = knownEncoders()
  const mapaudio = CONTROLS['sound.mapaudio'].read(camera)
  const talkback = CONTROLS['sound.talkback'].read(camera)
  const speaker = CONTROLS['sound.speaker']

  let probe: string = t.unknownSound
  if (sound) {
    probe = t.hasSound(describeSound(sound))
  } else if (reportFor(source)) {
    probe = t.noSound
  }

  return (
    <div class="cf-rows">
      <h6 class="cf-group-title">{t.fromCamera}</h6>
      <SwitchRow label={t.audio} checked={on} disabled={!audio.usable(camera)} onChange={value => edit(audio, value)} />
      <div class="cf-row-actions">
        <span class="cf-row-hint" role="status">{probe}</span>
        <button type="button" class="btn btn-control cf-button" onClick={() => onTestSound(on ? 'homekit' : 'camera')}>{t.testSound}</button>
      </div>
      {on && (
        <SettingRow label={t.format}>
          {format.usable(camera)
            ? (
                <Segmented
                  label={t.format}
                  options={(['aac', 'opus'] as const).map(value => ({ value, label: t.formats[value] }))}
                  value={format.read(camera)}
                  onChange={value => edit(format, value)}
                />
              )
            : <code class="cf-mono">{t.customFormat(String(valueIn(camera, ['videoConfig', 'acodec'])))}</code>}
          {encoders && !encoders.includes('libfdk_aac') && format.usable(camera) && format.read(camera) === 'aac' && (
            <div class="cf-info-line cf-warning-line" role="status">{t.noAacEld}</div>
          )}
        </SettingRow>
      )}
      {on && tracks.length > 1 && (mapaudio === '' || tracks.some(line => `${line.file}:${line.stream}` === mapaudio)) && (
        <SettingRow label={t.track} htmlFor={`${id}-track`}>
          <select id={`${id}-track`} class="form-select cf-narrow" value={mapaudio} onChange={event => edit(CONTROLS['sound.mapaudio'], event.currentTarget.value)}>
            <option value="">{t.trackFirst}</option>
            {tracks.map(line => <option key={`${line.file}:${line.stream}`} value={`${line.file}:${line.stream}`}>{t.trackLine(line)}</option>)}
          </select>
        </SettingRow>
      )}
      <hr class="cf-divider" />
      <h6 class="cf-group-title">{t.toCamera}</h6>
      <SwitchRow
        label={t.talkback}
        badge={t.experimental}
        checked={talkback}
        onChange={(value) => {
          if (!value) {
            store.setPending(index, 'sound.speaker', undefined)
          }
          edit(CONTROLS['sound.talkback'], value)
        }}
      >
        <SettingRow label={t.speaker} hint={t.speakerHint} htmlFor={`${id}-speaker`}>
          <TextField
            store={store}
            index={index}
            field="sound.speaker"
            label={t.speaker}
            value={speaker.read(camera)}
            format={text => text}
            parse={text => text.trim() === '' ? { problem: t.speakerMissing } : { value: text }}
            write={text => edit(speaker, text)}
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
        </SettingRow>
        <ToneTest
          host={host}
          body={{ returnAudioTarget: speaker.read(camera) }}
          disabled={speaker.read(camera).trim() === '' || store.pending.value.has(pendingKey(index, 'sound.speaker'))}
        />
      </SwitchRow>
      <div class="cf-info-line">{t.recordings}</div>
    </div>
  )
}
