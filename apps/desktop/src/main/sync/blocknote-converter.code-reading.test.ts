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
 *   rest, so a span never closes in the block after it.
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
  yFragmentToBlocks
} from './blocknote-converter'

interface Run {
  type: string
  text?: string
  styles?: Record<string, unknown>
}

async function seed(markdown: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  expect(await markdownToYFragment(markdown, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
  return doc
}

/** Each block as its type, its text and the text of its code runs. */
async function read(markdown: string): Promise<Array<[string, string, string[]]>> {
  const blocks = (await yFragmentToBlocks(
    (await seed(markdown)).getXmlFragment(CRDT_FRAGMENT_NAME)
  )) as Block[]
  return blocks.map((block) => {
    const runs = Array.isArray(block.content) ? (block.content as unknown as Run[]) : []
    return [
      block.type,
      runs.map((run) => run.text ?? '').join(''),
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
