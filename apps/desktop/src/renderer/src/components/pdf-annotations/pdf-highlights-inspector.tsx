/**
 * Right-hand bidirectional Highlights & Comments inspector rail for `PdfViewer`
 * (Paper B4, B5, H1, #1726, #8041).
 *
 * Implements all three H1 states:
 *  - State 1 (`empty`): explains text highlighting and offers `Select area`.
 *  - State 2 (`populated`): page-order list with search, 5-color, and
 *    `With comments` filters plus bidirectional page <-> card selection.
 *  - State 3 (`no-matches`): explicit zero-match state with `Clear search and
 *    filters` (never pretends the PDF has zero highlights).
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import { BookOpen, Check, Crop, MessageCircle, Search, X } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import type { PdfHighlight, PdfHighlightSourcePrivacyView } from '@/services/pdf-highlights-service'
import {
  EMPTY_INSPECTOR_FILTER,
  filterHighlights,
  hasActiveInspectorFilter,
  resolveInspectorViewState,
  type PdfInspectorFilter
} from './inspector-filter'
import { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import { PdfHighlightCard } from './pdf-highlight-card'
import type { FloatingAnchorRect } from './selection-geometry'

interface PdfHighlightsInspectorProps {
  highlights: readonly PdfHighlight[]
  selectedHighlightId: string | null
  pdfDocument: PdfDocumentProxy | null
  sourceKey: string
  adaptToTheme?: boolean
  isDarkTheme?: boolean
  sourcePrivacy?: PdfHighlightSourcePrivacyView | null
  onJumpToPassage: (highlight: PdfHighlight) => void
  onAddToNote: (highlight: PdfHighlight) => void
  onAddToCanvas?: (highlight: PdfHighlight) => void
  onRecoverAnchor?: (highlight: PdfHighlight) => void
  onSelectArea: () => void
  onOpenSourceNote: () => void
  onRecolor: (highlightId: string, color: PdfHighlightColor) => void
  onEditComment: (highlightId: string, anchor: FloatingAnchorRect) => void
  onCopyQuote: (highlightId: string) => void
  onCopyLink: (highlightId: string) => void
  onDelete: (highlightId: string) => void
  onClose: () => void
}

export function PdfHighlightsInspector({
  highlights,
  selectedHighlightId,
  pdfDocument,
  sourceKey,
  adaptToTheme = false,
  isDarkTheme = false,
  sourcePrivacy = null,
  onJumpToPassage,
  onAddToNote,
  onAddToCanvas,
  onRecoverAnchor,
  onSelectArea,
  onOpenSourceNote,
  onRecolor,
  onEditComment,
  onCopyQuote,
  onCopyLink,
  onDelete,
  onClose
}: PdfHighlightsInspectorProps): React.JSX.Element {
  const { t } = useT('notes')
  const [filter, setFilter] = useState<PdfInspectorFilter>(EMPTY_INSPECTOR_FILTER)
  const listRef = useRef<HTMLDivElement>(null)

  const filtered = useMemo(() => filterHighlights(highlights, filter), [highlights, filter])
  const hasFilter = hasActiveInspectorFilter(filter)
  const viewState = resolveInspectorViewState(highlights.length, filtered.length, hasFilter)

  // Bidirectional selection: scroll the selected card into view when chosen on the PDF page.
  useEffect(() => {
    if (!selectedHighlightId) return
    const container = listRef.current
    if (!container) return
    const cards = container.querySelectorAll<HTMLElement>('[data-testid="pdf-inspector-card"]')
    const card = Array.from(cards).find(
      (node) => node.getAttribute('data-highlight-id') === selectedHighlightId
    )
    if (!card || typeof card.scrollIntoView !== 'function') return
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-ref-to-parent -- listRef is local to this inspector and never crosses to a parent
    card.scrollIntoView({
      block: 'nearest',
      behavior: reducedMotion ? 'auto' : 'smooth'
    })
  }, [selectedHighlightId])

  const toggleColor = (color: PdfHighlightColor) => {
    setFilter((prev) => ({ ...prev, color: prev.color === color ? null : color }))
  }

  const clearFilters = () => {
    setFilter(EMPTY_INSPECTOR_FILTER)
  }

  return (
    <aside
      aria-label={t('pdfAnnotations.inspector.panelAria')}
      data-testid="pdf-highlights-inspector"
      className="flex h-full w-80 flex-shrink-0 flex-col border-s border-border bg-surface text-foreground"
    >
      {/* Header */}
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h2 className="truncate text-[13px] font-semibold text-foreground">
            {t('pdfAnnotations.toolbar.highlightsBadge')}
          </h2>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
            {highlights.length}
          </span>
        </div>

        {highlights.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="pdf-source-note-toggle-btn"
            onClick={onOpenSourceNote}
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>{t('pdfAnnotations.sourceNote.openButton')}</span>
          </Button>
        )}

        <button
          type="button"
          data-testid="pdf-inspector-close-btn"
          aria-label={t('pdfAnnotations.inspector.close')}
          title={t('pdfAnnotations.inspector.close')}
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* State 1: Empty (Paper H1 State 1) */}
      {viewState === 'empty' ? (
        <div
          data-testid="pdf-inspector-empty"
          className="flex flex-1 flex-col items-center justify-center px-6 text-center"
        >
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
            <BookOpen className="h-5 w-5" />
          </div>
          <p className="text-sm font-medium text-foreground">
            {t('pdfAnnotations.inspector.emptyTitle')}
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            {t('pdfAnnotations.inspector.emptyDescription')}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="pdf-inspector-empty-select-area-btn"
            onClick={onSelectArea}
            className="mt-4 h-8 gap-1.5 px-3 text-xs"
          >
            <Crop className="h-3.5 w-3.5" />
            <span>{t('pdfAnnotations.area.selectArea')}</span>
          </Button>
        </div>
      ) : (
        <>
          {/* Search + color + comments filter bar (Paper B5) */}
          <div className="flex flex-shrink-0 flex-col gap-2.5 border-b border-border px-3 py-2.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                data-testid="pdf-inspector-search-input"
                value={filter.query}
                onChange={(event) => setFilter((prev) => ({ ...prev, query: event.target.value }))}
                placeholder={t('pdfAnnotations.inspector.searchPlaceholder')}
                aria-label={t('pdfAnnotations.inspector.searchPlaceholder')}
                className="h-[30px] w-full rounded-[7px] border border-input bg-background ps-8 pe-7 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground"
              />
              {filter.query.length > 0 && (
                <button
                  type="button"
                  data-testid="pdf-inspector-search-clear-btn"
                  aria-label={t('pdfAnnotations.inspector.clearSearch')}
                  onClick={() => setFilter((prev) => ({ ...prev, query: '' }))}
                  className="absolute end-1.5 flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-surface-active hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              {/* 5 highlight color filters */}
              <fieldset
                className="m-0 flex items-center gap-1.5 border-0 p-0"
                aria-label={t('pdfAnnotations.inspector.filterByColorAria')}
              >
                {PDF_HIGHLIGHT_COLORS.map((color) => {
                  const tokens = PDF_HIGHLIGHT_PALETTE[color]
                  const colorName = t(tokens.labelKey)
                  const active = filter.color === color
                  return (
                    <button
                      key={color}
                      type="button"
                      data-testid={`pdf-inspector-filter-color-${color}`}
                      aria-pressed={active}
                      aria-label={t('pdfAnnotations.inspector.filterByColor', { color: colorName })}
                      title={colorName}
                      onClick={() => toggleColor(color)}
                      style={{ backgroundColor: tokens.swatch }}
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
                        active ? 'border-foreground ring-1 ring-foreground/60' : 'border-black/15'
                      )}
                    >
                      {active && <Check className="h-3 w-3 text-[#37352F]" strokeWidth={2.5} />}
                    </button>
                  )
                })}
              </fieldset>

              {/* With comments toggle */}
              <button
                type="button"
                data-testid="pdf-inspector-filter-comments"
                aria-pressed={filter.withCommentsOnly}
                onClick={() =>
                  setFilter((prev) => ({ ...prev, withCommentsOnly: !prev.withCommentsOnly }))
                }
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                  filter.withCommentsOnly
                    ? 'border-foreground/40 bg-surface-active text-foreground'
                    : 'border-border bg-background text-muted-foreground hover:bg-surface-active/60 hover:text-foreground'
                )}
              >
                <MessageCircle className="h-3 w-3" />
                <span>{t('pdfAnnotations.inspector.withComments')}</span>
              </button>
            </div>

            {hasFilter && (
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span data-testid="pdf-inspector-filter-summary" className="tabular-nums">
                  {t('pdfAnnotations.inspector.showingCount', {
                    shown: filtered.length,
                    total: highlights.length
                  })}
                </span>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {t('pdfAnnotations.inspector.clearFiltersShort')}
                </button>
              </div>
            )}
          </div>

          {/* State 3: No matches (Paper H1 State 3 — never pretends PDF has zero highlights) */}
          {viewState === 'no-matches' ? (
            <div
              data-testid="pdf-inspector-no-matches"
              className="flex flex-1 flex-col items-center justify-center px-6 text-center"
            >
              <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
                <Search className="h-4 w-4" />
              </div>
              <p className="text-sm font-medium text-foreground">
                {t('pdfAnnotations.inspector.noMatchesTitle')}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t('pdfAnnotations.inspector.noMatchesDescription')}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="pdf-inspector-clear-filters-btn"
                onClick={clearFilters}
                className="mt-4 h-8 px-3 text-xs"
              >
                {t('pdfAnnotations.inspector.clearSearchAndFilters')}
              </Button>
            </div>
          ) : (
            /* State 2: Populated list in page order (Paper B4, H1 State 2) */
            <div
              ref={listRef}
              data-testid="pdf-inspector-list"
              className="flex flex-1 flex-col gap-2 overflow-y-auto p-3"
            >
              {filtered.map((highlight) => (
                <PdfHighlightCard
                  key={highlight.id}
                  highlight={highlight}
                  isSelected={selectedHighlightId === highlight.id}
                  pdfDocument={pdfDocument}
                  sourceKey={sourceKey}
                  adaptToTheme={adaptToTheme}
                  isDarkTheme={isDarkTheme}
                  sourcePrivacy={sourcePrivacy}
                  onJumpToPassage={onJumpToPassage}
                  onAddToNote={onAddToNote}
                  onAddToCanvas={onAddToCanvas}
                  onRecoverAnchor={onRecoverAnchor}
                  onRecolor={onRecolor}
                  onEditComment={onEditComment}
                  onCopyQuote={onCopyQuote}
                  onCopyLink={onCopyLink}
                  onDelete={onDelete}
                />
              ))}
            </div>
          )}
        </>
      )}
    </aside>
  )
}
