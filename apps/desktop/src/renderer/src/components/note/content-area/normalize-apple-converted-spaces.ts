const APPLE_SPAN = 'span.Apple-converted-space'

/** Undo WebKit's clipboard marker, not non-breaking spaces in general. */
export function normalizeAppleConvertedSpaces(html: string): string {
  if (!html.includes('Apple-converted-space')) return html
  const fragment = document.createElement('template')
  fragment.innerHTML = html

  let changed = false
  const text = document.createTreeWalker(fragment.content, NodeFilter.SHOW_TEXT)
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    const value = node.nodeValue
    if (value?.includes('\u00a0') && node.parentElement?.closest(APPLE_SPAN)) {
      node.nodeValue = value.replaceAll('\u00a0', ' ')
      changed = true
    }
  }
  return changed ? fragment.innerHTML : html
}
