import type { JSX } from 'preact'

import type { Host } from '../host.js'
import type { Store } from '../store.js'
import type { LeftReason } from './sharePage.js'

import { useEffect, useId, useRef, useState } from 'preact/hooks'

import { cameraList } from '../../../config/patch.js'
import { copyText } from '../clipboard.js'
import { loadRuntime, reportedDetails } from '../facts.js'
import { Icon } from '../icons.js'
import { shareText as t } from '../strings.js'
import { privateIn, privateValuesOf, shareCamera } from './sharePage.js'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * The brand and model a camera gives, as the title of its page: in its settings, else as it
 * reported them through ONVIF.
 */
function titleOf(camera: Record<string, unknown> | undefined): string {
  const reported = reportedDetails(camera?.onvif)
  const make = text(camera?.manufacturer) || text(reported?.manufacturer)
  const model = text(camera?.model) || text(reported?.model)
  if (make === 'Homebridge' || model === '') {
    return ''
  }
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim()
}

function today(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function reason(left: LeftReason): string {
  switch (left.code) {
    case 'secret':
    case 'privateValue':
      return t.reasons[left.code](left.key)
    default:
      return t.reasons[left.code]
  }
}

/**
 * Share a Working Configuration: a camera's settings as a page for docs/_configs, with words in
 * place of what is the person's own. The whole text shows before anything is copied; the person
 * copies it and posts it. The plugin sends nothing.
 */
export function Share({ store, host }: { store: Store, host: Host }): JSX.Element {
  const id = useId()
  useEffect(() => loadRuntime(host), [])
  const cameras = cameraList(store.draft.value) as ReadonlyArray<Record<string, unknown>>
  const [chosen, setChosen] = useState(0)
  const [title, setTitle] = useState<string>()
  const [comment, setComment] = useState('')
  const [notes, setNotes] = useState('')
  const [copied, setCopied] = useState<boolean>()
  const shown = useRef<HTMLPreElement>(null)
  const index = Math.min(chosen, cameras.length - 1)
  const camera = cameras[index]
  const named = title ?? titleOf(camera)
  const shared = shareCamera(camera, { title: named, comment, notes, date: today() })
  // The serial number the camera reported is its own as much as one in its settings.
  const serialNumber = text(camera?.serialNumber) || reportedDetails(camera?.onvif)?.serialNumber
  const own = 'text' in shared ? privateIn(shared.text, privateValuesOf({ ...camera, serialNumber })) : []
  const ready = 'text' in shared && named.trim() !== '' && own.length === 0
  const changed = (): void => setCopied(undefined)

  return (
    <div class="cf-share">
      <p class="cf-row-hint">{t.intro}</p>
      <div class="cf-fields">
        <div class="cf-field cf-span-3">
          <label for={`${id}-camera`}>{t.camera}</label>
          <select
            id={`${id}-camera`}
            class="form-select"
            value={String(index)}
            onChange={(event) => {
              setChosen(Number(event.currentTarget.value))
              setTitle(undefined)
              changed()
            }}
          >
            {cameras.map((entry, at) => <option key={at} value={String(at)}>{text(entry.name) || t.unnamed}</option>)}
          </select>
        </div>
        <div class="cf-field cf-span-3">
          <label for={`${id}-title`}>{t.title}</label>
          <input
            id={`${id}-title`}
            class="form-control"
            value={named}
            placeholder={t.titlePlaceholder}
            autoComplete="off"
            onInput={(event) => {
              setTitle(event.currentTarget.value)
              changed()
            }}
          />
          {named.trim() === '' && <div class="cf-info-line cf-warning-line" role="status">{t.titleMissing}</div>}
        </div>
        <div class="cf-field cf-span-6">
          <label for={`${id}-comment`}>{t.comment}</label>
          <input
            id={`${id}-comment`}
            class="form-control"
            value={comment}
            placeholder={t.commentPlaceholder}
            autoComplete="off"
            onInput={(event) => {
              setComment(event.currentTarget.value)
              changed()
            }}
          />
        </div>
        <div class="cf-field cf-span-6">
          <label for={`${id}-notes`}>{t.notes}</label>
          <textarea
            id={`${id}-notes`}
            class="form-control"
            rows={3}
            value={notes}
            placeholder={t.notesPlaceholder}
            onInput={(event) => {
              setNotes(event.currentTarget.value)
              changed()
            }}
          />
        </div>
      </div>
      {'refused' in shared
        ? (
            <div class="cf-info-line cf-warning-line" role="status">
              <Icon name="info" />
              <span>{t.refused(reason(shared.refused))}</span>
            </div>
          )
        : (
            <>
              {shared.left.length > 0 && (
                <div class="cf-share-left">
                  <span class="cf-label">{t.left}</span>
                  <ul>
                    {shared.left.map(left => (
                      <li key={left.key}>
                        <code class="cf-mono">{left.key}</code>
                        {`: ${reason(left.reason)}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <span class="cf-label" id={`${id}-text`}>{t.text}</span>
              <pre class="cf-share-text" ref={shown} tabIndex={0} aria-labelledby={`${id}-text`}>{shared.text}</pre>
              {own.length > 0 && <div class="cf-info-line cf-warning-line" role="alert">{t.own}</div>}
              <div class="cf-share-actions">
                <button type="button" class="btn btn-primary cf-button" disabled={!ready} onClick={() => void copyText(shared.text, shown.current).then(setCopied)}>
                  <Icon name="copy" />
                  {t.copy}
                </button>
                {copied !== undefined && <span class="cf-muted" role="status">{copied ? t.copied : t.copyFailed}</span>}
              </div>
            </>
          )}
    </div>
  )
}
