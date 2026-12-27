/**
 * Pure sorting, filtering, view-state resolution, and citation formatting for
 * the PDF Highlights inspector and Source Note bulk reading view (#1726, #8041).
 */

import { pdfHighlightUri } from '@memry/contracts/pdf-highlights-api'
import type { PdfHighlight } from '@/services/pdf-highlights-service'
import type { PdfHighlightColor } from './palette'

export interface PdfInspectorFilter {
  readonly query: string
  readonly color: PdfHighlightColor | null
  readonly withCommentsOnly: boolean
}

export const EMPTY_INSPECTOR_FILTER: PdfInspectorFilter = {
  query: '',
  color: null,
  withCommentsOnly: false
}

export type PdfInspectorViewState = 'empty' | 'no-matches' | 'populated'

export function hasActiveInspectorFilter(filter: PdfInspectorFilter): boolean {
  return filter.query.trim().length > 0 || filter.color !== null || filter.withCommentsOnly
}

export function resolveInspectorViewState(
  totalCount: number,
  filteredCount: number,
  hasFilter: boolean
): PdfInspectorViewState {
  if (totalCount === 0) return 'empty'
  if (filteredCount === 0 && hasFilter) return 'no-matches'
  return 'populated'
}

function primaryY(highlight: PdfHighlight): number {
  const first = highlight.rects[0]
  return first ? first.y : 0
}

function primaryX(highlight: PdfHighlight): number {
  const first = highlight.rects[0]
  return first ? first.x : 0
}

/** Canonical page reading order: page asc -> vertical top asc -> inline start asc -> createdAt asc. */
export function sortHighlightsInReadingOrder(highlights: readonly PdfHighlight[]): PdfHighlight[] {
  return [...highlights].toSorted((a, b) => {
    if (a.page !== b.page) return a.page - b.page
    const dy = primaryY(a) - primaryY(b)
    if (Math.abs(dy) > 0.005) return dy
    const dx = primaryX(a) - primaryX(b)
    if (Math.abs(dx) > 0.005) return dx
    return a.createdAt - b.createdAt
  })
}

export function filterHighlights(
  highlights: readonly PdfHighlight[],
  filter: PdfInspectorFilter
): PdfHighlight[] {
  const query = filter.query.trim().toLowerCase()
  const ordered = sortHighlightsInReadingOrder(highlights)

  return ordered.filter((highlight) => {
    if (filter.color !== null && highlight.color !== filter.color) {
      return false
    }
    if (filter.withCommentsOnly) {
      if (!highlight.comment || highlight.comment.trim().length === 0) {
        return false
      }
    }
    if (query.length > 0) {
      const inQuote = highlight.quote?.toLowerCase().includes(query) ?? false
      const inComment = highlight.comment?.toLowerCase().includes(query) ?? false
      if (!inQuote && !inComment) {
        return false
      }
    }
    return true
  })
}

export function groupHighlightsByPage(
  highlights: readonly PdfHighlight[]
): Array<{ readonly page: number; readonly items: readonly PdfHighlight[] }> {
  const ordered = sortHighlightsInReadingOrder(highlights)
  const groups: Array<{ page: number; items: PdfHighlight[] }> = []
  for (const item of ordered) {
    const last = groups[groups.length - 1]
    if (last && last.page === item.page) {
      last.items.push(item)
    } else {
      groups.push({ page: item.page, items: [item] })
    }
  }
  return groups
}

/** Formats a canonical markdown citation snippet for pasting into a note (extended by #8042). */
export function formatHighlightCitation(highlight: PdfHighlight): string {
  const uri = pdfHighlightUri(highlight.id)
  const label = `${highlight.sourceFilename} · p. ${highlight.page}`
  if (highlight.kind === 'text' && highlight.quote) {
    return `> ${highlight.quote}\n> — [${label}](${uri})`
  }
  return `[${label}](${uri})`
}
