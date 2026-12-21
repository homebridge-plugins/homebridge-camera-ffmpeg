/**
 * Copies text. The clipboard API needs HTTPS, which many Homebridge UIs do not have; without it a
 * selection can still be copied: of `fallback`, an element that shows the text, or else of an
 * element made for the moment. Resolves with whether it worked.
 */
export async function copyText(text: string, fallback?: HTMLElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {}
  const made = fallback ? undefined : document.createElement('pre')
  if (made) {
    made.textContent = text
    made.className = 'cf-hidden'
    document.body.append(made)
  }
  const range = document.createRange()
  range.selectNodeContents((fallback ?? made)!)
  const selection = getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    made?.remove()
  }
}
