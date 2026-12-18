/**
 * Deleting a camera: asked in place, then a line that says the camera goes when the user saves,
 * with UNDO. Nothing leaves config.json before SAVE.
 */
import type { JSX } from 'preact'

import type { ConfigDraft } from '../../config/patch.js'
import type { Store } from './store.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { cameraState, loadedCamera, removeCamera, removedCameras, restoreCamera } from '../../config/patch.js'
import { Icon } from './icons.js'
import { useQuestionFocus } from './questionFocus.js'
import { editorText, unsavedText } from './strings.js'

/** The last camera deleted on this visit, with the draft from before, for an exact UNDO. */
export interface LastDelete {
  name: string
  index: number
  /** Its place in the config as loaded; undefined for a camera added on this visit. */
  origin?: number
  before: ConfigDraft
  after: ConfigDraft
}

/** The deletions whose UNDO has had focus once already. */
const undoOffered = new WeakSet<LastDelete>()

/** DELETE… for the open camera, with its question in place. */
export function DeleteButton({ store, index, name, onDeleted }: {
  store: Store
  index: number
  name: string
  onDeleted: (deleted: LastDelete) => void
}): JSX.Element {
  const [asking, setAsking] = useState(false)
  const { opener, safe } = useQuestionFocus(asking)
  const isNew = cameraState(store.draft.value, index) === 'new'
  return (
    <>
      <button type="button" class="btn btn-control cf-button cf-delete" ref={opener} disabled={asking} onClick={() => setAsking(true)}>
        <Icon name="trash" />
        {editorText.delete}
      </button>
      {asking && (
        <div class="alert alert-danger cf-alert cf-confirm cf-titlebar-confirm" role="group" aria-label={editorText.confirmDelete(name)}>
          <Icon name="error" />
          <div class="cf-confirm-text">
            <div class="cf-confirm-title">{editorText.confirmDelete(name)}</div>
            <div>{isNew ? editorText.deleteNewHint : editorText.deleteHint}</div>
          </div>
          <div class="cf-confirm-buttons">
            <button type="button" class="btn btn-control cf-button" ref={safe} onClick={() => setAsking(false)}>{editorText.cancel}</button>
            <button
              type="button"
              class="btn btn-danger cf-button"
              onClick={() => {
                setAsking(false)
                const before = store.draft.value
                store.editCameras(draft => removeCamera(draft, index), { removed: index })
                onDeleted({ name, index, origin: before.cameraOrigins[index], before, after: store.draft.value })
              }}
            >
              <Icon name="trash" />
              {editorText.deleteCamera}
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * A line for each camera that SAVE would delete, with UNDO. The camera deleted last comes back
 * exactly as it was, edits included, while nothing has changed since; any other comes back as
 * it was loaded.
 */
export function DeletedLines({ store, last }: { store: Store, last?: LastDelete }): JSX.Element | null {
  const draft = store.draft.value
  const exact = last && last.after === draft ? last : undefined
  // Focus was on the question that deleted the camera, which has gone; UNDO is the next thing to do.
  const undo = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (exact && !undoOffered.has(exact)) {
      undoOffered.add(exact)
      undo.current?.focus()
    }
  }, [exact])
  const lines: Array<{ key: string, name: string, exact?: boolean, undo: () => void }> = removedCameras(draft).map((origin) => {
    const camera = loadedCamera(draft, origin)
    const loaded = typeof camera === 'object' && camera !== null ? (camera as Record<string, unknown>).name : undefined
    const name = typeof loaded === 'string' && loaded.trim() !== '' ? loaded : unsavedText.unnamed
    return exact?.origin === origin
      ? { key: `o${origin}`, name: exact.name, exact: true, undo: () => store.editCameras(() => exact.before, { added: exact.index }) }
      : {
          key: `o${origin}`,
          name,
          undo: () => {
            const next = restoreCamera(store.draft.value, origin)
            store.editCameras(() => next, { added: next.cameraOrigins.indexOf(origin) })
          },
        }
  })
  if (exact && exact.origin === undefined) {
    lines.push({ key: 'new', name: exact.name, exact: true, undo: () => store.editCameras(() => exact.before, { added: exact.index }) })
  }
  if (lines.length === 0) {
    return null
  }
  return (
    <div class="cf-deleted">
      {lines.map(line => (
        <div class="cf-deleted-line" key={line.key} role="status">
          <Icon name="info" />
          <span>{unsavedText.willBeDeleted(line.name)}</span>
          <button type="button" class="btn btn-control cf-button cf-small-button" ref={line.exact ? undo : undefined} onClick={line.undo}>
            <Icon name="revert" />
            {unsavedText.undo}
          </button>
        </div>
      ))}
    </div>
  )
}
