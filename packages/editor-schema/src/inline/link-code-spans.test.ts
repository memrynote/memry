import { markdownToHTML } from '@blocknote/core'
import { describe, expect, it } from 'vitest'
import { codeSpanRanges, linkCodeAsText } from './link-code-spans'

/** The text of the link `linkCodeAsText` builds around one `<code>` holding `value`. */
function linkTextFor(value: string): string {
  const html = linkCodeAsText(`<p><a href="u"><code>${value}</code></a></p>`)
  const found = /^<p><a href="u">([\s\S]*)<\/a><\/p>$/.exec(html)
  if (found === null) throw new Error(`link lost: ${html}`)
  return found[1]
}

/** The code CommonMark reads from link text `span`, as BlockNote's parser builds it. */
function codeReadFrom(span: string): string[] {
  return [...markdownToHTML(`[${span}](u)`).matchAll(/<code>([\s\S]*?)<\/code>/g)].map(
    (found) => found[1]
  )
}

describe('linkCodeAsText writes a code span in link text as backtick text (BBF-105)', () => {
  it.each([
    ['plain code', 'a', '`a`'],
    ['a single backtick inside', 'a`b', '``a`b``'],
    ['a double backtick run inside', 'a``b', '`a``b`'],
    ['a leading backtick', '`a', '`` `a ``'],
    ['a trailing backtick', 'a`', '`` a` ``'],
    ['only backticks', '``', '` `` `'],
    ['a space on both sides', ' a ', '`  a  `'],
    ['a space on one side', ' a', '` a`'],
    ['only spaces', '  ', '`  `']
  ])('%s', (_name, value, span) => {
    expect(linkTextFor(value)).toBe(span)
    expect(codeReadFrom(span)).toEqual([value])
  })

  it('keeps the link and its other text around each span', () => {
    expect(
      linkCodeAsText(
        '<p><a href="u"><code>x</code></a> and <a href="v">see <code>y</code> or <code>z</code></a></p>'
      )
    ).toBe('<p><a href="u">`x`</a> and <a href="v">see `y` or `z`</a></p>')
  })

  it('leaves code outside a link as code', () => {
    const html = '<p><code>x</code> <a href="u">y</a> <code>z</code></p>'
    expect(linkCodeAsText(html)).toBe(html)
  })
})

describe('codeSpanRanges finds the code spans a write-back keeps unescaped', () => {
  it.each([
    ['one span', 'a `b` c', [[2, 3]]],
    ['a double-backtick span holding a backtick', 'x ``a`b`` y', [[2, 7]]],
    [
      'two spans',
      '`a` and `b`',
      [
        [0, 3],
        [8, 3]
      ]
    ],
    ['a run with no closer', 'a `b c', []],
    ['a closer of another length', '`a``', []]
  ])('%s', (_name, text, ranges) => {
    expect(codeSpanRanges(text)).toEqual(ranges)
  })

  it.each(['a', 'a`b', 'a``b', '`a', 'a`', '``', ' a ', '  '])(
    'covers the whole span linkCodeAsText writes for %j',
    (value) => {
      const span = linkTextFor(value)
      expect(codeSpanRanges(span)).toEqual([[0, span.length]])
    }
  )
})
