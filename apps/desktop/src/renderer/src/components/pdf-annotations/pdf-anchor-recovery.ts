/**
 * Anchor recovery helpers connecting pdf.js text extraction to the canonical
 * cross-engine matcher `@memry/contracts/pdf-highlight-anchor` (Paper E4, E5, H4 State 3).
 *
 * Never silently relocates an ambiguous or unmatched passage: callers inspect
 * `PdfAnchorMatchResult` and prompt the user to confirm a candidate or keep the
 * highlight unplaced.
 */

import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import {
  matchPdfHighlightAnchor,
  type PdfAnchorMatchResult,
  type PdfPageTextInput,
  type PdfPageTextSpan
} from '@memry/contracts/pdf-highlight-anchor'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import type { PdfHighlight } from '@/services/pdf-highlights-service'

interface PdfTextItemLike {
  readonly str?: unknown
  readonly transform?: unknown
  readonly width?: unknown
  readonly height?: unknown
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/**
 * Returns true when a highlight cannot be blindly trusted at its cached rects:
 * either its stored `anchorState` is `ambiguous`/`unplaced`, or the loaded PDF's
 * content hash differs from the hash recorded when the highlight was created.
 */
export function needsAnchorRecovery(
  highlight: Pick<PdfHighlight, 'kind' | 'anchorState' | 'sourceHash'>,
  currentSourceHash: string | null | undefined
): boolean {
  if (highlight.anchorState !== 'anchored') return true
  if (
    highlight.kind === 'text' &&
    currentSourceHash &&
    highlight.sourceHash &&
    currentSourceHash !== highlight.sourceHash
  ) {
    return true
  }
  return false
}

/**
 * Extracts normalized page text and per-item visual `[0, 1]` spans from a
 * loaded pdf.js document so `matchPdfHighlightAnchor` returns accurate rects.
 */
export async function extractPdfPagesWithSpans(
  pdfDocument: PdfDocumentProxy
): Promise<PdfPageTextInput[]> {
  const pages: PdfPageTextInput[] = []

  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
    try {
      const page = await pdfDocument.getPage(pageNumber)
      if (!page || typeof page.getTextContent !== 'function') {
        pages.push({ page: pageNumber, text: '', spans: [] })
        continue
      }
      const viewport = page.getViewport({ scale: 1 })
      const pageWidth = viewport.width || 1
      const pageHeight = viewport.height || 1
      const content = await page.getTextContent()

      const parts: string[] = []
      const spans: PdfPageTextSpan[] = []
      let charOffset = 0

      for (const rawItem of content.items) {
        if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) continue
        const item = rawItem as PdfTextItemLike
        if (typeof item.str !== 'string' || item.str.length === 0) continue

        if (parts.length > 0) {
          parts.push(' ')
          charOffset += 1
        }
        const start = charOffset
        parts.push(item.str)
        charOffset += Array.from(item.str).length
        const end = charOffset

        const rect = itemRectFromViewport(item, viewport, pageWidth, pageHeight)
        if (rect) {
          spans.push({ charStart: start, charEnd: end, rect })
        }
      }

      pages.push({
        page: pageNumber,
        text: parts.join(''),
        spans
      })
    } catch {
      pages.push({ page: pageNumber, text: '', spans: [] })
    }
  }

  return pages
}

function itemRectFromViewport(
  item: PdfTextItemLike,
  viewport: { convertToViewportPoint?: (x: number, y: number) => number[] },
  pageWidth: number,
  pageHeight: number
): PdfHighlightRect | null {
  if (!Array.isArray(item.transform) || item.transform.length < 6) return null
  const tx = Number(item.transform[4])
  const ty = Number(item.transform[5])
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return null

  const rawWidth = typeof item.width === 'number' && item.width > 0 ? item.width : 12
  const fontHeight = Math.hypot(Number(item.transform[2]) || 0, Number(item.transform[3]) || 0)
  const rawHeight =
    typeof item.height === 'number' && item.height > 0
      ? item.height
      : fontHeight > 0
        ? fontHeight
        : 12

  if (typeof viewport.convertToViewportPoint === 'function') {
    const p1 = viewport.convertToViewportPoint(tx, ty)
    const p2 = viewport.convertToViewportPoint(tx + rawWidth, ty + rawHeight)
    const left = clamp01(Math.min(p1[0], p2[0]) / pageWidth)
    const right = clamp01(Math.max(p1[0], p2[0]) / pageWidth)
    const top = clamp01(Math.min(p1[1], p2[1]) / pageHeight)
    const bottom = clamp01(Math.max(p1[1], p2[1]) / pageHeight)
    if (right > left && bottom > top) {
      return {
        x: round6(left),
        y: round6(top),
        width: round6(right - left),
        height: round6(bottom - top)
      }
    }
  }

  return null
}

/** Runs the canonical cross-engine anchor matcher over the loaded PDF document. */
export async function matchHighlightInPdfDocument(
  highlight: Pick<PdfHighlight, 'kind' | 'page' | 'quote' | 'prefix' | 'suffix' | 'rects'>,
  pdfDocument: PdfDocumentProxy
): Promise<PdfAnchorMatchResult> {
  const pages = await extractPdfPagesWithSpans(pdfDocument)
  return matchPdfHighlightAnchor(
    {
      kind: highlight.kind,
      targetPage: highlight.page,
      quote: highlight.quote,
      prefix: highlight.prefix,
      suffix: highlight.suffix,
      rects: highlight.rects
    },
    pages
  )
}
