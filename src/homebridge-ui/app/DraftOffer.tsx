import type { JSX } from 'preact'

import type { Store } from './store.js'

import { useEffect, useRef } from 'preact/hooks'

import { Icon } from './icons.js'
import { offerText } from './strings.js'

function clockTime(at: number): string {
  const time = new Date(at)
  return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

/**
 * Changes kept from a visit that closed without saving. The page asks about them before anything
 * else, in place, as the Homebridge UI does not let a page open a dialog.
 */
export function DraftOffer({ store, savedAt }: { store: Store, savedAt: number }): JSX.Element {
  const restore = useRef<HTMLButtonElement>(null)
  useEffect(() => restore.current?.focus(), [])
  return (
    <div class="alert alert-warning cf-alert cf-confirm" role="alertdialog" aria-labelledby="cf-offer-title">
      <Icon name="warning" />
      <div class="cf-confirm-text">
        <div id="cf-offer-title" class="cf-confirm-title">{offerText.title(clockTime(savedAt))}</div>
        <div>{offerText.hint}</div>
      </div>
      <div class="cf-confirm-buttons">
        <button type="button" class="btn btn-control cf-button" onClick={() => store.answerOffer(false)}>{offerText.discard}</button>
        <button type="button" class="btn btn-primary cf-button" ref={restore} onClick={() => store.answerOffer(true)}>{offerText.restore}</button>
      </div>
    </div>
  )
}
