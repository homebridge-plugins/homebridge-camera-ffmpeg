import type { JSX, RefObject } from 'preact'

import type { SettingsNote, SettingsNoteCode } from '../../../config/settingsCheck.js'
import type { Store } from '../store.js'
import type { Place } from './rows.js'

import { useEffect, useId, useRef, useState } from 'preact/hooks'

import { applyNote } from '../../../config/settingsCheck.js'
import { Icon } from '../icons.js'
import { checkText as t } from '../strings.js'
import { GoTo, letGo } from './rows.js'

/** Text typed into these fields goes with the setting a note takes out. */
const FIELDS: Partial<Record<SettingsNoteCode, Array<string>>> = {
  stillRepeatsSource: ['snapshots.address', 'snapshots.custom'],
}

/**
 * What in the camera's settings needs a look: one line under its name, which opens a list. Each
 * entry leads to its tab, and where a setting can be taken out safely, a button does it in the
 * draft. Nothing for a camera without notes.
 */
export function SettingsCheck({ store, index, notes, onGo, title }: {
  store: Store
  index: number
  notes: ReadonlyArray<SettingsNote>
  onGo: (place: Place) => void
  /** The camera's name, which takes the focus when the last note goes. */
  title: RefObject<HTMLElement | null>
}): JSX.Element | null {
  const id = useId()
  const [open, setOpen] = useState(false)
  const review = useRef<HTMLButtonElement>(null)
  const changed = useRef(false)

  // The button that made a change goes with its note.
  useEffect(() => {
    if (changed.current) {
      changed.current = false
      const next = review.current ?? title.current
      next?.focus()
    }
  }, [notes.length])

  if (notes.length === 0) {
    return null
  }
  const change = (note: SettingsNote): void => {
    changed.current = true
    letGo(store, index, ...(FIELDS[note.code] ?? []))
    store.edit(draft => applyNote(draft, index, note))
  }
  return (
    <div class="cf-check-notes">
      <div class="cf-check-line">
        <Icon name="info" />
        <span role="status" id={`${id}-count`}>{t.count(notes.length)}</span>
        <button type="button" class="btn btn-control cf-button cf-small-button" ref={review} aria-describedby={`${id}-count`} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{t.review}</button>
      </div>
      {open && (
        <ul class="cf-check-list" id={id}>
          {notes.map(note => (
            <li key={`${note.code} ${note.detail ?? ''}`}>
              <div>{t.notes[note.code](note.detail ?? '')}</div>
              <div class="cf-check-buttons">
                <GoTo place={note.tab} onGo={onGo} />
                {note.remove && <button type="button" class="btn btn-control cf-button cf-small-button" onClick={() => change(note)}>{t.changes[note.code]}</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
