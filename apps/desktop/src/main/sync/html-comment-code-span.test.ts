/**
 * A comment inside a code span is the span's own bytes (chapter 12, §12.7).
 *
 * The comment scan reads a span within one line, and BlockNote pairs the
 * backticks across the whole paragraph. A `%%` comment that crosses lines
 * inside a span is therefore masked to a token before the parser reads the
 * span around it. The token has to come back as the comment's bytes inside the
 * code run. It used to become an `htmlComment` node there, which ends the span
 * and turns the author's code into a live comment on the next write-back, and
 * the core's seed built the code run, so the two documents differed.
 *
 * A source an earlier build recorded sits beside the document that build
 * wrote, with the node. It is read the old way (`literalHtml: false`),
 * or it would no longer match its own document and the file would lose its
 * bytes.
 */

import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { Block } from '@blocknote/core'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { createMemrySchema } from '@memry/editor-schema'
import { memryCodeBlockOptions } from '@memry/editor-schema/code-block'
import {
  type MarkdownParsingEditor,
  parseMarkdownToBlocksRepaired
} from '@memry/editor-schema/parse-markdown'
import {
  ServerBlockNoteEditor,
  createServerBlockSpecs,
  createServerInlineSpecs
} from '@memry/editor-schema/server'
import { writeMarkdownSourceToYDoc } from '@memry/shared/markdown-source'
import {
  blocksToYFragment,
  markdownToYFragment,
  yDocToMarkdown,
  yFragmentToBlocks
} from './blocknote-converter'
import { OLD_COMMENT_SPAN_NOTES } from './html-comment-code-span.fixtures'

interface Run {
  type: string
  text?: string
  styles?: { code?: boolean }
}

const CASES: Array<{ name: string; markdown: string; code: string[] }> = [
  {
    name: 'a comment crossing lines, with text around the span',
    markdown: 'Run `%% c\nd %%` now.',
    code: ['%% c\nd %%']
  },
  {
    name: 'a comment between the words of a span',
    markdown: '`a %% b\nc %% d` tail',
    code: ['a %% b\nc %% d']
  },
  {
    name: 'a comment on a line of its own inside a span',
    markdown: '`a\n%% c %%\nb`',
    code: ['a %% c %% b']
  },
  {
    name: 'a comment holding a blank line',
    markdown: '`x %% a\n\nb %% y`',
    code: ['x %% a\n\nb %% y']
  },
  {
    name: 'a comment in a span inside bold',
    markdown: '**`%% a\nb %%`**',
    code: ['%% a\nb %%']
  },
  {
    name: 'two spans each holding one',
    markdown: '`%% a\nb %%` and `%% c\nd %%`',
    code: ['%% a\nb %%', '%% c\nd %%']
  }
]

/**
 * Seeds the same, but BlockNote writes a code run's newline as a line break of
 * its own, which a list item does not indent: house style reads back as a
 * second block. The core's seeded documents hold the same run, so only the seed
 * is pinned here.
 */
const IN_A_LIST_ITEM = {
  name: 'a comment in a list item',
  markdown: '- `%% a\nb %%`',
  code: ['%% a\nb %%']
}

async function seed(markdown: string, keepSource: boolean): Promise<Y.Doc> {
  const doc = new Y.Doc()
  expect(await markdownToYFragment(markdown, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
  if (!keepSource) writeMarkdownSourceToYDoc(doc, null)
  return doc
}

async function runsOf(doc: Y.Doc): Promise<Run[]> {
  const blocks = (await yFragmentToBlocks(doc.getXmlFragment(CRDT_FRAGMENT_NAME))) as Block[]
  const runs: Run[] = []
  const visit = (list: Block[]): void => {
    for (const block of list) {
      if (Array.isArray(block.content)) runs.push(...(block.content as Run[]))
      visit(block.children ?? [])
    }
  }
  visit(blocks)
  return runs
}

const codeText = (runs: Run[]): string[] =>
  runs.filter((run) => run.type === 'text' && run.styles?.code).map((run) => run.text ?? '')

describe('a comment inside a code span', () => {
  it.each([...CASES, IN_A_LIST_ITEM])(
    'keeps $name as code, never a comment node',
    async ({ markdown, code }) => {
      const runs = await runsOf(await seed(markdown, false))

      expect(runs.some((run) => run.type === 'htmlComment')).toBe(false)
      expect(codeText(runs)).toEqual(code)
    }
  )

  it.each(CASES)('writes $name back as the same document', async ({ markdown }) => {
    const first = await seed(markdown, false)
    const written = (await yDocToMarkdown(first)) as string
    const second = await seed(written, false)

    expect(await runsOf(second)).toEqual(await runsOf(first))
    expect(await yDocToMarkdown(second)).toBe(written)
  })

  it.each(CASES)('keeps the bytes of $name with the source record', async ({ markdown }) => {
    expect(await yDocToMarkdown(await seed(markdown, true))).toBe(markdown)
  })
})

describe('a source an earlier build recorded', () => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a ServerBlockNoteEditor on Memry's schema satisfies the parsing slice; its generic parameters do not name the custom blocks
  const editor = ServerBlockNoteEditor.create({
    schema: createMemrySchema({
      codeBlock: memryCodeBlockOptions,
      blocks: createServerBlockSpecs(),
      inline: createServerInlineSpecs()
    })
  }) as unknown as MarkdownParsingEditor

  async function parsedDoc(source: string, literalHtml: boolean): Promise<Y.Doc> {
    const blocks = await parseMarkdownToBlocksRepaired<Block>(editor, source, {
      literalHtml
    })
    const doc = new Y.Doc()
    expect(blocksToYFragment(blocks, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
    return doc
  }

  function load(update: string): Y.Doc {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, new Uint8Array(Buffer.from(update, 'base64')))
    return doc
  }

  it.each(OLD_COMMENT_SPAN_NOTES)(
    'reads $name as the document that build wrote when told to read it the old way',
    async ({ source, update }) => {
      const written = await runsOf(load(update))

      expect(written.some((run) => run.type === 'htmlComment')).toBe(true)
      expect(await runsOf(await parsedDoc(source, false))).toEqual(written)
    }
  )

  it.each(OLD_COMMENT_SPAN_NOTES)(
    'writes $name back as its recorded source',
    async ({ source, update }) => {
      expect(await yDocToMarkdown(load(update))).toBe(source)
    }
  )

  it.each(OLD_COMMENT_SPAN_NOTES)(
    'reads $name as code by default, which is not that document',
    async ({ source, update }) => {
      const now = await runsOf(await parsedDoc(source, true))

      expect(now.some((run) => run.type === 'htmlComment')).toBe(false)
      expect(now).not.toEqual(await runsOf(load(update)))
    }
  )
})
