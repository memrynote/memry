import { markdownToHTML } from '@blocknote/core'
import { describe, expect, it } from 'vitest'
import { codeSpansIn } from './code-spans'

/** The text of each code span `codeSpansIn` finds in `text`, as `parseInlineCode` spells it. */
function foundIn(text: string): string[] {
  const spans: Array<[number, number]> = []
  codeSpansIn(text, 0, text.length, spans)
  return spans.map(([start, end]) => {
    let open = start
    while (text[open] === '`') open++
    const raw = text.slice(open, end - (open - start))
    const code = raw.replace(/\n/g, ' ')
    return code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)
      ? code.slice(1, -1)
      : code
  })
}

/** The text of each `<code>` BlockNote's parser builds from `text`. */
function builtFrom(text: string): string[] {
  return [...markdownToHTML(text).matchAll(/<code>([\s\S]*?)<\/code>/g)].map((found) =>
    found[1]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
  )
}

describe('the code spans of a text, read as BlockNote reads it', () => {
  it.each([
    ['a span', 'a `x` b'],
    ['a run with no closer of its length', 'a ``x b`c'],
    ['a span a strike took its backtick before', 'a ~~a ` b~~ c ` d'],
    ['a span an italic run took its backtick before', 'a _`_ [a](u) `x`'],
    ['a span a bold run closes before', 'a **a ` b** c ` d`'],
    ['a backtick in a link label', 'a [a ` b](u) c ` d'],
    ['a backtick in a link address', 'a [a](u`v) c ` d `'],
    ['a backtick in an image address', 'a ![a](u`v) c ` d `'],
    ['a span in an image alt, read as written', 'a ![`x`](u) `y`'],
    ['a span in a link label', 'a [`x`](u) `y`'],
    ['an escaped backtick', 'a \\`x` y `z`'],
    ['a span across lines', 'a `x\ny` z'],
    ['a span inside a run inside a run', 'a **b _c `d` e_ f** `g`'],
    ['a run that closes after the span it holds', 'a *b `c* d` e']
  ])('%s', (_name, text) => {
    expect(foundIn(text)).toEqual(builtFrom(text))
  })

  it('matches the parser on generated paragraphs', () => {
    const alphabet = '``~~**__[]()\\!  \na\n'.split('')
    let seed = 20_260_328
    const next = (): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
      return seed / 2 ** 32
    }
    let compared = 0
    for (let round = 0; round < 4000; round++) {
      let text = 'a'
      for (let at = 3 + Math.floor(next() * 40); at > 0; at--) {
        const ch = alphabet[Math.floor(next() * alphabet.length)]
        // Each line starts with a letter, so no line opens a block of its own.
        text += ch === '\n' ? '\na' : ch
      }
      if (!/^<p>[\s\S]*<\/p>$/.test(markdownToHTML(text).trim())) continue
      compared++
      expect(foundIn(text), JSON.stringify(text)).toEqual(builtFrom(text))
    }
    expect(compared).toBeGreaterThan(3000)
  })
})
