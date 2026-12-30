import type { JSX } from 'preact'

import type { Values } from '../../catalog/expand.js'
import type { Placeholder, Template } from '../../catalog/types.js'
import type { HeldPart } from '../../editor/StreamAddress.js'
import type { Host } from '../../host.js'
import type { PlayerOptions } from '../../player/client.js'
import type { Store } from '../../store.js'
import type { StreamChoice } from './model.js'

import { useEffect, useId, useState } from 'preact/hooks'

import { addCamera, cameraList } from '../../../../config/patch.js'
import { hidePasswords } from '../../../../config/secrets.js'
import { serializeSource } from '../../../../config/sourceParser.js'
import { isPattern, schemeOf, USUAL_PORTS } from '../../catalog/expand.js'
import { useCatalog } from '../../catalog/load.js'
import { Collapsible, Field, Segmented } from '../../editor/rows.js'
import { blankAddress, StreamAddress, TRICKY_PASSWORD } from '../../editor/StreamAddress.js'
import { Icon } from '../../icons.js'
import { PreviewPanel } from '../../PreviewPanel.js'
import { addText, catalogText, onvifAddText, streamText, modelText as t } from '../../strings.js'
import { Check } from '../onvif/CheckStep.js'
import { addProblems } from '../problems.js'
import { useKept } from '../useKept.js'
import { addressesFor, fieldsFor, modelCamera, patternsOf, valueProblems } from './model.js'
import { TrustChip } from './ModelSearch.js'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022'

/** A text field that keeps what is typed, as typed. */
function Plain({ id, value, onValue, secret = false, numeric = false, placeholder, problem }: { id: string, value: string, onValue: (value: string) => void, secret?: boolean, numeric?: boolean, placeholder?: string, problem?: string }): JSX.Element {
  return (
    <>
      <Field
        value={value}
        format={text => text}
        parse={text => ({ value: text })}
        write={onValue}
        held={undefined}
        hold={() => {}}
        options={{ id, secret, numeric, placeholder, autoComplete: secret ? 'new-password' : 'off', describedBy: problem ? `${id}-problem` : undefined }}
      />
      {problem && <div class="cf-info-line cf-warning-line" id={`${id}-problem`} role="alert">{problem}</div>}
    </>
  )
}

/** The header of the screen: back to the search, the model and where its template comes from. */
function Head({ template, onBack }: { template: Template, onBack: () => void }): JSX.Element {
  const id = useId()
  useEffect(() => {
    document.getElementById(`${id}-heading`)?.focus()
  }, [template.id])
  const about = template.trust === 'verified' && template.verified
    ? t.about.verified(template.verified.pluginVersion)
    : template.trust === 'generic' ? t.about.generic : t.about.community(template.year)
  return (
    <>
      <button type="button" class="cf-link cf-back" onClick={onBack}>
        <span class="cf-flip"><Icon name="chevronRight" /></span>
        {t.backToSearch}
      </button>
      <div class="cf-model-title">
        <h5 class="cf-title" id={`${id}-heading`} tabIndex={-1}>{`${template.brand} ${template.model}`.trim()}</h5>
        <TrustChip template={template} />
      </div>
      <div class="cf-muted">{about}</div>
    </>
  )
}

/** S06: a camera from its template: the few fields its address needs, the preview, and ADD CAMERA. */
export function ModelAdd({ store, host, playerOptions, template: chosen, onBack, onOnvif, onAdded }: {
  store: Store
  host: Host
  playerOptions?: PlayerOptions
  template: Template
  onBack: () => void
  onOnvif: () => void
  onAdded: (index: number) => void
}): JSX.Element {
  const id = useId()
  const catalog = useCatalog()
  // Each model has a form of its own.
  const field = (name: string): string => `${chosen.id}.${name}`
  const [template, setTemplate] = useKept(store, field('template'), chosen)
  const pattern = typeof catalog === 'object' && template.pattern ? catalog.templates.find(other => other.id === template.pattern) : undefined
  const [values, setValues] = useKept<Values>(store, field('values'), { host: '', username: '', password: '', channel: chosen.channel?.default })
  const [variant, setVariant] = useKept(store, field('variant'), 0)
  const [stream, setStream] = useKept<StreamChoice>(store, field('stream'), 'main')
  const [pasted, setPasted] = useKept<string | undefined>(store, field('pasted'), undefined)
  const [held, setHeld] = useKept<ReadonlyMap<string, HeldPart>>(store, field('held'), new Map())
  const [name, setName] = useKept(store, field('name'), '')
  const [sound, setSound] = useKept(store, field('sound'), chosen.audio === true)
  const [motion, setMotion] = useKept(store, field('motion'), false)
  const [doorbell, setDoorbell] = useKept(store, field('doorbell'), chosen.kind === 'doorbell')
  const [recording, setRecording] = useKept(store, field('recording'), false)
  const [tried, setTried] = useState(false)
  const [restart, setRestart] = useState(0)

  const patterns = patternsOf(template)
  const current = patterns[variant] ?? patterns[0]
  const fixed = isPattern(template.source)
  const fields = fixed ? fieldsFor(template, current) : []
  const scheme = schemeOf(current.source)
  const port = values.port ?? (scheme ? String(template.ports?.[scheme] ?? USUAL_PORTS[scheme] ?? '') : '')
  const typed: Values = { ...values, port }
  const problems = valueProblems(fields, typed, t)
  const addresses = fixed && !problems.host ? addressesFor(template, variant, stream, typed) : undefined
  const source = fixed ? addresses?.source : pasted
  const cameras = cameraList(store.draft.value) as ReadonlyArray<Record<string, unknown>>
  const added = addProblems(cameras, name, source)
  const blocked = Object.keys(problems).length > 0 || added.name !== undefined || added.source !== undefined || held.size > 0
  const hints = [...new Set([...template.hints ?? [], ...pattern?.hints ?? []])].map(key => catalogText.hints[key]).filter(Boolean)
  const others = patterns.length - 1 - variant
  const triggers = motion || doorbell

  // The choices that depend on the template start again with another one.
  const choose = (next: Template): void => {
    setTemplate(next)
    setVariant(0)
    setStream('main')
    setValues(current => ({ ...current, channel: current.channel ?? next.channel?.default }))
  }
  const tryVariant = (): void => {
    setVariant(variant + 1)
    setRestart(count => count + 1)
  }
  const tryPattern = (): void => {
    if (pattern) {
      choose(pattern)
      setRestart(count => count + 1)
    }
  }
  const set = (part: Placeholder) => (value: string): void => setValues(current => ({ ...current, [part]: value }))

  const add = (): void => {
    setTried(true)
    if (blocked || !source) {
      return
    }
    const index = cameras.length
    const camera = fixed
      ? modelCamera(template, { name, values: typed, variant, stream, sound, motion, doorbell, recording })
      : modelCamera({ ...template, source }, { name, values: typed, variant: 0, stream: 'main', sound, motion, doorbell, recording })
    store.editCameras(draft => addCamera(draft, camera))
    onAdded(index)
  }

  if (!fixed && template.howTo === 'onvif') {
    return (
      <>
        <Head template={template} onBack={onBack} />
        <div class="cf-model-onvif">
          <p>{t.noFixedAddress}</p>
          <button type="button" class="btn btn-primary cf-button" onClick={onOnvif}>{t.continueOnvif}</button>
        </div>
      </>
    )
  }

  const labels: Record<Placeholder, string> = { host: t.host, username: t.username, password: t.password, channel: t.channel, port: t.port, stream: t.streamId }
  const failureActions = fixed && (others > 0 || (pattern && pattern !== template))
    ? (
        <>
          {others > 0 && <button type="button" class="btn btn-control cf-button" onClick={tryVariant}>{t.tryVariant(others)}</button>}
          {pattern && pattern !== template && <button type="button" class="btn btn-control cf-button" onClick={tryPattern}>{t.tryPattern(pattern.brand)}</button>}
        </>
      )
    : undefined

  return (
    <>
      <Head template={template} onBack={onBack} />
      {template.onvif && fixed && (
        <div class="cf-info-line">
          <Icon name="info" />
          <span>
            {`${t.alsoOnvif} `}
            <button type="button" class="btn btn-link cf-link" onClick={onOnvif}>{t.useOnvif}</button>
          </span>
        </div>
      )}
      {fixed
        ? (
            <div class="cf-fields cf-model-fields">
              {fields.map(part => (
                <div class="cf-field cf-span-3" key={part}>
                  <label for={`${id}-${part}`}>{labels[part]}</label>
                  <Plain
                    id={`${id}-${part}`}
                    value={part === 'port' ? port : values[part] ?? ''}
                    onValue={set(part)}
                    secret={part === 'password'}
                    numeric={part === 'channel' || part === 'port'}
                    placeholder={part === 'channel' ? template.channel?.default : undefined}
                    problem={(tried || (values[part] ?? '') !== '') ? problems[part] : undefined}
                  />
                  {part === 'password' && TRICKY_PASSWORD.test(values.password) && <div class="cf-info-line cf-warning-line" role="status">{streamText.passwordWarning}</div>}
                </div>
              ))}
            </div>
          )
        : (
            <>
              {template.howTo && catalogText.howTo[template.howTo] && <p class="cf-model-howto">{catalogText.howTo[template.howTo]}</p>}
              <StreamAddress
                value={pasted}
                loaded={null}
                template={blankAddress()}
                modes={['guided', 'paste', 'raw']}
                held={part => held.get(part)}
                hold={(part, entry) => setHeld((before) => {
                  const next = new Map(before)
                  if (entry) {
                    next.set(part, entry)
                  } else {
                    next.delete(part)
                  }
                  return next
                })}
                onAddress={address => setPasted(serializeSource(address))}
                onText={setPasted}
                label={t.pastedAddress}
              />
            </>
          )}
      {hints.map(hint => <div class="cf-row-hint" key={hint}>{hint}</div>)}
      {fixed && isPattern(current.subSource) && (
        <div class="cf-field">
          <span class="cf-label" aria-hidden="true">{t.streamChoice}</span>
          <Segmented label={t.streamChoice} options={[{ value: 'main', label: t.main }, { value: 'small', label: t.small }]} value={stream} onChange={setStream} />
        </div>
      )}
      {fixed && addresses?.source && (
        <div class="cf-field">
          <span class="cf-label" id={`${id}-result`}>{patterns.length > 1 ? `${t.result} \u00B7 ${t.variant(variant + 1, patterns.length)}` : t.result}</span>
          <code class="cf-mono cf-result cf-model-result" aria-labelledby={`${id}-result`}>{hidePasswords(addresses.source, MASK)}</code>
        </div>
      )}
      {template.notes && (
        <Collapsible title={t.notes}>
          <div class="cf-model-notes">{template.notes}</div>
        </Collapsible>
      )}
      {template.left && template.left.length > 0 && (
        <div class="cf-info-line cf-model-left">
          <Icon name="info" />
          <span>{t.left(template.left.join(', '))}</span>
        </div>
      )}
      <hr class="cf-divider" />
      <div class="cf-add-check">
        {source
          ? (
              <PreviewPanel
                host={host}
                camera={{ name: name || addText.title, videoConfig: { source, ...(addresses?.stillImageSource !== undefined && { stillImageSource: addresses.stillImageSource }) } }}
                playerOptions={playerOptions}
                failureActions={failureActions}
                restart={restart}
              />
            )
          : <div class="cf-add-preview-empty">{addText.previewHint}</div>}
        <div class="cf-field cf-add-name">
          <label for={`${id}-name`}>{addText.name}</label>
          <Plain id={`${id}-name`} value={name} onValue={setName} placeholder={addText.namePlaceholder} problem={(tried || name !== '') ? added.name : undefined} />
        </div>
        <div class="cf-onvif-features">
          <Check label={onvifAddText.sound} checked={sound} onChange={setSound} />
          <Check label={t.motion} hint={motion ? t.motionHint : undefined} checked={motion} onChange={setMotion} />
          <Check label={onvifAddText.doorbell} checked={doorbell} onChange={setDoorbell} />
          <Check
            label={onvifAddText.recording}
            hint={triggers ? onvifAddText.recordingHint : onvifAddText.recordingNeedsTrigger}
            checked={recording && triggers}
            disabled={!triggers}
            onChange={setRecording}
          />
        </div>
      </div>
      {tried && !fixed && added.source && <div class="cf-info-line cf-warning-line" role="alert">{added.source}</div>}
      <hr class="cf-divider" />
      <div class="cf-add-actions">
        <button type="button" class="btn btn-control cf-button" onClick={onBack}>{onvifAddText.back}</button>
        {tried && blocked && <span class="cf-muted" role="status">{addText.fixFirst}</span>}
        {others > 0 && <button type="button" class="btn btn-link cf-link cf-model-alt" onClick={tryVariant}>{t.tryVariant(others)}</button>}
        <button type="button" class="btn btn-primary cf-button cf-add-go" onClick={add}>
          <Icon name="plus" />
          {addText.add}
        </button>
      </div>
    </>
  )
}
