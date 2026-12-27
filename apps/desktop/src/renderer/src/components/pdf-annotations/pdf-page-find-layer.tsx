/**
 * Visual overlay highlighting in-PDF find matches on a rendered page
 * (Paper B2, #1726, #8041). Distinguishes the active match with high-contrast
 * tint fill/outline and scrolls it into view when selected.
 */

import { useEffect, useRef } from 'react'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import { cn } from '@/lib/utils'

interface PdfPageFindLayerProps {
  pageNumber: number
  matchRectGroups: readonly (readonly PdfHighlightRect[])[]
  activeMatchIndexInPage: number | null
  nightSurface?: boolean
}

export function PdfPageFindLayer({
  pageNumber,
  matchRectGroups,
  activeMatchIndexInPage,
  nightSurface = false
}: PdfPageFindLayerProps): React.JSX.Element | null {
  const activeRectRef = useRef<HTMLDivElement>(null)

  const hasActiveMatch =
    activeMatchIndexInPage !== null &&
    activeMatchIndexInPage >= 0 &&
    activeMatchIndexInPage < matchRectGroups.length

  useEffect(() => {
    if (!hasActiveMatch || activeMatchIndexInPage === null) return
    const el = activeRectRef.current
    if (!el || typeof el.scrollIntoView !== 'function') return
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({
      block: 'center',
      inline: 'nearest',
      behavior: reducedMotion ? 'auto' : 'smooth'
    })
  }, [hasActiveMatch, activeMatchIndexInPage])

  if (matchRectGroups.length === 0) return null

  return (
    <div
      data-testid="pdf-find-layer"
      data-page={pageNumber}
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      {matchRectGroups.map((rects, matchIdx) => {
        const isActive = activeMatchIndexInPage === matchIdx
        return rects.map((rect, rectIdx) => (
          <div
            key={`find-${pageNumber}-${rect.x}-${rect.y}-${rect.width}-${rect.height}`}
            ref={isActive && rectIdx === 0 ? activeRectRef : undefined}
            data-testid={isActive ? 'pdf-find-match-active' : 'pdf-find-match'}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`
            }}
            className={cn(
              'pointer-events-none absolute z-[2] rounded-[2px]',
              isActive
                ? 'bg-[var(--tint)]/45 ring-2 ring-foreground/80'
                : nightSurface
                  ? 'bg-amber-300/30'
                  : 'bg-amber-300/45'
            )}
          />
        ))
      })}
    </div>
  )
}
