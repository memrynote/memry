/**
 * Pure geometry and DOM text-selection extraction for PDF highlights (#1726, #6322).
 *
 * Converts browser `Selection` client rects inside a rendered pdf.js page into
 * canonical normalized `[0, 1]` rectangles (upright at viewer rotation 0), extracts
 * quote + surrounding 64-char prefix/suffix context for cross-engine anchor matching,
 * and computes clamped viewport anchor coordinates for floating popovers.
 */

import { ANCHOR_CONTEXT_WINDOW_CHARS } from '@memry/contracts/pdf-highlight-anchor'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'

export interface FloatingAnchorRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface ExtractedPdfSelection {
  readonly page: number
  readonly quote: string
  readonly prefix: string | null
  readonly suffix: string | null
  readonly rects: readonly PdfHighlightRect[]
  /** Anchor box in viewport coordinates (`getBoundingClientRect` space). */
  readonly viewportAnchor: FloatingAnchorRect
}

const MIN_NORMALIZED_EXTENT = 0.001
const LINE_MERGE_Y_TOLERANCE = 0.008
const LINE_MERGE_X_GAP = 0.012

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function normalizeRotation(degrees: number): 0 | 90 | 180 | 270 {
  const mod = ((Math.trunc(degrees) % 360) + 360) % 360
  if (mod === 90 || mod === 180 || mod === 270) return mod
  return 0
}

/**
 * Transforms a canonical normalized `[0, 1]` rect (stored at viewer rotation 0)
 * into display coordinates when the user rotates the viewer by `viewerRotation`
 * clockwise degrees (`0 | 90 | 180 | 270`).
 */
export function rotateRectForViewer(
  rect: PdfHighlightRect,
  viewerRotation: number
): PdfHighlightRect {
  const rot = normalizeRotation(viewerRotation)
  if (rot === 0) return rect

  const x0 = clamp01(rect.x)
  const y0 = clamp01(rect.y)
  const x1 = clamp01(rect.x + rect.width)
  const y1 = clamp01(rect.y + rect.height)

  if (rot === 90) {
    return {
      x: round6(clamp01(1 - y1)),
      y: round6(x0),
      width: round6(clamp01(y1 - y0)),
      height: round6(clamp01(x1 - x0))
    }
  }
  if (rot === 180) {
    return {
      x: round6(clamp01(1 - x1)),
      y: round6(clamp01(1 - y1)),
      width: round6(clamp01(x1 - x0)),
      height: round6(clamp01(y1 - y0))
    }
  }
  // 270 deg clockwise
  return {
    x: round6(y0),
    y: round6(clamp01(1 - x1)),
    width: round6(clamp01(y1 - y0)),
    height: round6(clamp01(x1 - x0))
  }
}

/** Inverse of {@link rotateRectForViewer}: converts rendered display rects back to rotation 0. */
export function unrotateRectFromViewer(
  rect: PdfHighlightRect,
  viewerRotation: number
): PdfHighlightRect {
  const rot = normalizeRotation(viewerRotation)
  return rotateRectForViewer(rect, (360 - rot) % 360)
}

/**
 * Merges fragmented per-span pdf.js client rects that lie on the same visual line
 * so highlights render as clean continuous bars instead of jagged per-glyph slivers.
 */
export function mergeNormalizedRects(rects: readonly PdfHighlightRect[]): PdfHighlightRect[] {
  const filtered = rects
    .map((r) => ({
      x: clamp01(r.x),
      y: clamp01(r.y),
      width: clamp01(Math.min(r.width, 1 - clamp01(r.x))),
      height: clamp01(Math.min(r.height, 1 - clamp01(r.y)))
    }))
    .filter((r) => r.width >= MIN_NORMALIZED_EXTENT && r.height >= MIN_NORMALIZED_EXTENT)
    .toSorted((a, b) => (Math.abs(a.y - b.y) > LINE_MERGE_Y_TOLERANCE ? a.y - b.y : a.x - b.x))

  const merged: PdfHighlightRect[] = []
  for (const rect of filtered) {
    const prev = merged[merged.length - 1]
    if (
      prev &&
      Math.abs(prev.y - rect.y) <= LINE_MERGE_Y_TOLERANCE &&
      Math.abs(prev.height - rect.height) <= LINE_MERGE_Y_TOLERANCE * 1.5 &&
      rect.x <= prev.x + prev.width + LINE_MERGE_X_GAP
    ) {
      const right = Math.max(prev.x + prev.width, rect.x + rect.width)
      const top = Math.min(prev.y, rect.y)
      const bottom = Math.max(prev.y + prev.height, rect.y + rect.height)
      merged[merged.length - 1] = {
        x: round6(prev.x),
        y: round6(top),
        width: round6(clamp01(right - prev.x)),
        height: round6(clamp01(bottom - top))
      }
    } else {
      merged.push({
        x: round6(rect.x),
        y: round6(rect.y),
        width: round6(rect.width),
        height: round6(rect.height)
      })
    }
  }
  return merged
}

/** Computes the bounding box of a non-empty list of normalized rects. */
export function unionNormalizedRects(rects: readonly PdfHighlightRect[]): PdfHighlightRect | null {
  if (rects.length === 0) return null
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const rect of rects) {
    if (rect.x < minX) minX = rect.x
    if (rect.y < minY) minY = rect.y
    if (rect.x + rect.width > maxX) maxX = rect.x + rect.width
    if (rect.y + rect.height > maxY) maxY = rect.y + rect.height
  }
  return {
    x: round6(clamp01(minX)),
    y: round6(clamp01(minY)),
    width: round6(clamp01(maxX - minX)),
    height: round6(clamp01(maxY - minY))
  }
}

function collapseSpaces(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

function extractSurroundingContext(
  pageElement: HTMLElement,
  range: Range
): { prefix: string | null; suffix: string | null } {
  const textLayer = pageElement.querySelector('.react-pdf__Page__textContent') ?? pageElement
  try {
    const beforeRange = document.createRange()
    beforeRange.selectNodeContents(textLayer)
    beforeRange.setEnd(range.startContainer, range.startOffset)
    const rawBefore = beforeRange.toString()

    const afterRange = document.createRange()
    afterRange.selectNodeContents(textLayer)
    afterRange.setStart(range.endContainer, range.endOffset)
    const rawAfter = afterRange.toString()

    const beforeTail = collapseSpaces(rawBefore.slice(-ANCHOR_CONTEXT_WINDOW_CHARS * 2))
    const afterHead = collapseSpaces(rawAfter.slice(0, ANCHOR_CONTEXT_WINDOW_CHARS * 2))
    const prefix = beforeTail ? beforeTail.slice(-ANCHOR_CONTEXT_WINDOW_CHARS) : null
    const suffix = afterHead ? afterHead.slice(0, ANCHOR_CONTEXT_WINDOW_CHARS) : null
    return { prefix, suffix }
  } catch {
    return { prefix: null, suffix: null }
  }
}

/**
 * Extracts a canonical text highlight candidate from the browser's current
 * `Selection` if it lies inside `pageElement`. Returns `null` for empty,
 * collapsed, or out-of-page selections.
 */
export function extractSelectionFromPage(
  selection: Selection | null,
  pageElement: HTMLElement,
  pageNumber: number,
  viewerRotation = 0
): ExtractedPdfSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!pageElement.contains(range.startContainer) || !pageElement.contains(range.endContainer)) {
    return null
  }

  const quote = collapseSpaces(selection.toString() || range.toString())
  if (!quote) return null

  const pageBox = pageElement.getBoundingClientRect()
  if (pageBox.width <= 0 || pageBox.height <= 0) return null

  const rawClientRects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0.5 && r.height > 0.5
  )
  const fallbackRect = range.getBoundingClientRect()
  const clientRects =
    rawClientRects.length > 0
      ? rawClientRects
      : fallbackRect.width > 0.5 && fallbackRect.height > 0.5
        ? [fallbackRect]
        : []
  if (clientRects.length === 0) return null

  const normalizedDisplayRects: PdfHighlightRect[] = clientRects.map((r) => {
    const left = clamp01((r.left - pageBox.left) / pageBox.width)
    const top = clamp01((r.top - pageBox.top) / pageBox.height)
    const right = clamp01((r.right - pageBox.left) / pageBox.width)
    const bottom = clamp01((r.bottom - pageBox.top) / pageBox.height)
    return {
      x: round6(left),
      y: round6(top),
      width: round6(clamp01(right - left)),
      height: round6(clamp01(bottom - top))
    }
  })

  const mergedDisplay = mergeNormalizedRects(normalizedDisplayRects)
  if (mergedDisplay.length === 0) return null

  const canonicalRects = mergedDisplay.map((rect) => unrotateRectFromViewer(rect, viewerRotation))
  const { prefix, suffix } = extractSurroundingContext(pageElement, range)

  let minLeft = Number.POSITIVE_INFINITY
  let minTop = Number.POSITIVE_INFINITY
  let maxRight = Number.NEGATIVE_INFINITY
  let maxBottom = Number.NEGATIVE_INFINITY
  for (const r of clientRects) {
    if (r.left < minLeft) minLeft = r.left
    if (r.top < minTop) minTop = r.top
    if (r.right > maxRight) maxRight = r.right
    if (r.bottom > maxBottom) maxBottom = r.bottom
  }

  return {
    page: pageNumber,
    quote,
    prefix,
    suffix,
    rects: canonicalRects,
    viewportAnchor: {
      left: minLeft,
      top: minTop,
      width: Math.max(1, maxRight - minLeft),
      height: Math.max(1, maxBottom - minTop)
    }
  }
}

/**
 * Places a floating panel of size `(panelWidth, panelHeight)` above or below
 * `anchor` in viewport coordinates while keeping `margin` px inside the viewport.
 */
export function placeFloatingPanel(
  anchor: FloatingAnchorRect,
  panelWidth: number,
  panelHeight: number,
  prefer: 'above' | 'below',
  viewportWidth = window.innerWidth,
  viewportHeight = window.innerHeight,
  margin = 12
): { left: number; top: number } {
  const gap = 8
  const centeredLeft = anchor.left + anchor.width / 2 - panelWidth / 2
  const maxLeft = Math.max(margin, viewportWidth - panelWidth - margin)
  const left = Math.min(Math.max(margin, centeredLeft), maxLeft)

  const aboveTop = anchor.top - panelHeight - gap
  const belowTop = anchor.top + anchor.height + gap
  const fitsAbove = aboveTop >= margin
  const fitsBelow = belowTop + panelHeight <= viewportHeight - margin

  let top: number
  if (prefer === 'above') {
    top = fitsAbove ? aboveTop : fitsBelow ? belowTop : margin
  } else {
    top = fitsBelow
      ? belowTop
      : fitsAbove
        ? aboveTop
        : Math.max(margin, viewportHeight - panelHeight - margin)
  }

  const maxTop = Math.max(margin, viewportHeight - panelHeight - margin)
  return {
    left: Math.round(left),
    top: Math.round(Math.min(Math.max(margin, top), maxTop))
  }
}
