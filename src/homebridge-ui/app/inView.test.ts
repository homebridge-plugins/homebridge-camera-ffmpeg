// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import { keepInView } from './inView.js'

/** A bar 200 px wide from x = 100, scrolled to `scrollLeft`, holding 600 px of items. */
function bar(scrollLeft: number): HTMLElement {
  const element = document.createElement('div')
  Object.defineProperties(element, {
    scrollWidth: { value: 600 },
    clientWidth: { value: 200 },
  })
  element.scrollLeft = scrollLeft
  element.getBoundingClientRect = () => ({ left: 100, right: 300 }) as DOMRect
  return element
}

function item(left: number, right: number): HTMLElement {
  const element = document.createElement('button')
  element.getBoundingClientRect = () => ({ left, right }) as DOMRect
  return element
}

describe('a bar that scrolls sideways', () => {
  it('moves just far enough to show an item past either end, with room to spare', () => {
    const right = bar(0)
    keepInView(right, item(250, 350))
    expect(right.scrollLeft).toBe(50 + 24)
    const left = bar(200)
    keepInView(left, item(60, 120))
    expect(left.scrollLeft).toBe(200 - 40 - 24)
  })

  it('stays where it is when the item shows already, the bar does not scroll, or there is nothing', () => {
    const still = bar(30)
    keepInView(still, item(120, 220))
    expect(still.scrollLeft).toBe(30)
    const wide = document.createElement('div')
    keepInView(wide, item(500, 600))
    expect(wide.scrollLeft).toBe(0)
    expect(() => keepInView(null, undefined)).not.toThrow()
  })
})
