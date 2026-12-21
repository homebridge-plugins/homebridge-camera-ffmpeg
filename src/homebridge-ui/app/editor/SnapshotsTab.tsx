import type { JSX } from 'preact'

import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { cameraAt, CONTROLS, valueIn } from '../../../config/controls.js'
import { hidePasswords } from '../../../config/secrets.js'
import { SnapshotTest } from '../SnapshotTest.js'
import { snapshotsTabText as t } from '../strings.js'
import { automationUrls } from './MotionTab.js'
import { UseCameraAddress } from './OnvifPanel.js'
import { ChoiceCard, TextField } from './rows.js'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'
const PICTURE_ADDRESS = /^https?:\/\/\S+$/i

export type StillSource = 'frame' | 'address' | 'custom'

/** Where a camera's still pictures come from, as the plugin decides it. */
export function stillSourceOf(value: unknown): StillSource {
  if (typeof value !== 'string' || value.trim() === '') {
    return 'frame'
  }
  return PICTURE_ADDRESS.test(value.trim()) ? 'address' : 'custom'
}

/** The Snapshots tab: where still pictures come from, and a test of them. */
export function SnapshotsTab({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element {
  const id = useId()
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const still = CONTROLS['snapshots.still']
  const value = still.read(camera)
  const usable = still.usable(camera)
  // A choice whose field is still empty: the config keeps what it had until the field is filled.
  const [chosen, setChosen] = useState<StillSource>()
  useEffect(() => setChosen(undefined), [value])
  const derived = stillSourceOf(value)
  const shown = chosen ?? derived
  const write = (text: string): void => store.edit(next => still.write(next, index, text))
  const choose = (choice: StillSource): void => {
    store.setPending(index, 'snapshots.address', undefined)
    store.setPending(index, 'snapshots.custom', undefined)
    setChosen(undefined)
    if (choice === derived) {
      return
    }
    // An address moves between the two forms; anything else waits for the field.
    const input = /^-i\s+(\S+)$/.exec(value.trim())?.[1]
    if (choice === 'frame') {
      write('')
    } else if (choice === 'custom' && derived === 'address') {
      write(`-i ${value.trim()}`)
    } else if (choice === 'address' && input && PICTURE_ADDRESS.test(input)) {
      write(input)
    } else {
      setChosen(choice)
      store.setPending(index, `snapshots.${choice}`, {
        text: '',
        problem: choice === 'address' ? t.addressMissing : t.customMissing,
        label: choice === 'address' ? t.addressLabel : t.customLabel,
      })
    }
  }
  const name = typeof camera.name === 'string' ? camera.name : ''
  const videoConfig = valueIn(camera, ['videoConfig'])

  return (
    <div class="cf-rows">
      <h6 class="cf-group-title">{t.where}</h6>
      <div class="cf-choices" role="radiogroup" aria-label={t.where}>
        <ChoiceCard name={`${id}-still`} checked={shown === 'frame'} disabled={!usable} title={t.frame} hint={t.frameHint} onSelect={() => choose('frame')} />
        <ChoiceCard name={`${id}-still`} checked={shown === 'address'} disabled={!usable} title={t.address} hint={t.addressHint} onSelect={() => choose('address')}>
          <label class="cf-field-label" for={`${id}-address`}>{t.addressLabel}</label>
          <TextField
            store={store}
            index={index}
            field="snapshots.address"
            label={t.addressLabel}
            value={derived === 'address' ? value : ''}
            format={text => text}
            parse={(text) => {
              const trimmed = text.trim()
              if (trimmed === '') {
                return { problem: t.addressMissing }
              }
              return PICTURE_ADDRESS.test(trimmed) ? { value: trimmed } : { problem: t.addressWrong }
            }}
            write={(text) => {
              setChosen(undefined)
              write(text)
            }}
            options={{ id: `${id}-address`, mono: true, placeholder: t.addressPlaceholder, mask: text => hidePasswords(text, MASK) }}
          />
        </ChoiceCard>
        <ChoiceCard name={`${id}-still`} checked={shown === 'custom'} disabled={!usable} title={t.custom} hint={t.customHint} onSelect={() => choose('custom')}>
          <TextField
            store={store}
            index={index}
            field="snapshots.custom"
            label={t.customLabel}
            value={derived === 'custom' ? value : ''}
            format={text => text}
            parse={text => text.trim() === '' ? { problem: t.customMissing } : { value: text }}
            write={(text) => {
              setChosen(undefined)
              write(text)
            }}
            options={{ mono: true, multiline: true, label: t.customLabel, mask: text => hidePasswords(text, MASK) }}
          />
        </ChoiceCard>
      </div>
      {usable && <UseCameraAddress store={store} host={host} index={index} />}
      <div class="cf-snapshot-test">
        <SnapshotTest host={host} camera={{ name, videoConfig: typeof videoConfig === 'object' && videoConfig !== null ? videoConfig as Record<string, unknown> : undefined }} />
      </div>
      {automationUrls(draft.blocks[0], name, 'localhost') && <div class="cf-info-line">{t.posted}</div>}
    </div>
  )
}
