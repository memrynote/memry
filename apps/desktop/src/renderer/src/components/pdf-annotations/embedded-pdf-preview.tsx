/**
 * Embedded inline PDF preview for BlockNote `/pdf` blocks with shared canonical
 * PDF highlighting, comment composer, click popover, and dark/night contrast
 * (extracted from `file-block.tsx` to keep both files well under 800 lines).
 */

import { useState, useCallback, useEffect, useMemo, useRef, useLayoutEffect } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { getI18n } from 'react-i18next'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import { Document } from 'react-pdf'
import '@/lib/pdfjs-worker'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import {
  ArrowLeft,
  Crop,
  FileText,
  Loader2,
  LeftToRightBlockQuote,
  TextAlignCenter,
  RightToLeftBlockQuote
} from '@/lib/icons'
import { useEditorSettings } from '@/hooks/use-editor-settings'
import { extractErrorMessage } from '@/lib/ipc-error'
import { toMediaUrl } from '@/lib/memry-file-url'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { PdfAnnotatedPage } from './pdf-annotated-page'
import { PdfAnnotationDialogs } from './pdf-annotation-dialogs'
import { PdfAnnotationPortals } from './pdf-annotation-portals'
import { PdfHighlightCountBadge } from './pdf-highlight-count-badge'
import {
  consumePendingEmbeddedJump,
  subscribeEmbeddedPdfJump,
  useOpenPdfHighlight,
  usePdfHighlightBackOrigin,
  type PdfHighlightJumpRequest
} from './pdf-highlight-navigation'
import { useDarkTheme } from './use-dark-theme'
import { usePdfAnnotationControls } from './use-pdf-annotation-controls'
import { usePdfAnnotations, type PdfAnnotationSourceInput } from './use-pdf-annotations'

const PDF_LOADING_INDICATOR = (
  <div className="flex h-48 items-center justify-center">
    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
  </div>
)

// Resize bounds for the inline PDF preview.
const MIN_PDF_WIDTH = 240
const MIN_PDF_HEIGHT = 96
// Release within this many px of the edge snaps to full width / full page.
const PDF_SNAP_THRESHOLD = 24
// Default card width; the embed resizes as a whole (card + page) like an image.
const DEFAULT_PDF_CARD_WIDTH = 600
// Card border (box-sizing: border-box) subtracted to get the page render width.
const PDF_CARD_BORDER = 2
// Vertical gap between stacked pages in the continuous scroll.
const PDF_PAGE_GAP = 8
// Aspect (height / width) assumed until pdf.js reports the real first page.
const LETTER_ASPECT = 11 / 8.5

function clampWidth(value: number, max: number): number {
  return Math.round(Math.min(Math.max(value, MIN_PDF_WIDTH), max))
}

function clampHeight(value: number, max: number): number {
  return Math.round(Math.min(Math.max(value, MIN_PDF_HEIGHT), max))
}

export type PdfAlign = 'left' | 'center' | 'right'

const PDF_ALIGN_VALUES: readonly PdfAlign[] = ['left', 'center', 'right']

const PDF_ALIGN_ICONS: Record<PdfAlign, typeof TextAlignCenter> = {
  left: LeftToRightBlockQuote,
  center: TextAlignCenter,
  right: RightToLeftBlockQuote
}

export interface EmbeddedPdfPreviewProps {
  /** Resolved render URL passed to react-pdf. */
  url: string
  /** Raw stored attachment URL from the note block (for canonical source resolution). */
  rawUrl?: string
  /** Owning note id when rendered inside a note editor. */
  noteId?: string
  name: string
  /** Stored display width in px; `0` uses the responsive default. */
  width: number
  /** Stored crop height in px; `0` fits the first page (no crop). */
  height: number
  /** Alignment of the embed within the note column. */
  align: PdfAlign
  /** Commit a new display width + crop height (px) to the block props. */
  onResize: (width: number, height: number) => void
  /** Commit a new alignment to the block props. */
  onAlign: (align: PdfAlign) => void
  /** The attachment "⋯" menu button, rendered in the hover control cluster. */
  menu?: React.ReactNode
}

export function EmbeddedPdfPreview({
  url,
  rawUrl,
  noteId,
  name,
  width,
  height,
  align,
  onResize,
  onAlign,
  menu
}: EmbeddedPdfPreviewProps): React.JSX.Element {
  const { t: tPhaseF } = useT('notes')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { settings: editorSettings } = useEditorSettings()
  const adaptToTheme = editorSettings.pdfAdaptToTheme
  const isDarkTheme = useDarkTheme()

  const annotationSource = useMemo<PdfAnnotationSourceInput | null>(() => {
    const targetUrl = rawUrl ?? url
    if (!noteId || !targetUrl) return null
    return { kind: 'attachment', noteId, url: targetUrl, filename: name }
  }, [noteId, rawUrl, url, name])

  const annotations = usePdfAnnotations(annotationSource)
  const controls = usePdfAnnotationControls(annotations)
  const backOrigin = usePdfHighlightBackOrigin()
  const { returnToBackOrigin } = useOpenPdfHighlight()

  useEffect(() => {
    if (!annotations.areaMode || annotations.interaction.kind !== 'idle') return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        annotations.setAreaMode(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [annotations])

  // --- Paging ---------------------------------------------------------------
  const [numPages, setNumPages] = useState(0)
  const [pageAspect, setPageAspect] = useState<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // --- Resize state ---------------------------------------------------------
  const viewRef = useRef<HTMLDivElement>(null)
  const [maxWidth, setMaxWidth] = useState(0)
  const [draftWidth, setDraftWidth] = useState<number | null>(null)
  const [draftHeight, setDraftHeight] = useState<number | null>(null)
  const dragRef = useRef<{
    startX: number
    startY: number
    startWidth: number
    startHeight: number
    rtl: boolean
    corner: 'start' | 'end'
  } | null>(null)

  useLayoutEffect(() => {
    const el = viewRef.current
    if (!el) return undefined
    const measure = () => setMaxWidth(el.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const columnWidth = maxWidth > 0 ? maxWidth : DEFAULT_PDF_CARD_WIDTH
  const storedWidth = width > 0 ? width : columnWidth
  const widthLimit = columnWidth
  const cardWidth = Math.min(draftWidth ?? storedWidth, widthLimit)
  const pageWidth = Math.max(140, cardWidth - PDF_CARD_BORDER)

  const pageNaturalHeight = Math.ceil(pageWidth * (pageAspect ?? LETTER_ASPECT))
  const heightLimit = numPages > 0 ? pageNaturalHeight : Infinity
  const draftCrop = draftHeight != null ? Math.min(draftHeight, heightLimit) : null
  const storedCrop = height > 0 ? Math.min(height, heightLimit) : 0
  const cardHeight = draftCrop ?? (storedCrop > 0 ? storedCrop : undefined)
  const frameHeight = cardHeight ?? (numPages > 0 ? pageNaturalHeight : undefined)

  // --- Continuous scroll ----------------------------------------------------
  const isLastPage = (index: number): boolean => index === numPages - 1
  const estimateRowHeight = (index: number): number =>
    isLastPage(index) ? pageNaturalHeight : pageNaturalHeight + PDF_PAGE_GAP

  const measurePage = (el: Element): number => {
    const measured = el.getBoundingClientRect().height
    if (measured > 0) return measured
    return estimateRowHeight(
      Number((el instanceof HTMLElement ? el.dataset.index : undefined) ?? 0)
    )
  }

  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: numPages,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateRowHeight,
    measureElement: measurePage,
    overscan: 1
  })

  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-live-state-to-parent, react-you-might-not-need-an-effect/no-pass-ref-to-parent
    virtualizer.measure()
  }, [pageNaturalHeight, numPages, virtualizer])

  const virtualPages = virtualizer.getVirtualItems()

  const [currentPage, setCurrentPage] = useState(1)
  const trackCurrentPage = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const row = virtualizer.getVirtualItemForOffset(el.scrollTop + PDF_PAGE_GAP)
    if (row) setCurrentPage(row.index + 1)
  }, [virtualizer])

  // Embedded `/pdf` jump-to-passage (`C3`): scroll the note to this block,
  // jump the internal virtualizer to the target page, and flash the highlight.
  const applyEmbeddedJump = useCallback(
    (req: PdfHighlightJumpRequest) => {
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      viewRef.current?.scrollIntoView({
        block: 'center',
        behavior: reducedMotion ? 'auto' : 'smooth'
      })
      if (numPages > 0 && req.page >= 1 && req.page <= numPages) {
        virtualizer.scrollToIndex(req.page - 1, { align: 'start' })
        setCurrentPage(req.page)
      }
      if (req.highlightId) {
        annotations.focusHighlight(req.highlightId)
        annotations.flashHighlight(req.highlightId)
      }
    },
    [annotations, numPages, virtualizer]
  )

  const applyEmbeddedJumpRef = useRef(applyEmbeddedJump)
  useEffect(() => {
    applyEmbeddedJumpRef.current = applyEmbeddedJump
  }, [applyEmbeddedJump])

  useEffect(() => {
    const sourceId = annotations.resolvedSource?.sourceId
    if (!sourceId || numPages <= 0) return undefined
    const pending = consumePendingEmbeddedJump(noteId, sourceId)
    let rafId: number | null = null
    if (pending) {
      rafId = window.requestAnimationFrame(() => applyEmbeddedJumpRef.current(pending))
    }
    const unsub = subscribeEmbeddedPdfJump((req) => {
      if (req.sourceId === sourceId && (!req.ownerNoteId || req.ownerNoteId === noteId)) {
        const consumed = consumePendingEmbeddedJump(noteId, sourceId)
        applyEmbeddedJumpRef.current(consumed ?? req)
      }
    })
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      unsub()
    }
  }, [annotations.resolvedSource?.sourceId, noteId, numPages])

  const matchingBackOrigin =
    backOrigin &&
    annotations.resolvedSource &&
    backOrigin.targetSourceKind === annotations.resolvedSource.sourceKind &&
    backOrigin.targetSourceId === annotations.resolvedSource.sourceId &&
    (backOrigin.kind === 'canvas' || backOrigin.noteId !== noteId)
      ? backOrigin
      : null
  const backOriginLabel = matchingBackOrigin
    ? matchingBackOrigin.kind === 'canvas'
      ? matchingBackOrigin.canvasTitle
      : matchingBackOrigin.noteTitle
    : null

  const commitResize = useCallback(
    (nextWidth: number, nextHeight: number) => {
      const w = nextWidth >= widthLimit - PDF_SNAP_THRESHOLD ? widthLimit : nextWidth
      const h =
        heightLimit !== Infinity && nextHeight >= heightLimit - PDF_SNAP_THRESHOLD ? 0 : nextHeight
      onResize(w, h)
    },
    [widthLimit, heightLimit, onResize]
  )

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, corner: 'start' | 'end') => {
      e.preventDefault()
      e.stopPropagation()
      const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
      const startHeight = cardHeight ?? (pageNaturalHeight || MIN_PDF_HEIGHT)
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startWidth: cardWidth,
        startHeight,
        rtl,
        corner
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      setDraftWidth(cardWidth)
      setDraftHeight(startHeight)
    },
    [cardWidth, cardHeight, pageNaturalHeight]
  )

  const handleResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (!drag) return
      const signX = (drag.corner === 'end' ? 1 : -1) * (drag.rtl ? -1 : 1)
      const dx = (e.clientX - drag.startX) * signX
      const dy = e.clientY - drag.startY
      setDraftWidth(clampWidth(drag.startWidth + dx, widthLimit))
      setDraftHeight(clampHeight(drag.startHeight + dy, heightLimit))
    },
    [widthLimit, heightLimit]
  )

  const handleResizePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (!drag) return
      e.currentTarget.releasePointerCapture(e.pointerId)
      const signX = (drag.corner === 'end' ? 1 : -1) * (drag.rtl ? -1 : 1)
      const dx = (e.clientX - drag.startX) * signX
      const dy = e.clientY - drag.startY
      const nextWidth = clampWidth(drag.startWidth + dx, widthLimit)
      const nextHeight = clampHeight(drag.startHeight + dy, heightLimit)
      dragRef.current = null
      setDraftWidth(null)
      setDraftHeight(null)
      commitResize(nextWidth, nextHeight)
    },
    [widthLimit, heightLimit, commitResize]
  )

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 50 : 20
      const cropBase = cardHeight ?? pageNaturalHeight
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        onResize(clampWidth(cardWidth + step, widthLimit), height)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onResize(clampWidth(cardWidth - step, widthLimit), height)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        const raw = cropBase + step
        onResize(width, raw >= heightLimit ? 0 : clampHeight(raw, heightLimit))
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        onResize(width, clampHeight(cropBase - step, heightLimit))
      }
    },
    [cardWidth, cardHeight, width, height, widthLimit, heightLimit, pageNaturalHeight, onResize]
  )

  const handleLoadSuccess = (pdf: PdfDocumentProxy) => {
    setNumPages(pdf.numPages)
    setLoading(false)
    if (typeof pdf.getPage !== 'function') return
    void pdf
      .getPage(1)
      .then((page) => {
        const viewport = page.getViewport({ scale: 1 })
        if (viewport.width > 0) setPageAspect(viewport.height / viewport.width)
      })
      .catch(() => {
        // An unmeasurable first page just keeps the assumed aspect.
      })
  }

  const handleLoadError = (err: Error) => {
    setError(
      extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'notes')('phaseF.pagesFile.failedToLoadFile')
      )
    )
    setLoading(false)
  }

  const alignLabels: Record<PdfAlign, string> = {
    left: tPhaseF('phaseF.componentsNoteContentAreaFileBlock.alignLeft'),
    center: tPhaseF('phaseF.componentsNoteContentAreaFileBlock.alignCenter'),
    right: tPhaseF('phaseF.componentsNoteContentAreaFileBlock.alignRight')
  }

  if (error) {
    return (
      <div className="pdf-preview-error rounded-md border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950">
        <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
          <FileText className="h-5 w-5" />
          <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
          {menu}
        </div>
        <p className="mt-2 text-sm text-red-500">
          {tPhaseF('phaseF.componentsNoteContentAreaFileBlock.failedToLoadPdf')}
          {error}
        </p>
      </div>
    )
  }

  return (
    <div ref={viewRef} className="pdf-preview-wrap">
      <div
        className={cn(
          'pdf-preview group relative',
          align === 'center' ? 'ms-auto me-auto' : align === 'right' ? 'ms-auto' : 'me-auto'
        )}
        style={{ width: cardWidth }}
      >
        <div
          ref={scrollRef}
          data-testid="pdf-embed-scroll"
          onScroll={trackCurrentPage}
          className="relative overflow-y-auto overflow-x-hidden rounded-md border border-border bg-muted/30"
          style={{ height: frameHeight }}
        >
          <div className="bg-white dark:bg-zinc-900">
            <Document
              file={toMediaUrl(url)}
              onLoadSuccess={handleLoadSuccess}
              onLoadError={handleLoadError}
              loading={PDF_LOADING_INDICATOR}
            >
              <div
                data-testid="pdf-embed-sizer"
                className="relative w-full"
                style={{ height: numPages > 0 ? virtualizer.getTotalSize() : undefined }}
              >
                {virtualPages.map((row) => (
                  <div
                    key={row.key}
                    data-index={row.index}
                    ref={virtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      insetInlineStart: 0,
                      width: '100%',
                      paddingBottom: isLastPage(row.index) ? 0 : PDF_PAGE_GAP,
                      transform: `translateY(${row.start}px)`
                    }}
                  >
                    <PdfAnnotatedPage
                      pageNumber={row.index + 1}
                      width={pageWidth}
                      adaptToTheme={adaptToTheme}
                      isDarkTheme={isDarkTheme}
                      annotations={annotations}
                    />
                  </div>
                ))}
              </div>
            </Document>
          </div>
        </div>

        {/* Quiet highlight count pill + optional Back-to-note pill (`C3`) */}
        {!loading && !error && (
          <div className="absolute top-2 start-2 z-10 flex items-center gap-1.5">
            {matchingBackOrigin && backOriginLabel && (
              <button
                type="button"
                data-testid={
                  matchingBackOrigin.kind === 'canvas'
                    ? 'pdf-embed-back-to-canvas-btn'
                    : 'pdf-embed-back-to-note-btn'
                }
                data-origin-kind={matchingBackOrigin.kind}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={returnToBackOrigin}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background/95 px-2 text-[11px] font-medium text-foreground shadow-sm transition-colors hover:bg-surface-active"
              >
                <ArrowLeft className="h-3 w-3" />
                <span className="max-w-[140px] truncate">
                  {tPhaseF('pdfAnnotations.navigation.backToNote', {
                    title: backOriginLabel
                  })}
                </span>
              </button>
            )}
            <PdfHighlightCountBadge
              count={annotations.highlights.length}
              testId="pdf-embed-highlight-count"
              className="pointer-events-none flex bg-background/90 px-2 py-0.5 shadow-sm"
            />
          </div>
        )}

        {/* Page indicator — hover reveal, bottom-centered */}
        {!loading && !error && numPages > 1 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center opacity-0 transition-opacity group-hover:opacity-100">
            <div className="rounded-md border border-border bg-background/90 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground shadow-sm">
              {currentPage} / {numPages}
            </div>
          </div>
        )}

        {/* Alignment & area-select controls — hover reveal (stays visible in area mode), top-inline-end */}
        {!loading && !error && (
          <div
            className={cn(
              'absolute top-2 end-2 z-10 flex items-center gap-px rounded-md border border-border bg-background/90 p-0.5 shadow-sm transition-opacity focus-within:opacity-100',
              annotations.areaMode ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            )}
          >
            {annotations.resolvedSource && (
              <>
                <button
                  type="button"
                  data-testid="pdf-embed-select-area-btn"
                  aria-label={tPhaseF('pdfAnnotations.area.selectArea')}
                  title={tPhaseF('pdfAnnotations.area.selectArea')}
                  aria-pressed={annotations.areaMode}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={annotations.toggleAreaMode}
                  className={cn(
                    'flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors',
                    annotations.areaMode
                      ? 'bg-[var(--tint)] text-[var(--tint-foreground)]'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  )}
                >
                  <Crop className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {tPhaseF('pdfAnnotations.area.selectArea')}
                  </span>
                </button>
                <div className="mx-0.5 h-4 w-px bg-border" />
              </>
            )}
            {PDF_ALIGN_VALUES.map((value) => {
              const Icon = PDF_ALIGN_ICONS[value]
              return (
                <button
                  key={value}
                  type="button"
                  aria-label={alignLabels[value]}
                  aria-pressed={align === value}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onAlign(value)}
                  className={cn(
                    'flex h-5 w-5 items-center justify-center rounded transition-colors',
                    align === value
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-accent/50'
                  )}
                >
                  <Icon className="h-4 w-4" />
                </button>
              )
            })}
            {menu && (
              <>
                <div className="mx-0.5 h-4 w-px bg-border" />
                {menu}
              </>
            )}
          </div>
        )}

        {/* Corner resize brackets */}
        {!loading && !error && (
          <>
            <div
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role is intentional here and the native tag would change default styling or behavior
              role="slider"
              tabIndex={0}
              data-pdf-resize-handle
              aria-label={tPhaseF('phaseF.componentsNoteContentAreaFileBlock.resizePdf')}
              aria-orientation="horizontal"
              aria-valuemin={MIN_PDF_WIDTH}
              aria-valuemax={maxWidth || undefined}
              aria-valuenow={Math.round(cardWidth)}
              onPointerDown={(e) => handleResizePointerDown(e, 'end')}
              onPointerMove={handleResizePointerMove}
              onPointerUp={handleResizePointerUp}
              onKeyDown={handleResizeKeyDown}
              className="absolute -bottom-1 -end-1 z-10 h-3.5 w-3.5 cursor-nwse-resize touch-none border-b-2 border-e-2 border-foreground/60 opacity-40 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
            />
            <div
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role is intentional here and the native tag would change default styling or behavior
              role="button"
              tabIndex={0}
              data-pdf-resize-handle
              aria-label={tPhaseF('phaseF.componentsNoteContentAreaFileBlock.resizePdf')}
              onPointerDown={(e) => handleResizePointerDown(e, 'start')}
              onPointerMove={handleResizePointerMove}
              onPointerUp={handleResizePointerUp}
              onKeyDown={handleResizeKeyDown}
              className="absolute -bottom-1 -start-1 z-10 h-3.5 w-3.5 cursor-nesw-resize touch-none border-b-2 border-s-2 border-foreground/60 opacity-40 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
            />
          </>
        )}
      </div>

      <PdfAnnotationPortals
        annotations={annotations}
        onAddToNote={controls.openAddToNote}
        onAddToCanvas={controls.openAddToCanvas}
        onDeleteHighlight={(id) => void controls.requestDeleteHighlight(id)}
      />
      <PdfAnnotationDialogs resolvedSource={annotations.resolvedSource} controls={controls} />
    </div>
  )
}
