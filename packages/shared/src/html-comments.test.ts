import { describe, expect, it } from 'vitest'
import {
  decodeHtmlCommentTokens,
  encodeHtmlCommentToken,
  maskHtmlComments,
  splitHtmlCommentTokens
} from './html-comments'

describe('html comment tokens (AF-015)', () => {
  it('round-trips any comment through a token', () => {
    const source = '<!--\nmulti line [[Ünïcode]] `tick` *star* \\ |\n\n-->'
    const token = encodeHtmlCommentToken(source)
    expect(token).toMatch(/^[A-Za-z0-9]+$/)
    expect(decodeHtmlCommentTokens(`a ${token} b`)).toBe(`a ${source} b`)
  })

  it('splits text around its tokens', () => {
    const token = encodeHtmlCommentToken('<!-- c -->')
    expect(splitHtmlCommentTokens(`a ${token}${token}`)).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'comment', source: '<!-- c -->' },
      { kind: 'comment', source: '<!-- c -->' }
    ])
    expect(splitHtmlCommentTokens('plain')).toEqual([{ kind: 'text', text: 'plain' }])
  })

  it('leaves note text that looks like a token alone (BBF-30)', () => {
    const literal = [
      'Literal MEMRYCMTX and MEMRYCMT3c212d2d2d3eX here.',
      'Code `MEMRYCMT41X` span.',
      '```',
      'MEMRYCMT42X',
      '```'
    ].join('\n')
    const masked = maskHtmlComments(`${literal}\n<!-- c -->`)
    expect(decodeHtmlCommentTokens(masked)).toBe(`${literal}\n<!-- c -->`)
    expect(splitHtmlCommentTokens(literal)).toEqual([{ kind: 'text', text: literal }])
    expect(decodeHtmlCommentTokens(`${literal} ${encodeHtmlCommentToken('<!-- c -->')}`)).toBe(
      `${literal} <!-- c -->`
    )
  })
})

describe('maskHtmlComments (AF-015)', () => {
  const masked = (markdown: string): string => maskHtmlComments(markdown)
  const roundTrip = (markdown: string): string => decodeHtmlCommentTokens(masked(markdown))

  it('masks inline, whole-line and multi-line comments, blank lines included', () => {
    const markdown = [
      '<!-- above [[A]] -->',
      '# Heading',
      'Text <!-- inline --> more.',
      '<!--',
      '## Draft',
      '',
      '```js',
      'x',
      '```',
      '-->',
      'Tail'
    ].join('\n')
    const out = masked(markdown)
    expect(out).not.toContain('<!--')
    expect(out.split('\n')).toHaveLength(5)
    expect(roundTrip(markdown)).toBe(markdown)
  })

  it('leaves comments in code fences and code spans alone', () => {
    const markdown = ['`<!-- span -->`', '```', '<!-- fenced -->', '```', '``a <!-- b ``'].join(
      '\n'
    )
    expect(masked(markdown)).toBe(markdown)
  })

  it('masks a comment between backticks a backslash escapes', () => {
    for (const markdown of [
      String.raw`\`<!-- c -->\``,
      String.raw`a \`%%x%%\` b`,
      String.raw`\\\`<!-- c -->\\\``
    ]) {
      const out = masked(markdown)
      expect(out, markdown).not.toContain('<!--')
      expect(out, markdown).not.toContain('%%')
      expect(roundTrip(markdown)).toBe(markdown)
    }
  })

  it('leaves a comment in a span after an escaped backslash or backtick alone', () => {
    for (const markdown of [String.raw`\\` + '`<!-- c -->`', String.raw`\`` + '`<!-- c -->`']) {
      expect(masked(markdown), markdown).toBe(markdown)
    }
  })

  it('reads a span the way the parser does when a run has no closer of its length', () => {
    // `a``x b`c` is `a`, a span `x b`, then `c`: the comment is in the span.
    for (const markdown of ['a``%%x%%b`c', 'a``<!-- c -->b`c`', '``%%x%%` y']) {
      expect(masked(markdown), markdown).toBe(markdown)
    }
    expect(masked('a``%%x%%b``c')).toBe('a``%%x%%b``c')
    expect(masked('a``%%x%%b')).not.toContain('%%')
  })

  it('leaves an unterminated comment alone', () => {
    expect(masked('a <!-- never closed\nb')).toBe('a <!-- never closed\nb')
  })

  it('leaves Memry marker lines alone', () => {
    const markers = [
      '<!-- file:{"url":"a.pdf","name":"a.pdf"} -->',
      '<!-- colors:{"textColor":"red"} -->',
      '<!-- table-colors:{"0:0":{"textColor":"red"}} -->',
      '<!-- align:center -->',
      '<!-- table-layout:{"columnWidths":[120,null]} -->',
      '<!-- memry:block-nesting-level=1 -->',
      'a <!--alt:k1-->b<!--/alt--> <!--ghost-->c<!--/ghost-->'
    ].join('\n')
    expect(masked(markers)).toBe(markers)
  })

  it('leaves a valid link-card line before a sole link alone (#2845)', () => {
    const card = '<!-- align:center -->\n<!-- link-card:{"size":"small"} -->\n**[[Dune]]**'
    expect(masked(card)).toBe(card)
  })

  it('masks a link-card line that is invalid or sits before anything but a sole link', () => {
    for (const markdown of [
      '<!-- link-card:{"size":"huge"} -->\n[[Dune]]',
      '<!-- link-card:{"size":"small"} -->\nsee [[Dune]] now',
      '<!-- link-card:{"size":"small"} -->\n\n[[Dune]]'
    ]) {
      expect(masked(markdown)).not.toContain('<!--')
    }
  })

  it('keeps a link-card line that an unclosed comment above swallows', () => {
    const markdown = '<!-- align:center -*->\n<!-- link-card:{"preview":true} -->\n[[Dune]]'
    const unmasked = roundTrip(markdown)
    expect(unmasked).not.toContain('MEMRYLINKCARD')
    expect(unmasked).toBe(markdown)
  })

  it('keeps a valid link-card line after a closed comment, and typed MEMRYLINKCARD text', () => {
    const card = '<!-- a -->\n<!-- link-card:{"preview":true} -->\n[[Dune]]'
    expect(masked(card).split('\n').slice(1)).toEqual(card.split('\n').slice(1))
    expect(roundTrip(card)).toBe(card)
    const typed =
      '<!-- MEMRYLINKCARD typed -->\n<!-- link-card:{"preview":true} -->\n[[Dune]]\nMEMRYLINKCARD typed'
    expect(roundTrip(typed)).toBe(typed)
  })

  it('masks a comment that only looks like a marker when it is not on its own line', () => {
    expect(masked('Text <!-- align:center -->')).not.toContain('<!--')
  })
})

describe('maskHtmlComments in a table row', () => {
  const row = '| a | b |\n| --- | --- |\n| <!-- `x|y` --> | 2 |'
  const cell = (markdown: string) => splitHtmlCommentTokens(markdown.split('\n')[2])

  it('keeps a comment whose code span holds a pipe in its cell', () => {
    expect(cell(maskHtmlComments(row))).toEqual([
      { kind: 'text', text: '| ' },
      { kind: 'comment', source: '<!-- `x|y` -->' },
      { kind: 'text', text: ' | 2 |' }
    ])
  })

  it('leaves it as text crossing that pipe for a source an older build recorded', () => {
    expect(maskHtmlComments(row, { legacy: { tables: true } })).toBe(row)
  })
})

describe('maskHtmlComments with %% comments (BBF-26)', () => {
  const note =
    'Tail text %% [[Topic]] secret %% end of line.\n\n%%\nblock [[Other]] secret\n%%\n\nAfter'

  it.each([
    ['LF', note],
    ['CRLF', note.replaceAll('\n', '\r\n')]
  ])('masks inline and block Obsidian comments on a %s note', (_label, markdown) => {
    const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
    const out = maskHtmlComments(markdown)
    expect(out).not.toContain('%%')
    expect(out).not.toContain('[[')
    expect(splitHtmlCommentTokens(out.split(eol)[0])).toEqual([
      { kind: 'text', text: 'Tail text ' },
      { kind: 'comment', source: '%% [[Topic]] secret %%' },
      { kind: 'text', text: ' end of line.' }
    ])
    expect(splitHtmlCommentTokens(out.split(eol)[2])).toEqual([
      { kind: 'comment', source: ['%%', 'block [[Other]] secret', '%%'].join(eol) }
    ])
    expect(decodeHtmlCommentTokens(out)).toBe(markdown)
  })

  it('leaves a %% in code and a %% with no partner as text', () => {
    const markdown = [
      'Sale 50%% off',
      '`%% x %%`',
      '```bat',
      'for %%i in (*) do echo %%i',
      '```'
    ].join('\n')
    expect(maskHtmlComments(markdown)).toBe(markdown)
  })
})

describe('maskHtmlComments with a fence after an inline <!-- (BBF-46)', () => {
  it('leaves the <!-- as text and the fence as code', () => {
    const note = ['a <!--', '```', 'x --> y', '```', 'After [[After]]'].join('\n')
    expect(maskHtmlComments(note)).toBe(note)
  })
})

describe('maskHtmlComments with a <!-- that never closes (BBF-101)', () => {
  it('masks only the <!-- and leaves the text after it to the parser', () => {
    const out = maskHtmlComments('<!-- never closes\nmore [[F]]')
    expect(splitHtmlCommentTokens(out.split('\n')[0])).toEqual([
      { kind: 'comment', source: '<!--' },
      { kind: 'text', text: ' never closes' }
    ])
    expect(out.split('\n')[1]).toBe('more [[F]]')
  })
})

describe('maskHtmlComments with a <!-- reopened after an HTML block ends (BBF-78)', () => {
  it('leaves the reopened <!-- as text', () => {
    const out = maskHtmlComments('<!-- a --> <!-- b\nmore [[More]]\nc -->')
    expect(splitHtmlCommentTokens(out.split('\n')[0])).toEqual([
      { kind: 'comment', source: '<!-- a -->' },
      { kind: 'text', text: ' <!-- b' }
    ])
    expect(out.split('\n').slice(1)).toEqual(['more [[More]]', 'c -->'])
  })

  it('leaves it as text after a multi-line block closes too', () => {
    const out = maskHtmlComments('<!-- a\nx --> <!-- b\nmore [[More]]\nc -->')
    expect(out.split('\n').slice(1)).toEqual(['more [[More]]', 'c -->'])
  })

  it('keeps a reopened <!-- in a paragraph as a comment', () => {
    const out = maskHtmlComments('Text <!-- a --> <!-- b\nmore [[More]]\nc -->')
    expect(out).not.toContain('[[More]]')
  })

  it.each([
    ['a list item', '- <!-- a --> <!-- b\n  more [[More]]\n  c -->'],
    ['an ordered list item', '1. <!-- a --> <!-- b\n   more [[More]]\n   c -->'],
    ['a blockquote', '> <!-- a --> <!-- b\n> more [[More]]\n> c -->'],
    ['a list in a blockquote', '> - <!-- a --> <!-- b\n>   more [[More]]\n>   c -->']
  ])('leaves it as text when the HTML block opens in %s (BBF-89)', (_, markdown) => {
    expect(maskHtmlComments(markdown).split('\n').slice(1)).toEqual(markdown.split('\n').slice(1))
  })

  it.each([
    ['a list item paragraph', '- Text <!-- a --> <!-- b\n  more [[More]]\n  c -->'],
    ['a blockquote paragraph', '> Text <!-- a --> <!-- b\n> more [[More]]\n> c -->']
  ])('keeps a reopened <!-- in %s as a comment', (_, markdown) => {
    expect(maskHtmlComments(markdown)).not.toContain('[[More]]')
  })
})
