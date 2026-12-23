import { NAMED_BLOCK_COLORS } from '@memry/editor-schema'

/** BlockNote parses inline marks and table cells separately from the schema's block colors. */
export function filterPasteColors(html: string): string {
  if (!/style|data-(text|background)-color/i.test(html)) return html
  const fragment = document.createElement('template')
  fragment.innerHTML = html

  let changed = false
  for (const element of fragment.content.querySelectorAll<HTMLElement>(
    'span[style], td, th, [data-style-type="textColor"], [data-style-type="backgroundColor"]'
  )) {
    for (const property of ['color', 'background-color']) {
      const value = element.style.getPropertyValue(property)
      if (value && !NAMED_BLOCK_COLORS.has(value)) {
        if (property === 'background-color') element.style.removeProperty('background')
        element.style.removeProperty(property)
        changed = true
      }
    }
    for (const attribute of ['data-text-color', 'data-background-color']) {
      const value = element.getAttribute(attribute)
      if (value !== null && !NAMED_BLOCK_COLORS.has(value)) {
        element.removeAttribute(attribute)
        changed = true
      }
    }
    const mark = element.dataset.styleType
    const colorMark = mark === 'textColor' || mark === 'backgroundColor'
    // TipTap's data-value overrides even a color parsed from span CSS.
    const styledSpan =
      element.tagName === 'SPAN' && (element.style.color || element.style.backgroundColor)
    const value = element.dataset.value
    if (value !== undefined && NAMED_BLOCK_COLORS.has(value)) continue
    if (colorMark || (styledSpan && value !== undefined)) {
      if (colorMark) element.removeAttribute('data-style-type')
      element.removeAttribute('data-value')
      changed = true
    }
  }
  return changed ? fragment.innerHTML : html
}
