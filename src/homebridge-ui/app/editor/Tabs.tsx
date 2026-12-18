import type { ComponentChildren, JSX } from 'preact'

import type { TabId } from '../strings.js'

import { useEffect, useRef } from 'preact/hooks'

import { keepInView } from '../inView.js'
import { editorText } from '../strings.js'

export const TABS: ReadonlyArray<TabId> = ['camera', 'video', 'sound', 'motion', 'recording', 'snapshots', 'advanced']

/**
 * The editor's tabs, named for what the user wants to do. The arrow keys, Home and End move
 * between them; a tab with a problem to put right has a red dot.
 */
export function Tabs({ selected, onSelect, withErrors, children }: {
  selected: TabId
  onSelect: (tab: TabId) => void
  withErrors: ReadonlySet<TabId>
  children: ComponentChildren
}): JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  // On a phone the tabs scroll; the open one stays in sight, as when a problem opens it.
  useEffect(() => keepInView(list.current, list.current?.querySelector(`#cf-tab-${selected}`)), [selected])
  const go = (tab: TabId): void => {
    onSelect(tab)
    list.current?.querySelector<HTMLElement>(`#cf-tab-${tab}`)?.focus()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const at = TABS.indexOf(selected)
    const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }
    if (event.key in moves) {
      event.preventDefault()
      go(TABS[(moves[event.key] + TABS.length) % TABS.length])
    }
  }
  return (
    <div class="cf-tabs-area">
      <div class="cf-tabs" role="tablist" aria-label={editorText.tabsLabel} ref={list} onKeyDown={onKeyDown}>
        {TABS.map(tab => (
          <button
            type="button"
            role="tab"
            key={tab}
            id={`cf-tab-${tab}`}
            class="cf-tab"
            aria-selected={tab === selected}
            aria-controls="cf-tab-panel"
            tabIndex={tab === selected ? 0 : -1}
            onClick={() => onSelect(tab)}
          >
            {editorText.tabs[tab]}
            {withErrors.has(tab) && <span class="cf-tab-dot" role="img" aria-label={editorText.hasErrors} />}
          </button>
        ))}
      </div>
      <div class="cf-tab-body" role="tabpanel" id="cf-tab-panel" aria-labelledby={`cf-tab-${selected}`} tabIndex={0}>
        {editorText.tabTitles[selected] && <h6 class="cf-tab-title">{editorText.tabTitles[selected]}</h6>}
        {children}
      </div>
    </div>
  )
}

/** The tab a problem is on: a field's id starts with its tab. */
export function tabOf(problem: { code: string, field?: string }): TabId {
  return problem.code === 'field' && problem.field ? problem.field.slice(0, problem.field.indexOf('.')) as TabId : 'camera'
}
