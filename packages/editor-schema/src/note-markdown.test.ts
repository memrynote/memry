import { describe, expect, it } from 'vitest'
import {
  encodeHtmlCommentToken,
  hasHtmlCommentToken,
  maskHtmlComments
} from '@memry/shared/html-comments'
import { escapePrefixedDetailsMarkup, hasDetailsMarkupToken } from './blocks/markdown'
import { parseNoteMarkdown, type NoteMarkdownHost } from './note-markdown'

interface TestBlock {
  id: string
  type: string
  props: Record<string, unknown>
  content?: Array<{ type: string; text: string; styles?: Record<string, unknown> }>
  children: TestBlock[]
}

function makeHost(): NoteMarkdownHost<TestBlock> {
  return {
    async parse(markdown: string): Promise<TestBlock[]> {
      return markdown
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line, index) => ({
          id: `b-${index}`,
          type: 'paragraph',
          props: {},
          content: [{ type: 'text', text: line, styles: {} }],
          children: []
        }))
    },
    async serialize(blocks: TestBlock[]): Promise<string> {
      return blocks.map((block) => (block.content ?? []).map((run) => run.text).join('')).join('\n')
    }
  }
}

describe('parseNoteMarkdown masked-byte restoration gate', () => {
  it('decodes pre-masked HTML comment and details tokens inside math block props', async () => {
    const commentToken = encodeHtmlCommentToken('<!-- hidden note -->')
    const detailsToken = escapePrefixedDetailsMarkup('<details>')
    const markdown = `$$\n${commentToken}\n${detailsToken}\n$$`

    const blocks = await parseNoteMarkdown(makeHost(), markdown)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].type).toBe('mathBlock')
    expect(blocks[0].props.latex).toBe('<!-- hidden note -->\n<details>')
    expect(hasHtmlCommentToken(JSON.stringify(blocks))).toBe(false)
    expect(hasDetailsMarkupToken(JSON.stringify(blocks))).toBe(false)
  })

  it('decodes invalid file marker lines and declined details markup (including uppercase)', async () => {
    const invalidFile = '<!-- file:{not-valid-json} -->'
    const blocksFromFile = await parseNoteMarkdown(makeHost(), `${invalidFile}\nAfter`)
    expect(JSON.stringify(blocksFromFile)).toContain('<!-- file:{not-valid-json} -->')
    expect(hasHtmlCommentToken(JSON.stringify(blocksFromFile))).toBe(false)

    const declinedDetails = '<details>\n<summary>Title</summary>\nBody\n</details>'
    const blocksFromDetails = await parseNoteMarkdown(makeHost(), declinedDetails)
    expect(JSON.stringify(blocksFromDetails)).toContain('<details>')
    expect(JSON.stringify(blocksFromDetails)).toContain('<summary>Title</summary>')
    expect(hasDetailsMarkupToken(JSON.stringify(blocksFromDetails))).toBe(false)

    // Case-insensitive uppercase details tags also pass through the gate safely.
    const upperHost: NoteMarkdownHost<TestBlock> = {
      ...makeHost(),
      async parse(md: string) {
        return makeHost().parse(md.replace('<DETAILS>', escapePrefixedDetailsMarkup('<details>')))
      }
    }
    const blocksFromUpper = await parseNoteMarkdown(upperHost, '<DETAILS>\nBody\n</DETAILS>')
    expect(hasDetailsMarkupToken(JSON.stringify(blocksFromUpper))).toBe(false)
    expect(JSON.stringify(blocksFromUpper)).toContain('<details>')
  })

  it('passes Obsidian %% comments and empty-label links through the token gate', async () => {
    const tokenizingHost: NoteMarkdownHost<TestBlock> = {
      ...makeHost(),
      async parse(md: string) {
        const masked = md
          .replace('%% secret %%', encodeHtmlCommentToken('%% secret %%'))
          .replace('[](https://example.com)', encodeHtmlCommentToken('[](https://example.com)'))
        return makeHost().parse(masked)
      }
    }

    const obsBlocks = await parseNoteMarkdown(tokenizingHost, 'Before %% secret %% after')
    expect(hasHtmlCommentToken(JSON.stringify(obsBlocks))).toBe(false)
    expect(JSON.stringify(obsBlocks)).toContain('%% secret %%')

    const emptyLinkBlocks = await parseNoteMarkdown(tokenizingHost, 'See [](https://example.com)')
    expect(hasHtmlCommentToken(JSON.stringify(emptyLinkBlocks))).toBe(false)
    expect(JSON.stringify(emptyLinkBlocks)).toContain('[](https://example.com)')
  })

  it('decodes comment tokens carried through inline color spans without leaking per-process tokens', async () => {
    const cases: Array<[string, string, string]> = [
      ['<span style="color:<!-- hi -->">hello</span>', 'textColor', '<!-- hi -->'],
      ['<span style="color:%% hi %%">hello</span>', 'textColor', '%% hi %%'],
      ['<span style="background-color:<!-- bg -->">hello</span>', 'backgroundColor', '<!-- bg -->']
    ]

    for (const [raw, styleProp, expectedValue] of cases) {
      const masked = maskHtmlComments(raw)
      expect(hasHtmlCommentToken(masked)).toBe(true)

      const blocks = await parseNoteMarkdown(makeHost(), masked)
      const serialized = JSON.stringify(blocks)
      expect(hasHtmlCommentToken(serialized)).toBe(false)
      expect(serialized).not.toContain('MEMRYCMT')
      expect(blocks[0]?.content?.[0]?.styles?.[styleProp]).toBe(expectedValue)
    }
  })

  it('skips post-parse token scanning on plain markdown notes without comments or details', async () => {
    const markdown = Array.from({ length: 100 }, (_, i) => `Paragraph ${i} with plain prose.`).join(
      '\n\n'
    )
    const blocks = await parseNoteMarkdown(makeHost(), markdown)
    expect(blocks).toHaveLength(100)
    expect(blocks[0].content?.[0].text).toBe('Paragraph 0 with plain prose.')
  })
})
