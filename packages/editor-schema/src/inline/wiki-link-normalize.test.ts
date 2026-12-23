import { describe, expect, it } from 'vitest'
import {
  normalizeInlineContent,
  normalizeTableContent,
  normalizeWikiLinks,
  splitTextWithWikiLinks
} from './wiki-link-normalize'

describe('wiki-link normalize', () => {
  describe('the caret block is exempt from promotion', () => {
    const blocks = () =>
      [
        { id: 'editing', type: 'paragraph', content: 'Read [[Daily Note]] now' },
        { id: 'other', type: 'paragraph', content: 'Also [[Roadmap]]' }
      ] as any

    it('promotes every block when no block is skipped', () => {
      const result = normalizeWikiLinks(blocks())
      expect(result.didChange).toBe(true)
      expect(JSON.stringify(result.blocks)).not.toContain('[[')
    })

    it('leaves the skipped block as raw text and still promotes the others', () => {
      const result = normalizeWikiLinks(blocks(), { skipBlockId: 'editing' })

      expect(result.didChange).toBe(true)
      expect(result.blocks[0].content).toBe('Read [[Daily Note]] now')
      expect(result.blocks[1].content).toEqual([
        'Also ',
        { type: 'wikiLink', props: { target: 'Roadmap', alias: '' } }
      ])
    })

    it('reports no change at all when the skipped block holds the only link', () => {
      const result = normalizeWikiLinks(
        [{ id: 'editing', type: 'paragraph', content: 'Read [[Daily Note]] now' }] as any,
        { skipBlockId: 'editing' }
      )

      expect(result.didChange).toBe(false)
    })

    it('promotes a block with no id when nothing is skipped', () => {
      // A block `parseNoteMarkdown` claims (a callout) has no id until the
      // seed assigns them, and main promotes before that (#6673).
      const result = normalizeWikiLinks([{ type: 'callout', content: 'See [[A]]' }] as any)

      expect(result.blocks[0].content).toEqual([
        'See ',
        { type: 'wikiLink', props: { target: 'A', alias: '' } }
      ])
    })

    it('still promotes a child block nested under the skipped one', () => {
      const result = normalizeWikiLinks(
        [
          {
            id: 'editing',
            type: 'paragraph',
            content: '[[Daily Note]]',
            children: [{ id: 'child', type: 'paragraph', content: '[[Roadmap]]' }]
          }
        ] as any,
        { skipBlockId: 'editing' }
      )

      expect(result.blocks[0].content).toBe('[[Daily Note]]')
      expect(result.blocks[0].children?.[0].content).toEqual([
        { type: 'wikiLink', props: { target: 'Roadmap', alias: '' } }
      ])
    })
  })

  it('splits inline text segments', () => {
    const plain = splitTextWithWikiLinks('No links', { bold: true })
    expect(plain.didChange).toBe(false)
    expect(plain.segments).toEqual([{ type: 'text', text: 'No links', styles: { bold: true } }])

    const linked = splitTextWithWikiLinks('Read [[Daily Note|today]] now')
    expect(linked.didChange).toBe(true)
    expect(linked.segments).toEqual([
      'Read ',
      { type: 'wikiLink', props: { target: 'Daily Note', alias: 'today' } },
      ' now'
    ])
  })

  it('normalizes strings, text objects, table cells, and nested blocks', () => {
    expect(normalizeInlineContent('[[Project]]').content).toEqual([
      { type: 'wikiLink', props: { target: 'Project', alias: '' } }
    ])

    const inline = normalizeInlineContent([
      { type: 'text', text: 'See [[Roadmap]]', styles: {} },
      { type: 'wikiLink', props: { target: 'Existing', alias: '' } }
    ])
    expect(inline.didChange).toBe(true)
    expect(inline.content).toEqual([
      { type: 'text', text: 'See ', styles: {} },
      { type: 'wikiLink', props: { target: 'Roadmap', alias: '' } },
      { type: 'wikiLink', props: { target: 'Existing', alias: '' } }
    ])

    // The same run with a mark on it is left alone (#1439): the link is not the
    // whole styled run, and splitting it emits markdown GFM cannot parse.
    const marked = normalizeInlineContent([
      { type: 'text', text: 'See [[Roadmap]]', styles: { italic: true } }
    ])
    expect(marked.didChange).toBe(false)
    expect(marked.content).toEqual([
      { type: 'text', text: 'See [[Roadmap]]', styles: { italic: true } }
    ])

    const table = normalizeTableContent({
      rows: [{ cells: [[{ type: 'text', text: '[[Cell]]' }], { type: 'tableCell', content: 'x' }] }]
    })
    expect(table.didChange).toBe(true)
    expect(table.content.rows[0].cells[0][0]).toEqual({
      type: 'wikiLink',
      props: { target: 'Cell', alias: '' }
    })

    const blocks = normalizeWikiLinks([
      { id: 'code', type: 'codeBlock', content: '[[ignored]]' },
      {
        id: 'parent',
        type: 'paragraph',
        content: 'Parent',
        children: [{ id: 'child', type: 'paragraph', content: '[[Child]]' }]
      }
    ] as any)
    expect(blocks.didChange).toBe(true)
    expect((blocks.blocks[0] as any).content).toBe('[[ignored]]')
    expect((blocks.blocks[1] as any).children[0].content).toEqual([
      { type: 'wikiLink', props: { target: 'Child', alias: '' } }
    ])
  })

  it('promotes links in blocks nested under a code block, and not in the code itself', () => {
    // #given a code block used as a heading with a list indented under it, the
    // shape of a note whose links reopened as raw `[[…]]` on every visit
    const blocks = normalizeWikiLinks([
      {
        id: 'code',
        type: 'codeBlock',
        content: '[[literal]]',
        children: [{ id: 'item', type: 'bulletListItem', content: '[[Nested]]' }]
      }
    ] as any)

    // #then the code stays literal and the nested item gets its chip
    expect(blocks.didChange).toBe(true)
    expect((blocks.blocks[0] as any).content).toBe('[[literal]]')
    expect((blocks.blocks[0] as any).children[0].content).toEqual([
      { type: 'wikiLink', props: { target: 'Nested', alias: '' } }
    ])
  })

  // #1439. Promotion runs on every change, so this fires on mere open: before
  // the marks moved into the node's props, `**[[A]]**` became `[[A]]` on disk
  // the first time anyone looked at the note.
  describe('promotion carries the run’s marks into the node', () => {
    const promote = (styles: Record<string, unknown>): unknown =>
      (splitTextWithWikiLinks('[[A]]', styles as any).segments[0] as any).props

    it.each([
      [{ bold: true }, { bold: true }],
      [{ italic: true }, { italic: true }],
      [{ strike: true }, { strike: true }],
      [{ code: true }, { code: true }],
      [{ underline: true }, { underline: true }],
      [{ textColor: 'red' }, { textColor: 'red' }],
      [{ backgroundColor: 'blue' }, { backgroundColor: 'blue' }],
      [
        { bold: true, italic: true, strike: true, code: true },
        { bold: true, italic: true, strike: true, code: true }
      ]
    ])('carries %j', (styles, expected) => {
      expect(promote(styles)).toEqual({ target: 'A', alias: '', ...expected })
    })

    // Defaults are omitted rather than written out, so an unstyled link is the
    // same two-key object it has always been — the shape every already-synced
    // document holds.
    it.each([
      [{}],
      [{ bold: false }],
      [{ textColor: 'default' }],
      [{ backgroundColor: 'default' }]
    ])('writes no mark props for %j', (styles) => {
      expect(promote(styles)).toEqual({ target: 'A', alias: '' })
    })

    // #6673, acceptance 4 as Kaan amended it: a code span that is just the
    // link promotes and keeps `code`; one holding more than the link is text.
    it('a code run promotes only when the link is the whole run', () => {
      expect(splitTextWithWikiLinks('[[D]]', { code: true }).segments).toEqual([
        { type: 'wikiLink', props: { target: 'D', alias: '', code: true } }
      ])
      expect(splitTextWithWikiLinks('see [[D]]', { code: true }).didChange).toBe(false)
    })

    it('carries marks through an aliased link that is the whole run', () => {
      const { segments, didChange } = splitTextWithWikiLinks('[[A|b]]', { bold: true })
      expect(didChange).toBe(true)
      expect(segments).toEqual([
        { type: 'wikiLink', props: { target: 'A', alias: 'b', bold: true } }
      ])
    })
  })

  /**
   * The narrowing (#1439). A marked run promotes ONLY when the link is the
   * whole of it. Splitting a marked run puts the node's own `<s>`/`<strong>`
   * wrapper next to the run's, BlockNote cannot merge marks across an element
   * boundary, and the file grows by four characters on every single open —
   * `~~Cancelled: [[Meeting]]~~` went 26→30→34→38→42→46 and never converged.
   *
   * Declining costs a link chip inside a marked sentence. It buys the user's
   * bytes, which is the trade this issue settled on.
   */
  describe('a marked run that is more than the link does not promote at all', () => {
    it.each([
      ['text before the link', 'Cancelled: [[Meeting]]'],
      ['text after the link', '[[Meeting]] cancelled'],
      ['text on both sides', 'See [[Roadmap]] for details'],
      ['two links in one run', '[[A]] and [[B]]'],
      ['a trailing space inside the run', '[[A]] '],
      ['a leading space inside the run', ' [[A]]']
    ])('%s', (_name, text) => {
      for (const styles of [
        { bold: true },
        { italic: true },
        { strike: true },
        { code: true },
        { underline: true },
        { textColor: 'red' },
        { backgroundColor: 'blue' }
      ]) {
        const result = splitTextWithWikiLinks(text, styles as any)
        expect(result.didChange).toBe(false)
        expect(result.segments).toEqual([{ type: 'text', text, styles }])
      }
    })

    // Without marks there is nothing to lose, so the same shapes promote
    // exactly as they always have. This is the line the narrowing must not
    // cross: every unmarked wiki link in every vault takes this path.
    it('a line break ends a target or an alias', () => {
      for (const text of ['See [[A\nB]] x', 'See [[A|b\nc]] x']) {
        expect(splitTextWithWikiLinks(text).didChange).toBe(false)
      }
    })

    it('an UNMARKED run still promotes everywhere it used to', () => {
      const result = splitTextWithWikiLinks('See [[Roadmap]] for details', { bold: false })
      expect(result.didChange).toBe(true)
      expect(result.segments).toEqual([
        { type: 'text', text: 'See ', styles: { bold: false } },
        { type: 'wikiLink', props: { target: 'Roadmap', alias: '' } },
        { type: 'text', text: ' for details', styles: { bold: false } }
      ])
    })

    it('normalizeWikiLinks leaves a whole block alone when the only link is inside a marked phrase', () => {
      const blocks = normalizeWikiLinks([
        {
          id: 'p1',
          type: 'paragraph',
          content: [{ type: 'text', text: 'Cancelled: [[Meeting]]', styles: { strike: true } }]
        }
      ] as any)
      expect(blocks.didChange).toBe(false)
    })
  })
})
