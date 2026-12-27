/**
 * Shared PDF page surface combining react-pdf `<Page>` with canonical text
 * selection capture, highlight overlay rendering, and canvas-only dark/night
 * inversion so highlight colors never invert (Paper A3-A5, B1-B3, F6).
 */

import { useRef } from 'react'
import { Page } from 'react-pdf'
import { cn } from '@/lib/utils'
import { PdfPageHighlightLayer } from './pdf-page-highlight-layer'
import type { UsePdfAnnotationsResult } from './use-pdf-annotations'

interface PdfAnnotatedPageProps {
  pageNumber: number
  width?: number
  scale?: number
  rotate?: number
  /** When true, only the PDF `<canvas>` inverts in dark theme; overlays stay calibrated. */
  adaptToTheme?: boolean
  isDarkTheme?: boolean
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
  annotations,
  className,
  pageClassName
}: PdfAnnotatedPageProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const nightSurface = isDarkTheme && adaptToTheme
  const draftPreview =
    annotations.interaction.kind === 'composing-new' &&
    annotations.interaction.selection.page === pageNumber
      ? {
          color: annotations.interaction.color,
          rects: annotations.interaction.selection.rects
        }
      : null

  const handleMouseUp = () => {
    if (!containerRef.current) return
    annotations.captureSelection(containerRef.current, pageNumber, rotate)
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- mouseup captures native text selection from pdf.js's textLayer; highlight buttons inside are keyboard accessible
    <div
      ref={containerRef}
      data-testid="pdf-annotated-page"
      data-page={pageNumber}
      onMouseUp={handleMouseUp}
      className={cn('relative isolate select-text', className)}
    >
      <div
        data-testid="pdf-page-surface"
        className={cn(nightSurface && '[filter:invert(1)_hue-rotate(180deg)]')}
      >
        <Page
          pageNumber={pageNumber}
          width={width}
          scale={scale}
          rotate={rotate}
          renderTextLayer={true}
          renderAnnotationLayer={true}
          className={pageClassName}
        />
      </div>
      <PdfPageHighlightLayer
        pageNumber={pageNumber}
        highlights={annotations.highlightsByPage.get(pageNumber) ?? []}
        selectedHighlightId={annotations.selectedHighlightId}
        viewerRotation={rotate}
        nightSurface={nightSurface}
        draftPreview={draftPreview}
        onClickHighlight={annotations.openHighlightPopover}
      />
    </div>
  )
}
