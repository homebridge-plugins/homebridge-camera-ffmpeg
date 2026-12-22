import type { JSX } from 'preact'

import type { Template } from '../catalog/types.js'
import type { HeldPart } from '../editor/StreamAddress.js'
import type { Host } from '../host.js'
import type { PlayerOptions } from '../player/client.js'
import type { Store } from '../store.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { addCamera, cameraList } from '../../../config/patch.js'
import { serializeSource } from '../../../config/sourceParser.js'
import { useCatalog } from '../catalog/load.js'
import { ChipBar } from '../editor/ChipBar.js'
import { Field } from '../editor/rows.js'
import { blankAddress, StreamAddress } from '../editor/StreamAddress.js'
import { Icon } from '../icons.js'
import { PreviewPanel } from '../PreviewPanel.js'
import { onvifAddText, addText as t } from '../strings.js'
import { UnsavedBanner } from '../UnsavedBanner.js'
import { ModelAdd } from './model/ModelAdd.js'
import { ModelSearch } from './model/ModelSearch.js'
import { OnvifAdd } from './onvif/OnvifAdd.js'
import { addProblems } from './problems.js'
import { useKept } from './useKept.js'

export type AddStep = 'start' | 'manual' | 'onvif' | 'model'

function Start({ query, onQuery, onModel, onOnvif, onManual, onCancel }: {
  query: string
  onQuery: (query: string) => void
  onModel: (template: Template) => void
  onOnvif: () => void
  onManual: () => void
  onCancel: () => void
}): JSX.Element {
  // While search results are listed, their last row offers the same way in (S05).
  const listing = typeof useCatalog() === 'object' && query.trim() !== ''
  return (
    <>
      <div class="cf-add-search">
        <span class="cf-add-search-icon"><Icon name="broadcast" size={28} /></span>
        <div class="cf-add-route-text">
          <div class="cf-add-route-title">{onvifAddText.routeTitle}</div>
          <div class="cf-row-hint">{onvifAddText.routeHint}</div>
        </div>
        <button type="button" class="btn btn-primary cf-button" onClick={onOnvif}>{onvifAddText.routeButton}</button>
      </div>
      <ModelSearch query={query} onQuery={onQuery} onChoose={onModel} onManual={onManual} />
      {!listing && (
        <div class="cf-add-route">
          <span class="cf-add-route-icon"><Icon name="keyboard" size={24} /></span>
          <div class="cf-add-route-text">
            <div class="cf-add-route-title">{t.manualTitle}</div>
            <div class="cf-row-hint">{t.manualHint}</div>
          </div>
          <button type="button" class="btn btn-link cf-add-route-go" onClick={onManual}>
            {t.enterManually}
            <Icon name="chevronRight" />
          </button>
        </div>
      )}
      <div class="cf-add-foot">
        <button type="button" class="cf-link" onClick={onCancel}>{t.cancel}</button>
      </div>
    </>
  )
}

/** Entering a camera's stream address and name; the camera goes into the draft only with ADD CAMERA. */
function Manual({ store, host, playerOptions, onBack, onCancel, onAdded }: {
  store: Store
  host: Host
  playerOptions?: PlayerOptions
  onBack: () => void
  onCancel: () => void
  onAdded: (index: number) => void
}): JSX.Element {
  const id = useId()
  const [source, setSource] = useKept<string | undefined>(store, 'manual.source', undefined)
  const [name, setName] = useKept(store, 'manual.name', '')
  const [held, setHeld] = useKept<ReadonlyMap<string, HeldPart>>(store, 'manual.held', new Map())
  const [tried, setTried] = useState(false)
  const cameras = cameraList(store.draft.value) as ReadonlyArray<Record<string, unknown>>
  const problems = addProblems(cameras, name, source)
  const blocked = problems.name !== undefined || problems.source !== undefined || held.size > 0
  useEffect(() => {
    document.getElementById(`${id}-heading`)?.focus()
  }, [])

  const add = (): void => {
    setTried(true)
    if (blocked) {
      return
    }
    const index = cameras.length
    // Only what the user gave: every other setting stays at the plugin's default, with no key.
    store.editCameras(draft => addCamera(draft, { name: name.trim(), videoConfig: { source: source! } }))
    onAdded(index)
  }

  return (
    <>
      <button type="button" class="cf-link cf-back" onClick={onBack}>
        <span class="cf-flip"><Icon name="chevronRight" /></span>
        {t.otherWays}
      </button>
      <h5 class="cf-title" id={`${id}-heading`} tabIndex={-1}>{t.title}</h5>
      <h6 class="cf-group-title">{t.streamAddress}</h6>
      <StreamAddress
        value={source}
        loaded={null}
        template={blankAddress()}
        modes={['guided', 'paste', 'raw']}
        held={part => held.get(part)}
        hold={(part, entry) => setHeld((current) => {
          const next = new Map(current)
          if (entry) {
            next.set(part, entry)
          } else {
            next.delete(part)
          }
          return next
        })}
        onAddress={fields => setSource(serializeSource(fields))}
        onText={setSource}
        label={t.streamAddress}
      />
      {tried && problems.source && <div class="cf-info-line cf-warning-line" role="alert">{problems.source}</div>}
      <hr class="cf-divider" />
      <div class="cf-add-check">
        {source
          ? <PreviewPanel host={host} camera={{ name: name || t.title, videoConfig: { source } }} playerOptions={playerOptions} />
          : <div class="cf-add-preview-empty">{t.previewHint}</div>}
        <div class="cf-field cf-add-name">
          <label for={`${id}-name`}>{t.name}</label>
          <Field
            value={name}
            format={text => text}
            parse={text => ({ value: text })}
            write={setName}
            held={undefined}
            hold={() => {}}
            options={{ id: `${id}-name`, placeholder: t.namePlaceholder }}
          />
          {(tried || name !== '') && problems.name && <div class="cf-info-line cf-warning-line" role="alert">{problems.name}</div>}
        </div>
      </div>
      <hr class="cf-divider" />
      <div class="cf-add-actions">
        <button type="button" class="btn btn-control cf-button" onClick={onCancel}>{t.cancel}</button>
        {tried && blocked && <span class="cf-muted" role="status">{t.fixFirst}</span>}
        <button type="button" class="btn btn-primary cf-button cf-add-go" onClick={add}>
          <Icon name="plus" />
          {t.add}
        </button>
      </div>
    </>
  )
}

/** Adding a camera: the ways to add one, then the one chosen. */
export function AddCamera({ store, host, step, onStep, onCancel, onAdded, onList, onOpen, playerOptions }: {
  store: Store
  host: Host
  step: AddStep
  onStep: (step: AddStep) => void
  onCancel: () => void
  onAdded: (index: number) => void
  onList: () => void
  onOpen: (index: number) => void
  playerOptions?: PlayerOptions
}): JSX.Element {
  // What was searched, and the model chosen, stay while the steps change: Back to search finds them.
  const [query, setQuery] = useKept(store, 'query', '')
  const [model, setModel] = useState<Template>()
  const shown = step === 'model' && !model ? 'start' : step
  const cancel = (): void => {
    store.forgetAddForm()
    onCancel()
  }
  const added = (index: number): void => {
    store.forgetAddForm()
    onAdded(index)
  }
  return (
    <div class="cf-page">
      <ChipBar store={store} selected="add" onList={onList} onOpen={onOpen} onAdd={() => onStep('start')} />
      <UnsavedBanner store={store} onOpen={onOpen} />
      {shown === 'start'
        ? (
            <>
              <h5 class="cf-title">{t.title}</h5>
              <Start
                query={query}
                onQuery={setQuery}
                onModel={(template) => {
                  setModel(template)
                  onStep('model')
                }}
                onOnvif={() => onStep('onvif')}
                onManual={() => onStep('manual')}
                onCancel={cancel}
              />
            </>
          )
        : shown === 'model'
          ? <ModelAdd key={model!.id} store={store} host={host} playerOptions={playerOptions} template={model!} onBack={() => onStep('start')} onOnvif={() => onStep('onvif')} onAdded={added} />
          : shown === 'onvif'
            ? <OnvifAdd store={store} host={host} playerOptions={playerOptions} onBack={() => onStep('start')} onAdded={added} />
            : <Manual store={store} host={host} playerOptions={playerOptions} onBack={() => onStep('start')} onCancel={cancel} onAdded={added} />}
    </div>
  )
}
