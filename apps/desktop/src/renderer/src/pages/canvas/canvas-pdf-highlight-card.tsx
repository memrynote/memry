/**
 * PDF highlight & area highlight cards on the spatial canvas
 * (Paper D5, D6, G3, H2, H4, H6, #1726, #8043).
 *
 * Supports:
 * - Text highlight cards: color accent bar, quote, separated comment preview/badge,
 *   clickable source title + page footer.
 * - Area highlight cards: cropped figure/region preview from pdf.js, comment
 *   badge/preview, clickable source title + page footer.
 * - Full-page context mode (`D6`): expands on the SAME card to show the full PDF
 *   page with live-colored normalized highlight rects overlaid, and collapses
 *   back to excerpt/area view without creating a second entity.
 * - Live recolor (`H2`), missing PDF, deleted highlight (`H4`), and redacted
 *   excluded-source states (`H6`).
 */

import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Crop,
  EyeOff,
  FileWarning,
  Lock,
  Maximize2,
  MessageCircle,
  Minimize2
} from '@/lib/icons'
import { useEditorSettings } from '@/hooks/use-editor-settings'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import {
  buildAreaCropCacheKey,
  buildFullPageCacheKey,
  getCachedAreaCrop,
  getCachedFullPagePreview,
  renderAreaCropDataUrl,
  renderFullPagePreviewDataUrl,
  type FullPagePreviewResult
} from '@/components/pdf-annotations/area-geometry'
import { PDF_HIGHLIGHT_PALETTE } from '@/components/pdf-annotations/palette'
import { useCachedPdfDocument } from '@/components/pdf-annotations/pdf-document-cache'
import { shortCitationTitle } from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { useDarkTheme } from '@/components/pdf-annotations/use-dark-theme'
import type { CanvasCardRef, PdfHighlightCardDisplayMode } from './canvas-cards'
import type { CanvasEntityState } from './use-canvas-entities'

export type PdfHighlightReadyState = Extract<
  CanvasEntityState,
  { status: 'ready'; kind: 'pdf_highlight' }
>

export type PdfHighlightNonReadyState = Extract<
  CanvasEntityState,
  | { status: 'pdf_highlight_excluded' }
  | { status: 'pdf_highlight_deleted' }
  | { status: 'pdf_highlight_missing' }
>

export function isPdfHighlightNonReadyState(
  state: CanvasEntityState | undefined
): state is PdfHighlightNonReadyState {
  return (
    state?.status === 'pdf_highlight_excluded' ||
    state?.status === 'pdf_highlight_deleted' ||
    state?.status === 'pdf_highlight_missing'
  )
}

/**
 * Clean calm states for excluded (`H6`), deleted (`H4`), and missing (`H4`)
 * PDF highlight cards. Never leaks excluded titles/quotes and never fabricates
 * deleted quote text.
 */
export function PdfHighlightNonReadyCardView({
  state
}: {
  state: PdfHighlightNonReadyState
}): React.JSX.Element {
  const { t } = useT('notes')

  if (state.status === 'pdf_highlight_excluded') {
    return (
      <div
        data-testid="canvas-pdf-card-excluded"
        className="flex h-full flex-col items-center justify-center gap-1.5 p-4 text-center"
      >
        <EyeOff className="size-4 text-text-tertiary" aria-hidden="true" />
        <span className="text-xs font-medium text-foreground">
          {t('pdfAnnotations.privacy.sourceExcludedTitle')}
        </span>
        <span className="text-[11px] leading-snug text-text-tertiary">
          {t('pdfAnnotations.privacy.sourceExcludedDescription')}
        </span>
      </div>
    )
  }

  if (state.status === 'pdf_highlight_deleted') {
    return (
      <div
        data-testid="canvas-pdf-card-deleted"
        className="flex h-full flex-col items-center justify-center gap-1.5 p-4 text-center"
      >
        <FileWarning className="size-4 text-text-tertiary" aria-hidden="true" />
        <span className="text-xs font-medium text-foreground">
          {t('pdfAnnotations.broken.highlightDeletedTitle')}
        </span>
        <span className="text-[11px] tabular-nums text-text-tertiary">
          {t('pdfAnnotations.popover.pageNumber', { page: state.page })}
        </span>
      </div>
    )
  }

  return (
    <div
      data-testid="canvas-pdf-card-missing"
      className="flex h-full flex-col items-center justify-center gap-1.5 p-4 text-center"
    >
      <AlertTriangle className="size-4 text-destructive/70" aria-hidden="true" />
      <span className="text-xs text-text-tertiary">
        {t('pdfAnnotations.broken.highlightNotFound')}
      </span>
    </div>
  )
}

function AreaCropBody({
  state,
  adaptToTheme,
  isDarkTheme
}: {
  state: PdfHighlightReadyState
  adaptToTheme: boolean
  isDarkTheme: boolean
}): React.JSX.Element {
  const { t } = useT('notes')
  const { highlight, pdfUrl, pdfMissing } = state
  const rect = highlight.rects[0]
  const cacheKey = rect ? buildAreaCropCacheKey(highlight.sourceId, highlight.page, rect) : ''
  const cachedImmediate = cacheKey ? getCachedAreaCrop(cacheKey) : null
  const { pdfDocument } = useCachedPdfDocument(
    pdfUrl,
    !pdfMissing && !cachedImmediate && Boolean(rect)
  )
  const [rendered, setRendered] = useState<{ key: string; url: string } | null>(() =>
    cachedImmediate ? { key: cacheKey, url: cachedImmediate } : null
  )

  const dataUrl = rendered?.key === cacheKey ? rendered.url : cachedImmediate

  useEffect(() => {
    if (!pdfDocument || !rect || !cacheKey || dataUrl) return undefined
    let cancelled = false
    void renderAreaCropDataUrl(pdfDocument, highlight.page, rect, cacheKey)
      .then((url) => {
        if (!cancelled && url) setRendered({ key: cacheKey, url })
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [pdfDocument, highlight.page, rect, cacheKey, dataUrl])

  const nightSurface = isDarkTheme && adaptToTheme

  if (dataUrl) {
    return (
      <div
        data-testid="canvas-pdf-area-crop"
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded border border-border/70 bg-white dark:bg-zinc-950"
      >
        <img
          src={dataUrl}
          alt={t('pdfAnnotations.area.thumbnailAlt', { page: highlight.page })}
          draggable={false}
          className={cn(
            'max-h-full max-w-full object-contain',
            nightSurface && '[filter:invert(1)_hue-rotate(180deg)]'
          )}
        />
      </div>
    )
  }

  return (
    <div
      data-testid="canvas-pdf-area-placeholder"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded border border-border/70 bg-muted/40 p-3 text-center text-xs text-text-tertiary"
    >
      <Crop className="size-4 shrink-0" aria-hidden="true" />
      <span>
        {pdfMissing
          ? t('pdfAnnotations.broken.pdfNotFoundTitle')
          : t('pdfAnnotations.area.regionOnPage', { page: highlight.page })}
      </span>
    </div>
  )
}

function FullPageContextBody({
  state,
  adaptToTheme,
  isDarkTheme
}: {
  state: PdfHighlightReadyState
  adaptToTheme: boolean
  isDarkTheme: boolean
}): React.JSX.Element {
  const { t } = useT('notes')
  const { highlight, pdfUrl, pdfMissing } = state
  const cacheKey = buildFullPageCacheKey(highlight.sourceId, highlight.page)
  const cachedImmediate = getCachedFullPagePreview(cacheKey)
  const { pdfDocument, failed } = useCachedPdfDocument(pdfUrl, !pdfMissing && !cachedImmediate)
  const [rendered, setRendered] = useState<{ key: string; result: FullPagePreviewResult } | null>(
    () => (cachedImmediate ? { key: cacheKey, result: cachedImmediate } : null)
  )

  const preview = rendered?.key === cacheKey ? rendered.result : cachedImmediate

  useEffect(() => {
    if (!pdfDocument || !cacheKey || preview) return undefined
    let cancelled = false
    void renderFullPagePreviewDataUrl(pdfDocument, highlight.page, cacheKey)
      .then((result) => {
        if (!cancelled && result) setRendered({ key: cacheKey, result })
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [pdfDocument, highlight.page, cacheKey, preview])

  const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color] ?? PDF_HIGHLIGHT_PALETTE.yellow
  const nightSurface = isDarkTheme && adaptToTheme
  const fill = nightSurface ? tokens.nightFill : tokens.lightFill
  const ring = nightSurface ? tokens.nightAccent : tokens.lightRing

  if (pdfMissing || failed) {
    return (
      <div
        data-testid="canvas-pdf-full-page-missing"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded border border-border/70 bg-muted/40 p-3 text-center"
      >
        <FileWarning className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <span className="text-xs font-medium text-foreground">
          {t('pdfAnnotations.broken.pdfNotFoundTitle')}
        </span>
        {highlight.quote && (
          <p className="mt-1 line-clamp-4 text-[11px] leading-snug text-text-secondary">
            {highlight.quote}
          </p>
        )}
      </div>
    )
  }

  if (!preview) {
    return (
      <div
        data-testid="canvas-pdf-full-page-loading"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded border border-border/70 bg-muted/30 p-3 text-center text-xs text-text-tertiary"
      >
        <span>{t('pdfAnnotations.canvas.loadingFullPage', { page: highlight.page })}</span>
        {highlight.quote && (
          <p className="line-clamp-3 text-[11px] text-text-secondary">{highlight.quote}</p>
        )}
      </div>
    )
  }

  return (
    <div
      data-testid="canvas-pdf-full-page-view"
      className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded border border-border/70 bg-muted/20 p-1.5"
    >
      <div
        className="relative max-h-full max-w-full overflow-hidden rounded-sm bg-white shadow-sm dark:bg-zinc-950"
        style={{ aspectRatio: String(preview.aspectRatio) }}
      >
        <img
          src={preview.dataUrl}
          alt={t('pdfAnnotations.canvas.fullPageAlt', { page: highlight.page })}
          draggable={false}
          className={cn(
            'block h-full w-full object-contain',
            nightSurface && '[filter:invert(1)_hue-rotate(180deg)]'
          )}
        />
        {/* Live-colored normalized highlight rects overlaid in situ (H2 + D6) */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {highlight.rects.map((rect) => (
            <div
              key={`${rect.x}-${rect.y}-${rect.width}-${rect.height}`}
              data-testid="canvas-pdf-full-page-overlay-rect"
              data-highlight-color={highlight.color}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`,
                backgroundColor: fill,
                outline: highlight.kind === 'area' ? `2px solid ${ring}` : `1px solid ${ring}`
              }}
              className="absolute rounded-[1px]"
            />
          ))}
        </div>
      </div>
    </div>
  )
}

interface PdfHighlightCanvasCardViewProps {
  cardRef: CanvasCardRef
  state: PdfHighlightReadyState
  displayMode: PdfHighlightCardDisplayMode
  onToggleDisplayMode?: (cardRef: CanvasCardRef) => void
  onRedirect: (cardRef: CanvasCardRef) => void
  scrollAttrName?: string
}

export function PdfHighlightCanvasCardView({
  cardRef,
  state,
  displayMode,
  onToggleDisplayMode,
  onRedirect,
  scrollAttrName
}: PdfHighlightCanvasCardViewProps): React.JSX.Element {
  const { t } = useT('notes')
  const isDarkTheme = useDarkTheme()
  const { settings: editorSettings } = useEditorSettings()
  const adaptToTheme = editorSettings.pdfAdaptToTheme

  const { highlight, privacy, pdfMissing } = state
  const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color] ?? PDF_HIGHLIGHT_PALETTE.yellow
  const accentColor = isDarkTheme ? tokens.nightAccent : tokens.lightRing
  const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)
  const isArea = highlight.kind === 'area'
  const isFullPage = displayMode === 'full_page'
  const sourceTitle = shortCitationTitle(highlight.sourceFilename)

  const handleToggle = (event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    onToggleDisplayMode?.(cardRef)
  }

  const handleJump = (event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    onRedirect(cardRef)
  }

  return (
    <div
      data-testid="canvas-pdf-highlight-card"
      data-highlight-id={highlight.id}
      data-highlight-kind={highlight.kind}
      data-highlight-color={highlight.color}
      data-display-mode={displayMode}
      style={{ borderInlineStartColor: accentColor }}
      className="flex h-full w-full flex-col border-s-[4px] bg-white dark:bg-zinc-900"
    >
      {/* Top micro-header: kind/status + context mode toggle */}
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-2 pb-1">
        <span
          aria-hidden="true"
          style={{ backgroundColor: tokens.swatch }}
          className="size-2 shrink-0 rounded-full border border-black/15"
        />
        <span className="text-[11px] font-medium tabular-nums text-text-tertiary">
          {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
        </span>
        {isArea && (
          <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-text-tertiary">
            <Crop className="size-2.5" aria-hidden="true" />
            {t('pdfAnnotations.area.badge')}
          </span>
        )}
        {isFullPage && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">
            {t('pdfAnnotations.canvas.fullPageBadge')}
          </span>
        )}
        {pdfMissing && (
          <span
            data-testid="canvas-pdf-card-missing-pdf-badge"
            className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
          >
            <FileWarning className="size-2.5" aria-hidden="true" />
            {t('pdfAnnotations.broken.pdfNotFoundTitle')}
          </span>
        )}
        <div className="flex-1" />
        {onToggleDisplayMode && (
          <button
            type="button"
            data-canvas-redirect=""
            data-testid="canvas-pdf-card-toggle-context"
            aria-pressed={isFullPage}
            aria-label={
              isFullPage
                ? t('pdfAnnotations.canvas.showExcerpt')
                : t('pdfAnnotations.canvas.showFullPage')
            }
            title={
              isFullPage
                ? t('pdfAnnotations.canvas.showExcerpt')
                : t('pdfAnnotations.canvas.showFullPage')
            }
            onClick={handleToggle}
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto me-6 flex size-6 items-center justify-center rounded-md bg-background/80 text-text-secondary transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
          >
            {isFullPage ? (
              <Minimize2 className="size-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {/* Main content area */}
      <div
        {...(scrollAttrName && !isFullPage ? { [scrollAttrName]: cardRef.elementId } : {})}
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-2 overflow-hidden px-2.5 py-1',
          !isFullPage &&
            !isArea &&
            '[mask-image:linear-gradient(to_bottom,black_calc(100%-18px),transparent)]'
        )}
      >
        {isFullPage ? (
          <FullPageContextBody
            state={state}
            adaptToTheme={adaptToTheme}
            isDarkTheme={isDarkTheme}
          />
        ) : isArea ? (
          <AreaCropBody state={state} adaptToTheme={adaptToTheme} isDarkTheme={isDarkTheme} />
        ) : (
          <p
            data-testid="canvas-pdf-card-quote"
            className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground"
          >
            {highlight.quote}
          </p>
        )}

        {hasComment && !isFullPage && (
          <div
            data-testid="canvas-pdf-card-comment"
            className="shrink-0 rounded-md border border-border/70 bg-muted/45 px-2 py-1.5"
          >
            <p className="line-clamp-2 whitespace-pre-wrap text-[11px] leading-snug text-text-secondary">
              {highlight.comment}
            </p>
          </div>
        )}
      </div>

      {/* Footer: clickable source title + page jump, comment badge, privacy badge */}
      <div className="flex shrink-0 items-center gap-1.5 border-t border-border/70 bg-surface/50 px-2.5 py-1.5 text-[11px] text-text-tertiary">
        <button
          type="button"
          data-canvas-redirect=""
          data-testid="canvas-pdf-card-jump-source"
          onClick={handleJump}
          onPointerDown={(e) => e.stopPropagation()}
          title={t('pdfAnnotations.inspector.goToPassage')}
          className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1 rounded text-start font-medium text-text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <span className="truncate">{sourceTitle}</span>
          <span className="shrink-0">·</span>
          <span className="shrink-0 tabular-nums">
            {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
          </span>
          <ArrowUpRight className="size-3 shrink-0" aria-hidden="true" />
        </button>

        {hasComment && (
          <span
            data-testid="canvas-pdf-card-comment-badge"
            title={highlight.comment ?? undefined}
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-text-secondary"
          >
            <MessageCircle className="size-2.5" aria-hidden="true" />
            <span className="tabular-nums">1</span>
          </span>
        )}

        {privacy === 'local_only' && (
          <span
            data-testid="canvas-pdf-card-local-badge"
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] text-text-tertiary"
            title={t('pdfAnnotations.privacy.localOnlyBadge')}
          >
            <Lock className="size-2.5" aria-hidden="true" />
          </span>
        )}
      </div>
    </div>
  )
}

/** Lightweight level-of-detail fallback when zoomed far out (never loads pdf.js). */
export function PdfHighlightCanvasCardSummary({
  state
}: {
  state: PdfHighlightReadyState
}): React.JSX.Element {
  const { t } = useT('notes')
  const isDarkTheme = useDarkTheme()
  const { highlight } = state
  const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color] ?? PDF_HIGHLIGHT_PALETTE.yellow
  const accentColor = isDarkTheme ? tokens.nightAccent : tokens.lightRing

  return (
    <div
      style={{ borderInlineStartColor: accentColor }}
      className="flex h-full flex-col justify-between gap-1.5 border-s-[4px] p-2.5"
    >
      <p className="line-clamp-4 text-[11px] leading-snug text-foreground">
        {highlight.kind === 'area'
          ? t('pdfAnnotations.area.regionOnPage', { page: highlight.page })
          : highlight.quote}
      </p>
      <span className="truncate text-[10px] text-text-tertiary">
        {shortCitationTitle(highlight.sourceFilename)} ·{' '}
        {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
      </span>
    </div>
  )
}
