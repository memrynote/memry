import { describe, it, expect, vi, afterEach } from 'vitest'
import * as ExpressionEvaluator from './expression-evaluator'
import { sortNotes } from './sort-notes'
import type { NoteWithProperties } from '@/hooks/use-folder-view'

function note(partial: Partial<NoteWithProperties>): NoteWithProperties {
  return {
    id: partial.id ?? 'id',
    path: '',
    title: partial.title ?? '',
    emoji: null,
    folder: partial.folder ?? '',
    tags: partial.tags ?? [],
    created: partial.created ?? '',
    modified: partial.modified ?? '',
    wordCount: partial.wordCount ?? 0,
    properties: partial.properties ?? {}
  }
}

describe('sortNotes', () => {
  it('returns input unchanged when no order', () => {
    const notes = [note({ title: 'b' }), note({ title: 'a' })]
    expect(sortNotes(notes)).toBe(notes)
  })

  it('sorts strings ascending and descending', () => {
    const notes = [note({ title: 'Banana' }), note({ title: 'apple' }), note({ title: 'Cherry' })]
    expect(sortNotes(notes, [{ property: 'title', direction: 'asc' }]).map((n) => n.title)).toEqual(
      ['apple', 'Banana', 'Cherry']
    )
    expect(
      sortNotes(notes, [{ property: 'title', direction: 'desc' }]).map((n) => n.title)
    ).toEqual(['Cherry', 'Banana', 'apple'])
  })

  it('sorts numbers numerically, not lexically', () => {
    const notes = [note({ wordCount: 100 }), note({ wordCount: 9 }), note({ wordCount: 20 })]
    expect(
      sortNotes(notes, [{ property: 'wordCount', direction: 'asc' }]).map((n) => n.wordCount)
    ).toEqual([9, 20, 100])
  })

  it('sorts empty values last in both directions', () => {
    const notes = [note({ id: 'x', title: '' }), note({ id: 'y', title: 'a' })]
    expect(sortNotes(notes, [{ property: 'title', direction: 'asc' }]).map((n) => n.id)).toEqual([
      'y',
      'x'
    ])
    expect(sortNotes(notes, [{ property: 'title', direction: 'desc' }]).map((n) => n.id)).toEqual([
      'y',
      'x'
    ])
  })

  it('sorts a formula column by its evaluated value', () => {
    const notes = [
      note({ id: 'a', properties: { price: 3, qty: 1 } }),
      note({ id: 'b', properties: { price: 2, qty: 5 } }),
      note({ id: 'c', properties: { price: 4, qty: 2 } })
    ]
    const sorted = sortNotes(notes, [{ property: 'formula.total', direction: 'desc' }], {
      total: 'price * qty'
    })
    expect(sorted.map((n) => n.id)).toEqual(['b', 'c', 'a'])
  })

  it('falls through to secondary sort key on ties', () => {
    const notes = [
      note({ id: 'a', folder: 'f', title: 'z' }),
      note({ id: 'b', folder: 'f', title: 'a' })
    ]
    const sorted = sortNotes(notes, [
      { property: 'folder', direction: 'asc' },
      { property: 'title', direction: 'asc' }
    ])
    expect(sorted.map((n) => n.id)).toEqual(['b', 'a'])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('precomputes formula sort keys once per note (O(N), not O(N log N)) and sorts null/error formulas last', () => {
    const spy = vi.spyOn(ExpressionEvaluator, 'evaluateFormula')
    const notes = Array.from({ length: 50 }, (_, i) =>
      note({
        id: `n-${i}`,
        properties: i % 10 === 0 ? {} : { price: (50 - i) % 17, qty: (i % 5) + 1 }
      })
    )

    const sorted = sortNotes(notes, [{ property: 'formula.total', direction: 'asc' }], {
      total: 'price * qty'
    })

    // Schwartzian transform evaluates each note's formula strictly once
    expect(spy).toHaveBeenCalledTimes(50)
    // Error/null formula rows (missing properties -> null) sort last in both directions
    const lastFiveIds = sorted.slice(-5).map((n) => n.id)
    expect(lastFiveIds).toEqual(['n-0', 'n-10', 'n-20', 'n-30', 'n-40'])

    const sortedDesc = sortNotes(notes, [{ property: 'formula.total', direction: 'desc' }], {
      total: 'price * qty'
    })
    expect(sortedDesc.slice(-5).map((n) => n.id)).toEqual(['n-0', 'n-10', 'n-20', 'n-30', 'n-40'])
  })

  it('matches natural numeric, Unicode, mixed-type, and stability tie-breaking parity', () => {
    const notes = [
      note({ id: 'n10', title: 'Item 10' }),
      note({ id: 'n2', title: 'Item 2' }),
      note({ id: 'n1', title: 'item 1' }),
      note({ id: 'u1', title: 'éclair' }),
      note({ id: 'u2', title: 'Eclair' }),
      note({ id: 'u3', title: 'apple' }),
      note({ id: 'empty', title: '' })
    ]

    const sorted = sortNotes(notes, [{ property: 'title', direction: 'asc' }])
    const expected = [...notes].toSorted((a, b) => {
      const aEmpty = !a.title
      const bEmpty = !b.title
      if (aEmpty && bEmpty) return 0
      if (aEmpty) return 1
      if (bEmpty) return -1
      return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
    })
    expect(sorted.map((n) => n.id)).toEqual(expected.map((n) => n.id))

    // Stability: equal keys preserve original input order
    const tied = [
      note({ id: 'first', folder: 'Work', title: 'Same' }),
      note({ id: 'second', folder: 'Work', title: 'same' }),
      note({ id: 'third', folder: 'Work', title: 'SAME' })
    ]
    expect(sortNotes(tied, [{ property: 'title', direction: 'asc' }]).map((n) => n.id)).toEqual([
      'first',
      'second',
      'third'
    ])

    // Tags, multiselect array custom properties, NaN, and mixed number/string properties
    const mixed = [
      note({ id: 'm1', properties: { rank: '2' } }),
      note({ id: 'm2', properties: { rank: 10 } }),
      note({ id: 'm3', properties: { rank: 1 } }),
      note({ id: 'm4', properties: { rank: null } }),
      note({ id: 'm5', properties: { rank: Number.NaN } })
    ]
    expect(sortNotes(mixed, [{ property: 'rank', direction: 'asc' }]).map((n) => n.id)).toEqual([
      'm3',
      'm1',
      'm2',
      'm4',
      'm5'
    ])

    const multiSelect = [
      note({ id: 'a1', properties: { labels: ['work', 'beta'] } }),
      note({ id: 'a2', properties: { labels: [] } }),
      note({ id: 'a3', properties: { labels: ['alpha'] } }),
      note({ id: 'a4', properties: { labels: ['work', 'alpha'] } })
    ]
    expect(
      sortNotes(multiSelect, [{ property: 'labels', direction: 'asc' }]).map((n) => n.id)
    ).toEqual(['a3', 'a4', 'a1', 'a2'])
  })
})
