import type { RefObject } from 'preact'

import { useEffect } from 'preact/hooks'

/**
 * Gives a page's title the keyboard focus when the page opens and what opened it, such as a row of
 * the list or a button on a tab, is gone with the focus.
 */
export function useTitleFocus(title: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) {
      title.current?.focus()
    }
  }, [])
}
