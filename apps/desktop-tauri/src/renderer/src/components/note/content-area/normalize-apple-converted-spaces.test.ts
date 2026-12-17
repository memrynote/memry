import { describe, expect, it } from 'vitest'
import { normalizeAppleConvertedSpaces } from './normalize-apple-converted-spaces'

describe('normalizeAppleConvertedSpaces', () => {
  it('normalizes named, numeric, and literal NBSPs only inside the exact span class token', () => {
    const html =
      '<p>Keep&nbsp;this<span class="extra Apple-converted-space">&nbsp;&#160;\u00a0</span>' +
      '<span class="Apple-converted-space-other">keep&nbsp;this</span>' +
      '<em class="Apple-converted-space">also&nbsp;keep</em></p>'

    const result = normalizeAppleConvertedSpaces(html)

    expect(result).toBe(html.replace('&nbsp;&#160;\u00a0', '   '))
    expect(normalizeAppleConvertedSpaces(result)).toBe(result)
  })

  it('keeps nested formatting, attribute values and surrounding text', () => {
    const html =
      '<p>Left&nbsp;<span class="Apple-converted-space" data-note="One&nbsp;two">' +
      '<strong>word&nbsp;word</strong></span>&nbsp;right</p>'
    const doc = new DOMParser().parseFromString(normalizeAppleConvertedSpaces(html), 'text/html')

    expect(doc.querySelector('p')?.textContent).toBe('Left\u00a0word word\u00a0right')
    expect(doc.querySelector('span')?.getAttribute('data-note')).toBe('One\u00a0two')
    expect(doc.querySelector('span > strong')?.textContent).toBe('word word')
  })

  it('returns the original HTML verbatim when no marked text needs changing', () => {
    const ordinary = "<p class='copy'>100&#160;km</p>"
    const incidental =
      "<!-- Apple-converted-space --><span title='Apple-converted-space'>a&nbsp;b</span>" +
      "<span class='Apple-converted-space' data-note='a&nbsp;b'>plain text</span>"

    expect(normalizeAppleConvertedSpaces(ordinary)).toBe(ordinary)
    expect(normalizeAppleConvertedSpaces(incidental)).toBe(incidental)
  })
})
