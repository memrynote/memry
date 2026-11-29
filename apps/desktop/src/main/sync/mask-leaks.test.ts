/**
 * A mask's placeholder never reaches the document.
 *
 * The read path hides constructs from BlockNote's parser behind per-process
 * placeholders and swaps them back once the blocks exist. A placeholder that
 * survives is written into the vault as text, and no other process can decode
 * it. Each trigger below sits in each place a block carries a string (a link
 * address, an image alt and address, a code fence's language, a table cell, a
 * math block, a summary), and the document must hold the author's bytes, never
 * a placeholder. `MEMRY` does not occur in any input, so any in the output is a
 * leak.
 */

import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { canonicalFragment } from '../../../../../packages/contracts/scripts/fragment-canonical'
import { markdownToYFragment } from './blocknote-converter'

async function seeded(markdown: string): Promise<string> {
  const doc = new Y.Doc()
  const ok = await markdownToYFragment(markdown, doc.getXmlFragment(CRDT_FRAGMENT_NAME))
  expect(ok, 'markdown reached the shared doc').toBe(true)
  return canonicalFragment(doc).replace(/^(\d+ element blockContainer) id="[^"]*"/gm, '$1')
}

const TRIGGERS: Array<[string, string]> = [
  ['a hard break', 'x  \ny'],
  ['a backslash break', 'x\\\ny'],
  ['a mention token', '((mention:a_b_c))'],
  ['a date token', '((date:2020-01-01))'],
  ['a spaced address', '[a](u "t")'],
  ['an angled address', '[a](<u v>)'],
  ['an address across a hard break', '[a](u  \nv)'],
  ['a comment', '%% c %%'],
  ['an html comment', '<!-- c -->'],
  ['a comment across lines', '%% c\nd %%'],
  ['an empty-label link', '[](u)'],
  ['an empty-label link across lines', '[](u\nv)'],
  ['a details tag', '<details>'],
  ['a code span of spaces', '` `'],
  ['a code span of a space and a pipe', '` |`']
]

const PLACES: Array<[string, string]> = [
  ['a link address', '[a](u{T})'],
  ['an angled link address', '[a](<u{T}>)'],
  ['a link title', '[a](u "{T}")'],
  ['an image alt', '![a{T}](u)'],
  ['an image address', '![a](u{T})'],
  ['an image title', '![a](u "{T}")'],
  ['a code fence language', '```js{T}\nx\n```'],
  ['a tilde fence language', '~~~{T}\nx\n~~~'],
  ['a fence language in a list item', '- a\n    ```{T}\n    x\n    ```'],
  ['a table cell', '| a | b |\n| - | - |\n| {T} | c |'],
  ['a table cell link address', '| a |\n| - |\n| [a](u{T}) |'],
  ['a table cell image alt', '| a |\n| - |\n| ![x{T}](u) |'],
  ['a heading', '# {T}'],
  ['a quote', '> {T}'],
  ['a list item', '- {T}'],
  ['a callout title', '> [!note] {T}\n> x'],
  ['a toggle summary', '<details>\n<summary>{T}</summary>\n\nx\n\n</details>'],
  ['a math block', '$$\n{T}\n$$'],
  ['link text', '[{T}](u)'],
  ['a code span across lines after a list item', '- a\nv `b\n{T}\nc`']
]

const CASES = PLACES.flatMap(([place, template]) =>
  TRIGGERS.map(([trigger, text]): [string, string] => [
    `${trigger} in ${place}`,
    template.replace('{T}', text)
  ])
)

// A colour span on a line the colour mask reads as text and the parser reads as
// a fence's info string, a comment's source or a link's address: no run holds
// it there, so no colour can be applied, and the tags are the author's bytes.
const COLOUR_TAG_PLACES: Array<[string, string, string]> = [
  [
    'a quoted tilde fence language',
    '> ~~~<span style="color:red">a\n\nb</span>',
    `language=${JSON.stringify('<span style="color:red">a')}`
  ],
  [
    'a quoted backtick fence language',
    '> ```a<span style="color:red">\n\n</span>',
    `language=${JSON.stringify('a<span style="color:red">')}`
  ],
  [
    'a comment source',
    '\t<!-- a\n- </span><span style="color:red">b -->\n\nc</span>',
    `source=${JSON.stringify('<!-- a\n- </span><span style="color:red">b -->')}`
  ],
  [
    'a link address',
    '[w](\na_<span style="color:red">b)\n\nc</span>',
    `link=${JSON.stringify({ href: 'a_<span style="color:red">b' })}`
  ]
]

// fz501 cases that left a colour mask's placeholder in a fence's language, a
// comment's source or a link's address.
const FUZZ_LEAKS: Array<[string, string]> = [
  [
    'fz501-2263',
    '\t<!--```](u)[x](y(z\nw) q)\\\n# </span>](u)b%%\n<span style="color:red">` --><!--[](u\nv)</b>a\n  - - ```a`b<!-- \n# [x](y(z\nw) q)[](u)\\`[](u\nv)<x a="`">(\n   ``<span style="color:red">\n\t`````[x](y(z\nw) q)'
  ],
  ['fz501-5728', '---\n===\n\t </span>\n> ~~~~<span style="color:red">a\n\t` ``)%%'],
  [
    'fz501-6030',
    '> ````x`<span style="color:red">b\n> > [[w]][a](x(y\nz) w)a_</span>\n<!--<x a="`"><!-- c -->` -->\n```a`b\n# </span>%%)  ]<!-- c -->\n\t`````</span>'
  ],
  ['fz501-6445', ' $$[[w]])\n`</span>  ``b\n> ```<!-- `<span style="color:red">'],
  [
    'fz501-8297',
    '    > ```<span style="color:red">\n    ```````[](u)\n</b>\n# (b`</span>[a](x(y\nz) w)'
  ],
  [
    'fz501-9102',
    '---\n\t)_<span style="color:red">\n> ~~~a`b</span><kbd>\n  b```ab\n- --><!-- c -->]``<!-- c -->\n| a | b |\n|---|---|\nb'
  ],
  ['fz501-9321', '    [a](x(y\nz) w)[x](y(z\nw) q)</span><!-- *\n> ```a`b<span style="color:red">'],
  [
    'fz501-9730',
    '    <span style="color:red"><!--</span><kbd>\n#   - ```\n- [a](x(y\nz) w)<!-- c -->-->  \n- [ ]   a](u)[](u\nv)]a'
  ],
  [
    'fz501-10888',
    'a</span>[[w]](\na_<span style="color:red"><!-- c -->\n\t_)  [[w]](<x a="`">\n1.   - ```<!--`'
  ],
  [
    'fz501-12218',
    '> ```](u)<span style="color:red">\n</span>\n\t```<!-- c -->[](u)\n ```a`b[-->\n# ```\t`[a](x(y\nz) w)</b>\n#    ```</b>)'
  ],
  [
    'fz501-14051',
    '# ]</b>\\`\n   </b>\n  - ][](u)$$[``\n---\n   <b>b\n> ```\t`<span style="color:red"></span>\n- ~~~~\\'
  ],
  [
    'fz501-14518',
    '<!-- ` b  _<b>\n# [](u)%%<span style="color:red">[]``\n  - $$`\\<b>\n%%[](u)\n  _\\`\n</span>b\n- [ ] [x](y(z\nw) q)<!--%%b'
  ],
  [
    'fz501-14751',
    '> > [[w]]<span style="color:red"><!-- `b\n# \\`%%<!--</span>\n   <kbd>\n---\n\t  %%[](u\nv)[a](x(y\nz) w)<x a="`">]\n1. <!-- `<x a="`">'
  ],
  ['fz501-16049', '\t<!-- `*[](u\nv))\n- [ ] </span><span style="color:red">` -->\n1. ```````'],
  [
    'fz501-16862',
    '1. ```<kbd>\n  <span style="color:red"></b>\\`\\`<x a="`">[](u\nv)\n> ~~~a`b</span><b>\n   ```a<span style="color:red">\n# ` --><!--<b>]` --><b>\n```'
  ],
  [
    'fz501-22156',
    '# -->[[w]]<!-- c -->]\\[[w]]\n    _\\`[](u\nv)-->\n   \\` -->] ``)\n``<span style="color:red">\n> ```</span>[a](x(y\nz) w)\n> [](u)<!-- c -->'
  ],
  [
    'fz501-22807',
    '> ~~~<span style="color:red">\n> </b></span>]\n# </span>[x](y(z\nw) q)``][x](y(z\nw) q)</span>\n1. ~~~~$$\n> > %%\\'
  ]
]

describe('markdown masks leave no placeholder in the document', () => {
  it.each(CASES)('%s', async (_name, markdown) => {
    const canonical = await seeded(markdown)
    expect(canonical.match(/MEMRY\w*/)?.[0]).toBeUndefined()
  })

  // The note's splitter strips the tab that made the first line code, so the
  // parse's own comment scan reads a comment from that line that holds the
  // token of one the first scan masked (fz501-9125).
  it('a comment around a masked comment keeps the inner one as its bytes', async () => {
    const canonical = await seeded('\t``````<!--[``\n- <!-- c --> ` -->```x')
    expect(canonical.match(/MEMRY\w*/)?.[0]).toBeUndefined()
    expect(canonical).toContain('<!-- c -->')
  })

  it.each(COLOUR_TAG_PLACES)(
    'a colour span in %s keeps its tags as bytes',
    async (_place, markdown, held) => {
      const canonical = await seeded(markdown)
      expect(canonical.match(/MEMRY\w*/)?.[0]).toBeUndefined()
      expect(canonical).toContain(held)
    }
  )

  it.each(FUZZ_LEAKS)('%s', async (_name, markdown) => {
    // oxlint-disable-next-line no-control-regex -- \u0001-\u0003 are the code mask's placeholders
    expect((await seeded(markdown)).match(/MEMRY\w*|[\u0001-\u0003]/)?.[0]).toBeUndefined()
  })

  // A line end inside a code span is the span's bytes, not a break (fz4102-74).
  it.each([
    ['- a\nv ```a\nword\\\nc\n  ```', 'a word\\ c '],
    ['- a\nx `b\\\nc` d', 'b\\ c'],
    ['`a\\\nb`', 'a\\ b'],
    ['`a  \nb`', 'a   b']
  ])(
    'a hard break spelling in a code span across lines is the code BlockNote reads: %j',
    async (markdown, code) => {
      const canonical = await seeded(markdown)
      expect(canonical.match(/MEMRY\w*|<br>/)?.[0]).toBeUndefined()
      expect(canonical).toContain(`text ${JSON.stringify(code)} code={}`)
    }
  )

  it('an address across a hard break is the address BlockNote reads with no mask', async () => {
    expect(await seeded('[a](u  \nv)')).toContain('link={"href":"u"}')
  })
})
