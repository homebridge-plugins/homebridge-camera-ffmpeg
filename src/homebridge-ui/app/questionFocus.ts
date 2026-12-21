import type { RefObject } from 'preact'

import { useEffect, useRef } from 'preact/hooks'

export interface QuestionFocus {
  /** The button that asks the question. */
  opener: RefObject<HTMLButtonElement | null>
  /** The answer that changes nothing, such as CANCEL. */
  safe: RefObject<HTMLButtonElement | null>
}

/**
 * Keyboard focus for a question asked in place, such as DELETE… with its CANCEL. When the question
 * opens, focus moves to the safe answer, so Enter does no harm and a screen reader reads the
 * question; when it closes and its buttons go with it, focus goes back to the button that asked,
 * or to `fallback` when that button cannot take it (gone, or disabled now that there is nothing
 * left to do). Focus that an answer moved elsewhere on purpose is left where it is.
 */
export function useQuestionFocus(open: boolean, fallback?: RefObject<HTMLElement | null>): QuestionFocus {
  const opener = useRef<HTMLButtonElement>(null)
  const safe = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(open)
  useEffect(() => {
    if (open) {
      safe.current?.focus()
    } else if (wasOpen.current) {
      const lost = (): boolean => document.activeElement === null || document.activeElement === document.body
      if (lost()) {
        opener.current?.focus()
      }
      if (lost()) {
        fallback?.current?.focus()
      }
    }
    wasOpen.current = open
  }, [open])
  return { opener, safe }
}
