import { describe, expect, it } from 'vitest'
import {
  extractHeadings,
  normalizeLoadedMarkdown,
  isDerivedAlias,
  parseWikiLinkQuery,
  pickAlias,
  splitWikiLinkQuery
} from './wiki-link-utils'

describe('wiki-link utils', () => {
  it('extracts nested headings with text content and positions', () => {
    const headings = extractHeadings([
      {
        id: 'h1',
        type: 'heading',
        props: { level: 2 },
        content: [{ type: 'text', text: 'Plan' }],
        children: [
          {
            id: 'h2',
            type: 'heading',
            props: { level: 3 },
            content: ['Next']
          }
        ]
      },
      { id: 'p1', type: 'paragraph', content: 'Body' }
    ] as any)

    expect(headings).toEqual([
      { id: 'h1', text: 'Plan', level: 2, position: 0 },
      { id: 'h2', text: 'Next', level: 3, position: 40 }
    ])
  })

  describe('parseWikiLinkQuery', () => {
    it('reads the note, heading and alias halves', () => {
      expect(parseWikiLinkQuery('Toplantı#Kararlar|notlar')).toEqual({
        search: 'Toplantı#Kararlar',
        note: 'Toplantı',
        heading: 'Kararlar',
        alias: 'notlar'
      })
    })

    it('reports no heading at all when no # was typed', () => {
      expect(parseWikiLinkQuery('Toplantı')).toEqual({
        search: 'Toplantı',
        note: 'Toplantı',
        heading: null,
        alias: ''
      })
    })

    it('reports an empty heading the moment # is typed', () => {
      expect(parseWikiLinkQuery('Toplantı#')).toEqual({
        search: 'Toplantı#',
        note: 'Toplantı',
        heading: '',
        alias: ''
      })
    })

    it('keeps the raw search so a # inside a title can still be looked up', () => {
      expect(parseWikiLinkQuery('Sprint #4')).toEqual({
        search: 'Sprint #4',
        note: 'Sprint',
        heading: '4',
        alias: ''
      })
    })

    it('takes the last segment of a nested heading path', () => {
      expect(parseWikiLinkQuery('Note#One#Two')).toMatchObject({
        note: 'Note',
        heading: 'Two'
      })
    })
  })

  it('splits wiki link queries', () => {
    expect(splitWikiLinkQuery('Target | Alias')).toEqual({ search: 'Target', alias: 'Alias' })
  })

  it('normalizes markdown hard breaks outside fenced code blocks', () => {
    expect(normalizeLoadedMarkdown('one\\\ntwo')).toBe('one\ntwo')
    expect(normalizeLoadedMarkdown('```\\\ncode\\\n```')).toBe('```\\\ncode\\\n```')
    expect(normalizeLoadedMarkdown('keep\\\\\nnext')).toBe('keep\\\\\nnext')
  })
})

describe('isDerivedAlias', () => {
  it('recognizes the label the heading picker writes', () => {
    expect(isDerivedAlias('Continent#North America', 'North America')).toBe(true)
    expect(isDerivedAlias('#Kararlar', 'Kararlar')).toBe(true)
  })

  it('leaves a label the user wrote alone', () => {
    expect(isDerivedAlias('Continent#North America', 'North of America')).toBe(false)
    expect(isDerivedAlias('Continent', 'North America')).toBe(false)
    expect(isDerivedAlias('Continent#North America', '')).toBe(false)
  })

  // `#` is legal in a note title, so a note link's target can look split without
  // being one. It carries no alias, and nothing here may invent it one.
  it('does not read a `#` in a real note title as a heading label', () => {
    expect(isDerivedAlias('Sprint #4', '4')).toBe(true)
    expect(isDerivedAlias('Sprint #4', '')).toBe(false)
  })
})

describe('pickAlias', () => {
  const heading = { type: 'heading', title: 'North America' }
  const note = { type: 'note', title: 'Sprint #4' }

  it('prefers what was typed after the `|`', () => {
    expect(pickAlias({ ...heading, alias: 'North of America' }, null)).toBe('North of America')
    expect(
      pickAlias({ ...heading, alias: 'Typed' }, { target: 'Continent', alias: 'Carried' })
    ).toBe('Typed')
  })

  it('carries a label the run already holds — an edited chip, or a linked selection', () => {
    expect(pickAlias(heading, { target: 'Continent', alias: 'North of America' })).toBe(
      'North of America'
    )
    expect(pickAlias(note, { target: '', alias: 'this sprint' })).toBe('this sprint')
  })

  // The auto label is indistinguishable from a typed one on disk, so keeping it
  // across a retarget would leave `[[A#New|Old]]` — a label naming a heading the
  // link no longer points at.
  it('refreshes a derived label instead of carrying it to the new heading', () => {
    expect(pickAlias(heading, { target: 'Continent#Asia', alias: 'Asia' })).toBe('North America')
  })

  it('labels a heading row with its heading text and a note row with nothing', () => {
    expect(pickAlias(heading, null)).toBe('North America')
    expect(pickAlias(note, null)).toBe('')
    expect(pickAlias({ type: 'create', title: 'Missing' }, null)).toBe('')
  })
})
