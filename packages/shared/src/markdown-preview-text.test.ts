import { describe, expect, it } from 'vitest'
import { markdownPreviewText } from './markdown-preview-text'

describe('markdownPreviewText', () => {
  it('reads a note the way the editor shows it, not the way the file stores it', () => {
    const file = [
      '--- start-multi-column: n101-cols',
      '```column-settings',
      'Number of Columns: 3',
      'Column Size: [25%, 50%, 25%]',
      '```',
      '',
      'Left',
      '',
      '--- end-column ---',
      '',
      'The middle column is wider.',
      '<details data-open="true">',
      '<summary>More</summary>',
      '--- end-multi-column'
    ].join('\n')

    expect(markdownPreviewText(file)).toBe('Left The middle column is wider. More')
  })

  it('drops structure markers and keeps the words', () => {
    const file = [
      '# Title',
      '',
      '> [!note] Heads up',
      '> Be careful',
      '',
      '- [ ] open task',
      '- [x] done task',
      '1. first',
      '',
      '| a | b |',
      '| --- | --- |',
      '| 1 | 2 |'
    ].join('\n')

    expect(markdownPreviewText(file)).toBe(
      'Title Heads up Be careful open task done task first a b 1 2'
    )
  })

  it('shows the label of a link and nothing for an image or embed', () => {
    expect(
      markdownPreviewText(
        'See [[Plan|the plan]] and [[Other]], [site](https://x.test) ![pic](a.png) ![[Embed]]'
      )
    ).toBe('See the plan and Other, site')
  })

  it('strips emphasis, code marks, comments and footnote references', () => {
    expect(
      markdownPreviewText('**bold** _it_ ~~gone~~ ==hi== `code`<!-- hidden --> %%note%% end[^1]')
    ).toBe('bold it gone hi code end')
  })

  it('leaves out code blocks and a leading frontmatter block', () => {
    expect(markdownPreviewText('---\ntitle: x\n---\nBody\n\n```ts\nconst a = 1\n```\nAfter')).toBe(
      'Body After'
    )
  })

  it('cuts at a word boundary with an ellipsis, and returns null for no text', () => {
    const text = markdownPreviewText('word '.repeat(100), 40)
    expect(text).toMatch(/^(word ?)+…$/)
    expect(text!.length).toBeLessThanOrEqual(41)
    expect(markdownPreviewText('---\n```js\nx\n```\n<!-- only -->')).toBeNull()
  })

  it('handles unclosed frontmatter, CRLF line endings, frontmatter-only docs, and tilde fences', () => {
    // Unclosed frontmatter keeps body text (leading `---` is dropped as a thematic break).
    expect(markdownPreviewText('---\ntitle: Unclosed\nBody line')).toBe('title: Unclosed Body line')

    // CRLF frontmatter with whitespace-padded delimiters and `----` inside frontmatter.
    expect(
      markdownPreviewText('  ---  \r\ntitle: CRLF\r\n----\r\n  ---  \r\nFirst line\r\nSecond line')
    ).toBe('First line Second line')

    // Frontmatter ending at EOF with no trailing newline produces null.
    expect(markdownPreviewText('---\ntitle: Only\n---')).toBeNull()

    // Tilde fences are skipped just like backtick fences.
    expect(markdownPreviewText('Before\n~~~\nconst hidden = 1\n~~~\nAfter')).toBe('Before After')
  })

  it('preserves exact maxLength boundaries, surrogate pairs, and exits early on huge notes', () => {
    // Exact fit (no ellipsis) vs 1 char over (ellipsis).
    expect(markdownPreviewText('a'.repeat(20), 20)).toBe('a'.repeat(20))
    expect(markdownPreviewText(`${'a'.repeat(19)}\nb`, 20)).toBe(`${'a'.repeat(19)}…`)
    expect(markdownPreviewText(`${'a'.repeat(18)}\nb`, 20)).toBe(`${'a'.repeat(18)} b`)

    // Emoji / surrogate pairs and non-Latin text remain intact when within limit.
    expect(markdownPreviewText('Hello 🚀👨‍👩‍👧‍👦 日本語 مرحبا', 100)).toBe('Hello 🚀👨‍👩‍👧‍👦 日本語 مرحبا')

    // Blank-line-heavy document followed by content still finds the opening text.
    expect(markdownPreviewText(`${'\n'.repeat(200)}Opening line\n\nSecond line`)).toBe(
      'Opening line Second line'
    )

    // 5,000-line note produces the exact opening preview without scanning all 5,000 lines.
    const opening = 'First paragraph of a very large note with **bold** and [[Link|display]].'
    const filler = Array.from({ length: 5000 }, (_, i) => `Filler line ${i} with text.`).join('\n')
    const huge = `---\ntitle: Large\n---\n\n${opening}\n${filler}`
    const preview = markdownPreviewText(huge, 80)
    expect(preview).not.toBeNull()
    expect(preview!.startsWith('First paragraph of a very large note with bold and display.')).toBe(
      true
    )
    expect(preview!.endsWith('…')).toBe(true)
    expect(preview!.length).toBeLessThanOrEqual(81)
  })
})
