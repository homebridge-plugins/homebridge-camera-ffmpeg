import type { JSX } from 'preact'

import type { Store } from './store.js'

import { useEffect, useRef, useState } from 'preact/hooks'

import { unsavedChanges } from '../../config/summary.js'
import { Icon } from './icons.js'
import { unsavedText } from './strings.js'

/**
 * Stays in view while the draft differs from the config as loaded: CLOSE cannot be caught, so the
 * page says what SAVE would keep before the user gets there. DISCARD ALL… asks in place.
 */
export function UnsavedBanner({ store, onOpen }: { store: Store, onOpen?: (index: number) => void }): JSX.Element | null {
  const [reviewing, setReviewing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (confirming) {
      cancel.current?.focus()
    }
  }, [confirming])

  if (!store.changed.value) {
    return null
  }
  const { cameras, plugin } = unsavedChanges(store.draft.value)
  const line = (camera: (typeof cameras)[number]): string => {
    const name = camera.name || unsavedText.unnamed
    switch (camera.kind) {
      case 'new':
        return unsavedText.added(name)
      case 'deleted':
        return unsavedText.deleted(name)
      default:
        return unsavedText.edited(name, camera.settings)
    }
  }

  return (
    <div class="alert alert-warning cf-alert cf-banner" role="region" aria-label={unsavedText.title(cameras.length)}>
      <div class="cf-confirm">
        <Icon name="warning" />
        <div class="cf-confirm-text">
          <div class="cf-confirm-title">{unsavedText.title(cameras.length)}</div>
          <div>{unsavedText.hint}</div>
        </div>
        {!confirming && (
          <div class="cf-confirm-buttons">
            <button type="button" class="btn btn-control cf-button" aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>{unsavedText.review}</button>
            <button type="button" class="btn btn-control cf-button" onClick={() => setConfirming(true)}>{unsavedText.discardAll}</button>
          </div>
        )}
      </div>
      {reviewing && (
        <ul class="cf-banner-list">
          {cameras.map(camera => (
            <li key={`${camera.kind}:${camera.index ?? camera.name}`}>
              {camera.index !== undefined && onOpen
                ? <button type="button" class="btn btn-link cf-link" onClick={() => onOpen(camera.index!)}>{line(camera)}</button>
                : line(camera)}
            </li>
          ))}
          {plugin > 0 && <li>{unsavedText.plugin(plugin)}</li>}
        </ul>
      )}
      {confirming && (
        <div class="cf-confirm cf-banner-confirm" role="group" aria-label={unsavedText.confirmDiscard}>
          <div class="cf-confirm-text cf-confirm-title">{unsavedText.confirmDiscard}</div>
          <div class="cf-confirm-buttons">
            <button type="button" class="btn btn-control cf-button" ref={cancel} onClick={() => setConfirming(false)}>{unsavedText.cancel}</button>
            <button
              type="button"
              class="btn btn-danger cf-button"
              onClick={() => {
                setConfirming(false)
                setReviewing(false)
                store.discardAll()
              }}
            >
              {unsavedText.discard}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
