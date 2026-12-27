/**
 * Highlight overlay rendered atop a single pdf.js `<Page>` (Paper A3-A5, B1-B3, D3, F6).
 *
 * Sits outside any canvas inversion filter so highlight colors and margin comment
 * indicators keep calibrated light-paper (`mix-blend-multiply`) and night-paper
 * (Paper F6 dark/night contrast) tones without color inversion artifacts.
 * Supports both text highlight bars and framed area highlights (`kind: 'area'`),
 * plus jump-to-passage flash feedback respecting `prefers-reduced-motion`.
 */

import { useEffect, useRef } from 'react'
import { MessageCircle } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import type { PdfHighlightKind, PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import { PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import {
  rotateRectForViewer,
  unionNormalizedRects,
  type FloatingAnchorRect
} from './selection-geometry'

export interface RenderablePdfHighlight {
  readonly id: string
  readonly kind?: PdfHighlightKind
  readonly page: number
  readonly color: PdfHighlightColor
  readonly rects: readonly PdfHighlightRect[]
  readonly comment: string | null
}

interface PdfPageHighlightLayerProps {
  pageNumber: number
  highlights: readonly RenderablePdfHighlight[]
  selectedHighlightId: string | null
  flashingHighlightId?: string | null
  viewerRotation?: number
  /** True when the PDF canvas itself is inverted for dark/night reading (Paper F6). */
  nightSurface?: boolean
  /** Preview rects shown while the new-comment composer is open before save (Paper A5). */
  draftPreview?: {
    readonly kind?: PdfHighlightKind
    readonly color: PdfHighlightColor
    readonly rects: readonly PdfHighlightRect[]
  } | null
  onClickHighlight: (highlightId: string, page: number, anchor: FloatingAnchorRect) => void
}

function toFloatingAnchor(rect: DOMRect): FloatingAnchorRect {
  return {
    left: rect.left,
    top: rect.top,
    width: Math.max(1, rect.width),
    height: Math.max(1, rect.height)
  }
}

export function PdfPageHighlightLayer({
  pageNumber,
  highlights,
  selectedHighlightId,
  flashingHighlightId = null,
  viewerRotation = 0,
  nightSurface = false,
  draftPreview = null,
  onClickHighlight
}: PdfPageHighlightLayerProps): React.JSX.Element | null {
  const { t } = useT('notes')
  const flashTargetRef = useRef<HTMLButtonElement>(null)

  const hasFlashTarget =
    flashingHighlightId !== null && highlights.some((h) => h.id === flashingHighlightId)

  useEffect(() => {
    if (!hasFlashTarget || !flashingHighlightId) return
    const el = flashTargetRef.current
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
  }, [hasFlashTarget, flashingHighlightId])

  if (highlights.length === 0 && !draftPreview) {
    return null
  }

  return (
    <div
      data-testid="pdf-highlight-layer"
      data-page={pageNumber}
      data-night-surface={nightSurface ? 'true' : 'false'}
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      {/* Saved canonical highlights */}
      {highlights.map((highlight) => {
        const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color]
        const colorName = t(tokens.labelKey)
        const isArea = highlight.kind === 'area'
        const isSelected = selectedHighlightId === highlight.id
        const isFlashing = flashingHighlightId === highlight.id
        const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)
        const displayRects = highlight.rects.map((rect) =>
          rotateRectForViewer(rect, viewerRotation)
        )
        const union = unionNormalizedRects(displayRects)

        const fill = nightSurface
          ? isSelected
            ? tokens.nightActiveFill
            : tokens.nightFill
          : isSelected
            ? tokens.lightActiveFill
            : tokens.lightFill

        const outlineColor = nightSurface ? tokens.nightAccent : tokens.lightRing
        const ariaLabel = hasComment
          ? t('pdfAnnotations.overlay.highlightWithCommentAria', {
              color: colorName,
              page: pageNumber
            })
          : t('pdfAnnotations.overlay.highlightAria', {
              color: colorName,
              page: pageNumber
            })

        return (
          <div key={highlight.id} data-highlight-group={highlight.id}>
            {displayRects.map((rect, index) => (
              <button
                key={`${highlight.id}-${rect.x}-${rect.y}-${rect.width}-${rect.height}`}
                ref={isFlashing && index === 0 ? flashTargetRef : undefined}
                type="button"
                data-testid={isArea ? 'pdf-area-highlight-rect' : 'pdf-highlight-rect'}
                data-highlight-id={highlight.id}
                data-highlight-kind={highlight.kind ?? 'text'}
                data-highlight-color={highlight.color}
                data-flashing={isFlashing ? 'true' : undefined}
                aria-label={index === 0 ? ariaLabel : undefined}
                tabIndex={index === 0 ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation()
                  onClickHighlight(
                    highlight.id,
                    pageNumber,
                    toFloatingAnchor(event.currentTarget.getBoundingClientRect())
                  )
                }}
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.width * 100}%`,
                  height: `${rect.height * 100}%`,
                  backgroundColor: isArea
                    ? nightSurface
                      ? tokens.nightFill
                      : tokens.lightFill
                    : fill,
                  opacity: isArea ? (isSelected || isFlashing ? 0.55 : 0.35) : undefined,
                  borderColor: isArea ? outlineColor : undefined,
                  boxShadow: isFlashing
                    ? `0 0 0 2.5px ${outlineColor}`
                    : isSelected
                      ? `0 0 0 1.5px ${outlineColor}`
                      : nightSurface && !isArea
                        ? `inset 0 0 0 1px ${tokens.nightBadgeBorder}`
                        : undefined
                }}
                className={cn(
                  'pointer-events-auto absolute z-[3] cursor-pointer p-0 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                  isArea ? 'rounded-[3px] border-2' : 'rounded-[2px] border-0',
                  !isArea && (nightSurface ? 'mix-blend-lighten' : 'mix-blend-multiply'),
                  isFlashing && 'motion-safe:animate-pulse'
                )}
              />
            ))}

            {/* Margin comment indicator badge (Paper B1 / B3 / F6) */}
            {hasComment && union && (
              <button
                type="button"
                data-testid="pdf-highlight-comment-badge"
                data-highlight-id={highlight.id}
                aria-label={t('pdfAnnotations.overlay.openComment', { page: pageNumber })}
                title={highlight.comment ?? undefined}
                onClick={(event) => {
                  event.stopPropagation()
                  onClickHighlight(
                    highlight.id,
                    pageNumber,
                    toFloatingAnchor(event.currentTarget.getBoundingClientRect())
                  )
                }}
                style={{
                  left: `min(calc(${(union.x + union.width) * 100}% + 6px), calc(100% - 24px))`,
                  top: `${union.y * 100}%`,
                  backgroundColor: nightSurface ? tokens.nightBadgeBg : tokens.lightBadgeBg,
                  borderColor: nightSurface ? tokens.nightBadgeBorder : tokens.lightBadgeBorder,
                  color: nightSurface ? tokens.nightAccent : tokens.lightBadgeIcon
                }}
                className="pointer-events-auto absolute z-[4] flex h-[22px] w-[22px] items-center justify-center rounded-[5px] border shadow-xs transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
              >
                <MessageCircle className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )
      })}

      {/* Unsaved draft preview while new comment composer is open (Paper A5) */}
      {draftPreview &&
        draftPreview.rects.map((rect) => {
          const display = rotateRectForViewer(rect, viewerRotation)
          const tokens = PDF_HIGHLIGHT_PALETTE[draftPreview.color]
          const isAreaDraft = draftPreview.kind === 'area'
          return (
            <div
              key={`draft-${display.x}-${display.y}-${display.width}-${display.height}`}
              data-testid="pdf-highlight-draft-rect"
              style={{
                left: `${display.x * 100}%`,
                top: `${display.y * 100}%`,
                width: `${display.width * 100}%`,
                height: `${display.height * 100}%`,
                backgroundColor: nightSurface ? tokens.nightActiveFill : tokens.lightActiveFill,
                borderColor: isAreaDraft
                  ? nightSurface
                    ? tokens.nightAccent
                    : tokens.lightRing
                  : undefined
              }}
              className={cn(
                'pointer-events-none absolute z-[3]',
                isAreaDraft ? 'rounded-[3px] border-2 opacity-60' : 'rounded-[2px]',
                !isAreaDraft && (nightSurface ? 'mix-blend-lighten' : 'mix-blend-multiply')
              )}
            />
          )
        })}
    </div>
  )
}
