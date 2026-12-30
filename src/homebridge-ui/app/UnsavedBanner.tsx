import type { JSX } from 'preact'

import type { Problem, Store } from './store.js'
import type { TabId } from './strings.js'

import { useState } from 'preact/hooks'

import { unsavedChanges } from '../../config/summary.js'
import { tabOf } from './editor/Tabs.js'
import { Icon } from './icons.js'
import { useQuestionFocus } from './questionFocus.js'
import { PLUGIN_SETTINGS } from './store.js'
import { unsavedText } from './strings.js'

/** A problem that keeps SAVE off, as one sentence. */
export function problemText(problem: Problem): string {
  if (problem.index === PLUGIN_SETTINGS && problem.code === 'field') {
    return unsavedText.settingsProblem(problem.label, problem.problem)
  }
  const name = problem.name.trim() || unsavedText.unnamed
  return problem.code === 'field' ? unsavedText.fieldProblem(name, problem.label, problem.problem) : unsavedText.problems[problem.code](name)
}

/**
 * Stays in view while the draft differs from the config as loaded: CLOSE cannot be caught, so the
 * page says what SAVE would keep before the user gets there, and what has to be put right before
 * SAVE works. DISCARD ALL… asks in place.
 */
export function UnsavedBanner({ store, onOpen }: { store: Store, onOpen?: (index: number, tab?: TabId) => void }): JSX.Element | null {
  const [reviewing, setReviewing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const { opener, safe } = useQuestionFocus(confirming)

  const problems = store.problems.value
  if (!store.changed.value && problems.length === 0) {
    return null
  }
  const { cameras, plugin } = unsavedChanges(store.draft.value)
  const problemLink = (problem: Problem): JSX.Element | string => onOpen
    ? <button type="button" class="btn btn-link cf-link cf-problem-link" onClick={() => onOpen(problem.index, tabOf(problem))}>{problemText(problem)}</button>
    : problemText(problem)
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
          {(problems.length === 0 || store.changed.value) && <div>{problems.length === 0 ? unsavedText.hint : unsavedText.hintFix}</div>}
          {problems.length > 0 && (
            <div class="cf-banner-problems" role="alert">
              <Icon name="error" />
              <div>
                {unsavedText.fix(problems.length)}
                {' '}
                {problems.length === 1
                  ? problemLink(problems[0])
                  : <ul>{problems.map(problem => <li key={`${problem.index}:${problem.code}:${problem.code === 'field' ? problem.field : ''}`}>{problemLink(problem)}</li>)}</ul>}
              </div>
            </div>
          )}
        </div>
        {!confirming && (
          <div class="cf-confirm-buttons">
            <button type="button" class="btn btn-control cf-button" aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>{unsavedText.review}</button>
            <button type="button" class="btn btn-control cf-button" ref={opener} onClick={() => setConfirming(true)}>{unsavedText.discardAll}</button>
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
          {plugin > 0 && (
            <li>
              {onOpen
                ? <button type="button" class="btn btn-link cf-link" onClick={() => onOpen(PLUGIN_SETTINGS)}>{unsavedText.plugin(plugin)}</button>
                : unsavedText.plugin(plugin)}
            </li>
          )}
        </ul>
      )}
      {confirming && (
        <div class="cf-confirm cf-banner-confirm" role="group" aria-label={unsavedText.confirmDiscard}>
          <div class="cf-confirm-text cf-confirm-title">{unsavedText.confirmDiscard}</div>
          <div class="cf-confirm-buttons">
            <button type="button" class="btn btn-control cf-button" ref={safe} onClick={() => setConfirming(false)}>{unsavedText.cancel}</button>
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
