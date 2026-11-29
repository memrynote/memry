/**
 * Code is read as BlockNote's parser reads it, wherever the seed decides what is code.
 *
 * A link whose address crosses a line, and a link with no label, are kept as
 * the text they were, which the seed does by escaping their brackets before the
 * parse. A character inside code is the author's bytes, so the scan that finds
 * them has to mark the same fences and code spans the parser does:
 *
 * - A backtick fence whose info string holds a backtick opens a code block, as
 *   it does in BlockNote's tokenizer (CommonMark would not open one).
 * - A code span closes on the first run of its length anywhere later in its
 *   paragraph, and a run no later run matches retries from its next backtick,
 *   whatever another line's own spans would have taken.
 * - A paragraph ends where BlockNote ends one, at a heading, a list item and the
 *   rest, so a span never closes in the block after it. A fence indented up to
 *   three spaces ends it too when the next line underlines it, and opens a block.
 * - The parser reads a paragraph from left to right, so a backtick that falls
 *   inside a strike, bold or italic run, or a link, that opened before it opens
 *   no span: the run's text is read on its own, up to the run's closer.
 *
 * The core's seed builds the same documents (`markdown-seed` vectors).
 */
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { Block } from '@blocknote/core'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import {
  markdownToYFragment,
  yDocToCanonicalMarkdown,
  yDocToMarkdown,
  yFragmentToBlocks
} from './blocknote-converter'

interface Run {
  type: string
  text?: string
  props?: { source?: string }
  styles?: Record<string, unknown>
  content?: Run[]
}

async function seed(markdown: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  expect(await markdownToYFragment(markdown, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
  return doc
}

/** A run's text: a link's label, or a comment node's source. */
const textOf = (run: Run): string =>
  run.type === 'htmlComment'
    ? (run.props?.source ?? '')
    : run.type === 'link'
      ? (run.content ?? []).map(textOf).join('')
      : (run.text ?? '')

/** Each block as its type, its text and the text of its code runs. */
async function read(markdown: string): Promise<Array<[string, string, string[]]>> {
  const blocks = (await yFragmentToBlocks(
    (await seed(markdown)).getXmlFragment(CRDT_FRAGMENT_NAME)
  )) as Block[]
  return blocks.map((block) => {
    const runs = Array.isArray(block.content) ? (block.content as unknown as Run[]) : []
    return [
      block.type,
      runs.map(textOf).join(''),
      runs.filter((run) => run.styles?.code === true).map((run) => run.text ?? '')
    ]
  })
}

describe('a backtick fence whose info string holds a backtick', () => {
  it.each([
    ['unclosed', '```a`b\n[](u\nv)', '[](u\nv)'],
    ['closed', '```a`b\n[](u\nv)\n```', '[](u\nv)'],
    ['with an address cut inside a parenthesis', '```a`b\n[b](x(y\nz) w)\n```', '[b](x(y\nz) w)'],
    ['with a blank line in it', '```a`b\n\n[](u\nv)\n```', '\n[](u\nv)'],
    ['in a tilde fence, as the control', '~~~a`b\n[](u\nv)\n~~~', '[](u\nv)']
  ])('keeps its code as written, %s', async (_name, markdown, code) => {
    expect(await read(markdown)).toEqual([['codeBlock', code, []]])
  })

  it.each([
    ['a link with no label', '[](u\nv)', '[](u\nv)'],
    ['a link cut inside a parenthesis', '[a](x(y\nz) w)', '[a](x(y\nz) w)']
  ])('ends at its closing fence, so %s after it is text', async (_name, after, text) => {
    for (const markdown of [
      `\`\`\`a\`b\ncode\n\`\`\`\n\n${after}\n\nend`,
      `\`\`\`a\`b\ncode\n\`\`\`\n${after}`
    ]) {
      const blocks = await read(markdown)
      expect(blocks[0]).toEqual(['codeBlock', 'code', []])
      expect(blocks[1]).toEqual(['paragraph', text, []])
    }
  })
})

describe('a comment on the opening line of a fence whose info string holds a backtick', () => {
  /** The last block's type, language and text, and its comment nodes' sources. */
  async function lastBlock(markdown: string): Promise<[string, unknown, string, string[]]> {
    const blocks = (await yFragmentToBlocks(
      (await seed(markdown)).getXmlFragment(CRDT_FRAGMENT_NAME)
    )) as Block[]
    const block = blocks.at(-1)
    const runs = Array.isArray(block?.content) ? (block.content as unknown as Run[]) : []
    return [
      block?.type ?? '',
      (block?.props as { language?: unknown } | undefined)?.language,
      runs.map(textOf).join(''),
      runs.filter((run) => run.type === 'htmlComment').map(textOf)
    ]
  }

  it.each([
    ['an HTML comment', '``````<!--[``\n- y ` -->```x', '<!--[``', '- y ` -->```x'],
    [
      'an HTML comment, the line indented by a tab',
      '\t``````<!--[``\n- y ` -->```x',
      '<!--[``',
      '- y ` -->```x'
    ],
    ['an HTML comment, the fence closed', '\t```a`<!-- b\nc -->\n```', 'a`<!-- b', 'c -->'],
    ['an HTML comment, after a list item', '- i\n```a`<!-- b\nc -->\n```', 'a`<!-- b', 'c -->'],
    ['a %% comment', '```a`%% b\nc %%\nd\n```', 'a`%% b', 'c %%\nd'],
    ['a %% comment, the line indented by a tab', '\t```a`%% b\nc %%\n```', 'a`%% b', 'c %%']
  ])(
    'ends at the line end, so %s leaves the lines after it to the code',
    async (_name, md, language, code) => {
      expect(await lastBlock(md)).toEqual(['codeBlock', language, code, []])
      const once = (await yDocToCanonicalMarkdown(await seed(md))) ?? ''
      expect(await lastBlock(once)).toEqual(['codeBlock', language, code, []])
    }
  )

  it.each([
    ['an HTML comment, after a heading', '# h\n ```a`<!-- b\nc -->\n```', 'a`<!-- b', 'c -->'],
    ['a %% comment, after an empty heading', '#\n  ```a`%% b\nc %%\nd\n```', 'a`%% b', 'c %%\nd'],
    ['a %% comment, after a rule', '***\n  ```a`%% b\nc %%\nd\n```', 'a`%% b', 'c %%\nd'],
    ['an HTML comment, after an underline', 'p\n---\n ```a`<!-- b\nc -->\n```', 'a`<!-- b', 'c -->']
  ])(
    'ends at the line end where a block ended on the line above, so %s leaves the lines after it to the code',
    async (_name, md, language, code) => {
      expect(await lastBlock(md)).toEqual(['codeBlock', language, code, []])
    }
  )

  it.each([
    ['a %% comment, after a setext underline', 'a\n===\n ```x`%% b\nc %%\n```', 'x`%% b', 'c %%'],
    ['a %% comment, after a heading in a quote', '> # h\n ```x`%% b\nc %%\n```', 'x`%% b', 'c %%'],
    ['an HTML comment, after a list item', '- a\n ```x`<!-- b\nc -->\n```', 'x`<!-- b', 'c -->'],
    ['a %% comment, after an empty list item', '-\n ```x`%% b\nc %%\n```', 'x`%% b', 'c %%'],
    [
      'a %% comment, after a table row',
      '| a | b |\n|---|---|\n| 1 | 2 |\n  ```x`%% b\nc %%\n```',
      'x`%% b',
      'c %%'
    ],
    [
      'a %% comment, after a heading that a comment crossing lines closes on',
      '# h %% a\nb %%\n ```x`%% c\nd %%\n```',
      'x`%% c',
      'd %%'
    ]
  ])(
    'ends at the line end where the parser starts a block under the line above, so %s leaves the lines after it to the code',
    async (_name, md, language, code) => {
      expect(await lastBlock(md)).toEqual(['codeBlock', language, code, []])
    }
  )

  it.each([
    ['under a paragraph line', 'p\n ```x`%% b\nc %%\n```', 'p\n``x%% b\nc %%'],
    [
      'under a paragraph line a comment crossing lines closes on',
      '%% a\n# b %%\n ```x`%% c\nd %%\n```',
      '%% a\n# b %%\n``x%% c\nd %%'
    ],
    [
      'under a pipe row with no delimiter row',
      '| a | b |\n ```x`%% b\nc %%\n```',
      '| a | b |\n``x%% b\nc %%'
    ],
    [
      'under a setext underline with nothing above it',
      '===\n ```x`%% b\nc %%\n```',
      '===\n``x%% b\nc %%'
    ]
  ])('is paragraph text %s, so a comment on it may cross lines', async (_name, md, text) => {
    const blocks = await read(md)
    expect(blocks.at(-2)?.slice(0, 2)).toEqual(['paragraph', text])
  })

  it.each([
    ['an HTML comment, before a heading', '# h <!-- x\n ```a` -->', 'a` -->', ''],
    ['a %% comment, before a heading', '%% a\n# h\n ```b`%% c\nd\n```', 'b`%% c', 'd'],
    ['an HTML comment, before a rule', 'x <!--\n***\n ```a`\n-->', 'a`', '-->'],
    ['a %% comment, before a closed fence', '%% a\n```\nx\n```\n ```b`%% c\nd\n```', 'b`%% c', 'd'],
    ['a %% comment, before a list item', '%% a\n- i\n ```b`%% c\nd\n```', 'b`%% c', 'd']
  ])(
    'is a fence the search for a comment close stops at, so %s does not close in it',
    async (_name, md, language, code) => {
      expect(await lastBlock(md)).toEqual(['codeBlock', language, code, []])
    }
  )

  it.each([
    '\t```js\nconst x\n```\n',
    '\t```js \nb',
    '\t~~~py\nb\n~~~',
    '\t````a`b\nc\n````',
    '\t``````<!--[``\n- y ` -->```x\n'
  ])('writes a fence a tab-indented first line opens back as its bytes: %j', async (md) => {
    expect(await yDocToMarkdown(await seed(md))).toBe(md)
  })

  it('stays a comment when the line continues a paragraph', async () => {
    const [type, , , comments] = await lastBlock('para\n ```a`<!-- b\nc -->')
    expect([type, comments]).toEqual(['paragraph', ['<!-- b\nc -->']])
  })
})

describe('a code span that crosses lines', () => {
  it.each([
    [
      'a run with no closer retries from its next backtick',
      '``a [](u\nv) ```x`y',
      'a [](u v) ```x'
    ],
    ['and the line that closes it holds spans of its own', '`a [](u\nv) ``b` c', 'a [](u v) ``b']
  ])('keeps %s, as written', async (_name, markdown, code) => {
    const [[, , codeRuns]] = await read(markdown)
    expect(codeRuns).toEqual([code])
  })

  it('does not close in the paragraph after a heading', async () => {
    const blocks = await read('# h `a\n[](u\nv) b` c')
    expect(blocks).toEqual([
      ['heading', 'h `a', []],
      ['paragraph', '[](u\nv) b` c', []]
    ])
  })
})

describe('a backtick inside a span that opened before it', () => {
  it.each([
    ['a strike', '~~a ` b [](u)~~ c ` d', 'a ` b [](u) c ` d', []],
    ['a bold run', '**a ` b [](u)** c ` d`', 'a ` b [](u) c  d', [' d']],
    ['an italic run', '*a ` b [](u)* c ` d', 'a ` b [](u) c ` d', []],
    ['a link label', '[a ` b](u) [](u) c ` d', 'a ` b [](u) c ` d', []]
  ])(
    'opens no code span in %s, so the empty link after it is kept',
    async (_name, md, text, code) => {
      expect(await read(md)).toEqual([['paragraph', text, code]])
    }
  )

  it('keeps a link cut inside a parenthesis as text after an italic run that holds the backtick', async () => {
    expect(await read('_`_ [a](x(y\nz) w) `x`')).toEqual([
      ['paragraph', '` [a](x(y\nz) w) x', ['x']]
    ])
  })

  it.each([
    [
      'a strike over two lines',
      '</details>~~~a`b\n [[w]][](u)- [ ] t## ((date:2024-01-01))~~- ```a`b\n  [[w]] ```\n'
    ],
    [
      'an italic run before a link cut inside a parenthesis',
      '*_`_[a](x(y\nz) w)```js\n`**## [[w]]- ```a`b\n  > [!tip]\n> body\n'
    ]
  ])('keeps what %s holds as the author wrote it', async (_name, md) => {
    const [[, text]] = await read(md)
    expect(text).toContain(md.includes('[](u)') ? '[](u)' : '[a](x(y\nz) w)')
  })
})

describe('a fence after a paragraph that a setext underline ends', () => {
  it.each([
    ['after a plain line', 'q\nv))===\n ```js\n===\n[](u\nv)~~~\n'],
    [
      'after a link cut across lines',
      '[ ](u\nv "t")[](u)- ```a`b\n  [b]([](u\nv))===\n ```js\n===\n# <br>> [!tip]\n> body\n[](u\nv)~~~\n'
    ]
  ])('keeps the code as written %s', async (_name, md) => {
    const blocks = await read(md)
    const code = blocks.at(-1)
    expect(code?.[0]).toBe('codeBlock')
    expect(code?.[1].endsWith('\n[](u\nv)~~~')).toBe(true)
    expect(code?.[1]).not.toContain('\\')
  })
})

describe('a fence after a heading a setext underline makes', () => {
  it.each([
    ['an equals underline', 'a\n===\n  ```js\n[b](x(y\nz) w)\n', '[b](x(y\nz) w)'],
    ['an equals underline, closed', 'a\n===\n  ```js\n[](u\nv)\n```\nafter', '[](u\nv)'],
    ['a dashed underline', 'a\n---\n  ```js\n[b](x(y\nz) w)\n', '[b](x(y\nz) w)'],
    ['a heading of two lines', 'a\nb\n===\n  ```js\n[b](x(y\nz) w)\n', '[b](x(y\nz) w)']
  ])('opens the code block at the indented fence, %s', async (_name, md, code) => {
    const blocks = await read(md)
    expect(blocks.find((block) => block[0] === 'codeBlock')?.[1]).toBe(code)
  })
})

describe('a fence line indented inside a paragraph', () => {
  it.each([
    ['one to three spaces', ')\n   ```][a](x(y\nz) w)', ')\n```][a](x(y\nz) w)'],
    ['four spaces', ')\n    ~~~[a](x(y\nz) w)', ')\n~~~[a](x(y\nz) w)'],
    ['a tab', 'x\n\t```[](u\nv)b', 'x\n```[](u\nv)b'],
    [
      'tildes after a line with an escaped backtick',
      '\\`$$]$$`\n  ~~~~\n[](u\nv)a',
      '`$$]$$`\n~~~~\n[](u\nv)a'
    ],
    [
      'under a list marker a hard break ends',
      '1.  \n      ```[a](x(y\nz) w)',
      '1.\n\n```[a](x(y\nz) w)'
    ]
  ])(
    'is text, so a link in it that markdown cannot write back stays text: %s',
    async (_name, md, text) => {
      expect(await read(md)).toEqual([['paragraph', text, []]])
    }
  )
})

describe('a quote after the lazy lines of another, and a rule among them', () => {
  it('is a quote of its own, so a backtick run in it closes nothing in the one before', async () => {
    expect(await read('> x ``` [](u\nv)\n> y ```')).toEqual([
      ['quote', 'x ``` [](u\nv)', []],
      ['quote', 'y ```', []]
    ])
  })

  it('ends its lazy lines at a rule, so a backtick after the rule closes nothing in it', async () => {
    expect(await read('> ` a [](u)\n---\n` b')).toEqual([
      ['quote', '` a [](u)', []],
      ['divider', '', []],
      ['paragraph', '` b', []]
    ])
  })
})

describe('what the seed writes back for code it kept', () => {
  it.each(['```a`b\n[](u\nv)\n```', '``a [](u\nv) ```x`y'])(
    'settles on the code as written: %s',
    async (md) => {
      const once = (await yDocToCanonicalMarkdown(await seed(md))) ?? ''
      expect(once).not.toContain('\\[')
      expect((await yDocToCanonicalMarkdown(await seed(once))) ?? '').toBe(once)
    }
  )
})
