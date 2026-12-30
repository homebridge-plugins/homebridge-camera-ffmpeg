import type { JSX } from 'preact'

import type { SourceKey } from '../../../config/controls.js'
import type { Host } from '../host.js'
import type { Store } from '../store.js'

import { useEffect } from 'preact/hooks'

import { cameraAt, CONTROLS, extraInputOptions, loadedFields, valueIn, writeAddress, writeSourceText } from '../../../config/controls.js'
import { originalAt } from '../../../config/patch.js'
import { parseSource } from '../../../config/sourceParser.js'
import { templateName, useCatalog } from '../catalog/load.js'
import { loadRuntime, reportedDetails } from '../facts.js'
import { Icon } from '../icons.js'
import { pendingKey } from '../store.js'
import { modelText, cameraTabText as t } from '../strings.js'
import { OnvifPanel, UseCameraDetails, UseCameraSmallStream } from './OnvifPanel.js'
import { Collapsible, isHeld, letGo, SettingRow, SwitchRow, TextField } from './rows.js'
import { StatusPanel } from './StatusPanel.js'
import { asAddress, blankAddress, partLabel, StreamAddress } from './StreamAddress.js'

/** The stream address of one key of a camera, bound to the draft. */
function CameraAddress({ store, index, sourceKey, field, label, template }: {
  store: Store
  index: number
  sourceKey: SourceKey
  /** The prefix of its fields' ids, such as camera.source. */
  field: string
  label: string
  template: () => ReturnType<typeof blankAddress>
}): JSX.Element {
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const value = valueIn(camera, ['videoConfig', sourceKey])
  return (
    <StreamAddress
      key={`${index}-${sourceKey}`}
      value={typeof value === 'string' ? value : undefined}
      loaded={loadedFields(draft, index, sourceKey)}
      template={template()}
      modes={['guided', 'raw']}
      held={part => store.pending.value.get(pendingKey(index, `${field}.${part}`))}
      hold={(part, held) => store.setPending(index, `${field}.${part}`, held && { ...held, label: `${label}: ${partLabel(part)}` })}
      onAddress={fields => store.edit(next => writeAddress(next, index, sourceKey, fields))}
      onText={text => store.edit(next => writeSourceText(next, index, sourceKey, text))}
      label={label}
    />
  )
}

/** The camera model a camera was set up from, as a line to read; the catalogue gives its name. */
function TemplateLine({ id }: { id: string }): JSX.Element {
  const catalog = useCatalog()
  const name = typeof catalog === 'object' ? templateName(catalog.templates, id, modelText.anyModel) : id
  return (
    <div class="cf-info-line cf-template-line">
      <Icon name="info" />
      <span>{t.setUpFrom(name)}</span>
    </div>
  )
}

/** The Camera tab: name, stream address, smaller stream, the link to ONVIF, and what the Home app shows. */
export function CameraTab({ store, host, index }: { store: Store, host: Host, index: number }): JSX.Element {
  // What the running plugin heard from the cameras, for the Home app's empty fields.
  useEffect(() => loadRuntime(host), [])
  const draft = store.draft.value
  const camera = cameraAt(draft, index)
  const original = originalAt(draft, ['cameras', index])
  const problems = store.problems.value.filter(problem => problem.index === index)
  const name = CONTROLS['camera.name']
  const renamed = original !== undefined && typeof camera.name === 'string' && camera.name !== '' && camera.name !== valueIn(original, ['name'])
  const nameProblem = problems.find(problem => problem.code === 'nameMissing' || problem.code === 'nameDuplicate')
  const { fields } = parseSource(valueIn(camera, ['videoConfig', 'source']))
  const extra = fields ? extraInputOptions(fields) : []
  const reported = reportedDetails(valueIn(camera, ['onvif']))
  const small = valueIn(camera, ['videoConfig', 'subSource'])
  const hasSmall = small !== undefined
  // On, but with no address to write yet: another tab may need it, so the switch stays on meanwhile.
  const smallOn = hasSmall || store.remembered(index, 'camera.small.on') === true
  const template = CONTROLS['camera.template'].read(camera)

  return (
    <div class="cf-rows">
      <SettingRow label={t.name} htmlFor="cf-camera-name">
        <TextField
          store={store}
          index={index}
          field="camera.name"
          label={t.name}
          value={name.read(camera)}
          format={text => text}
          parse={text => ({ value: text })}
          write={text => store.edit(next => name.write(next, index, text))}
          options={{ id: 'cf-camera-name', autoComplete: 'off' }}
        />
        {nameProblem && <div class="cf-info-line cf-warning-line" role="status">{nameProblem.code === 'nameMissing' ? t.nameMissing : t.nameDuplicate}</div>}
        {renamed && <div class="alert alert-warning cf-alert cf-small-alert" role="status">{t.renamed}</div>}
      </SettingRow>
      <SettingRow label={t.streamAddress} hint={t.streamAddressHint}>
        <CameraAddress store={store} index={index} sourceKey="source" field="camera.source" label={t.streamAddress} template={blankAddress} />
        {problems.some(problem => problem.code === 'sourceMissing') && <div class="cf-info-line cf-warning-line" role="status">{t.sourceMissing}</div>}
        {extra.length > 0 && (
          <div class="cf-extra">
            <span class="cf-muted">{t.extraOptions}</span>
            {extra.map(option => <code key={option} class="cf-tag cf-mono">{option}</code>)}
            <span class="cf-muted cf-note">{t.extraOptionsHint}</span>
          </div>
        )}
        {template !== '' && <TemplateLine id={template} />}
      </SettingRow>
      <SwitchRow
        label={t.smallStream}
        hint={t.smallStreamHint}
        checked={smallOn}
        onChange={(on) => {
          store.remember(index, 'camera.small.on', on || undefined)
          if (!on) {
            letGo(store, index, 'camera.small.')
            store.remember(index, 'camera.small.address', small)
          }
          const before = store.remembered(index, 'camera.small.address') ?? valueIn(original, ['videoConfig', 'subSource'])
          store.edit(next => writeSourceText(next, index, 'subSource', on && typeof before === 'string' ? before : undefined))
        }}
      >
        <CameraAddress
          store={store}
          index={index}
          sourceKey="subSource"
          field="camera.small"
          label={t.smallStreamAddress}
          // A camera's smaller stream is most often at the same address with another path.
          template={() => {
            const main = asAddress(valueIn(camera, ['videoConfig', 'source']) as string | undefined)
            return main ? { ...main, rest: '' } : blankAddress()
          }}
        />
        {!hasSmall && <UseCameraSmallStream store={store} host={host} index={index} />}
        {!hasSmall && !isHeld(store, index, 'camera.small.host') && <div class="cf-info-line" role="status">{t.smallStreamPath}</div>}
      </SwitchRow>
      <OnvifPanel store={store} host={host} index={index} />
      <StatusPanel store={store} host={host} index={index} />
      <Collapsible title={t.homeApp}>
        <div class="cf-row-hint">{t.homeAppHint}</div>
        <UseCameraDetails store={store} host={host} index={index} />
        {([
          ['manufacturer', t.manufacturer, 'Homebridge'],
          ['model', t.model, 'Camera FFmpeg'],
          ['serialNumber', t.serialNumber, 'SerialNumber'],
          ['firmwareRevision', t.firmwareRevision, ''],
        ] as const).map(([key, label, fallback]) => {
          const control = CONTROLS[`camera.${key}`]
          // An empty field shows what the Home app shows: what the camera reports, else the default.
          const placeholder = reported?.[key] ?? fallback
          return (
            <SettingRow key={key} label={label} htmlFor={`cf-camera-${key}`}>
              <TextField
                store={store}
                index={index}
                field={`camera.${key}`}
                label={label}
                value={control.read(camera)}
                format={text => text}
                parse={text => ({ value: text })}
                write={text => store.edit(next => control.write(next, index, text))}
                options={{ id: `cf-camera-${key}`, placeholder, disabled: !control.usable(camera) }}
              />
            </SettingRow>
          )
        })}
      </Collapsible>
    </div>
  )
}
