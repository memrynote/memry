/**
 * In-PDF document find bar anchored below the PdfViewer toolbar (Paper B2, #1726, #8041).
 *
 * Supports Enter / Shift+Enter match stepping, Escape to close, tabular match
 * count, and honest "No matches" status when the query finds nothing.
 */

import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Loader2, Search, X } from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'

interface PdfFindBarProps {
  query: string
  onQueryChange: (query: string) => void
  matchCount: number
  activeMatchIndex: number
  indexing: boolean
  onNext: () => void
  onPrevious: () => void
  onClose: () => void
}

export function PdfFindBar({
  query,
  onQueryChange,
  matchCount,
  activeMatchIndex,
  indexing,
  onNext,
  onPrevious,
  onClose
}: PdfFindBarProps): React.JSX.Element {
  const { t } = useT('notes')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const hasQuery = query.trim().length > 0
  const hasMatches = matchCount > 0

  const statusText = !hasQuery
    ? ''
    : indexing
      ? t('pdfAnnotations.find.searching')
      : hasMatches
        ? t('pdfAnnotations.find.matchPosition', {
            current: activeMatchIndex + 1,
            total: matchCount
          })
        : t('pdfAnnotations.find.noMatches')

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- React warns on HTML <search> in jsdom
      role="search"
      aria-label={t('pdfAnnotations.find.barAria')}
      data-testid="pdf-find-bar"
      className="flex flex-shrink-0 items-center gap-2 border-b border-border bg-background/95 px-3 py-1.5"
    >
      <div className="relative flex min-w-0 flex-1 max-w-sm items-center">
        <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          data-testid="pdf-find-input"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              if (event.shiftKey) {
                onPrevious()
              } else {
                onNext()
              }
            }
          }}
          placeholder={t('pdfAnnotations.find.placeholder')}
          aria-label={t('pdfAnnotations.find.placeholder')}
          className="h-7 w-full rounded-[7px] border border-input bg-background ps-8 pe-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground"
        />
      </div>

      {hasQuery && (
        <span
          data-testid="pdf-find-count"
          aria-live="polite"
          className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground"
        >
          {indexing && <Loader2 className="h-3 w-3 animate-spin" />}
          <span>{statusText}</span>
        </span>
      )}

      <div className="flex items-center gap-0.5">
        <button
          type="button"
          data-testid="pdf-find-prev-btn"
          disabled={!hasMatches}
          onClick={onPrevious}
          aria-label={t('pdfAnnotations.find.previous')}
          title={t('pdfAnnotations.find.previous')}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <ChevronUp className="h-4 w-4" />
        </button>
        <button
          type="button"
          data-testid="pdf-find-next-btn"
          disabled={!hasMatches}
          onClick={onNext}
          aria-label={t('pdfAnnotations.find.next')}
          title={t('pdfAnnotations.find.next')}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>

      <button
        type="button"
        data-testid="pdf-find-close-btn"
        onClick={onClose}
        aria-label={t('pdfAnnotations.find.close')}
        title={t('pdfAnnotations.find.close')}
        className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
