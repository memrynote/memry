import { describe, expect, it } from 'vitest'
import { encodeHtmlCommentToken, hasHtmlCommentToken } from '@memry/shared/html-comments'
import { escapePrefixedDetailsMarkup, hasDetailsMarkupToken } from './blocks/markdown'
import { parseMarkdownToBlocksRepaired } from './parse-markdown'
import { createMemrySchema } from './schema'
import { ServerBlockNoteEditor, createServerBlockSpecs, createServerInlineSpecs } from './server'

function createEditor() {
  const schema = createMemrySchema({
    blocks: createServerBlockSpecs(),
    inline: createServerInlineSpecs()
  })
  return ServerBlockNoteEditor.create({ schema })
}

interface ParsedBlock {
  type: string
  props?: Record<string, unknown>
  content?: unknown
  children?: ParsedBlock[]
}

describe('parseMarkdownToBlocksRepaired fast paths and mask parity', () => {
  const editor = createEditor()

  it('repairs soft-break artifacts on clean markdown without masks and keeps code indentation intact', async () => {
    const markdown = [
      'kaan\nuraz\nline three',
      '',
      '**bold**\nnext line',
      '',
      '```ts\nconst a = 1\n  const b = 2\n    const c = 3\n```'
    ].join('\n')

    const blocks = await parseMarkdownToBlocksRepaired<ParsedBlock>(editor, markdown)
    expect(blocks).toHaveLength(3)

    // Soft-broken prose has no phantom leading spaces after newlines.
    expect(blocks[0].content).toEqual([
      { type: 'text', text: 'kaan\nuraz\nline three', styles: {} }
    ])
    // Run following a run ending in a newline strips the phantom leading space.
    expect(blocks[1].content).toEqual([
      { type: 'text', text: 'bold\n', styles: { bold: true } },
      { type: 'text', text: 'next line', styles: {} }
    ])
    // Code block keeps author indentation untouched.
    expect(blocks[2].type).toBe('codeBlock')
    expect(blocks[2].content).toEqual([
      { type: 'text', text: 'const a = 1\n  const b = 2\n    const c = 3', styles: {} }
    ])
  })

  it('turns HTML comments, Obsidian comments, and empty-label links into htmlComment nodes while decoding link labels and code spans', async () => {
    const markdown = [
      'Before <!-- inline note --> after %% obs %% and [](https://example.com)',
      '',
      'Link [label <!-- in-link -->](https://example.com/a)',
      '',
      '| Col |\n| --- |\n| cell <!-- in-cell --> ok |'
    ].join('\n')

    const blocks = await parseMarkdownToBlocksRepaired<ParsedBlock>(editor, markdown)
    const serialized = JSON.stringify(blocks)
    expect(hasHtmlCommentToken(serialized)).toBe(false)
    expect(serialized).not.toContain('MEMRYCMT')

    // First paragraph splits comments and empty-label link into htmlComment nodes.
    const firstRuns = blocks[0].content as Array<{ type: string; props?: { source?: string } }>
    const commentSources = firstRuns
      .filter((run) => run.type === 'htmlComment')
      .map((run) => run.props?.source)
    expect(commentSources).toEqual(['<!-- inline note -->', '%% obs %%', '[](https://example.com)'])

    // Link label keeps decoded comment text (cannot hold an inline node).
    const linkRun = (
      blocks[1].content as Array<{ type: string; content?: Array<{ text?: string }> }>
    ).find((run) => run.type === 'link')
    expect(linkRun?.content?.map((r) => r.text).join('')).toBe('label <!-- in-link -->')

    // Table cell expands its comment into an htmlComment node.
    const tableContent = blocks[2].content as {
      rows: Array<{
        cells: Array<{ content: Array<{ type: string; props?: { source?: string } }> }>
      }>
    }
    const cellRuns = tableContent.rows[1].cells[0].content
    expect(
      cellRuns.some((r) => r.type === 'htmlComment' && r.props?.source === '<!-- in-cell -->')
    ).toBe(true)
  })

  it('restores pre-masked comment and details tokens supplied by upstream callers', async () => {
    const preComment = encodeHtmlCommentToken('<!-- pre-masked -->')
    const preDetails = escapePrefixedDetailsMarkup('<details>')
    const markdown = `Alpha ${preComment}\n\n${preDetails}`

    const blocks = await parseMarkdownToBlocksRepaired<ParsedBlock>(editor, markdown, {
      htmlComments: false,
      losslessBlocks: false
    })
    const serialized = JSON.stringify(blocks)
    expect(hasHtmlCommentToken(serialized)).toBe(false)
    expect(hasDetailsMarkupToken(serialized)).toBe(false)
    expect(serialized).toContain('<!-- pre-masked -->')
    expect(serialized).toContain('<details>')
  })

  it('restores hard breaks, spaced link destinations, raw HTML, inline tokens, and table code spans together', async () => {
    const markdown = [
      'Line one  \nLine two with [doc](https://example.com "My Title") and <kbd>Cmd</kbd> and ((mention:abc_def))',
      '',
      '| Code |\n| --- |\n| `a  b\\|c` |'
    ].join('\n')

    const blocks = await parseMarkdownToBlocksRepaired<ParsedBlock>(editor, markdown)
    const serialized = JSON.stringify(blocks)
    expect(serialized).not.toContain('MEMRY')
    expect(serialized).toContain('https://example.com \\"My Title\\"')
    expect(serialized).toContain('<kbd>Cmd</kbd>')
    expect(serialized).toContain('((mention:abc_def))')
    expect(serialized).toContain('a  b|c')
  })
})
