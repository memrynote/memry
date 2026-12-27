/**
 * Cropped preview thumbnail for PDF area highlights in the Highlights inspector
 * and Source Note bulk reading view (Paper D3, #1726, #8041).
 *
 * Renders the exact canonical normalized `[0, 1]` crop from the active pdf.js
 * document proxy and falls back to a calm placeholder when rendering is pending
 * or unavailable (such as jsdom unit tests). Never fabricates OCR text.
 */

import { useEffect, useState } from 'react'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import { Crop } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { buildAreaCropCacheKey, getCachedAreaCrop, renderAreaCropDataUrl } from './area-geometry'
import { PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'

interface PdfAreaThumbnailProps {
  pdfDocument: PdfDocumentProxy | null
  sourceKey: string
  page: number
  rect: PdfHighlightRect | undefined
  color: PdfHighlightColor
  adaptToTheme?: boolean
  isDarkTheme?: boolean
  className?: string
}

export function PdfAreaThumbnail({
  pdfDocument,
  sourceKey,
  page,
  rect,
  color,
  adaptToTheme = false,
  isDarkTheme = false,
  className
}: PdfAreaThumbnailProps): React.JSX.Element {
  const { t } = useT('notes')
  const cacheKey = rect ? buildAreaCropCacheKey(sourceKey, page, rect) : ''
  const [rendered, setRendered] = useState<{ key: string; url: string } | null>(() => {
    const hit = cacheKey ? getCachedAreaCrop(cacheKey) : null
    return hit ? { key: cacheKey, url: hit } : null
  })

  const dataUrl =
    rendered?.key === cacheKey ? rendered.url : cacheKey ? getCachedAreaCrop(cacheKey) : null

  useEffect(() => {
    if (!pdfDocument || !rect || !cacheKey || dataUrl) return undefined
    let cancelled = false
    void renderAreaCropDataUrl(pdfDocument, page, rect, cacheKey)
      .then((url) => {
        if (!cancelled && url) {
          setRendered({ key: cacheKey, url })
        }
      })
      .catch(() => {
        // Fallback placeholder remains visible if offscreen canvas render fails.
      })
    return () => {
      cancelled = true
    }
  }, [pdfDocument, page, rect, cacheKey, dataUrl])

  const tokens = PDF_HIGHLIGHT_PALETTE[color]
  const nightSurface = isDarkTheme && adaptToTheme

  if (dataUrl) {
    return (
      <div
        data-testid="pdf-area-thumbnail"
        style={{ borderInlineStartColor: nightSurface ? tokens.nightAccent : tokens.lightRing }}
        className={cn(
          'overflow-hidden rounded-md border border-border border-s-[3px] bg-white dark:bg-zinc-900',
          className
        )}
      >
        <img
          src={dataUrl}
          alt={t('pdfAnnotations.area.thumbnailAlt', { page })}
          className={cn(
            'block max-h-40 w-full object-contain',
            nightSurface && '[filter:invert(1)_hue-rotate(180deg)]'
          )}
        />
      </div>
    )
  }

  return (
    <div
      data-testid="pdf-area-thumbnail-placeholder"
      style={{ borderInlineStartColor: nightSurface ? tokens.nightAccent : tokens.lightRing }}
      className={cn(
        'flex items-center gap-2 rounded-md border border-border border-s-[3px] bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground',
        className
      )}
    >
      <Crop className="h-3.5 w-3.5 shrink-0" />
      <span>{t('pdfAnnotations.area.regionOnPage', { page })}</span>
    </div>
  )
}
