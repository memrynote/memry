/**
 * Pure normalized area-highlight geometry, 8-handle resize/move math, and
 * offscreen canvas thumbnail cropping for PDF area highlights (#1726, #8041).
 */

import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import type { PdfHighlightRect } from '@memry/contracts/pdf-highlights-api'
import type { FloatingAnchorRect } from './selection-geometry'

export type AreaResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

export interface NormalizedPoint {
  readonly x: number
  readonly y: number
}

/** Minimum normalized extent (~1.5% of page) to reject accidental single-click micro-rects. */
export const MIN_AREA_EXTENT = 0.015

const MAX_CROP_CACHE_ENTRIES = 64
const TARGET_THUMBNAIL_WIDTH_PX = 480
const MAX_CROP_RENDER_SCALE = 3
const MAX_FULL_PAGE_CACHE_ENTRIES = 32
const TARGET_FULL_PAGE_WIDTH_PX = 840
const MAX_FULL_PAGE_RENDER_SCALE = 2

const cropCache = new Map<string, string>()

export interface FullPagePreviewResult {
  readonly dataUrl: string
  readonly aspectRatio: number
}

const fullPageCache = new Map<string, FullPagePreviewResult>()

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/** Builds a clamped normalized `[0, 1]` rect from any two drag corners. */
export function rectFromNormalizedPoints(
  start: NormalizedPoint,
  end: NormalizedPoint
): PdfHighlightRect {
  const x0 = clamp01(Math.min(start.x, end.x))
  const y0 = clamp01(Math.min(start.y, end.y))
  const x1 = clamp01(Math.max(start.x, end.x))
  const y1 = clamp01(Math.max(start.y, end.y))
  return {
    x: round6(x0),
    y: round6(y0),
    width: round6(clamp01(x1 - x0)),
    height: round6(clamp01(y1 - y0))
  }
}

export function isValidAreaRect(rect: PdfHighlightRect): boolean {
  return rect.width >= MIN_AREA_EXTENT && rect.height >= MIN_AREA_EXTENT
}

/**
 * Adjusts a display-space normalized `[0, 1]` rectangle via one of 8 edge/corner
 * handles or `'move'`, clamping strictly within `[0, 1]` and preserving at least
 * {@link MIN_AREA_EXTENT} on both axes.
 */
export function adjustAreaRect(
  initial: PdfHighlightRect,
  handle: AreaResizeHandle,
  dx: number,
  dy: number
): PdfHighlightRect {
  const x0 = clamp01(initial.x)
  const y0 = clamp01(initial.y)
  const x1 = clamp01(initial.x + initial.width)
  const y1 = clamp01(initial.y + initial.height)

  if (handle === 'move') {
    const width = x1 - x0
    const height = y1 - y0
    const nextX = clamp01(Math.min(Math.max(0, x0 + dx), 1 - width))
    const nextY = clamp01(Math.min(Math.max(0, y0 + dy), 1 - height))
    return {
      x: round6(nextX),
      y: round6(nextY),
      width: round6(width),
      height: round6(height)
    }
  }

  let left = x0
  let right = x1
  let top = y0
  let bottom = y1

  if (handle.includes('w')) {
    left = Math.min(Math.max(0, x0 + dx), right - MIN_AREA_EXTENT)
  }
  if (handle.includes('e')) {
    right = Math.max(Math.min(1, x1 + dx), left + MIN_AREA_EXTENT)
  }
  if (handle.includes('n')) {
    top = Math.min(Math.max(0, y0 + dy), bottom - MIN_AREA_EXTENT)
  }
  if (handle.includes('s')) {
    bottom = Math.max(Math.min(1, y1 + dy), top + MIN_AREA_EXTENT)
  }

  return {
    x: round6(clamp01(left)),
    y: round6(clamp01(top)),
    width: round6(clamp01(right - left)),
    height: round6(clamp01(bottom - top))
  }
}

/** Converts a display-space normalized rect into viewport coordinates for floating toolbars. */
export function displayRectToViewportAnchor(
  displayRect: PdfHighlightRect,
  pageBox: DOMRect | FloatingAnchorRect
): FloatingAnchorRect {
  return {
    left: pageBox.left + displayRect.x * pageBox.width,
    top: pageBox.top + displayRect.y * pageBox.height,
    width: Math.max(1, displayRect.width * pageBox.width),
    height: Math.max(1, displayRect.height * pageBox.height)
  }
}

export function buildAreaCropCacheKey(
  sourceKey: string,
  page: number,
  rect: PdfHighlightRect
): string {
  return `${sourceKey}:p${page}:${rect.x.toFixed(4)},${rect.y.toFixed(4)},${rect.width.toFixed(4)},${rect.height.toFixed(4)}`
}

export function getCachedAreaCrop(cacheKey: string): string | null {
  return cropCache.get(cacheKey) ?? null
}

function setCachedAreaCrop(cacheKey: string, dataUrl: string): void {
  if (cropCache.has(cacheKey)) {
    cropCache.delete(cacheKey)
  } else if (cropCache.size >= MAX_CROP_CACHE_ENTRIES) {
    const oldestKey = cropCache.keys().next().value
    if (oldestKey !== undefined) cropCache.delete(oldestKey)
  }
  cropCache.set(cacheKey, dataUrl)
}

/**
 * Renders a cropped PNG data URL of a canonical `[0, 1]` area highlight from a
 * live pdf.js document proxy. Uses `page.getViewport({ scale })` so PDF intrinsic
 * `/CropBox` and `/Rotate` match canonical storage coordinates.
 */
export async function renderAreaCropDataUrl(
  pdfDocument: PdfDocumentProxy,
  pageNumber: number,
  canonicalRect: PdfHighlightRect,
  cacheKey: string
): Promise<string | null> {
  const cached = getCachedAreaCrop(cacheKey)
  if (cached) return cached
  if (typeof document === 'undefined' || typeof pdfDocument.getPage !== 'function') return null

  const page = await pdfDocument.getPage(pageNumber)
  if (!page || typeof page.render !== 'function') return null

  const baseViewport = page.getViewport({ scale: 1 })
  if (baseViewport.width <= 0 || baseViewport.height <= 0) return null

  const desiredScale =
    TARGET_THUMBNAIL_WIDTH_PX / Math.max(1, canonicalRect.width * baseViewport.width)
  const renderScale = Math.min(Math.max(1, desiredScale), MAX_CROP_RENDER_SCALE)
  const viewport = page.getViewport({ scale: renderScale })

  const pageCanvas = document.createElement('canvas')
  pageCanvas.width = Math.max(1, Math.round(viewport.width))
  pageCanvas.height = Math.max(1, Math.round(viewport.height))
  const pageCtx = pageCanvas.getContext('2d')
  if (!pageCtx) return null

  await page.render({ canvasContext: pageCtx, canvas: pageCanvas, viewport }).promise

  const sx = Math.max(0, Math.floor(canonicalRect.x * pageCanvas.width))
  const sy = Math.max(0, Math.floor(canonicalRect.y * pageCanvas.height))
  const sw = Math.max(
    1,
    Math.min(pageCanvas.width - sx, Math.ceil(canonicalRect.width * pageCanvas.width))
  )
  const sh = Math.max(
    1,
    Math.min(pageCanvas.height - sy, Math.ceil(canonicalRect.height * pageCanvas.height))
  )

  const cropCanvas = document.createElement('canvas')
  cropCanvas.width = sw
  cropCanvas.height = sh
  const cropCtx = cropCanvas.getContext('2d')
  if (!cropCtx) return null

  cropCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh)
  const dataUrl = cropCanvas.toDataURL('image/png')
  if (dataUrl?.startsWith('data:image/')) {
    setCachedAreaCrop(cacheKey, dataUrl)
    return dataUrl
  }
  return null
}

export function buildFullPageCacheKey(sourceKey: string, page: number): string {
  return `${sourceKey}:fullpage:p${page}`
}

export function getCachedFullPagePreview(cacheKey: string): FullPagePreviewResult | null {
  return fullPageCache.get(cacheKey) ?? null
}

function setCachedFullPagePreview(cacheKey: string, result: FullPagePreviewResult): void {
  if (fullPageCache.has(cacheKey)) {
    fullPageCache.delete(cacheKey)
  } else if (fullPageCache.size >= MAX_FULL_PAGE_CACHE_ENTRIES) {
    const oldestKey = fullPageCache.keys().next().value
    if (oldestKey !== undefined) fullPageCache.delete(oldestKey)
  }
  fullPageCache.set(cacheKey, result)
}

/**
 * Renders a full PDF page preview for canvas full-page context mode (`D6`).
 * Highlight overlays are painted separately in normalized `[0, 1]` coordinates
 * so live recoloring (`H2`) updates instantaneously without re-rendering PDF bytes.
 */
export async function renderFullPagePreviewDataUrl(
  pdfDocument: PdfDocumentProxy,
  pageNumber: number,
  cacheKey: string
): Promise<FullPagePreviewResult | null> {
  const cached = getCachedFullPagePreview(cacheKey)
  if (cached) return cached
  if (typeof document === 'undefined' || typeof pdfDocument.getPage !== 'function') return null

  const page = await pdfDocument.getPage(pageNumber)
  if (!page || typeof page.render !== 'function') return null

  const baseViewport = page.getViewport({ scale: 1 })
  if (baseViewport.width <= 0 || baseViewport.height <= 0) return null

  const aspectRatio = baseViewport.width / baseViewport.height
  const desiredScale = TARGET_FULL_PAGE_WIDTH_PX / Math.max(1, baseViewport.width)
  const renderScale = Math.min(Math.max(1, desiredScale), MAX_FULL_PAGE_RENDER_SCALE)
  const viewport = page.getViewport({ scale: renderScale })

  const pageCanvas = document.createElement('canvas')
  pageCanvas.width = Math.max(1, Math.round(viewport.width))
  pageCanvas.height = Math.max(1, Math.round(viewport.height))
  const pageCtx = pageCanvas.getContext('2d')
  if (!pageCtx) return null

  await page.render({ canvasContext: pageCtx, canvas: pageCanvas, viewport }).promise

  const dataUrl = pageCanvas.toDataURL('image/png')
  if (dataUrl?.startsWith('data:image/')) {
    const result: FullPagePreviewResult = { dataUrl, aspectRatio }
    setCachedFullPagePreview(cacheKey, result)
    return result
  }
  return null
}
