import type { JSX } from 'preact'

import type { Control } from '../../../config/controls.js'
import type { Store } from '../store.js'

import { useId } from 'preact/hooks'

import { cameraAt, CONTROLS, turnOf, unknownSettings, valueIn } from '../../../config/controls.js'
import { hidePasswords } from '../../../config/secrets.js'
import { parseSource } from '../../../config/sourceParser.js'
import { advancedTabText as t } from '../strings.js'
import { letGo, SettingRow, SwitchRow, TextField } from './rows.js'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'

/**
 * The FFmpeg options as text, each with the control that writes its key, and the fields of another
 * tab for the same key: text one of them holds back is given up for what is written here.
 */
const RAW_FIELDS: Array<{ key: string, control: Control<string>, multiline?: boolean, fields?: string }> = [
  { key: 'source', control: CONTROLS['advanced.source'], multiline: true, fields: 'camera.source.' },
  { key: 'subSource', control: CONTROLS['advanced.subSource'], multiline: true, fields: 'camera.small.' },
  { key: 'stillImageSource', control: CONTROLS['snapshots.still'], multiline: true, fields: 'snapshots.' },
  { key: 'videoFilter', control: CONTROLS['advanced.videoFilter'] },
  { key: 'encoderOptions', control: CONTROLS['video.encoderOptions'] },
  { key: 'vcodec', control: CONTROLS['advanced.vcodec'] },
  { key: 'mapvideo', control: CONTROLS['video.mapvideo'] },
  { key: 'mapaudio', control: CONTROLS['sound.mapaudio'] },
  { key: 'returnAudioTarget', control: CONTROLS['sound.speaker'], multiline: true, fields: 'sound.speaker' },
]

/** A value as one line of JSON, with passwords in addresses hidden. */
function shownValue(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value)
  return hidePasswords(text.length > 200 ? `${text.slice(0, 200)}\u2026` : text, MASK)
}

/** The Advanced tab: FFmpeg's log, the FFmpeg options as text, and settings the page does not show. */
export function AdvancedTab({ store, index }: { store: Store, index: number }): JSX.Element {
  const id = useId()
  const camera = cameraAt(store.draft.value, index)
  const edit = <V,>(control: Control<V>, value: V): void => store.edit(next => control.write(next, index, value))
  const debug = CONTROLS['advanced.debug']
  const debugReturn = CONTROLS['advanced.debugReturn']
  const unknown = unknownSettings(camera)
  // What a friendly control on another tab cannot show because of this text.
  const notes: Record<string, string | undefined> = {
    source: valueIn(camera, ['videoConfig', 'source']) !== undefined && parseSource(valueIn(camera, ['videoConfig', 'source'])).fields?.kind !== 'url' ? t.sourceNotGuided : undefined,
    videoFilter: turnOf(camera) === 'custom' ? t.filtersCustom : undefined,
    vcodec: CONTROLS['video.encoder'].usable(camera) ? undefined : t.encoderCustom,
  }

  return (
    <div class="cf-rows">
      <SwitchRow label={t.debug} hint={t.debugHint} checked={debug.read(camera)} disabled={!debug.usable(camera)} onChange={value => edit(debug, value)} />
      {(CONTROLS['sound.talkback'].read(camera) || debugReturn.read(camera)) && (
        <SwitchRow label={t.debugReturn} checked={debugReturn.read(camera)} disabled={!debugReturn.usable(camera)} onChange={value => edit(debugReturn, value)} />
      )}
      <hr class="cf-divider" />
      <h6 class="cf-group-title">{t.options}</h6>
      <div class="cf-row-hint">{t.optionsHint}</div>
      {RAW_FIELDS.map(({ key, control, multiline, fields }) => (
        <SettingRow key={key} label={t.fields[key]} hint={notes[key]} htmlFor={`${id}-${key}`}>
          <TextField
            store={store}
            index={index}
            field={`advanced.${key}`}
            label={t.fields[key]}
            value={control.read(camera)}
            format={text => text}
            parse={text => ({ value: text })}
            write={(text) => {
              if (fields) {
                letGo(store, index, fields)
              }
              edit(control, text)
            }}
            options={{ id: `${id}-${key}`, mono: true, multiline, disabled: !control.usable(camera), mask: text => hidePasswords(text, MASK) }}
          />
        </SettingRow>
      ))}
      {unknown.length > 0 && (
        <>
          <hr class="cf-divider" />
          <h6 class="cf-group-title">{t.unknown}</h6>
          <div class="cf-row-hint">{t.unknownHint}</div>
          <ul class="cf-unknown">
            {unknown.map(({ path, value }) => (
              <li key={path.join('.')}>
                <code class="cf-mono">{`${path.join('.')}: ${shownValue(value)}`}</code>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
