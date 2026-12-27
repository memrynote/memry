/**
 * Shared PDF page surface combining react-pdf `<Page>` with canonical text
 * selection capture, area-highlight drawing/adjustment (`D1`), scanned/image-only
 * page notice (`D2`), in-PDF find match highlighting (`B2`), highlight overlay
 * rendering, and canvas-only dark/night inversion so highlight colors never invert.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Page } from 'react-pdf'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import { Crop } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { PdfAreaLayer } from './pdf-area-layer'
import { extractFindMatchRectsFromPage, extractPageTextString } from './pdf-find'
import { PdfPageFindLayer } from './pdf-page-find-layer'
import { PdfPageHighlightLayer } from './pdf-page-highlight-layer'
import type { UsePdfAnnotationsResult } from './use-pdf-annotations'

interface PdfAnnotatedPageProps {
  pageNumber: number
  width?: number
  scale?: number
  /** Relative viewer rotation added on top of the PDF page's intrinsic `/Rotate`. */
  rotate?: number
  /** When true, only the PDF `<canvas>` inverts in dark theme; overlays stay calibrated. */
  adaptToTheme?: boolean
  isDarkTheme?: boolean
  /** Active in-PDF find query for highlighting matches on this page. */
  findQuery?: string
  /** Zero-based match index on this page that is currently active, or `null`. */
  activeFindMatchIndex?: number | null
  /** Known scanned-page status from document index when already extracted. */
  knownHasText?: boolean | null
  /** Optional callback notifying parent once `<Page>` text content resolves. */
  onPageTextDetected?: (pageNumber: number, hasText: boolean) => void
  annotations: UsePdfAnnotationsResult
  className?: string
  pageClassName?: string
}

export function PdfAnnotatedPage({
  pageNumber,
  width,
  scale,
  rotate = 0,
  adaptToTheme = false,
  isDarkTheme = false,
  findQuery = '',
  activeFindMatchIndex = null,
  knownHasText = null,
  onPageTextDetected,
  annotations,
  className,
  pageClassName
}: PdfAnnotatedPageProps): React.JSX.Element {
  const { t } = useT('notes')
  const containerRef = useRef<HTMLDivElement>(null)
  const nightSurface = isDarkTheme && adaptToTheme

  const [intrinsicRotateState, setIntrinsicRotateState] = useState<{
    page: number
    degrees: number
  }>({ page: pageNumber, degrees: 0 })
  const intrinsicRotate =
    intrinsicRotateState.page === pageNumber ? intrinsicRotateState.degrees : 0

  const [detectedTextState, setDetectedTextState] = useState<{
    page: number
    hasText: boolean
  } | null>(null)
  const detectedHasText = detectedTextState?.page === pageNumber ? detectedTextState.hasText : null
  const pageHasText = detectedHasText ?? knownHasText
  const isScannedPage = pageHasText === false

  const [findRectsState, setFindRectsState] = useState<{
    key: string
    groups: PdfHighlightRect[][]
  }>({ key: '', groups: [] })
  const [textLayerEpoch, setTextLayerEpoch] = useState(0)

  const findQueryKey = `${pageNumber}:${findQuery}:${scale ?? ''}:${width ?? ''}:${rotate}:${textLayerEpoch}`
  const matchRectGroups =
    findQuery.trim().length > 0 && findRectsState.key === findQueryKey ? findRectsState.groups : []

  useEffect(() => {
    const trimmed = findQuery.trim()
    if (!trimmed) return undefined
    const container = containerRef.current
    if (!container) return undefined
    const frame = window.requestAnimationFrame(() => {
      const groups = extractFindMatchRectsFromPage(container, trimmed)
      setFindRectsState({ key: findQueryKey, groups })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [findQuery, findQueryKey])

  const handlePageLoadSuccess = useCallback(
    (page: { rotate?: number }) => {
      const deg = typeof page.rotate === 'number' ? ((page.rotate % 360) + 360) % 360 : 0
      setIntrinsicRotateState({ page: pageNumber, degrees: deg })
    },
    [pageNumber]
  )

  const handleGetTextSuccess = useCallback(
    (textContent: { readonly items: ReadonlyArray<unknown> }) => {
      const hasText = extractPageTextString(textContent).length > 0
      setDetectedTextState({ page: pageNumber, hasText })
      onPageTextDetected?.(pageNumber, hasText)
    },
    [pageNumber, onPageTextDetected]
  )

  const handleRenderTextLayerSuccess = useCallback(() => {
    setTextLayerEpoch((n) => n + 1)
  }, [])

  const draftPreview =
    annotations.interaction.kind === 'composing-new' &&
    annotations.interaction.payload.page === pageNumber
      ? {
          kind: annotations.interaction.payload.highlightKind,
          color: annotations.interaction.color,
          rects: annotations.interaction.payload.rects
        }
      : null

  const areaDraftOnPage =
    annotations.interaction.kind === 'area-draft' && annotations.interaction.page === pageNumber
      ? {
          rect: annotations.interaction.rect,
          color: annotations.interaction.color
        }
      : null

  const handleMouseUp = () => {
    if (!containerRef.current || annotations.areaMode) return
    annotations.captureSelection(containerRef.current, pageNumber, rotate)
  }

  // Pass `undefined` when viewer rotation is 0 so react-pdf respects the PDF's
  // intrinsic `/Rotate` (e.g. `/Rotate 90`) instead of overriding it to 0.
  const effectivePageRotate = rotate === 0 ? undefined : (intrinsicRotate + rotate) % 360

  return (
    <div className={cn('flex flex-col items-stretch', className)}>
      {/* Paper D2: calm area-only notice on scanned/image-only pages — never fabricate OCR text */}
      {isScannedPage && (
        <div
          data-testid="pdf-scanned-page-banner"
          data-page={pageNumber}
          className="sticky start-0 z-[5] mb-2 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span>{t('pdfAnnotations.area.scannedPageNotice')}</span>
          <button
            type="button"
            data-testid="pdf-scanned-select-area-btn"
            onClick={() => annotations.setAreaMode(!annotations.areaMode)}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
              annotations.areaMode
                ? 'border-foreground/40 bg-surface-active text-foreground'
                : 'border-border bg-background text-foreground hover:bg-surface-active'
            )}
          >
            <Crop className="h-3.5 w-3.5" />
            <span>
              {annotations.areaMode
                ? t('pdfAnnotations.area.selectingArea')
                : t('pdfAnnotations.area.selectArea')}
            </span>
          </button>
        </div>
      )}

      {/* Coordinate frame: tightly matches rendered `<Page>` dimensions for [0, 1] overlays */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- mouseup captures native text selection from pdf.js's textLayer; highlight buttons inside are keyboard accessible */}
      <div
        ref={containerRef}
        data-testid="pdf-annotated-page"
        data-page={pageNumber}
        data-scanned-page={isScannedPage ? 'true' : 'false'}
        onMouseUp={handleMouseUp}
        className={cn('relative isolate', annotations.areaMode ? 'select-none' : 'select-text')}
      >
        <div
          data-testid="pdf-page-surface"
          className={cn(nightSurface && '[filter:invert(1)_hue-rotate(180deg)]')}
        >
          <Page
            pageNumber={pageNumber}
            width={width}
            scale={scale}
            rotate={effectivePageRotate}
            onLoadSuccess={handlePageLoadSuccess}
            onGetTextSuccess={handleGetTextSuccess}
            onRenderTextLayerSuccess={handleRenderTextLayerSuccess}
            renderTextLayer={true}
            renderAnnotationLayer={true}
            className={pageClassName}
          />
        </div>
        <PdfPageFindLayer
          pageNumber={pageNumber}
          matchRectGroups={matchRectGroups}
          activeMatchIndexInPage={activeFindMatchIndex}
          nightSurface={nightSurface}
        />
        <PdfPageHighlightLayer
          pageNumber={pageNumber}
          highlights={annotations.highlightsByPage.get(pageNumber) ?? []}
          selectedHighlightId={annotations.selectedHighlightId}
          flashingHighlightId={annotations.flashingHighlightId}
          viewerRotation={rotate}
          nightSurface={nightSurface}
          draftPreview={draftPreview}
          onClickHighlight={annotations.openHighlightPopover}
        />
        <PdfAreaLayer
          pageNumber={pageNumber}
          areaMode={annotations.areaMode}
          draft={areaDraftOnPage}
          defaultColor={annotations.lastColor}
          viewerRotation={rotate}
          nightSurface={nightSurface}
          onCreateDraft={annotations.startAreaDraft}
          onUpdateDraft={annotations.updateAreaDraftRect}
        />
      </div>
    </div>
  )
}
