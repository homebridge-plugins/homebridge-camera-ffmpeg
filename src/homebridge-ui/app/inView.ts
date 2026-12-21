/** Room left beside an item scrolled into view, so the next one shows it is there. */
const MARGIN_PX = 24

/**
 * Scrolls a bar that scrolls sideways, such as the chips or the tabs on a phone, just far enough
 * that `item` shows whole. Only the bar moves: the page stays where it is, which
 * `scrollIntoView` does not promise.
 */
export function keepInView(bar: HTMLElement | null | undefined, item: Element | null | undefined): void {
  if (!bar || !item || bar.scrollWidth <= bar.clientWidth) {
    return
  }
  const box = bar.getBoundingClientRect()
  const at = item.getBoundingClientRect()
  if (at.left < box.left) {
    bar.scrollLeft -= box.left - at.left + MARGIN_PX
  } else if (at.right > box.right) {
    bar.scrollLeft += at.right - box.right + MARGIN_PX
  }
}
