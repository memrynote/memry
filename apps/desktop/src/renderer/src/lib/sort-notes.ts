/**
 * Sort notes by a view's order config.
 *
 * Mirrors the table's column accessors so list/gallery views sort the same way
 * the table does (both read the same view.order). The table still sorts itself
 * via TanStack; this covers the non-table views.
 */

import type { NoteWithProperties } from '@/hooks/use-folder-view'
import { evaluateFormula } from '@/lib/expression-evaluator'
import { stringifyUnknown } from '@/lib/stringify-unknown'

interface OrderEntry {
  property: string
  direction: 'asc' | 'desc'
}

type SortKey = string | number | null

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Extract the sortable value for a property — matches grouped-table accessors. */
function getSortValue(
  note: NoteWithProperties,
  property: string,
  formulas: Record<string, string>
): unknown {
  switch (property) {
    case 'title':
      return note.title
    case 'folder':
      return note.folder
    case 'tags':
      return note.tags.join(', ')
    case 'created':
      return note.created
    case 'modified':
      return note.modified
    case 'wordCount':
      return note.wordCount
    default: {
      if (property.startsWith('formula.')) {
        const expression = formulas[property.slice('formula.'.length)]
        return expression ? evaluateFormula(expression, note) : null
      }
      return note.properties[property] ?? ''
    }
  }
}

function toSortKey(value: unknown): SortKey {
  if (value == null || value === '') return null
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isNaN(value) ? null : value
  if (Array.isArray(value)) {
    if (value.length === 0) return null
    return value.map(stringifyUnknown).join(',')
  }
  const str = stringifyUnknown(value)
  return str === '' ? null : str
}

function compareNonEmptyKeys(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return COLLATOR.compare(
    typeof a === 'string' ? a : String(a),
    typeof b === 'string' ? b : String(b)
  )
}

/**
 * Return a sorted copy of notes. Empty/missing values always sort last,
 * regardless of direction. No order → returns the input unchanged.
 */
export function sortNotes(
  notes: NoteWithProperties[],
  order?: OrderEntry[],
  formulas: Record<string, string> = {}
): NoteWithProperties[] {
  if (!order || order.length === 0) return notes
  const len = notes.length
  if (len <= 1) return [...notes]

  const primary = order[0]
  const primaryProp = primary.property
  const primaryDesc = primary.direction === 'desc'

  const indices: number[] = []
  const primaryKeys: SortKey[] = []
  for (let i = 0; i < len; i++) {
    indices.push(i)
    primaryKeys.push(toSortKey(getSortValue(notes[i], primaryProp, formulas)))
  }

  if (order.length === 1) {
    indices.sort((ia, ib) => {
      const a = primaryKeys[ia]
      const b = primaryKeys[ib]
      if (a === null && b === null) return 0
      if (a === null) return 1
      if (b === null) return -1
      const cmp = compareNonEmptyKeys(a, b)
      return primaryDesc ? -cmp : cmp
    })
  } else {
    const secondaryCaches: Array<Map<number, SortKey> | null> = []
    for (let k = 1; k < order.length; k++) {
      secondaryCaches.push(null)
    }

    const getSecondaryKey = (colIndex: number, noteIndex: number): SortKey => {
      let cache = secondaryCaches[colIndex - 1]
      if (!cache) {
        cache = new Map<number, SortKey>()
        secondaryCaches[colIndex - 1] = cache
      }
      if (cache.has(noteIndex)) return cache.get(noteIndex) ?? null
      const computed = toSortKey(getSortValue(notes[noteIndex], order[colIndex].property, formulas))
      cache.set(noteIndex, computed)
      return computed
    }

    indices.sort((ia, ib) => {
      for (let k = 0; k < order.length; k++) {
        const a = k === 0 ? primaryKeys[ia] : getSecondaryKey(k, ia)
        const b = k === 0 ? primaryKeys[ib] : getSecondaryKey(k, ib)
        if (a === null && b === null) continue
        if (a === null) return 1
        if (b === null) return -1
        const cmp = compareNonEmptyKeys(a, b)
        if (cmp !== 0) return order[k].direction === 'desc' ? -cmp : cmp
      }
      return 0
    })
  }

  const result: NoteWithProperties[] = []
  for (let i = 0; i < len; i++) {
    result.push(notes[indices[i]])
  }
  return result
}
