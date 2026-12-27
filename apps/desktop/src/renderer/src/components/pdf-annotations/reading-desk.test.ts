import { describe, expect, it } from 'vitest'
import type { PdfHighlight } from '@/services/pdf-highlights-service'
import {
  adjustAreaRect,
  isValidAreaRect,
  MIN_AREA_EXTENT,
  rectFromNormalizedPoints
} from './area-geometry'
import {
  EMPTY_INSPECTOR_FILTER,
  filterHighlights,
  groupHighlightsByPage,
  hasActiveInspectorFilter,
  resolveInspectorViewState,
  sortHighlightsInReadingOrder
} from './inspector-filter'
import {
  extractFindMatchRectsFromPage,
  extractPageTextString,
  findMatchesInTextIndex
} from './pdf-find'
import { rotateRectForViewer, unrotateRectFromViewer } from './selection-geometry'

function makeHighlight(overrides: Partial<PdfHighlight> = {}): PdfHighlight {
  return {
    id: 'hl-1',
    kind: 'text',
    color: 'yellow',
    sourceKind: 'file_note',
    sourceId: 'file-1',
    ownerNoteId: null,
    sourceHash: 'hash',
    sourceFilename: 'spec.pdf',
    page: 1,
    quote: 'copper meadow',
    prefix: null,
    suffix: null,
    rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }],
    anchorState: 'anchored',
    comment: null,
    commentUpdatedAt: null,
    deletedAt: null,
    createdAt: 1000,
    modifiedAt: 1000,
    ...overrides
  }
}

describe('area highlight geometry (#8041)', () => {
  it('normalizes drag corners in any direction and rejects microscopic accidental clicks', () => {
    const reversed = rectFromNormalizedPoints({ x: 0.65, y: 0.7 }, { x: 0.2, y: 0.25 })
    expect(reversed).toEqual({ x: 0.2, y: 0.25, width: 0.45, height: 0.45 })
    expect(isValidAreaRect(reversed)).toBe(true)

    const micro = rectFromNormalizedPoints({ x: 0.3, y: 0.3 }, { x: 0.305, y: 0.304 })
    expect(isValidAreaRect(micro)).toBe(false)
  })

  it('resizes from corner/edge handles and moves while clamping inside [0, 1] without inverting', () => {
    const initial = { x: 0.2, y: 0.2, width: 0.3, height: 0.25 }

    // Dragging NW far past SE clamps width/height to MIN_AREA_EXTENT rather than flipping.
    const shrunk = adjustAreaRect(initial, 'nw', 0.9, 0.9)
    expect(shrunk.width).toBeCloseTo(MIN_AREA_EXTENT, 5)
    expect(shrunk.height).toBeCloseTo(MIN_AREA_EXTENT, 5)
    expect(shrunk.x + shrunk.width).toBeCloseTo(0.5, 5)
    expect(shrunk.y + shrunk.height).toBeCloseTo(0.45, 5)

    // Dragging SE beyond page bounds clamps to 1.0.
    const expanded = adjustAreaRect(initial, 'se', 0.9, 0.9)
    expect(expanded.x).toBe(0.2)
    expect(expanded.y).toBe(0.2)
    expect(expanded.x + expanded.width).toBeCloseTo(1, 5)
    expect(expanded.y + expanded.height).toBeCloseTo(1, 5)

    // Moving past bottom-right preserves dimensions and clamps inside [0, 1].
    const moved = adjustAreaRect(initial, 'move', 0.8, 0.9)
    expect(moved.width).toBeCloseTo(0.3, 5)
    expect(moved.height).toBeCloseTo(0.25, 5)
    expect(moved.x + moved.width).toBeCloseTo(1, 5)
    expect(moved.y + moved.height).toBeCloseTo(1, 5)
  })

  it.each([0, 90, 180, 270])(
    'preserves canonical area rect coordinates across %i degree viewer rotation',
    (rotation) => {
      const canonical = { x: 0.12, y: 0.35, width: 0.42, height: 0.28 }
      const displayed = rotateRectForViewer(canonical, rotation)
      const roundTripped = unrotateRectFromViewer(displayed, rotation)

      expect(roundTripped.x).toBeCloseTo(canonical.x, 5)
      expect(roundTripped.y).toBeCloseTo(canonical.y, 5)
      expect(roundTripped.width).toBeCloseTo(canonical.width, 5)
      expect(roundTripped.height).toBeCloseTo(canonical.height, 5)
    }
  )
})

describe('inspector sorting, filtering, and H1 view-state resolution (#8041)', () => {
  const hPage1Bottom = makeHighlight({
    id: 'hl-p1-b',
    page: 1,
    color: 'green',
    quote: 'second line on page one',
    rects: [{ x: 0.1, y: 0.6, width: 0.3, height: 0.04 }],
    comment: 'important follow-up'
  })
  const hPage1Top = makeHighlight({
    id: 'hl-p1-a',
    page: 1,
    color: 'yellow',
    quote: 'first line on page one',
    rects: [{ x: 0.1, y: 0.15, width: 0.3, height: 0.04 }],
    comment: null
  })
  const hPage2Area = makeHighlight({
    id: 'hl-p2-area',
    kind: 'area',
    page: 2,
    color: 'rose',
    quote: null,
    rects: [{ x: 0.15, y: 0.2, width: 0.5, height: 0.3 }],
    comment: 'scanned diagram caption'
  })

  it('sorts highlights in page and vertical reading order and groups by page', () => {
    const ordered = sortHighlightsInReadingOrder([hPage2Area, hPage1Bottom, hPage1Top])
    expect(ordered.map((h) => h.id)).toEqual(['hl-p1-a', 'hl-p1-b', 'hl-p2-area'])

    const grouped = groupHighlightsByPage([hPage2Area, hPage1Bottom, hPage1Top])
    expect(grouped.map((g) => [g.page, g.items.map((i) => i.id)])).toEqual([
      [1, ['hl-p1-a', 'hl-p1-b']],
      [2, ['hl-p2-area']]
    ])
  })

  it('filters by quote/comment query, color, and withCommentsOnly without conflating empty vs no-matches', () => {
    const all = [hPage1Top, hPage1Bottom, hPage2Area]

    expect(
      filterHighlights(all, { ...EMPTY_INSPECTOR_FILTER, query: 'diagram' }).map((h) => h.id)
    ).toEqual(['hl-p2-area'])

    expect(
      filterHighlights(all, { ...EMPTY_INSPECTOR_FILTER, color: 'green' }).map((h) => h.id)
    ).toEqual(['hl-p1-b'])

    expect(
      filterHighlights(all, { ...EMPTY_INSPECTOR_FILTER, withCommentsOnly: true }).map((h) => h.id)
    ).toEqual(['hl-p1-b', 'hl-p2-area'])

    const impossibleFilter = {
      query: 'nonexistent',
      color: 'lavender' as const,
      withCommentsOnly: true
    }
    expect(hasActiveInspectorFilter(impossibleFilter)).toBe(true)
    const none = filterHighlights(all, impossibleFilter)
    expect(none).toHaveLength(0)

    expect(resolveInspectorViewState(0, 0, false)).toBe('empty')
    expect(resolveInspectorViewState(all.length, none.length, true)).toBe('no-matches')
    expect(resolveInspectorViewState(all.length, all.length, false)).toBe('populated')
  })
})

describe('in-PDF find indexing and text-layer geometry (#8041)', () => {
  it('indexes occurrences across pages including repeated quotes and empty scanned pages', () => {
    const pageText = new Map<number, string>([
      [
        1,
        extractPageTextString({
          items: [
            { str: 'Before: copper meadow past the gate.' },
            { str: 'Target: copper meadow near the river.' }
          ]
        })
      ],
      [2, extractPageTextString({ items: [] })],
      [14, 'Last: copper meadow before dusk.']
    ])

    const matches = findMatchesInTextIndex(pageText, 14, 'Copper   Meadow')
    expect(matches).toEqual([
      { id: 'p1-m0', page: 1, matchIndexInPage: 0, globalIndex: 0 },
      { id: 'p1-m1', page: 1, matchIndexInPage: 1, globalIndex: 1 },
      { id: 'p14-m0', page: 14, matchIndexInPage: 0, globalIndex: 2 }
    ])
  })

  it('extracts normalized display rects for every match in a rendered page text layer', () => {
    const page = document.createElement('div')
    const textLayer = document.createElement('div')
    textLayer.className = 'react-pdf__Page__textContent'
    const span1 = document.createElement('span')
    span1.textContent = 'Before: copper meadow past the gate.'
    const span2 = document.createElement('span')
    span2.textContent = 'Target: copper meadow near the river.'
    textLayer.appendChild(span1)
    textLayer.appendChild(span2)
    page.appendChild(textLayer)
    document.body.appendChild(page)

    const originalCreateRange = document.createRange.bind(document)
    let callCount = 0
    document.createRange = () => {
      const range = originalCreateRange()
      const idx = callCount++
      range.getClientRects = () =>
        [
          {
            left: 50,
            top: idx === 0 ? 100 : 200,
            right: 250,
            bottom: idx === 0 ? 120 : 220,
            width: 200,
            height: 20,
            x: 50,
            y: idx === 0 ? 100 : 200,
            toJSON: () => ({})
          }
        ] as unknown as DOMRectList
      return range
    }

    try {
      page.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 500,
        bottom: 500,
        width: 500,
        height: 500,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })

      const groups = extractFindMatchRectsFromPage(page, 'copper meadow')
      expect(groups).toHaveLength(2)
      expect(groups[0]).toEqual([{ x: 0.1, y: 0.2, width: 0.4, height: 0.04 }])
      expect(groups[1]).toEqual([{ x: 0.1, y: 0.4, width: 0.4, height: 0.04 }])
    } finally {
      document.createRange = originalCreateRange
      page.remove()
    }
  })
})
